"""What a run that completed asks of the resolver, and the gate that a pull request is merged on.

Which gate that is, is in the proved table of rattle/gate_run: the last one that GitHub says ran for this pull request,
whatever else succeeded on its commit (docs/design/proved-ci-decisions.md).
"""

from collections.abc import Callable
from pathlib import Path
import re
import runpy
from typing import NamedTuple

from claude_verdict import head_now, reviewed
from github_rest import Held, full_sha, require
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
# The workflow that proves the decision tables of the head (docs/design/proved-ci-decisions.md).
PROOF = "gate-proof.yml"
# What ends the refusal of a run whose gate.yml is not that of main: GitHub runs the next one on a new merge with main.
NEW_GATE = "Merge main into the branch, or push to it: a new gate then judges it"
# What is said when the merge waits for a gate, by the answer of the table.
GATE_WAITS = {
    "none": "no gate of this pull request ran on this head",
    "running": "the last gate of this pull request has not ended on this head",
    "failed": "the last gate of this pull request did not succeed on this head. An older one that did is no longer "
    "asked: run the last one again, or push to the branch",
}


class Woken(NamedTuple):
    """What the run that completed says: the heads whose pull requests it asks for, which one of these is its own, and
    whether it is a gate. A review has two heads once its branch moved on: the one of now, and the one that it read."""

    heads: tuple[str, ...]
    is_own: Callable[[dict], bool]
    by_gate: bool


def ran_on(run, repository):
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
    bound = reviewed(source)
    if bound is not None:
        heads = tuple(dict.fromkeys(map(full_sha, (head_now(bound, repository, api), bound[1]))))
        return Woken(heads, lambda pr: pr["head"]["ref"] == bound[0], by_gate=False)
    require(
        source.get("event") == "pull_request" and source.get("path") in (GATE, PIPELINE),
        "source is no gate, no Pipeline and no review of a pull request",
    )
    head = full_sha(source.get("head_sha"))
    require(type(source.get("id")) is int and source["id"] > 0, "invalid source run ID")
    # Nothing says that an event holds the workflows that its run called.
    told = ran_on(api.request("GET", f"/repos/{repository}/actions/runs/{source['id']}"), repository)
    return Woken((head,), lambda pr: told is not None and pr["number"] == told[0], by_gate=source["path"] == GATE)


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
    gate judged another merge, so it is passed over. One that names none may be of this one, and its commit says why."""
    actions = f"/repos/{repository}/actions"
    asked = f"workflows/gate.yml/runs?head_sha={pr['head']['sha']}&event=pull_request"
    newest_first = sorted(api.records(f"{actions}/{asked}", "workflow_runs"), key=lambda run: run["id"], reverse=True)
    last = next((run["id"] for run in newest_first if _whose(run, pr, repository) != "another"), None)
    run, whose, jobs = {}, None, []
    if last is not None:
        run, jobs = _as_it_ended(f"{actions}/runs/{last}", api)
        whose = _whose(run, pr, repository)
    rests_on = PROVED.answer(
        "judged",
        whose is not None,
        run.get("status") == "completed",
        run.get("conclusion") == "success",
        whose == "this",
    )
    if rests_on in GATE_WAITS:
        raise Held(f"merge held: {GATE_WAITS[rests_on]}")
    require(run["id"] == last, "source run identity changed")
    commit = judged_commit(run, repository)
    validate_jobs(_effective_jobs(jobs, run), commit)
    return commit


def judged_commit(run, repository):
    """The merge that the gate judged, once GitHub says it, and says that the gate called the proof of it."""
    calls, told = run.get("referenced_workflows") or [], ran_on(run, repository)
    require(
        told is not None or not calls,
        "source gate calls a workflow that is not of the commit that it ran on, so GitHub does not say what it judged. "
        + NEW_GATE,
    )
    require(
        any(call["path"].startswith(f"{repository}/.github/workflows/{PROOF}@") for call in calls),
        f"source gate proved no decision, as one that started before main required it. {NEW_GATE}",
    )
    return told[1]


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
