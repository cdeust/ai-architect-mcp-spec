#!/usr/bin/env python3
"""Start again the jobs that GitHub gave no machine.

Runs from the checkout of the default branch's commit, in job-retry.yml. GitHub looks for a
machine for a quarter of an hour or more, finds none, and cancels the job. Nothing is wrong
with the commit, and nothing else starts the job again: from 16 to 23 December 2026, 27 jobs
of the red runs of this repository were such jobs, ten of them after a merge, before the job
that tags the release.

Such a job is one no machine ran, which GitHub says in an annotation (NO_MACHINE). A job that
ran has a machine and steps, so it cannot pass for one. It is started again at once, with the
jobs that depend on it and no other: it waited already, and a place in the queue costs
nothing. This holds for the runs of the default branch and for those of a pull request that
is open on that head, a fork's too: nothing its author wrote is read or run here. It holds for the
last run of a pull request alone where the workflow lets a newer one cancel the older: started
again, the older would be the last, and cancel the one that stands for both. A pull request that
is opened again has such a newer run at the same head.

A job that failed on its machine is not started again, unless it depends on one that is:
GitHub starts those with it. It takes one request for a run that has ended, for one job or for
every failed one. So when each bad job of the run is one no machine ran, or one of the jobs that
wait for the others and refuse to go on without them (AGGREGATES), they start together; beside
any other, they start one at a time, the one that has waited longest first, and the end of each
attempt wakes this program for the next.

This program sets no end to it: GitHub does, after 30 days (REOPENED) or 50 attempts
(RERUNS). Then it says that a person starts a new run.

Who starts it: the completion of a run it may start again, and an hourly schedule for a
completion that was lost. The schedule alone is not enough: asked for every two hours in
architect-os, GitHub gave 51 sweeps from 2 to 23 December 2026, 7.7 hours apart in the
median. The completion of a run started again here wakes the workflows that listen to it, as
any other does (measured there on 23 December 2026, run 51251761392).

What it reads stays small whatever the history: a run is looked into when it ended between
the last sweep that succeeded and this one, so once for each attempt.

What a job is, whether somebody waits for a run and what is asked for it are read from a table
that a proved program prints (rattle/job_retry, docs/design/proved-ci-decisions.md): over any
number of jobs, one request at most, never for a job that failed by itself, for a run that somebody
cancelled or that GitHub runs no more, or for a pull request that is closed. This program reads the
facts.

A run whose job had no machine ends `failure`, even when that job is its only bad one (run
51193174365 of this repository). An attempt after the first ends `cancelled` when it only copied
such a job, whose turn is next, whatever failed beside it (attempt 2 of the run 51537229102 of
ai-architect-mcp-codebase). GitHub says `cancelled` too of a run that a person or a newer commit
cancelled. That one is left as it is: a job of it was cancelled, and GitHub does not say that it
found no machine for that job.

Same program as the machine part of architect-os's scripts/ci_job_retry.py.
Sources: https://docs.github.com/en/rest/actions/workflow-runs#re-run-a-job-from-a-workflow-run
https://docs.github.com/en/rest/actions/workflow-runs#re-run-failed-jobs-from-a-workflow-run
https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository
https://docs.github.com/en/rest/checks/runs#list-check-run-annotations
"""

from __future__ import annotations

import json
import os
import re
import runpy
import subprocess
import sys
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

Record = dict[str, Any]
Gh = Callable[[list[str]], str]

HERE = Path(__file__).resolve().parent
WORKFLOWS = HERE.parent / ".github/workflows"
# Read by path: job-retry.yml runs this file isolated (-I), without its directory to import from.
PROVED = runpy.run_path(str(HERE / "lib/proved_table.py"))["ProvedTable"](
    HERE / "ci_job_retry.table.tsv"
)
ran_on = runpy.run_path(str(HERE / "ci_review_runs.py"))["ran_on"]

SELF = "job-retry.yml"
MAIN = "main"
# How the annotation of a job that GitHub gave no machine begins: read on the job gate-macos of
# the run 51082036587 of this repository, 22 December 2026.
NO_MACHINE = "The job was not acquired by Runner"
# The jobs that wait for others, whatever became of them, by the file of their workflow (`file_of`)
# and by name, and the step with which each refuses to go on without one. Failed there, it failed for
# the others and not for the commit. test_ci_job_retry_workflow.py holds this table to the workflows.
AGGREGATES = {
    ("gate.yml", "gate-linux"): "Require all producers",
    ("pipeline.yml", "merge"): "Require the test jobs of this run",
    ("pipeline.yml", "proof of the tested commit"): "Require the jobs that say what was tested and proved",
    ("pipeline-after-merge.yml", "pipeline / proof of the tested commit"): (
        "Require the jobs that say what was tested and proved"
    ),
}
# How a job ends that is not to be done again.
# source: https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run, `conclusion`
PASSED = ("success", "neutral", "skipped")
# Which runs a sweep reads: those of the default branch, and those of the pull requests.
MAIN_RUNS = {"branch": MAIN}
PULL_RUNS = {"event": "pull_request"}
# How a workflow says that the newer run of a pull request cancels the older one. No other run is
# cancelled so: test_ci_job_retry.py holds the workflows to the forms that are read here.
# source: https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency
CANCELS = re.compile(r"^  cancel-in-progress: (?!false$)", re.MULTILINE)
# "You can re-run a workflow run [...] up to 30 days after its initial run."
# source: https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs
REOPENED = timedelta(days=30)
# "A workflow run can be re-run a maximum of 50 times. This limit includes both full re-runs and
# re-runs of a subset of jobs." source: the same page.
RERUNS = 50
# "This endpoint will return up to 1,000 results for each search": a longer period is read in halves.
# source: https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository
SEARCH = 1000
# source: GitHub REST per_page maximum.
PER_PAGE = 100
SHA = re.compile(r"[0-9a-f]{40}")
# source: operational bound on one `gh api` call, the one of ci_review_budget.py.
GH_TIMEOUT_SECONDS = 60


class RetryError(ValueError):
    """The run metadata does not have the documented shape."""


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
    # A text of GitHub can hold U+2028 or U+0085. jq writes them as they are, and splitlines() would end a line there.
    found = [json.loads(line) for line in text.split("\n") if line.strip()]
    if any(not isinstance(row, dict) for row in found):
        raise RetryError("protocol")
    return found


def moment(text: Any) -> datetime:
    if not isinstance(text, str):
        raise RetryError("protocol")
    return datetime.fromisoformat(text)


def written(time: datetime) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ")


def file_of(run: Record) -> str:
    """The file of its workflow. What GitHub gives as the name of a workflow is the title of the run
    when the file has a `run-name`, and the file of a pull request is the one that it has."""
    return str(run.get("path")).rpartition("/")[2]


def runs_of(gh: Gh, asked: str, since: datetime, until: datetime) -> list[Record]:
    """Every run created in the period that GitHub gives for this question. One may be there twice."""
    where = f"{asked}&created={written(since)}..{written(until)}"
    count = int(gh([f"{where}&per_page=1", "--jq", ".total_count"]))
    if count > SEARCH and until - since > timedelta(seconds=1):
        middle = since + (until - since) // 2
        # The two halves share a second.
        return [*runs_of(gh, asked, since, middle), *runs_of(gh, asked, middle, until)]
    fields = "id, event, head_branch, conclusion, run_attempt, created_at, updated_at"
    fields += ", head_sha, head_repository: .head_repository.full_name, path, referenced_workflows"
    jq = f".workflow_runs[] | {{{fields}}}"
    found = rows(gh([f"{where}&per_page={PER_PAGE}", "--paginate", "--jq", jq]))
    if any(type(run.get("id")) is not int or type(run.get("run_attempt")) is not int for run in found):
        raise RetryError("protocol")
    return found


def ended_badly(run: Record) -> bool:
    """True for a run that failed, and for one that ended cancelled when it was started again. A first
    attempt copies no job: it ends so because one of its own was cancelled, and starts nothing."""
    end = run.get("conclusion")
    return end == "failure" or (end == "cancelled" and run["run_attempt"] > 1)


def ended_runs(gh: Gh, repo: str, of: dict[str, str], since: datetime, until: datetime) -> list[Record]:
    """Every run of that kind that ended badly, created in the period."""
    query = "&".join(f"{name}={value}" for name, value in of.items())
    asked = [f"repos/{repo}/actions/runs?{query}&status={end}" for end in ("failure", "cancelled")]
    found = {run["id"]: run for one in asked for run in runs_of(gh, one, since, until)}
    # The branch asked for is a name: a pull request from the `main` of a fork has it too. Its
    # repository tells it apart. The others are read again: a filter the API dropped would let a
    # run in.
    kept = {"head_repository": repo, "head_branch": MAIN} if of is MAIN_RUNS else dict(PULL_RUNS)
    return [run for run in found.values() if kept.items() <= run.items() and ended_badly(run)]


def last_sweep(gh: Gh, repo: str) -> datetime | None:
    query = f"branch={MAIN}&status=success&per_page=1"
    jq = ".workflow_runs[] | {created_at}"
    found = rows(gh([f"repos/{repo}/actions/workflows/{SELF}/runs?{query}", "--jq", jq]))
    return moment(found[0].get("created_at")) if found else None


def jobs_of(gh: Gh, repo: str, run: Record, attempts: str) -> list[Record]:
    """The jobs of the run: of its last attempt ("latest"), or of every one ("all"). Each has the file of
    its workflow, which GitHub says of the run alone."""
    fields = "id, name, conclusion, runner_id, completed_at, steps: (.steps | length)"
    fields += ', failed: [.steps[]? | select(.conclusion == "failure") | .name]'
    jq = f".jobs[] | {{{fields}}}"
    endpoint = f"repos/{repo}/actions/runs/{run['id']}/jobs?filter={attempts}&per_page={PER_PAGE}"
    found = rows(gh([endpoint, "--paginate", "--jq", jq]))
    if any(type(job.get("id")) is not int for job in found):
        raise RetryError("protocol")
    # A job that no machine ran has the number 0, and its copy none: 159279558257 and 159296886824 of
    # ai-architect-mcp-codebase.
    return [{**job, "file": file_of(run), "runner_id": job["runner_id"] or 0} for job in found]


def found_none(gh: Gh, repo: str, job: Record) -> bool:
    """True when GitHub says of this job that it found no machine for it."""
    annotations = f"repos/{repo}/check-runs/{job['id']}/annotations"
    notes = rows(gh([annotations, "--jq", ".[] | {message}"]))
    return any(str(note.get("message")).startswith(NO_MACHINE) for note in notes)


def kind(job: Record, no_machine: bool | Callable[[], bool]) -> str:
    """What the job is to the run: "done", "waited" for one that did not succeed and failed for nothing
    else, "stopped" when no machine ran it, "halted" when somebody cancelled it, "broken". `no_machine`
    is asked only of a job whose kind depends on it."""
    conclusion = job.get("conclusion")
    refusal = AGGREGATES.get((job["file"], job["name"]))
    return PROVED.answer(
        "job",
        conclusion in PASSED,
        conclusion == "failure",
        job["failed"] == [refusal],
        # A job a person or a newer commit cancelled in the queue ran on no machine either: what
        # GitHub says of it tells them apart.
        conclusion == "cancelled",
        job["runner_id"] == 0,
        job["steps"] == 0,
        no_machine,
    )


def kinds(gh: Gh, repo: str, run: Record) -> list[tuple[Record, str]]:
    """The jobs of the last attempt, each with what it is."""
    said: list[Record] = []

    def no_machine(job: Record) -> bool:
        if found_none(gh, repo, job):
            return True
        if run["run_attempt"] == 1:
            return False
        # An attempt lists the jobs it did not run too, each a copy with another id, the end of the
        # original and none of its annotations (run 51194495549 of architect-os, attempts 1
        # and 2, read on 23 December 2026). The original has them.
        said[:] = said or jobs_of(gh, repo, run, "all")
        same = [one for one in said if all(one[k] == job[k] for k in ("name", "completed_at"))]
        others = [one for one in same if one["id"] != job["id"]]
        return any(kind(one, lambda one=one: found_none(gh, repo, one)) == "stopped" for one in others)

    ended = jobs_of(gh, repo, run, "latest")
    return [(job, kind(job, lambda job=job: no_machine(job))) for job in ended]


def queue_again(gh: Gh, repo: str, run: Record, now: datetime) -> str | None:
    """Ask for a machine again, for a job with those that depend on it, or for each at once when
    nothing else is wrong with the run: that request starts every failed job. None when every job
    had its machine, or when somebody cancelled the run."""
    jobs = kinds(gh, repo, run)
    # The one that has waited longest first.
    stopped = sorted(
        (job for job, what in jobs if what == "stopped"), key=lambda job: moment(job["completed_at"])
    )
    request = PROVED.answer(
        "again",
        len(stopped) > 0,
        len(stopped) > 1,
        PROVED.some(jobs, lambda one: one[1] in ("broken", "halted")),
        run["conclusion"] == "cancelled",
        PROVED.some(jobs, lambda one: one[1] == "halted"),
        now >= moment(run.get("created_at")) + REOPENED,
        run["run_attempt"] > RERUNS,
    )
    if request == "nothing":
        return None
    if request == "person":
        return f"run {run['id']}: no machine, GitHub runs it again no more, a person starts a new run"
    asked = {
        "all_failed": (f"runs/{run['id']}/rerun-failed-jobs", 0),
        "one_job": (f"jobs/{stopped[0]['id']}/rerun", len(stopped) - 1),
    }
    again, left = asked[request]
    gh([f"repos/{repo}/actions/{again}", "--method", "POST"])
    after = f", {left} more after it" if left else ""
    return f"run {run['id']}: attempt {run['run_attempt'] + 1} started, GitHub gave a job no machine{after}"


def on_open_pull(gh: Gh, repo: str, run: Record) -> bool:
    """True when a pull request is open on the head of this run: no one waits for another one."""
    head = run.get("head_sha")
    if not isinstance(head, str) or not SHA.fullmatch(head):
        raise RetryError("protocol")
    jq = ".[] | {state, head: .head.sha}"
    endpoint = f"repos/{repo}/commits/{head}/pulls?per_page={PER_PAGE}"
    pulls = rows(gh([endpoint, "--paginate", "--jq", jq]))
    return any({"state": "open", "head": head}.items() <= pull.items() for pull in pulls)


def replaced(gh: Gh, repo: str, run: Record) -> bool:
    """True when a newer run of the pull request stands for this one: the workflow lets it cancel
    this one. A branch can have a pull request into each base, and the runs of one cancel none of
    another. One of which GitHub does not give the number is taken for the same: started again, it
    could cancel the newer one."""
    workflow = WORKFLOWS / file_of(run)
    if run.get("event") != PULL_RUNS["event"] or not workflow.is_file():
        return False
    if not CANCELS.search(workflow.read_text(encoding="utf-8")):
        return False
    since = f"branch={quote(str(run.get('head_branch')), safe='')}&created=%3E%3D{run.get('created_at')}"
    where = f"repos/{repo}/actions/workflows/{workflow.name}/runs?event={PULL_RUNS['event']}&{since}"
    fields = "id, event, head_repository: .head_repository.full_name, referenced_workflows"
    jq = f".workflow_runs[] | {{{fields}}}"
    ours = ran_on(run, repo)

    def stands_for_it(other: Record) -> bool:
        theirs = ran_on(other, repo)
        return PROVED.holds(
            "newer",
            other["id"] > run["id"],
            other.get("event") == PULL_RUNS["event"],
            other.get("head_repository") == run.get("head_repository"),
            None not in (ours, theirs) and ours[0] != theirs[0],
        )

    others = rows(gh([f"{where}&per_page={PER_PAGE}", "--paginate", "--jq", jq]))
    return PROVED.some(others, stands_for_it)


def requeued(gh: Gh, repo: str, run: Record, last: datetime, now: datetime) -> str | None:
    """Start the jobs of one run that GitHub gave no machine again, when somebody waits for them."""
    # GitHub gives its times to the second: a run that ended in the second the last sweep began
    # may have been too late for it. One it started again has no conclusion now, so nothing is
    # started twice.
    waits = PROVED.holds(
        "run",
        moment(run.get("updated_at")) < last,
        run.get("event") == PULL_RUNS["event"],
        lambda: on_open_pull(gh, repo, run),
        lambda: replaced(gh, repo, run),
    )
    return queue_again(gh, repo, run, now) if waits else None


def sweep(gh: Gh, repo: str, now: datetime) -> Iterator[tuple[bool, str]]:
    """What was done for each run, and whether it could be: a run GitHub refuses stops no other."""
    since = now - REOPENED
    last = last_sweep(gh, repo) or since
    for of in (MAIN_RUNS, PULL_RUNS):
        for run in ended_runs(gh, repo, of, since, now):
            try:
                done = requeued(gh, repo, run, last, now)
            except (RetryError, subprocess.SubprocessError) as error:
                yield False, f"::error title=Job retry::run {run['id']}: {type(error).__name__}"
            else:
                if done:
                    yield True, done


def main() -> int:
    """0 when every run was dealt with. After a 1, the next sweep looks again at all since the last 0."""
    dealt = True
    for done, line in sweep(gh_api, os.environ["GH_REPO"], datetime.now(timezone.utc)):
        print(line, flush=True)
        dealt = dealt and done
    return 0 if dealt else 1


if __name__ == "__main__":
    sys.exit(main())
