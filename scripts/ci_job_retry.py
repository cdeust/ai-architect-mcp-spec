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
is open on that head, a fork's too: nothing its author wrote is read or run here.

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

A run whose job had no machine ends `failure`, even when that job is its only bad one (run
51193174365 of this repository). One that ends `cancelled` was cancelled whole, by a person
or for a newer commit, and is left as it is.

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
import subprocess
import sys
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta, timezone
from typing import Any

Record = dict[str, Any]
Gh = Callable[[list[str]], str]

SELF = "job-retry.yml"
MAIN = "main"
# How the annotation of a job that GitHub gave no machine begins: read on the job gate-macos of
# the run 51082036587 of this repository, 22 December 2026.
NO_MACHINE = "The job was not acquired by Runner"
# The jobs that wait for others, whatever became of them, by workflow and by name, and the step
# with which each refuses to go on without one. Failed there, it failed for the others and not
# for the commit. test_ci_job_retry.py holds this table to the workflows.
AGGREGATES = {
    ("gate", "gate-linux"): "Require all producers",
    ("Pipeline", "merge"): "Require the test jobs of this run",
}
# How a job ends that is not to be done again.
# source: https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run, `conclusion`
PASSED = ("success", "neutral", "skipped")
# Which runs a sweep reads: those of the default branch, and those of the pull requests.
MAIN_RUNS = {"branch": MAIN}
PULL_RUNS = {"event": "pull_request"}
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
    found = [json.loads(line) for line in text.splitlines() if line.strip()]
    if any(not isinstance(row, dict) for row in found):
        raise RetryError("protocol")
    return found


def moment(text: Any) -> datetime:
    if not isinstance(text, str):
        raise RetryError("protocol")
    return datetime.fromisoformat(text)


def written(time: datetime) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ")


def ended_runs(
    gh: Gh, repo: str, of: dict[str, str], since: datetime, until: datetime
) -> list[Record]:
    """Every run of that kind that failed, created in the period."""
    period = f"{written(since)}..{written(until)}"
    query = "&".join(f"{name}={value}" for name, value in of.items())
    where = f"repos/{repo}/actions/runs?{query}&status=failure&created={period}"
    count = int(gh([f"{where}&per_page=1", "--jq", ".total_count"]))
    if count > SEARCH and until - since > timedelta(seconds=1):
        middle = since + (until - since) // 2
        # The two halves share a second, so a run may be read twice: it is kept once.
        halves = [(since, middle), (middle, until)]
        found = [run for half in halves for run in ended_runs(gh, repo, of, *half)]
        return list({run["id"]: run for run in found}.values())
    fields = "id, event, head_branch, conclusion, run_attempt, created_at, updated_at"
    fields += ", head_sha, head_repository: .head_repository.full_name"
    jq = f".workflow_runs[] | {{{fields}}}"
    found = rows(gh([f"{where}&per_page={PER_PAGE}", "--paginate", "--jq", jq]))
    if any(type(run.get("id")) is not int or type(run.get("run_attempt")) is not int for run in found):
        raise RetryError("protocol")
    # The branch asked for is a name: a pull request from the `main` of a fork has it too. Its
    # repository tells it apart. The others are read again: a filter the API dropped would let a
    # run in.
    kept = {"head_repository": repo, "head_branch": MAIN} if of is MAIN_RUNS else dict(PULL_RUNS)
    kept["conclusion"] = "failure"
    return [run for run in found if kept.items() <= run.items()]


def last_sweep(gh: Gh, repo: str) -> datetime | None:
    query = f"branch={MAIN}&status=success&per_page=1"
    jq = ".workflow_runs[] | {created_at}"
    found = rows(gh([f"repos/{repo}/actions/workflows/{SELF}/runs?{query}", "--jq", jq]))
    return moment(found[0].get("created_at")) if found else None


def jobs_of(gh: Gh, repo: str, run: Record, attempts: str) -> list[Record]:
    """The jobs of the run: of its last attempt ("latest"), or of every one ("all")."""
    fields = "id, workflow_name, name, conclusion, runner_id, completed_at, steps: (.steps | length)"
    fields += ', failed: [.steps[]? | select(.conclusion == "failure") | .name]'
    jq = f".jobs[] | {{{fields}}}"
    endpoint = f"repos/{repo}/actions/runs/{run['id']}/jobs?filter={attempts}&per_page={PER_PAGE}"
    found = rows(gh([endpoint, "--paginate", "--jq", jq]))
    if any(type(job.get("id")) is not int for job in found):
        raise RetryError("protocol")
    return found


def failed_for_others(job: Record) -> bool:
    """True when the job failed because one it waits for did not succeed, and for nothing else."""
    asks = AGGREGATES.get((job["workflow_name"], job["name"]))
    return job["conclusion"] == "failure" and job["failed"] == [asks]


def found_none(gh: Gh, repo: str, job: Record) -> bool:
    """True when GitHub says of this job that it found no machine for it."""
    annotations = f"repos/{repo}/check-runs/{job['id']}/annotations"
    notes = rows(gh([annotations, "--jq", ".[] | {message}"]))
    return any(str(note.get("message")).startswith(NO_MACHINE) for note in notes)


def stopped(gh: Gh, repo: str, run: Record) -> tuple[list[Record], bool]:
    """The jobs of the last attempt that no machine ran, because GitHub found none, the one that
    has waited longest first; and whether they are all that is wrong with the run."""
    ended = jobs_of(gh, repo, run, "latest")
    bad = [job for job in ended if job.get("conclusion") not in PASSED and not failed_for_others(job)]
    # A job a person or a newer commit cancelled in the queue ran on no machine either: the
    # annotation tells them apart.
    queued = {"conclusion": "cancelled", "runner_id": 0, "steps": 0}
    idle = [job for job in bad if queued.items() <= job.items()]
    without = [job for job in idle if found_none(gh, repo, job)]
    if run["run_attempt"] > 1 and len(without) < len(idle):
        # An attempt lists the jobs it did not run too, each a copy with another id, the times of
        # the original and none of its annotations (run 51194495549 of architect-os, attempts 1
        # and 2, read on 23 December 2026). The original has them.
        said = [job for job in jobs_of(gh, repo, run, "all") if queued.items() <= job.items()]
        for job in [job for job in idle if job not in without]:
            same = [one for one in said if all(one[k] == job[k] for k in ("name", "completed_at"))]
            if any(found_none(gh, repo, one) for one in same if one["id"] != job["id"]):
                without.append(job)
    without.sort(key=lambda job: moment(job["completed_at"]))
    return without, len(without) == len(bad)


def closed(run: Record, now: datetime) -> bool:
    """True when GitHub will not run this run again."""
    return now >= moment(run.get("created_at")) + REOPENED or run["run_attempt"] > RERUNS


def queue_again(gh: Gh, repo: str, run: Record, now: datetime) -> str | None:
    """Ask for a machine again, for a job with those that depend on it, or for each at once when
    nothing else is wrong with the run: that request starts every failed job. None when every job
    had its machine."""
    without, alone = stopped(gh, repo, run)
    if not without:
        return None
    if closed(run, now):
        return f"run {run['id']}: no machine, GitHub runs it again no more, a person starts a new run"
    together = alone and len(without) > 1
    again = f"runs/{run['id']}/rerun-failed-jobs" if together else f"jobs/{without[0]['id']}/rerun"
    gh([f"repos/{repo}/actions/{again}", "--method", "POST"])
    left = 0 if together else len(without) - 1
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


def requeued(gh: Gh, repo: str, run: Record, last: datetime, now: datetime) -> str | None:
    """Start the jobs of one run that GitHub gave no machine again, when somebody waits for them."""
    # GitHub gives its times to the second: a run that ended in the second the last sweep began
    # may have been too late for it. One it started again has no conclusion now, so nothing is
    # started twice.
    if moment(run.get("updated_at")) < last:
        return None
    if run.get("event") == PULL_RUNS["event"] and not on_open_pull(gh, repo, run):
        return None
    return queue_again(gh, repo, run, now)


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
