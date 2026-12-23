"""The run of the gate that a merge rests on: the one that woke the resolver, or that of the head that a review read."""

import re

from github_rest import full_sha, require
from merge_hold import check_outcome


# The required checks of main (docs/design/ruleset-main.json), the two jobs of
# .github/workflows/gate.yml, as architect-os's resolver requires its own; and the job
# that proves the decision tables of the head (docs/design/proved-ci-decisions.md).
# gate-linux needs that one already: named here, a gate.yml without it merges nothing. Its
# name has the commit that it proved, which GitHub writes from the event before the job
# starts: nothing that the job runs says it.
REQUIRED_JOBS = {
    "gate-linux": re.compile("gate-linux"),
    "gate-macos": re.compile("gate-macos"),
    "gate-linux-proofs": re.compile("gate-linux-proofs of (?P<commit>[0-9a-f]{40}) / proof"),
}
# source: .github/workflows/claude-review.yml, `name: PR Review`.
REVIEW_WORKFLOW_NAME = "PR Review"
# source: .github/workflows/pipeline.yml, `name: Pipeline`. Until the ruleset of
# docs/design/ruleset-main.json is applied, main's branch protection still
# requires the Pipeline's `merge` check: a merge PUT made before it completes is
# refused (HTTP 405) and held, and the Pipeline's completion wakes the resolver
# again. Once the ruleset is live this trigger only wakes it once more.
PIPELINE_WORKFLOW_NAME = "Pipeline"
WAKERS = {
    REVIEW_WORKFLOW_NAME: ".github/workflows/claude-review.yml",
    PIPELINE_WORKFLOW_NAME: ".github/workflows/pipeline.yml",
}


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


def validate_jobs(jobs):
    """The commit whose decisions the gate proved, when every job that a merge requires passed."""
    # Owner decision 2026-11-30: Spec's CI mirrors architect-os. The required
    # jobs are those of the gate; the Claude verdict is read by
    # claude_verdict.py. Overall success alone accepts skipped jobs.
    for name, whole_name in REQUIRED_JOBS.items():
        outcome = check_outcome(whole_name, jobs)
        require(outcome != "missing", f"source merge gate requires exactly one {name} job")
        require(outcome == "passed", f"source merge gate requires completed {name}")
    named = (REQUIRED_JOBS["gate-linux-proofs"].fullmatch(job["name"]) for job in jobs)
    return next(match["commit"] for match in named if match)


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


def pipeline_of_review(review, repository, api):
    """The successful gate run of the head a completed review (or Pipeline) ran on.

    The review and the gate finish in either order (ADR-1127). When the
    review ends last, its completion wakes the resolver, which then needs the
    gate run of the same head: the newest one that succeeded. Without one
    the merge is held, and the gate's own completion will wake the resolver.
    """
    require(
        review.get("path") == WAKERS.get(review.get("name"))
        and review.get("event") == "pull_request"
        and review.get("status") == "completed"
        and review.get("conclusion") == "success",
        "source review did not complete successfully",
    )
    require(review.get("head_repository", {}).get("full_name") == repository, "source head repository differs")
    head = full_sha(review.get("head_sha"))
    path = f"/repos/{repository}/actions/workflows/gate.yml/runs"
    runs = [
        run
        for run in api.records(f"{path}?head_sha={head}&event=pull_request&status=success", "workflow_runs")
        if run.get("head_sha") == head and type(run.get("id")) is int
    ]
    require(runs, "merge held: gate has not succeeded on this head")
    return max(runs, key=lambda run: run["id"])


def source_run(event, repository, api):
    require(re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository), "invalid repository")
    require(event.get("repository", {}).get("full_name") == repository, "event repository differs")
    source = event.get("workflow_run")
    require(isinstance(source, dict), "missing workflow_run")
    prefix = f"/repos/{repository}"
    woken_by_review = source.get("name") in WAKERS
    if woken_by_review:
        source = pipeline_of_review(source, repository, api)
    _validate_run(source, repository)
    run = api.request("GET", f"{prefix}/actions/runs/{source['id']}")
    _validate_run(run, repository)
    require(run["id"] == source["id"] and run["head_sha"] == source["head_sha"], "source run identity changed")
    require(run.get("run_attempt") == source.get("run_attempt"), "source run has a newer attempt")
    run["woken_by_review"] = woken_by_review
    jobs = _effective_jobs(api.records(f"{prefix}/actions/runs/{run['id']}/jobs?filter=all", "jobs"), run)
    run["proved_commit"] = validate_jobs(jobs)
    return run
