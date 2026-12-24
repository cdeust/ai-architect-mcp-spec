"""Whether GitHub answered what a program of a workflow asked it, and what the program says on its job when it did not.

A program that GitHub refuses fails for what it asked: the credential is wrong, a permission is missing, the thing is
not there. One that got no answer fails for nothing that it judged, so it writes SILENCE, and job-retry.yml runs its job
again (scripts/ci_job_retry.py, docs/design/work-follows-its-input.md). Which of the two an answer is, is read from a
table that a proved program prints (the section `reply` of rattle/job_retry): this file reads the facts from what `gh`,
git and the REST API say. What they say decides nothing but that, and no caller prints it.

Each program loads it by its path, for they run isolated (python3 -I). A script or a step starts it before a command
whose output nobody takes, `python3 -I scripts/lib/github_silence.py git fetch …`: the command has the input, the output
and the exit code of this one, and what it says of its errors is read and then written. A step that needs that output
starts its command itself, keeps what it says of its errors, and has it judged when it failed: `python3 -I
scripts/lib/github_silence.py --said gh < file`, or `--said git`, for ssh too.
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
# What GitHub writes when it refuses for now: past a limit it answers 403 as well as 429, or an error of GraphQL; to a
# merge it answers 405 when main moved under it, and 409 when the branch did, seen for a while after a push of that
# very head too. While it works on a request to merge that got no answer, it says to the next one that a merge is in
# progress (405), and can still make it.
# source: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit;
# https://docs.trunk.io/merge-queue/reference/github-api-failures; https://github.com/octokit/plugin-throttling.js,
# src/index.ts; mpaulosky/Auth0-Management#233 and elastic/oblt-aw#2367 (409); Ovis-Gestao-de-Ovinos/ovis-site#51 (502,
# then 405) and jmorrison-juniper/MistHelper#4536 (the merge came later)
IN_PROGRESS = "Merge already in progress"
FOR_NOW = re.compile(
    rf"rate limit|rate_limit|submitted too quickly|(?:Base|Head) branch was modified|{IN_PROGRESS}", re.IGNORECASE
)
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
# version, a file, a commit or a right is missing, holds none of them. The image of an action has one message for both,
# so one that is not there is asked for again too, until GitHub's own end.
# sources, read or measured on 24 December 2026:
# - the annotations of the jobs that GitHub lost from 24 November to 24 December 2026 (138678334331 and 155583601185 of
#   this repository, 138688353540 of cdeust/ai-architect-mcp-codebase, 149208933733, 155416347138 and 155424470322 of
#   cdeust/architect-os);
# - what git 2.43.0 wrote by ssh, by http, and by https with OpenSSL and with GnuTLS, when a server on the same machine
#   refused the connection, reset it, closed it before its answer, in the handshake of TLS or in the middle of its
#   answer, or went silent. scripts/tests/test_ci_no_answer_of_git.py plays the same again with the TLS of its machine;
# - what actions/checkout, upload-artifact, download-artifact and attest wrote at the commits that the workflows name,
#   against a server that failed so: scripts/ci_github.py of cdeust/ai-architect-mcp-codebase, whose workflows name the
#   same commits;
# - the names of errors in https://nodejs.org/api/errors.html#common-system-errors, and EHOSTUNREACH in
#   https://github.com/actions/toolkit, packages/artifact/src/internal/shared/errors.ts, NetworkError;
# - https://github.com/actions/runner, src/Runner.Worker/ActionManager.cs: "Failed to resolve action download info" is
#   written for an answer that is no refusal, "after 3 attempts" for an archive that did not come, and "after 1
#   attempts" for one that is not there; .NET says "Response status code does not indicate success: 503";
# - what GitHub writes to a git push that it has received whole and could not record:
#   coc-plugin/coc-vscode-loader#319, descope/pulumi-descope#311;
# - the messages of curl for what was not measured here: https://github.com/curl/curl, lib/connect.c, lib/vtls/gtls.c
#   and lib/http2.c, and strerror(3) for the words of the system.
NO_SERVICE = re.compile(
    r"Failed to connect|Could(?:n't connect| not resolve host)|Connection (?:reset|refused|closed|died)|timed out"
    r"|(?:[Cc]onnection|Request) timeout|Network is unreachable|No route to host|Broken pipe|socket hang up"
    r"|Operation too slow|Empty reply from server|transfer closed|early EOF|hung up unexpectedly"
    r"|was not closed cleanly|non-properly terminated|GnuTLS recv error|SSL_ERROR_SYSCALL|unexpected eof while reading"
    r"|Failure when receiving data from the peer"
    r"|\b(?:ECONN(?:RESET|REFUSED|ABORTED)|ETIMEDOUT|E(?:HOST|NET)UNREACH|ENOTFOUND|EAI_AGAIN|EPIPE)\b"
    r"|(?:returned error|response|status|request|blob storage|success):? \(?(?:429|5\d\d)\b"
    r"|after (?:[2-9]|\d{2,}) (?:attempts|retries)"
    r"|remote: (?:Internal Server Error|fatal error in commit_refs)"
    # What the store of the artifacts writes when it is the one at fault.
    r"|Upload progress stalled|The server is busy|Ingress is over the account limit"
    r"|Operation could not be completed within the specified time"
    # What the services that sign write, alone or with a status. A refusal of theirs is "- (400) Bad Request".
    r"|error (?:retrieving identity token|creating (?:signing certificate|tlog entry|timestamp))"
    r"(?=\s*(?:\n|$| - \((?:429|5\d\d)\)))"
    r"|Docker pull failed|Failed to resolve action download info|Can't use 'tar -xzf' extract archive file"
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


def rest_message(refused: HTTPError) -> str:
    """What the body of an answer of the REST API other than the one asked for says. Without it the status alone says
    it."""
    try:
        return str(json.loads(refused.read())["message"])
    except (OSError, HTTPException, ValueError, KeyError, TypeError):
        return ""


def rest_was_silent(status: int, message: str) -> bool:
    """Whether an answer of the REST API other than the one asked for says nothing of what was asked."""
    return is_silent(status in BLAMES, status, message)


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


# Who said it decides how it is read: `gh` gives a status, or says that it had none, and git has words for each.
SPEAKERS = {"gh": gh_was_silent, "git": service_was_silent}


def tell(speaker: str, message: str) -> None:
    """Says that there was no answer when this message, of a command that failed, says so."""
    if SPEAKERS[speaker](message):
        print(SILENCE)


if __name__ == "__main__":
    if sys.argv[1] == "--said":
        tell(sys.argv[2], sys.stdin.buffer.read().decode("utf-8", "replace"))
    else:
        sys.exit(run(sys.argv[1:]))
