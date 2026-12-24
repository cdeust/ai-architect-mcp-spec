"""How the resolver asks GitHub, what it accepts of an answer, and how it writes one in the log."""

from http.client import HTTPException
import json
import re
from urllib.error import HTTPError
from urllib.request import Request, urlopen

# A server that says nothing for this long has ended: each merge waits for the one that asks. It is no limit on the
# work, for GitHub itself ends a request that takes it more than 10 seconds.
# source: docs.github.com, "Troubleshooting the REST API", "Timeouts".
SILENCE_S = 60
# What GitHub says to a request to merge (405) while it works on the one before, which got no answer: it can still make
# that merge, so this is no refusal.
# source: Ovis-Gestao-de-Ovinos/ovis-site#51 (502, then this) and jmorrison-juniper/MistHelper#4536 (the merge came
# later), read on 24 December 2026
IN_PROGRESS = "Merge already in progress"


class PostMergeError(Exception):
    """The event cannot authorize a protected merge or a tested commit."""


class Refused(PostMergeError):
    """GitHub said that the request was wrong: it did nothing of what was asked. `why` is its message, for a caller that
    has to know which refusal this is: a pull request can be quoted there, so nothing prints it."""

    def __init__(self, message: str, status: int | None = None, why: str = ""):
        super().__init__(message)
        self.status, self.why = status, why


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
            # Never print headers or the untrusted response body. An answer of the 5xx says nothing of what was done.
            # source: https://www.rfc-editor.org/rfc/rfc9110.html#section-15
            said, why = f"GitHub {method} {path}: HTTP {exc.code}", _message(exc)
            refuses = 400 <= exc.code < 500 and IN_PROGRESS not in why
            raise (Refused(said, exc.code, why) if refuses else PostMergeError(said)) from exc
        except (OSError, HTTPException, ValueError) as exc:
            raise PostMergeError(f"GitHub {method} {path}: unreadable response") from exc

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


def runs_of(repository: str, workflow: str, head: str) -> str:
    """Where GitHub lists the runs of a workflow that the pull requests with this head started."""
    return f"/repos/{repository}/actions/workflows/{workflow}/runs?head_sha={head}&event=pull_request"


class AfterItsEnd:
    """GitHub, asked after the event that says that a run ended, at one of its attempts.

    For a while it can still give that run as it was before: an attempt that goes on, or an earlier one. So it can give
    its jobs, also when it gives the run as it ended, and a list, `listed`, where that run is not yet. Such an answer is
    older than the event, so it is none. To wait for the end that it promises would be to wait for the event that is
    here already, and nothing else starts this run again."""

    def __init__(self, api, path: str, attempt: int, listed: str = ""):
        self._api, self._path, self._attempt, self._listed = api, path, attempt, listed

    def __getattr__(self, name):
        return getattr(self._api, name)

    def request(self, method: str, path: str, body=None):
        answer = self._api.request(method, path, body)
        if path == self._path and (answer["run_attempt"], answer["status"] == "completed") < (self._attempt, True):
            raise PostMergeError(f"GitHub {method} {path}: the run as it was before it ended. Run this job again")
        return answer

    def records(self, path: str, key: str | None = None):
        rows = self._api.records(path, key)
        if path == self._listed:
            rows = list(rows)
            is_older = not any(self._path.endswith(f"/{run['id']}") for run in rows)
        elif path == f"{self._path}/jobs?filter=all":
            rows = list(rows)
            ends = [job["conclusion"] for job in rows if job["run_attempt"] == self._attempt]
            is_older = not ends or None in ends
        else:
            return rows
        if is_older:
            raise PostMergeError(f"GitHub GET {path}: as it was before the run ended. Run this job again")
        return rows


def _message(error):
    """What GitHub says of a refusal, or nothing when its answer cannot be read."""
    try:
        return str(json.load(error)["message"])
    except (OSError, HTTPException, ValueError, LookupError, TypeError):
        return ""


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
