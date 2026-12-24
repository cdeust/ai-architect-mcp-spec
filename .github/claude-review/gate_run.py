"""The run of the gate that a merge rests on: the one that woke the resolver, or that of the head that a review read."""

import re

from claude_verdict import head_now, reviewed
from github_rest import Held, full_sha, require
from merge_hold import check_outcome


# The workflow that proves the decision tables of the head (docs/design/proved-ci-decisions.md).
PROOF = "gate-proof.yml"
# source: .github/workflows/pipeline.yml. Until the ruleset of
# docs/design/ruleset-main.json is applied, main's branch protection still
# requires the Pipeline's `merge` check: a merge PUT made before it completes is
# refused (HTTP 405) and held, and the Pipeline's completion wakes the resolver
# again. Once the ruleset is live this trigger only wakes it once more.
PIPELINE = ".github/workflows/pipeline.yml"
# What ends the refusal of a run whose gate.yml is not that of main: GitHub runs the next one on a new merge with main.
NEW_GATE = "Merge main into the branch, or push to it: a new gate then judges it"


def _validate_run(run, repository):
    require(isinstance(run, dict), "missing workflow_run")
    require(run.get("event") == "pull_request", "source event is not pull_request")
    require(
        run.get("status") == "completed" and run.get("conclusion") == "success",
        "source gate did not complete successfully",
    )
    require(run.get("head_repository", {}).get("full_name") == repository, "source head repository differs")
    require(run.get("path") == ".github/workflows/gate.yml" and run.get("name") == "gate", "source workflow differs")
    require(run.get("head_branch") not in (None, "", "main"), "source must be a PR branch outside main")
    require(type(run.get("id")) is int and run["id"] > 0, "invalid source run ID")
    require(type(run.get("run_attempt")) is int and run["run_attempt"] > 0, "invalid source run attempt")
    full_sha(run.get("head_sha"))


def judged_commit(run, repository):
    """The commit that the gate judged: the merge that GitHub made of the head into the base of that moment.

    GitHub keeps with a run each workflow that it called and the commit that it took it from. gate.yml calls with
    `./`, so from the commit of the run: GitHub then writes that commit in `path`, and in `ref` the merge of the pull
    request. The gate.yml of another branch can give a job any name, and can call the proof of a commit that it
    chooses. A call of a digest has no `ref`, though, and one of a branch, or of the merge of another pull request,
    has its name in `path`. So one call that is not of the run's own commit, and nothing says what the run judged.
    source: GitHub's description of its API, `referenced_workflows` (npm @octokit/openapi 24.0.0, the example
    `workflow-run` and the schema `referenced-workflow`), and run 51464334149 of this repository."""
    calls = run.get("referenced_workflows") or []
    ours = f"{repository}/.github/workflows/"
    commits = {full_sha(call.get("sha")) for call in calls}
    require(
        len(commits) < 2
        and all(
            re.fullmatch(f"{re.escape(ours)}[^/@]+@{call['sha']}", call.get("path", ""))
            and re.fullmatch(r"refs/pull/[0-9]+/merge", call.get("ref", ""))
            for call in calls
        ),
        "source gate calls a workflow that is not of the commit that it ran on, so GitHub does not say what it judged. "
        + NEW_GATE,
    )
    proved = [commit for commit in commits if f"{ours}{PROOF}@{commit}" in {call["path"] for call in calls}]
    require(proved, f"source gate proved no decision, as one that started before main required it. {NEW_GATE}")
    return proved[0]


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


def head_of_waker(source, repository, api):
    """The branch and the head to merge when a review or a Pipeline has completed; None for any other run, which has to
    be the gate's own. A run of the review has its title as its name, so it is not known by the name of its workflow."""
    bound = reviewed(source)
    if bound is not None:
        return bound[0], head_now(bound, repository, api)
    if source.get("path") != PIPELINE or source.get("event") != "pull_request":
        return None
    require(source.get("head_repository", {}).get("full_name") == repository, "source head repository differs")
    return source.get("head_branch"), source.get("head_sha")


def gate_of(source, waited, repository, api):
    """The successful gate run of the branch and the head that a completed review (or Pipeline) speaks of.

    The review and the gate finish in either order (ADR-1127). When the
    review ends last, its completion wakes the resolver, which then needs the
    gate run of the same head: the newest one that succeeded. Without one
    the merge is held, and the gate's own completion will wake the resolver.
    Another branch on the same commit, and one of a fork, has gate runs of its own.
    """
    branch, head = waited
    ours = {"head_branch": branch, "head_sha": head}
    require(
        source.get("status") == "completed" and source.get("conclusion") == "success",
        "source review did not complete successfully",
    )
    full_sha(head)
    path = f"/repos/{repository}/actions/workflows/gate.yml/runs"
    runs = [
        run
        for run in api.records(f"{path}?head_sha={head}&event=pull_request&status=success", "workflow_runs")
        if ours.items() <= run.items()
        and (run.get("head_repository") or {}).get("full_name") == repository
        and type(run.get("id")) is int
    ]
    if not runs:
        raise Held("merge held: gate has not succeeded on this head")
    return max(runs, key=lambda run: run["id"])


def source_run(event, repository, api):
    require(re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository), "invalid repository")
    require(event.get("repository", {}).get("full_name") == repository, "event repository differs")
    source = event.get("workflow_run")
    require(isinstance(source, dict), "missing workflow_run")
    prefix = f"/repos/{repository}"
    waited = head_of_waker(source, repository, api)
    if waited is not None:
        source = gate_of(source, waited, repository, api)
    _validate_run(source, repository)
    run = api.request("GET", f"{prefix}/actions/runs/{source['id']}")
    _validate_run(run, repository)
    require(run["id"] == source["id"] and run["head_sha"] == source["head_sha"], "source run identity changed")
    require(run.get("run_attempt") == source.get("run_attempt"), "source run has a newer attempt")
    run["woken_by_review"] = waited is not None
    jobs = _effective_jobs(api.records(f"{prefix}/actions/runs/{run['id']}/jobs?filter=all", "jobs"), run)
    run["proved_commit"] = judged_commit(run, repository)
    validate_jobs(jobs, run["proved_commit"])
    return run
