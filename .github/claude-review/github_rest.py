"""How the resolver asks GitHub, what it accepts of an answer, and how it writes one in the log."""

from http.client import HTTPException
import json
from pathlib import Path
import re
import runpy
from urllib.error import HTTPError
from urllib.request import Request, urlopen

SILENCES = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/lib/github_silence.py"))
# A server that says nothing for this long has ended: each merge waits for the one that asks. It is no limit on the
# work, for GitHub itself ends a request that takes it more than 10 seconds.
# source: docs.github.com, "Troubleshooting the REST API", "Timeouts".
SILENCE_S = 60


class PostMergeError(Exception):
    """The event cannot authorize a protected merge or a tested commit.

    `status` is that of an answer of GitHub other than the one asked for, and `why` its message, for a caller that has
    to know which one it is: a pull request can be quoted there, so nothing prints it."""

    def __init__(self, message: str, status: int | None = None, why: str = ""):
        super().__init__(message)
        self.status, self.why = status, why


class Unanswered(PostMergeError):
    """GitHub did not answer, or asked to come back later. It says nothing of the pull request: the run ends red, the
    resolver writes SILENCE, and job-retry.yml runs its job again."""


class Refused(PostMergeError):
    """GitHub said that the request was wrong, and that no wait changes it."""


class Held(PostMergeError):
    """The merge waits for a person, or for another run, and that run or what the person does asks for it again."""


class GitHub:
    def __init__(self, token: str, timeout: float = SILENCE_S):
        if not token:
            raise PostMergeError("GH_TOKEN is required")
        self.token = token
        self.timeout = timeout

    def request(self, method: str, path: str, body=None):
        request = Request(
            "https://api.github.com" + path,
            data=json.dumps(body).encode("utf-8") if body is not None else None,
            method=method,
            headers={
                "Authorization": "Bearer " + self.token,
                "Accept": "application/vnd.github+json",
                "Content-Type": "application/json",
            },
        )
        try:
            with urlopen(request, timeout=self.timeout) as response:
                return json.load(response)
        except HTTPError as exc:
            # Never print headers or the untrusted response body.
            why = SILENCES["rest_message"](exc)
            kind = Unanswered if SILENCES["rest_was_silent"](exc.code, why) else Refused
            # A status says that GitHub answered the request, and what it still works on has no answer yet.
            status = None if SILENCES["IN_PROGRESS"] in why else exc.code
            raise kind(f"GitHub {method} {path}: HTTP {exc.code}", status, why) from exc
        except (OSError, HTTPException, ValueError) as exc:
            raise Unanswered(f"GitHub {method} {path}: unreadable response") from exc

    def records(self, path: str, key: str | None = None):
        # Pagination only, not retries or polling. REST per_page maximum is 100.
        # https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api
        page = 1
        while True:
            separator = "&" if "?" in path else "?"
            data = self.request("GET", f"{path}{separator}per_page=100&page={page}")
            rows = data.get(key) if key and isinstance(data, dict) else data
            if not isinstance(rows, list):
                raise PostMergeError("GitHub returned an invalid record list")
            yield from rows
            if len(rows) < 100:
                return
            page += 1


def without_errors(answer: dict) -> dict:
    """An answer of GraphQL, which says with the status 200 that it failed, or that it refuses a part of what was asked.
    source: https://spec.graphql.org/October2021/#sec-Errors: with `errors` beside the data, a part of it is missing."""
    if errors := answer.get("errors"):
        kind = Unanswered if SILENCES["gh_was_silent"](SILENCES["GRAPHQL"] + str(errors)) else Refused
        raise kind(f"GitHub gave no whole answer, errors: {errors}")
    return answer


def require(condition, message):
    if not condition:
        raise PostMergeError(message)


def full_sha(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{40}", value), "GitHub did not return a full commit SHA")
    return value


def one_line(cause):
    """What is printed of a cause. It can hold what a pull request or GitHub wrote, and a text can have a line break
    and, after it, what the runner takes for a command, an output of this step among them.
    source: https://github.com/actions/toolkit/blob/main/packages/core/src/command.ts, escapeData
    """
    return str(cause).replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
