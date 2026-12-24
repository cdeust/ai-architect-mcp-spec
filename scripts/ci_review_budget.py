#!/usr/bin/env python3
"""Find the pull request a review was asked for, count the reviews it already received and apply the budget.

Runs from the checkout of the default branch's commit, in the first job of claude-review.yml and of
claude-security-review.yml, before the model. Those workflows run on `workflow_run`, from the files of the default
branch: the request that started them is a file of the pull request, so nothing of it is believed but the
branch and the head commit GitHub gives in the event. From these this script reads, by the API, the one open pull
request of that branch of this repository whose head it is and whose author the repository trusts, or its app
(`pull_of`), then the runs of the review that GitHub binds to its branch. It reads metadata only: no content, no
comment.

A review counts when the session of every part of the pull request handed its answer over and ended well, in any
attempt: runs that skipped the model do not count, nor do reviews of the workflow that preceded this one (ADR-1129). The run itself is not
counted: "Re-run all jobs" of a review, which only an account with write access can do, asks for that review again.
What an earlier attempt of it found is handed over with the reviews of the other runs. An attempt in which a part has no
answer spends no round either, and what its other parts found is handed over too.

At the budget of ADR-1119 (three reviews) no fourth review runs: the accepted part merges, the rest leaves the pull
request for a refinement one with a new budget. The label `claude-rereview` allows one more review, however long it
stays attached, and lets it be of a head already reviewed. Without it a head is reviewed once.

Writes to $GITHUB_OUTPUT: `pr`; `skip`, `false` only when the model is to be called; `round`, `cap`; `filed` and
`answers`, the names of the artifacts this run is to leave (`leaves`); and `reviews`, the
head, the run and the attempt of each one that gave an answer, in no order that says which knew of which: a run started
again keeps the input it had (scripts/ci_review_later.py). Any API or protocol error exits non-zero: no silent fallback
to "review". One for want of an answer is said, and the job starts again (scripts/lib/github_silence.py).

Sources: https://docs.github.com/en/rest/actions/artifacts#list-artifacts-for-a-repository
https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run
https://docs.github.com/en/rest/pulls/pulls#list-pull-requests
"""

from __future__ import annotations

import importlib.util
import json
import os
import runpy
import subprocess
import sys
from functools import partial
from pathlib import Path
from typing import Any, NamedTuple
from urllib.parse import quote


def _beside(name: str) -> Any:
    """Python runs this file with -I, which keeps its directory off the import path: a file beside it is loaded by
    its path."""
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(f"{name}.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


runs_module = _beside("ci_review_runs")
decisions = _beside("ci_review_decisions")
silences = runpy.run_path(str(Path(__file__).with_name("lib") / "github_silence.py"))

Record = dict[str, Any]
REVIEWS = runs_module.REVIEWS
# Who the repository trusts to start a model call by opening a pull request: the relation GitHub computes between the
# author and the repository, which no text of the pull request writes.
# source: https://docs.github.com/en/graphql/reference/enums#commentauthorassociation
TRUSTED = frozenset({"OWNER", "MEMBER", "COLLABORATOR"})
# The app that opens the pull request asked for with `@claude`, which only who may write here can do
# (.github/workflows/claude.yml). GitHub gives its author the relation of a stranger whose commit was merged,
# CONTRIBUTOR (pull request 145). No account can take the name: that of a person holds letters, digits and hyphens.
# source: https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request; scripts/ci-mention/request.py
APP = "claude[bot]"
DEPENDABOT = "dependabot[bot]"


class Asked(NamedTuple):
    """One attempt of a run of a review, and the branch and the head it was started for."""

    repo: str
    file: str
    branch: str
    head: str
    run_id: int
    attempt: int


def reason(file: str, why: str) -> str:
    """Why no model is called, for the reader of the run."""
    cap, label = REVIEWS[file]["cap"], REVIEWS[file]["label"]
    if why == decisions.NO_PULL:
        return "the branch has no open pull request into main, by an author this repository trusts, with this head"
    if why == decisions.REVIEWED:
        return f"this head commit was already reviewed; the label {label} asks for one more review (ADR-1119)"
    if label is None:
        return "this pull request already had its review, which runs once"
    return (
        f"{cap} of {cap} reviews used. A fourth review is not run: merge the accepted part, remove the rest from this "
        f"PR and send it to a new refinement PR (new budget). The label {label} allows one more review (ADR-1119)."
    )


def decide(this: Asked, pull: Record | None, reviews: list[Record]) -> Record:
    """What the workflow is told of this request, from the pull request and the runs that made a review of it."""
    cap, label = REVIEWS[this.file]["cap"], REVIEWS[this.file]["label"]
    others = [run for run in reviews if run["id"] != this.run_id]
    made = [run for run in others if decisions.some(run["made"].values(), lambda says: says == decisions.REVIEW)]
    asked = pull is not None and label is not None and label in pull["labels"]
    why = decisions.admission(
        pull_found=pull is not None,
        budget_left=len(made) < cap + asked,
        asked_again=asked,
        head_reviewed=decisions.some(made, lambda run: run["head"] == this.head),
    )
    return {
        "pr": pull["number"] if pull is not None else "",
        "skip": "false" if why == decisions.REVIEW else "true",
        "round": len(made) + 1,
        "cap": cap,
        "reviews": json.dumps(
            [{"head": run["head"], "run": run["id"], "attempt": attempt} for run in reviews for attempt in run["made"]]
        ),
        "why": why,
    }


def is_candidate(pull: Record, repo: str, head: str) -> bool:
    """Whether a review can be asked for this pull request, by what GitHub says of it and of its author."""
    author = pull.get("author")
    return decisions.candidate(
        is_open=pull.get("state") == "open",
        this_head=pull.get("head") == head,
        from_here=pull.get("repo") == repo,
        into_default=pull.get("base") == runs_module.MAIN,
        into_here=pull.get("base_repo") == repo,
        admitted=decisions.admitted(
            trusted=pull.get("association") in TRUSTED, its_app=author == APP, dependabot=author == DEPENDABOT
        ),
    )


def pull_of(gh, repo: str, branch: str, head: str) -> Record | None:
    """The pull request that a request for a review of this commit is of, or None (`decisions.found`).

    GitHub is asked for those of the branch: another branch can be put on the same commit, and its pull request is no
    second candidate. A branch has one open pull request into main at most."""
    if not isinstance(head, str) or not runs_module.SHA.fullmatch(head):
        raise runs_module.RunsError("protocol")
    jq = (
        ".[] | {number, state, draft, head: .head.sha, branch: .head.ref, "
        "repo: .head.repo.full_name, base: .base.ref, base_repo: .base.repo.full_name, "
        "author: .user.login, association: .author_association, labels: [.labels[].name]}"
    )
    where = f"state=open&base={runs_module.MAIN}&head={repo.split('/')[0]}:{quote(branch, safe='')}"
    asked = f"repos/{repo}/pulls?{where}&per_page={runs_module.PER_PAGE}"
    listed = runs_module.rows(gh([asked, "--paginate", "--jq", jq]))
    asked_for = partial(is_candidate, repo=repo, head=head)
    if not decisions.found(
        some=decisions.some(listed, asked_for),
        several=decisions.several(listed, asked_for),
        ready=decisions.some(listed, lambda pull: asked_for(pull) and pull.get("draft") is False),
    ):
        return None
    pull = next(filter(asked_for, listed))
    named = type(pull.get("number")) is int and isinstance(pull.get("branch"), str)
    if not named or not isinstance(pull.get("labels"), list):
        raise runs_module.RunsError("protocol")
    return pull


def made_by(attempts: dict[int, list[Record]]) -> dict[int, str]:
    """What each attempt of a run is to the reviews after it (`decisions.attempt`), but those that gave no answer. The
    session of an attempt before is listed again with the time it had, so it answers once."""
    made, last = {}, ""
    for attempt, sessions in attempts.items():
        answered = [one["started_at"] for one in sessions if one["heard"] and one["started_at"] > last]
        says = decisions.attempt(
            answered_now=bool(answered), every_part=not decisions.some(sessions, lambda one: not one["answered"])
        )
        if says != decisions.NOTHING:
            made[attempt], last = says, max(answered)
    return made


def budget(gh, this: Asked) -> Record:
    """The decision for one attempt of one run, whose own jobs say nothing yet. An attempt in which a part has no answer
    is handed over as the reviews are, for what the other parts found, and spends none of the budget."""
    repo, file = this.repo, this.file
    pull = pull_of(gh, repo, this.branch, this.head)
    if pull is None:
        return decide(this, None, [])
    runs = [run for run in runs_module.review_runs(gh, repo, file, pull["number"]) if run["branch"] == pull["branch"]]
    before = []
    for run in runs:
        made = made_by(runs_module.sessions(gh, repo, file, run))
        earlier = {n: says for n, says in made.items() if run["id"] != this.run_id or n < this.attempt}
        before.append({**run, "made": earlier})
    return decide(this, pull, [run for run in before if run["made"]])


def leaves(gh, this: Asked, result: Record, request: tuple[int, int]) -> dict[str, str]:
    """The names of the artifacts by which the next reader finds this run: `filed`, for the pull request it is to
    review, and `answers`, for the request that started it; each is empty when no artifact is to be left."""

    def named(name: str, looked_for: bool) -> str:
        left = looked_for and this.run_id in runs_module.left_by(gh, this.repo, name)
        return name if decisions.leaves(looked_for=looked_for, left_before=left) else ""

    return {
        "filed": named(runs_module.filed(this.file, result["pr"]), result["skip"] == "false"),
        "answers": named(runs_module.answers(this.file, *request), True),
    }


def asked(args: list[str]) -> str:
    """What GitHub answers. When it does not, the job says so, and starts again (scripts/ci_job_retry.py)."""
    try:
        return runs_module.gh_api(args)
    except subprocess.CalledProcessError as refused:
        if silences["gh_was_silent"](refused.stderr):
            print(silences["SILENCE"])
        raise
    except subprocess.TimeoutExpired:
        print(silences["SILENCE"])
        raise


def main() -> int:
    env = os.environ
    file = env["REVIEW_FILE"]
    if file not in REVIEWS:
        raise SystemExit("REVIEW_FILE names no review")
    head = env["HEAD_BRANCH"], env["HEAD_SHA"]
    this = Asked(env["GH_REPO"], file, *head, int(env["RUN_ID"]), int(env["RUN_ATTEMPT"]))
    request = int(env["REQUEST_ID"]), int(env["REQUEST_ATTEMPT"])
    result = budget(asked, this)
    result |= leaves(asked, this, result, request)
    why = result.pop("why")
    with open(runs_module.output_file(env), "a", encoding="utf-8") as out:
        for key, value in result.items():
            out.write(f"{key}={value}\n")
    if result["skip"] == "true":
        print(f"::notice title=Claude review not run::{reason(file, why)}")
    else:
        print(f"Claude review {result['round']} of {result['cap']} of pull request {result['pr']}: go")
    return 0


if __name__ == "__main__":
    sys.exit(main())
