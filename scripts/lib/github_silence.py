"""Whether GitHub answered what a program of a workflow asked it, and what the program says on its job when it did not.

A program that GitHub refuses fails for what it asked: the credential is wrong, a permission is missing, the thing is
not there. One that got no answer fails for nothing that it judged, so it writes SILENCE, and job-retry.yml runs its job
again (scripts/ci_job_retry.py, docs/design/work-follows-its-input.md). Which of the two an answer is, is read from a
table that a proved program prints (the section `reply` of rattle/job_retry): this file reads the facts from what `gh`,
git and the REST API say. What they say decides nothing but that, and no caller prints it.

Each program loads it by its path, for they run isolated (python3 -I). A script or a step starts it before a command
whose output nobody takes, `python3 -I scripts/lib/github_silence.py git fetch …`: the command has the input, the output
and the exit code of this one, and what it says of its errors is read and then written.
"""

from collections.abc import Mapping
from functools import cache
from http.client import HTTPException
import json
from pathlib import Path
import re
import runpy
import subprocess
import sys
from urllib.error import HTTPError

HERE = Path(__file__).resolve().parent
# What a program writes on its job when it ends for want of an answer (UNREACHED of scripts/ci_job_retry.py).
SILENCE = "::notice title=No answer::GITHUB"
# The statuses that say that the request is at fault, and the two of them that say to send it again later.
# source: RFC 9110, sections 15.5 ("the client seems to have erred") and 15.5.9; RFC 6585, section 4
BLAMES = range(400, 500)
LATER = (408, 429)
# What GitHub writes when it refuses for now: past a limit it answers 403 as well as 429, and 405 to a merge when main
# moved under it.
# source: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit;
# https://docs.trunk.io/merge-queue/reference/github-api-failures
FOR_NOW = re.compile(r"rate limit|rate_limit|Base branch was modified", re.IGNORECASE)
# `gh` ends its message with the status of the answer, as in "gh: Not Found (HTTP 404)". git 2.43.0 writes "The
# requested URL returned error: 403", and no status for a repository or a commit that is not there.
STATUS = re.compile(r"\b(?:HTTP|returned error:) (\d{3})\b")
# GraphQL answers its errors with the status 200, and `gh` writes them so. This one is a failure of GitHub.
# source: https://github.com/cli/go-gh, pkg/api/errors.go, GraphQLError; https://github.com/octokit/plugin-retry.js,
# src/wrap-request.ts
GRAPHQL = "GraphQL: "
BROKE = "Something went wrong while executing your query"
# How `gh` 2.89.0 ends when it has no token, and asks nothing.
NO_TOKEN = "GH_TOKEN environment variable"
# The words by which git, and a step that asked, say that a service did not answer. What they write besides, that a
# version, a file, a commit or a right is missing, holds none of them.
# sources: the annotations of the jobs that GitHub lost from 24 November to 24 December 2026 (138678334331 and
# 155583601185 of this repository, 138688353540 of cdeust/ai-architect-mcp-codebase, 149208933733, 155416347138 and
# 155424470322 of cdeust/architect-os); what git 2.43.0 writes, by https and by ssh, when a server refuses the
# connection, resets it, closes it before its answer or in the middle of it, or goes silent (measured on 24 December
# 2026 against a server on the same machine, and played again by scripts/tests/test_ci_no_answer_of_git.py); the names
# of errors in https://nodejs.org/api/errors.html#common-system-errors; "Failed to resolve action download info",
# which the runner writes for an answer that is no refusal, in https://github.com/actions/runner,
# src/Runner.Worker/ActionManager.cs.
NO_SERVICE = re.compile(
    r"Failed to connect|Could(?:n't connect| not resolve host)|Connection (?:reset|refused|closed)|timed out"
    r"|Request timeout|Operation too slow|Empty reply from server|transfer closed|early EOF|hung up unexpectedly"
    r"|\b(?:ECONN(?:RESET|REFUSED|ABORTED)|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE)\b"
    r"|(?:returned error|response|status|request|HTTP):? \(?(?:429|5\d\d)\b"
    r"|after \d+ attempts|Docker pull failed|Failed to resolve action download info"
)


@cache
def proved():
    """The table, read when something failed: a command that is answered needs none."""
    table = runpy.run_path(str(HERE / "proved_table.py"))["ProvedTable"]
    return table(HERE.parent / "ci_job_retry.table.tsv")


def is_silent(blames: bool, status: int | None, message: str) -> bool:
    """Whether an answer other than the one asked for says nothing of what was asked."""
    waits = status in LATER or FOR_NOW.search(message) is not None
    # In the order of the columns: blames_request, asks_to_wait.
    return proved().answer("reply", blames, waits) == "silent"


def was_silent(message: str, refuses: bool) -> bool:
    """The same, of what a program said. The last status in it tells whether the request is at fault, and without one
    `refuses` does."""
    statuses = [int(status) for status in STATUS.findall(message)]
    status = statuses[-1] if statuses else None
    return is_silent(refuses if status is None else status in BLAMES, status, message)


def gh_was_silent(message: str) -> bool:
    """Whether a call of `gh` that failed with this message had no answer about what it asked for."""
    of_graphql = GRAPHQL in message and BROKE not in message
    return was_silent(message, of_graphql or NO_TOKEN in message)


def rest_was_silent(refused: HTTPError) -> bool:
    """Whether an answer of the REST API other than the one asked for says nothing of what was asked."""
    try:
        message = str(json.loads(refused.read())["message"])
    except (OSError, HTTPException, ValueError, KeyError, TypeError):
        # The status alone says it.
        message = ""
    return is_silent(refused.code in BLAMES, refused.code, message)


def service_was_silent(message: str) -> bool:
    """Whether this message, of git or of a step that asked a service for something, says that none answered."""
    return was_silent(message, NO_SERVICE.search(message) is None)


def run(command: list[str], env: Mapping[str, str] | None = None) -> int:
    """Runs a command that asks a service for something, says when it ended for want of an answer, and gives its exit
    code."""
    done = subprocess.run(command, env=env, stderr=subprocess.PIPE, encoding="utf-8", errors="replace")
    sys.stderr.write(done.stderr)
    if done.returncode and service_was_silent(done.stderr):
        print(SILENCE)
    return done.returncode


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
