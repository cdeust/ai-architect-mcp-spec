"""What a run that completed asks of the resolver, and the gate that a pull request is merged on.

Which gate that is, is in the proved table of rattle/gate_run: the last one that GitHub says ran for this pull request,
whatever else succeeded on its commit (docs/design/proved-ci-decisions.md).
"""

from collections.abc import Callable
from pathlib import Path
import re
import runpy
from typing import NamedTuple

from ci_review_runs import ran_on
from claude_verdict import head_now, reviewed
from github_rest import AfterItsEnd, Held, full_sha, require, runs_of
from merge_hold import check_outcome


HERE = Path(__file__).resolve().parent
PROVED = runpy.run_path(str(HERE.parents[1] / "scripts/lib/proved_table.py"))["ProvedTable"](
    HERE / "gate-run.table.tsv"
)

GATE = ".github/workflows/gate.yml"
# source: .github/workflows/pipeline.yml. Until the ruleset of
# docs/design/ruleset-main.json is applied, main's branch protection still
# requires the Pipeline's `merge` check: a merge PUT made before it completes is
# refused (HTTP 405) and held, and the Pipeline's completion wakes the resolver
# again. Once the ruleset is live this trigger only wakes it once more.
PIPELINE = ".github/workflows/pipeline.yml"
# The workflow whose runs give each check that main requires: `merge` by its protection, the others once its ruleset is
# applied (docs/design/ruleset-main.json). The end of each of these runs wakes the resolver.
CHECKS = {"merge": Path(PIPELINE).name, "gate-linux": Path(GATE).name, "gate-macos": Path(GATE).name}
# The workflow that proves the decision tables of the head (docs/design/proved-ci-decisions.md).
PROOF = "gate-proof.yml"
# What ends the refusal of a run whose gate.yml is not that of main: GitHub runs the next one on a new merge with main.
NEW_GATE = "Merge main into the branch, or push to it: a new gate then judges it"
# What is said when the merge waits for a gate, by the answer of the table.
GATE_WAITS = {
    "none": "no gate of this pull request ran on this head",
    "unnamed": "no gate on this head says that it is of this pull request, and one does not say of which it is: it did "
    "not start, it called no workflow, or it called one that is not of the commit that it ran on. " + NEW_GATE,
    "running": "the last gate of this pull request has not ended on this head",
    "failed": "the last gate of this pull request did not succeed on this head. An older one that did is no longer "
    "asked: run the last one again, or push to the branch",
}


class Woken(NamedTuple):
    """What the run that completed says: the heads whose pull requests it asks for, which one of these is its own, and
    whether it is a gate, or a review. A review has two heads once its branch moved on: the one of now, and the one that
    it read."""

    heads: tuple[str, ...]
    is_own: Callable[[dict], bool]
    by_gate: bool
    by_review: bool
    # GitHub, asked from then on: it can still give that run as it was before its end.
    api: AfterItsEnd


def woken_by(event, repository, api):
    """What the run that woke the resolver asks for. It judges nothing: every pull request is judged by its own gate and
    its own reviews.

    A run of the review has its title as its name, so it is not known by the name of its workflow."""
    require(re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository), "invalid repository")
    require(event.get("repository", {}).get("full_name") == repository, "event repository differs")
    source = event.get("workflow_run")
    require(isinstance(source, dict), "missing workflow_run")
    require(
        source.get("status") == "completed" and source.get("conclusion") == "success",
        "source run did not complete successfully",
    )
    run, attempt = source.get("id"), source.get("run_attempt")
    require(type(run) is int and run > 0, "invalid source run ID")
    require(type(attempt) is int and attempt > 0, "invalid source run attempt")
    path = f"/repos/{repository}/actions/runs/{run}"
    bound = reviewed(source)
    if bound is not None:
        api = AfterItsEnd(api, path, attempt)
        heads = tuple(dict.fromkeys(map(full_sha, (head_now(bound, repository, api), bound[1]))))
        return Woken(heads, lambda pr: pr["head"]["ref"] == bound[0], by_gate=False, by_review=True, api=api)
    require(
        source.get("event") == "pull_request" and source.get("path") in (GATE, PIPELINE),
        "source is no gate, no Pipeline and no review of a pull request",
    )
    head = full_sha(source.get("head_sha"))
    # Nothing says that an event holds the workflows that its run called. That run named them as it started, so any
    # answer does here. What a merge rests on is asked later: the gate, whichever run woke the resolver.
    told = ran_on(api.request("GET", path), repository)
    by_gate = source["path"] == GATE
    api = AfterItsEnd(api, path, attempt, runs_of(repository, Path(source["path"]).name, head))
    return Woken((head,), lambda pr: told is not None and pr["number"] == told[0], by_gate, by_review=False, api=api)


def _whose(run, pr, repository):
    """Whose gate this run is, by the table: "this" pull request's, "another"'s, or "unnamed" when GitHub does not say.

    What GitHub was asked for is read again: a filter that it dropped would let the run of another head in."""
    told = ran_on(run, repository)
    return PROVED.answer(
        "whose",
        run.get("path") == GATE and run.get("event") == "pull_request",
        (run.get("head_repository") or {}).get("full_name") == repository,
        run.get("head_branch") == pr["head"]["ref"],
        run.get("head_sha") == pr["head"]["sha"],
        told is not None,
        told is not None and told[0] == pr["number"],
    )


def _as_it_ended(path, api):
    """A run as GitHub has it now, and its jobs once it has ended.

    The jobs of a run that still goes on change while they are read, so they are read after its end. It is read again
    after them, and they too if it was started again meanwhile: GitHub can still give the jobs of the attempt before.
    Each turn reads the jobs of a later attempt than the last, so the turns end."""
    run, attempt, jobs = api.request("GET", path), None, []
    while run.get("status") == "completed" and run.get("run_attempt") != attempt:
        attempt = run.get("run_attempt")
        jobs = list(api.records(f"{path}/jobs?filter=all", "jobs"))
        run = api.request("GET", path)
    return run, jobs


def gate_of(pr, repository, api):
    """The merge that the last gate of this pull request judged, which succeeded.

    The gate, the review and the Pipeline finish in any order (ADR-1127). Without a gate the merge is held, and the
    gate's own completion will wake the resolver. A pull request that is opened again has a new gate, on a merge with
    main as it is then, so an older one that succeeded stands in for none that failed or still runs. Another pull
    request can have the same commit: that of another branch, of a stranger, or of this branch into another base. Its
    gate judged another merge, so it is passed over. So is one that names none, however new it is: it merges nothing,
    and it holds the merge only when no gate names this one."""
    asked = runs_of(repository, Path(GATE).name, pr["head"]["sha"])
    newest_first = sorted(api.records(asked, "workflow_runs"), key=lambda run: run["id"], reverse=True)
    whose = {run["id"]: _whose(run, pr, repository) for run in newest_first}
    last = next((number for number, name in whose.items() if name == "this"), None)
    run, jobs = {}, []
    if last is not None:
        run, jobs = _as_it_ended(f"/repos/{repository}/actions/runs/{last}", api)
        # The list is an answer of GitHub, and this is a later one.
        whose[last] = _whose(run, pr, repository)
    rests_on = PROVED.answer(
        "judged",
        whose.get(last) == "this",
        run.get("status") == "completed",
        run.get("conclusion") == "success",
        "unnamed" in whose.values(),
    )
    if rests_on in GATE_WAITS:
        raise Held(f"merge held: {GATE_WAITS[rests_on]}")
    require(run["id"] == last, "source run identity changed")
    commit = judged_commit(run, repository)
    validate_jobs(_effective_jobs(jobs, run), commit)
    return commit


def awaits_its_check(name, head, repository, api):
    """What is still to bring this commit a check that main requires of it, and to wake the resolver by its end: a run
    of the workflow that gives it goes on, the last one did not end well, or none is there yet. Nothing when none is.

    Without a name, for GitHub gives none when several are missing, the check is that of any of these workflows. No run
    that wakes the resolver gives one that has another name."""
    workflows = [CHECKS.get(name)] if name else dict.fromkeys(CHECKS.values())
    return next(filter(None, (_is_to_end_well(one, head, repository, api) for one in workflows if one)), "")


def _is_to_end_well(workflow, head, repository, api):
    """Which run of this workflow is still to succeed on this commit, and what a person has to do for it.

    Each is read by its number, for the one whose end woke the resolver can still be listed as it was before. One that
    GitHub did not start has no job, so it gave no check and took none away: those before it say what the commit has."""
    numbers = sorted(run["id"] for run in api.records(runs_of(repository, workflow, head), "workflow_runs"))
    runs = [api.request("GET", f"/repos/{repository}/actions/runs/{number}") for number in numbers]
    if not runs:
        return f"No run of {workflow} is there yet for this head"
    for run in runs:
        if run["status"] != "completed":
            return f"Run {run['id']} of {workflow} is to bring it by its end"
    last = ([run for run in runs if run["conclusion"] != "startup_failure"] or runs)[-1]
    if last["conclusion"] == "success":
        return ""
    remedy = "start it again once its cause is settled, or push to the branch"
    return f"Run {last['id']} of {workflow} did not bring it: {remedy}"


def judged_commit(run, repository):
    """The merge that a gate of this pull request judged, once GitHub says that it called the proof of it. That it names
    this pull request says that every workflow that it called is of that merge (`ran_on`)."""
    calls = run["referenced_workflows"]
    require(
        any(call["path"].startswith(f"{repository}/.github/workflows/{PROOF}@") for call in calls),
        f"source gate proved no decision, as one that started before main required it. {NEW_GATE}",
    )
    return ran_on(run, repository)[1]


def required_jobs(commit):
    """The jobs that a merge requires: the required checks of main (docs/design/ruleset-main.json), the two jobs of
    .github/workflows/gate.yml, as architect-os's resolver requires its own; and the job that proves the decision tables
    of the commit that the gate judged. gate-linux needs that one already: named here, a gate.yml without it merges
    nothing."""
    return ("gate-linux", "gate-macos", f"gate-linux-proofs of {commit} / proof")


def validate_jobs(jobs, commit):
    """Refuse a gate in which a job that a merge requires did not pass."""
    # Owner decision 2026-11-30: Spec's CI mirrors architect-os. The Claude verdict is read by claude_verdict.py.
    # Overall success alone accepts skipped jobs.
    for name in required_jobs(commit):
        outcome = check_outcome(re.compile(re.escape(name)), jobs)
        require(
            outcome != "missing",
            f"source merge gate requires exactly one job {name}, as the gate.yml of main has it. {NEW_GATE}",
        )
        require(outcome == "passed", f"source merge gate requires completed {name}")


def _effective_jobs(rows, run):
    # GitHub list-jobs filter=all includes jobs retained from earlier attempts.
    # source: https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run
    indexed, identities = {}, set()
    for job in rows:
        attempt, identity, name = job.get("run_attempt"), job.get("id"), job.get("name")
        require(type(attempt) is int and 0 < attempt <= run["run_attempt"], "invalid job attempt")
        require(
            type(identity) is int and identity > 0 and identity not in identities, "invalid or duplicate job identity"
        )
        require(
            job.get("run_id") == run["id"] and job.get("head_sha") == run["head_sha"], "job source identity differs"
        )
        require(isinstance(name, str), "invalid job name")
        identities.add(identity)
        previous = indexed.get(name)
        require(previous is None or previous["run_attempt"] != attempt, "duplicate job name in one attempt")
        if previous is None or attempt > previous["run_attempt"]:
            indexed[name] = job
    return list(indexed.values())
