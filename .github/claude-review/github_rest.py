"""How the resolver asks GitHub, and what it accepts of an answer."""

from http.client import HTTPException
import json
import re
from urllib.error import HTTPError
from urllib.request import Request, urlopen

# A server that says nothing for this long has ended: each merge waits for the one that asks. It is no limit on the
# work, for GitHub itself ends a request that takes it more than 10 seconds.
# source: docs.github.com, "Troubleshooting the REST API", "Timeouts".
SILENCE_S = 60


class PostMergeError(Exception):
    """The event cannot authorize a protected merge or a tested commit."""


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
            raise PostMergeError(f"GitHub {method} {path}: HTTP {exc.code}") from exc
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


def require(condition, message):
    if not condition:
        raise PostMergeError(message)


def full_sha(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{40}", value), "GitHub did not return a full commit SHA")
    return value
