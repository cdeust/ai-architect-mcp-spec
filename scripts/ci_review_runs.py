#!/usr/bin/env python3
"""What a run of a Claude review is, and which pull request it reviewed: the one reader. And which pull request a run
of `pull_request` is of (`ran_on`), for the resolver and for the job that starts a run again (ci_job_retry.py).

Decision: docs/design/reviews-of-any-size.md.

The reviews run on `workflow_run`, from the files of the default branch. Such a run carries the default branch and its
commit as `head_branch` and `head_sha`, whatever pull request it reviews, so nothing GitHub files it under names the
pull request. What binds it is its title: the workflow file of the default branch writes it (`run-name`) from the head
branch and the head commit of the request that started it, two values GitHub gives in the event. A run counts as a
review only when GitHub says four things of it that no pull request writes: the path of its workflow file, the event
`workflow_run`, the branch `main`, and that title.

The budget (ci_review_budget.py) and the resolver (.github/claude-review/resolver.py) take this file from the default
branch and ask it, so a run is a review to both or to neither.

Taken from cdeust/architect-os scripts/ci_review_runs.py. What differs: the budget per pull request of ADR-1119, and no
delivery App.

Sources: https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run
https://docs.github.com/en/rest/actions/artifacts#list-artifacts-for-a-repository
https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from collections.abc import Callable
from typing import Any

Record = dict[str, Any]
Gh = Callable[[list[str]], str]

# The default branch, whose files a `workflow_run` run takes and to which a reviewed pull request goes.
MAIN = "main"
EVENT = "workflow_run"
# What each review writes, by the name of its workflow file: the first words of its title, the job that runs the model,
# how many reviews a pull request may have, and the label that allows one more. The tests pin the names against the
# workflows.
REVIEWS: dict[str, Record] = {
    "claude-review.yml": {
        "title": "PR Review",
        "job": "Claude review",
        # source: owner decision 2026-11-04 after Cortex PR 856: 20 automatic Claude reviews, 22 comments saying
        # "nothing blocks merge", Codex converged in 3 (ADR-1119).
        "cap": 3,
        "label": "claude-rereview",
    },
    "claude-security-review.yml": {
        "title": "Claude security review",
        "job": "Claude security review",
        # source: one review per pull request, as the upstream action does (anthropics/claude-code-security-review).
        "cap": 1,
        "label": None,
    },
}
# The step of that job by which the answer reaches the others. A session that ended before it has told nobody anything,
# whatever its model had found.
HANDS_OVER = "Hand the answer over"
SHA = re.compile(r"[0-9a-f]{40}")
# A branch name holds no space and no control character of ASCII, and any other one of Unicode it can hold
# (git check-ref-format), so the two values of a title are read back without doubt.
BOUND = re.compile(r"(?P<branch>[^\x00-\x20\x7f]+) (?P<head>[0-9a-f]{40})")
# source: GitHub REST per_page maximum.
PER_PAGE = 100
# source: operational bound on one `gh api` call, far above its usual second.
GH_TIMEOUT_SECONDS = 60


class RunsError(ValueError):
    """An answer of GitHub does not have the documented shape."""


def gh_api(args: list[str]) -> str:
    done = subprocess.run(
        ["gh", "api", *args],
        capture_output=True,
        text=True,
        check=True,
        timeout=GH_TIMEOUT_SECONDS,
    )
    return done.stdout


def rows(text: str) -> list[Record]:
    # A title can hold U+2028 or U+0085. jq writes them as they are, and splitlines() would end a line there.
    found = [json.loads(line) for line in text.split("\n") if line.strip()]
    if any(not isinstance(row, dict) for row in found):
        raise RunsError("protocol")
    return found


def bound_to(file: str, title: Any) -> tuple[str, str] | None:
    """The head branch and the head commit a title of this review names, or None for any other title."""
    prefix = REVIEWS[file]["title"] + " "
    if not isinstance(title, str) or not title.startswith(prefix):
        return None
    match = BOUND.fullmatch(title[len(prefix) :])
    return (match["branch"], match["head"]) if match else None


def is_review(file: str, run: Record) -> bool:
    """The four facts that make a run a review of this file: its event, its branch, its path, its title."""
    return (
        run.get("event") == EVENT
        and run.get("head_branch") == MAIN
        and run.get("path") == f".github/workflows/{file}"
        and bound_to(file, run.get("display_title")) is not None
    )


def ran_on(run: Record, repository: str) -> tuple[int, str] | None:
    """What a run of a pull request ran on: the number of its pull request, and the merge that GitHub made of the head
    into the base of that moment. None when GitHub does not say it.

    GitHub keeps with a run each workflow that it called and the commit that it took it from. gate.yml calls with
    `./`, so from the commit of the run: GitHub then writes that commit in `path`, and in `ref` the merge of the pull
    request, which has its number. The gate.yml of another branch can give a job any name, and can call the proof of a
    commit that it chooses. A call of a digest has no `ref`, though, and one of a branch, or of the merge of another
    pull request, has its name in `path`. So one call that is not of the run's own commit, and nothing says what the
    run judged.
    source: GitHub's description of its API, `referenced_workflows` (npm @octokit/openapi 24.0.0, the example
    `workflow-run` and the schema `referenced-workflow`), and runs 51464334149 and 51479797363 of this repository."""
    ours = re.compile(re.escape(f"{repository}/.github/workflows/") + r"[^/@]+@([0-9a-f]{40})")
    said = set()
    for call in run.get("referenced_workflows") or []:
        commit = ours.fullmatch(call.get("path") or "")
        merge = re.fullmatch(r"refs/pull/([0-9]+)/merge", call.get("ref") or "")
        if commit is None or merge is None or commit[1] != call.get("sha"):
            return None
        said.add((int(merge[1]), commit[1]))
    return said.pop() if len(said) == 1 else None


def filed(file: str, number: int) -> str:
    """The name of the artifact a review leaves of the pull request it reviews, before it calls a model."""
    return f"{file.removesuffix('.yml')}-of-{number}"


def answers(file: str, request: int, attempt: int) -> str:
    """The name of the artifact a run leaves of the request that started it, whether it goes on to review or not. The
    resolver waits for the last request of a head until a run has left it (`Reviews`,
    .github/claude-review/claude_verdict.py)."""
    return f"{file.removesuffix('.yml')}-asked-by-{request}-{attempt}"


def left_by(gh: Gh, repo: str, name: str) -> set[int]:
    """The runs that left an artifact of this name. Any run can: what GitHub says of each one decides what it is."""
    where = f"repos/{repo}/actions/artifacts?name={name}&per_page={PER_PAGE}"
    ids = {row["run"] for row in rows(gh([where, "--paginate", "--jq", ".artifacts[] | {run: .workflow_run.id}"]))}
    if any(type(run_id) is not int for run_id in ids):
        raise RunsError("protocol")
    return ids


def review_runs(gh: Gh, repo: str, file: str, number: int) -> list[Record]:
    """The runs of this review that the default branch's file made of a pull request, each with what it reviewed.

    GitHub gives the runs of a workflow all together, those of every pull request, and the artifacts by their name: one
    answer, whatever the number of reviews of the repository. The name says where to look, and `is_review` decides.
    """
    shown = "{id, status, conclusion, run_attempt, event, path, head_branch, display_title}"
    found = []
    for run_id in sorted(left_by(gh, repo, filed(file, number))):
        for run in rows(gh([f"repos/{repo}/actions/runs/{run_id}", "--jq", shown])):
            if run.get("id") != run_id:
                raise RunsError("protocol")
            if is_review(file, run):
                branch, head = bound_to(file, run["display_title"])
                found.append({**run, "branch": branch, "head": head})
    return found


def of_job(file: str) -> str:
    """The condition, for jq, on a job that runs the model of this review: one for each part of the pull request, whose
    name says which part of how many ("Claude review (2 of 5)")."""
    return f'.name | startswith("{REVIEWS[file]["job"]} (")'


def handed(gh: Gh, repo: str, file: str, run_id: int) -> set[tuple[str, int]]:
    """The answers that this run left, each by the number of its part and by its attempt: the artifacts that the job
    which publishes takes, whatever became of the job that left them."""
    jq = '.artifacts[] | {name}'
    text = gh([f"repos/{repo}/actions/runs/{run_id}/artifacts?per_page={PER_PAGE}", "--paginate", "--jq", jq])
    answer = re.compile(re.escape(file.removesuffix(".yml")) + r"-answer-[0-9]+-([0-9]+)-([0-9]+)")
    names = [row.get("name") for row in rows(text)]
    if not all(isinstance(name, str) for name in names):
        raise RunsError("protocol")
    return {(one[1], int(one[2])) for one in map(answer.fullmatch, names) if one}


def sessions(gh: Gh, repo: str, file: str, run: Record) -> dict[int, list[Record]]:
    """The sessions that each attempt of this run lists, one for each part of the pull request: whether it handed its
    answer over and ended well (`answered`), whether its answer was heard (`heard`), and when it started. A job can be
    cut once its answer is there: the session failed, and what it found was published all the same.

    `filter=all` gives the jobs of every attempt: an answer given in a first attempt is given, whatever a later attempt
    of the same run did. An attempt lists the jobs it did not run again too, with the times of the attempt that did.
    source: https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run; run 51194495549 of
    cdeust/architect-os, whose three attempts list twenty jobs each.
    """
    success = f'(.conclusion == "success" and any(.steps[]?; .name == "{HANDS_OVER}" and .conclusion == "success"))'
    jq = f".jobs[] | select({of_job(file)}) | {{name, run_attempt, started_at, answered: {success}}}"
    text = gh([f"repos/{repo}/actions/runs/{run['id']}/jobs?filter=all&per_page={PER_PAGE}", "--paginate", "--jq", jq])
    listed: dict[int, list[Record]] = {}
    for job in rows(text):
        if type(job.get("run_attempt")) is not int or type(job.get("answered")) is not bool:
            raise RunsError("protocol")
        listed.setdefault(job["run_attempt"], []).append(job)
    jobs = [job for attempt in listed.values() for job in attempt]
    left = set() if all(job["answered"] for job in jobs) else handed(gh, repo, file, run["id"])
    for job in jobs:
        part = job["name"].partition("(")[2].partition(" ")[0]
        job["heard"] = job["answered"] or (part, job["run_attempt"]) in left
        if job["heard"] and not isinstance(job.get("started_at"), str):
            raise RunsError("protocol")
    return dict(sorted(listed.items()))


def output_file(env) -> str:
    """$GITHUB_OUTPUT, accepted only inside the runner's temporary directory.

    The runner creates the file under $RUNNER_TEMP/_runner_file_commands; a path
    anywhere else is not the runner's and is refused (CodeQL py/path-injection).
    source: https://docs.github.com/en/actions/reference/workflows-and-actions/variables
    """
    base = os.path.realpath(env["RUNNER_TEMP"])
    path = os.path.realpath(env["GITHUB_OUTPUT"])
    if not path.startswith(base + os.sep):
        raise SystemExit("GITHUB_OUTPUT is outside RUNNER_TEMP")
    return path
