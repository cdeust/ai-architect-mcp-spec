"""What the Claude reviews of a pull request say of its merge (docs/design/reviews-of-any-size.md).

The reviews run on `workflow_run`, from the files of the default branch, so no pull request changes the review it gets.
What a run is, and which pull request it speaks of, is read in one place (scripts/ci_review_runs.py). No comment is read
here: a verdict is the step that GitHub marks in success, which only the workflow file of the default branch names.

What the reviews say is found here, and what it amounts to is in the proved table of rattle/review_hold: the merge is
free only when each review that decides for the head has ended, is of the change as it is, and approves it.
"""

from functools import cached_property
from pathlib import Path
import re
import runpy
from typing import NamedTuple
from urllib.parse import quote

from ci_review_runs import answers, bound_to, filed, is_review
from github_rest import require

HERE = Path(__file__).resolve().parent
PROVED = runpy.run_path(str(HERE.parents[1] / "scripts/lib/proved_table.py"))["ProvedTable"](
    HERE / "review-hold.table.tsv"
)
REVIEW = "claude-review.yml"
# What asks for one.
REQUEST = "claude-review-request.yml"
FREE = "free"
# What is said of each other answer of the table, after "merge held:". The end of a review starts the resolver again.
HOLDS = {
    "awaited": (
        "the last request for a Claude review of this head has no review yet. Run the request again "
        f"(.github/workflows/{REQUEST}) if none starts"
    ),
    "running": "a Claude review of this head has not ended",
    "unmade": (
        "no Claude review ran on this head. The run of its request (claude-review-request.yml) says why. A pull "
        "request that was turned to main after it was opened has none: merge main into the branch, or push to it. A "
        "branch that has had its three reviews goes on as a new one "
        '(docs/agent-guidance.md, "CI contract for agents and routines", rule 3)'
    ),
    "unanswered": "the last Claude review of this head gave no verdict. Run it again",
    "moved": "the last Claude review of this head read it from another base. Run it again",
    "blocked": "Claude review verdict is block",
    "others": (
        "a Claude review of another head of this pull request was made since the last one of this head and does not "
        "approve. The label claude-rereview asks for one that is given what it found"
    ),
}

# The jobs of claude-review.yml read here. The last one says in its name the commit that the diff it judged starts at,
# which the writer of the input found, with no model.
# source: https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#context-availability,
# `jobs.<job_id>.name` reads `needs`; runs 50871197048 and 50840033500 of cdeust/architect-os: GitHub gives the name
# filled in for a job that ran, and as it is written for one that was skipped.
BUDGET_JOB = "Claude review budget"
INPUT_JOB = "Claude review input"
VERDICT_JOB = "Claude review verdict"
VERDICT_BASE = re.compile(VERDICT_JOB + " of the diff from ([0-9a-f]{40})")


class Answer(NamedTuple):
    """The last review that a run made of its head."""

    run: int
    # The head is the one to be merged.
    of_head: bool
    started: str
    # When its budget listed the reviews that were made before it, which it is given.
    listed: str
    # The steps of the verdict that ended in success, of `approve` and `block`.
    verdicts: frozenset[str]
    # The commit that its diff starts at; nothing when it gave no verdict.
    base: str


def reviewed(run):
    """The head branch and the head commit that a run of the review speaks of, or None when the run is no review of the
    default branch's file."""
    return bound_to(REVIEW, run["display_title"]) if is_review(REVIEW, run) else None


def head_now(bound, repository, api):
    """The head of the open pull request that a completed review speaks of; the head that it read when none is open.

    They differ when a run of an older head is started again. The merge of the present head may have waited for that
    review ("others"), and nothing else would wake it."""
    branch, head = bound
    owner = repository.split("/")[0]
    asked = f"/repos/{repository}/pulls?state=open&base=main&head={owner}:{quote(branch, safe='')}"
    heads = [
        pr["head"]["sha"]
        for pr in api.records(asked)
        if pr["head"]["ref"] == branch
        and (pr["head"].get("repo") or {}).get("full_name") == repository
        and pr["base"]["ref"] == "main"
    ]
    return heads[0] if len(heads) == 1 else head


class Reviews:
    """What the reviews of a pull request say of its head, each thing asked once, when the table needs it.

    A run names itself by the artifacts that it leaves before any model: one for the request that started it, one for
    the pull request that it goes on to review (scripts/ci_review_runs.py). So what is read does not grow with the
    reviews of the others."""

    def __init__(self, pr, api, start):
        """`start` gives the commit where the head leaves main now."""
        self.number, self.api, self.start = pr["number"], api, start
        self.bound = (pr["head"]["ref"], pr["head"]["sha"])
        self.repository = pr["base"]["repo"]["full_name"]
        self.actions = f"/repos/{self.repository}/actions"

    @cached_property
    def hold(self):
        """What holds the merge, by the names of HOLDS, or FREE."""

        def some(word):
            return lambda: PROVED.some(self.made, lambda one: self.says(one) == word)

        return PROVED.answer(
            "hold",
            self._last_request is not None,
            # Any run can leave an artifact of the name that is looked for: a review of the head alone answers.
            lambda: PROVED.some(self._asked_for.values(), lambda run: reviewed(run) == self.bound),
            lambda: PROVED.some(self.runs, self._still_runs),
            lambda: PROVED.some(self.made, self._is_last),
            some("unanswered"),
            some("moved"),
            some("blocked"),
            some("others"),
        )

    def says(self, one):
        """What this review says of the merge."""
        return PROVED.answer(
            "review",
            self._is_last(one),
            # The review that a later budget admits answers for the Blockers of those that it lists
            # (scripts/ci_review_later.py). One made after the last budget, by a run started again, is known to none.
            lambda: PROVED.some(self.made, lambda other: other is not one and other.listed > one.started),
            one.of_head,
            "approve" in one.verdicts,
            "block" in one.verdicts,
            lambda: one.base == self.start(),
        )

    def _is_last(self, one):
        """It is the last review of the last run created for this head."""
        return one.run == max((other.run for other in self.made if other.of_head), default=None)

    def _still_runs(self, run):
        return PROVED.holds("still_runs", reviewed(run) == self.bound, run.get("status") == "completed")

    @cached_property
    def _last_request(self):
        """The last run of the one file that asks for a review of this head."""
        asked = [
            run
            for run in self.api.records(
                f"{self.actions}/workflows/{REQUEST}/runs?event=pull_request&head_sha={self.bound[1]}", "workflow_runs"
            )
            # Another pull request, a stranger's too, can have the same head.
            if run.get("head_branch") == self.bound[0]
            and (run.get("head_repository") or {}).get("full_name") == self.repository
        ]
        return max(asked, key=lambda run: run["run_started_at"], default=None)

    @cached_property
    def _asked_for(self):
        """The runs that answer the last request. Without one its review waits for a machine, got none, or failed before
        it could say anything."""
        last = self._last_request
        return self._left_by(answers(REVIEW, last["id"], last["run_attempt"])) if last else {}

    @cached_property
    def runs(self):
        """The runs of the review that speak of this branch."""
        found = {**self._left_by(filed(REVIEW, self.number)), **self._asked_for}
        return [run for run in found.values() if (reviewed(run) or [None])[0] == self.bound[0]]

    def _left_by(self, name):
        """The runs that left an artifact of this name, by their number. Any run can leave one: the name says where to
        look, and `reviewed` what a run is.
        source: https://docs.github.com/en/rest/actions/artifacts#list-artifacts-for-a-repository"""
        left = self.api.records(f"{self.actions}/artifacts?name={name}", "artifacts")
        ids = [(one.get("workflow_run") or {}).get("id") for one in left]
        require(all(type(run_id) is int for run_id in ids), "an artifact of a review names no run")
        return {run_id: self.api.request("GET", f"{self.actions}/runs/{run_id}") for run_id in ids}

    @cached_property
    def made(self):
        """The last review of each run that made one."""
        return [answer for answer in map(self._answer_of, self.runs) if answer]

    def _answer_of(self, run):
        """The last review that a run made of its head, or None when it made none.

        A run started again is one more attempt of the same run. One that was passed over says nothing, so the review
        before it still stands. An attempt that runs one session again lists the other jobs as they were, the budget
        with the time that it had."""
        attempts = {}
        for job in self.api.records(f"{self.actions}/runs/{run['id']}/jobs?filter=all", "jobs"):
            name = VERDICT_JOB if job["name"].startswith(VERDICT_JOB) else job["name"]
            attempts.setdefault(job["run_attempt"], {})[name] = job
        for number in range(max([run["run_attempt"], *attempts]), 0, -1):
            jobs = attempts.get(number, {})
            if not is_passed_over(jobs):
                started = self._started(run, number)
                listed = jobs.get(BUDGET_JOB, {}).get("started_at") or started
                return Answer(run["id"], reviewed(run) == self.bound, started, listed, *said(jobs.get(VERDICT_JOB, {})))
        return None

    def _started(self, run, number):
        """When this attempt of the run started. GitHub gives a run the start of its newest one.
        source: https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run-attempt"""
        if number == run["run_attempt"]:
            return run["run_started_at"]
        return self.api.request("GET", f"{self.actions}/runs/{run['id']}/attempts/{number}")["run_started_at"]


def is_passed_over(jobs):
    """Whether an attempt with these jobs made no review on purpose, and so says nothing of its head."""
    ended = {name: job.get("conclusion") for name, job in jobs.items()}
    return PROVED.holds(
        "passed_over",
        ended.get(BUDGET_JOB) == "skipped",
        ended.get(BUDGET_JOB) == "success",
        ended.get(INPUT_JOB) == "skipped",
    )


def said(job):
    """The verdicts that the job of the verdict gave, and the commit that its diff starts at."""
    steps = {step.get("name") for step in job.get("steps") or [] if step.get("conclusion") == "success"}
    base = VERDICT_BASE.fullmatch(job.get("name", ""))
    return frozenset(word for word in ("approve", "block") if f"Verdict {word}" in steps), base[1] if base else ""
