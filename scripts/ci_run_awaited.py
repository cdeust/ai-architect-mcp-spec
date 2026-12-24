"""Whether somebody waits for a run that failed, so that scripts/ci_job_retry.py may start it again.

Decision: docs/design/work-follows-its-input.md, "Machines". A run of a pull request is waited for while one is open on
its head, a fork's too. A review runs on main and names the head that it reads: it is waited for while that head is the
one of an open pull request. A request to Claude names its issue, or its pull request, and is waited for while that one
is open: started again after it, it would call a model for an answer that nothing takes. Any other run is waited for
when it is of this repository's own commits, main or a release tag.

No program starts this file: ci_job_retry.py loads it by its path, for it runs isolated (python3 -I).

Sources: https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit
https://docs.github.com/en/rest/issues/issues#get-an-issue
"""

from __future__ import annotations

import re
import runpy
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

# The one reader of the title of a review, which names the head that it reads.
REVIEWS = runpy.run_path(str(Path(__file__).resolve().with_name("ci_review_runs.py")))
RunsError, Record, Gh = REVIEWS["RunsError"], REVIEWS["Record"], REVIEWS["Gh"]
rows, MAIN, PER_PAGE = REVIEWS["rows"], REVIEWS["MAIN"], REVIEWS["PER_PAGE"]

PULL_REQUEST = "pull_request"
# The workflow of the requests to Claude, and the title that it gives to a run: the number is that of an issue or of a
# pull request, which GitHub counts together.
REQUESTS = "claude.yml"
ASKED = re.compile(r"Claude Code for #([0-9]+)")
# How `gh` says that an issue is no longer there: deleted, or moved to a repository that the token of the job does not
# read. Of one moved to another, GitHub gives the issue that it has become.
# source: https://docs.github.com/en/rest/issues/issues#get-an-issue, the note on 301, 404 and 410
GONE = re.compile(r"\(HTTP (?:404|410)\)")


def of_this(repo: str, run: Record) -> bool:
    """True for a run of files that someone who may write in this repository wrote, and not of a fork's."""
    return run.get("head_repository") == repo


def of_main(repo: str, run: Record) -> bool:
    """True for a run of the files of the default branch. The branch of a run is a name: a pull request from the `main`
    of a fork has it too, and runs the files of its author."""
    return of_this(repo, run) and run.get("head_branch") == MAIN and run.get("event") != PULL_REQUEST


def on_open_pull(gh: Gh, repo: str, head: Any) -> bool:
    """True when a pull request is open on this head: no one waits for another one."""
    if not isinstance(head, str) or not REVIEWS["SHA"].fullmatch(head):
        raise RunsError("a run without its commit")
    jq = ".[] | {state, head: .head.sha}"
    pulls = rows(gh([f"repos/{repo}/commits/{head}/pulls?per_page={PER_PAGE}", "--paginate", "--jq", jq]))
    return {"state": "open", "head": head} in pulls


def open_issue(gh: Gh, repo: str, title: str) -> bool:
    """True when the issue, or the pull request, that the title of a request names is open."""
    asked = ASKED.fullmatch(title)
    if asked is None:
        return False
    path = f"repos/{repo}/issues/{asked[1]}"
    try:
        [found] = rows(gh([path, "--jq", "{state, url}"]))
    except subprocess.CalledProcessError as refused:
        if GONE.search(refused.stderr or ""):
            return False
        raise
    return found["state"] == "open" and found["url"].endswith(f"/{path}")


def subject_of(gh: Gh, repo: str, run: Record) -> Callable[[], bool] | None:
    """How to ask whether the pull request or the issue that the run is for is open. None for a run that is for none."""
    file, title = str(run.get("path")).rpartition("/")[2], str(run.get("display_title"))
    if run.get("event") == PULL_REQUEST:
        return lambda: on_open_pull(gh, repo, run.get("head_sha"))
    if file == REQUESTS:
        return lambda: open_issue(gh, repo, title)
    bound = REVIEWS["bound_to"](file, title) if file in REVIEWS["REVIEWS"] else None
    return (lambda: on_open_pull(gh, repo, bound[1])) if bound else None


def awaited(proved: Any, gh: Gh, repo: str, run: Record) -> bool:
    """True when somebody waits for this run, which the proved table says of these facts."""
    is_open = subject_of(gh, repo, run)
    # In the order of the columns: has_subject, subject_open, of_this_repository.
    return proved.answer("run", is_open is not None, is_open or False, of_this(repo, run)) == "awaited"
