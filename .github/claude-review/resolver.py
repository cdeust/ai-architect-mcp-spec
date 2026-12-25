"""Merges a pull request that its gate and its review let in, and names the commit that the same run then tests.

pipeline-post-merge.yml starts this file and decides nothing of the merge. Its job waits for its turn, one merge at a
time, and only then takes the commit that main has: what decides, this file included, is what main has when the merge
is asked, not what it had when the run began (docs/design/proved-ci-decisions.md, "One merge at a time"). The merge is
asked once, right after the last answer that it rests on, with no polling and no bypass of a rule. What can change
while the rest is read, the reviews themselves among it, is read again before it.

Sources:
https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run
https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request
"""

from functools import cached_property, partial
from importlib.abc import MetaPathFinder
from importlib.machinery import SourceFileLoader
from importlib.util import spec_from_file_location
import json
import os
from pathlib import Path
import re
import sys
from typing import NamedTuple

HERE = Path(__file__).resolve().parent
# What judges with this file, by the names that Python looks for: the files of this folder, and the one that says what a
# run of a review is, which the reviews read too.
BESIDE = {
    name: str(HERE / f"{name}.py")
    for name in (
        "claude_verdict",
        "earlier_attempts",
        "gate_run",
        "github_rest",
        "low_risk",
        "merge_hold",
        "merge_result",
        "pull_request",
        "tested_receipt",
    )
}
BESIDE["ci_review_runs"] = str(HERE.parents[1] / "scripts/ci_review_runs.py")


class Text(SourceFileLoader):
    """Runs the text of a module, and no compiled file, which can say not to look at the text that was reviewed."""

    def get_code(self, fullname):
        return self.source_to_code(self.get_data(self.path), self.path)


class Beside(MetaPathFinder):
    """Gives Python these modules by their names, and nothing else of their folders. With a folder on its path, even
    last, a file there would answer for a module that Python looks for and lacks, as `subprocess` looks for `msvcrt`.
    Source: https://docs.python.org/3/reference/import.html#the-meta-path"""

    @staticmethod
    def find_spec(name, _path=None, _target=None):
        if name not in BESIDE:
            return None
        return spec_from_file_location(name, BESIDE[name], loader=Text(name, BESIDE[name]))


sys.meta_path.insert(0, Beside)

import claude_verdict
from earlier_attempts import MERGER, Attempt, asks_for, names_its_merge, nothing_says, was_refused
from gate_run import PROVED, awaits_its_check, gate_of, woken_by
from github_rest import GitHub, Held, PostMergeError, Refused, full_sha, one_line, require
from low_risk import is_low_risk
from merge_hold import Asked, Wake, judges_pull_requests, merge_outcome, tester_of, thread_holds
from merge_result import GitError, Merge, files_of, given, listed, repository_of, start_of
from pull_request import pr_identity, pull_requests_of, review_threads
from tested_receipt import observe_after_decision

# All that a merge is judged by: this folder, the files that an update may change without a review, the list of what
# decides, what a run of a review is, and what reads the tables and that list.
RULE_FILES = (".github/claude-review", "ci.json", "rattle/surface.json", "scripts/ci_review_runs.py", "scripts/lib")
# Where git reads main and the head: the server, before the name of the repository.
SERVER = "https://github.com/"
# What a push to the branch asks for, said wherever the remedy is one.
NEW_HEAD = (
    "The new head then needs a gate and a Claude review of its own, with its approval: the push starts both, and a "
    'branch that has had its three reviews goes on as a new one (docs/agent-guidance.md, "CI contract for agents and '
    'routines", rule 3)'
)
# What ends the judgement of a pull request without an answer of the tables.
FAILURES = (PostMergeError, GitError, OSError, ValueError, LookupError, TypeError, AttributeError)
# What the run does next for each answer of the table: whether it tests the commit of the merge, and why.
TESTED_BY = {
    "this_run": ("true", "Test the confirmed protected merge commit"),
    "the_push": ("false", "An exact-SHA main push Pipeline already exists"),
    "the_merge": ("false", "Another run merged it, and tests the merge commit"),
}


class Git:
    """What git says of a head and of main, in a repository that one resolution keeps."""

    def __init__(self, repository, head, judged):
        self.repository, self.head, self.judged = repository, head, judged

    def files(self):
        """What the head changes, whatever main does meanwhile."""
        return files_of(self.repository, self.head)

    def start(self):
        """Where the change of the head starts, with main as it is now."""
        return start_of(self.repository, self.head)

    def merge(self):
        """What a merge of the head gives main as it is now."""
        rules = full_sha(os.environ.get("RULES_COMMIT"))
        return given(self.repository, Merge(self.head, self.judged, rules, RULE_FILES))


class Judged:
    """What GitHub and git say of one pull request, each thing asked once, when the table needs it."""

    def __init__(self, pr, api, git):
        self.pr, self.api, self.git = pr, api, git
        self.repository = pr["base"]["repo"]["full_name"]
        self.reviews = claude_verdict.Reviews(pr, api, lambda: self.start)

    def again(self):
        """The same, with all that can change before the merge asked again: the pull request, what its reviews say, its
        threads, and what git says of main as it is then. A review can be asked for, start or end on the same head at any
        moment. Whether the head is a small update is kept: that is of its one commit."""
        pr = self.api.request("GET", f"/repos/{self.repository}/pulls/{self.pr['number']}")
        pr_identity(pr, self.repository, self.pr["head"]["sha"])
        later = Judged(pr, self.api, self.git)
        later.is_low_risk = self.is_low_risk
        return later

    @cached_property
    def is_low_risk(self):
        low = is_low_risk(self.pr, self.git.files, self.repository, self.api)
        if low:
            print("post-merge: low-risk dependency update, no review required")
        return low

    @cached_property
    def start(self):
        return self.git.start()

    @cached_property
    def threads(self):
        return list(review_threads(self.pr["number"], self.repository, self.api))

    @cached_property
    def given(self):
        return self.git.merge()

    def asked(self):
        return Asked(
            is_low_risk=lambda: self.is_low_risk,
            is_approved=lambda: self.reviews.hold == claude_verdict.FREE,
            threads=lambda: self.threads,
            has_old_rules=lambda: bool(self.given.old_rules),
            has_other_base=lambda: bool(self.given.other_base),
            files=lambda: self.given.files,
            judged_files=lambda: self.given.judged_files,
            result=lambda: (self.given.is_judged, self.given.is_mains),
        )

    def settling(self):
        places = [f"{listed([one['path']])}:{one['line'] or 'outdated'}" for one in self.threads if thread_holds(one)]
        return (
            f"{len(places)} open review thread(s): {', '.join(places)}. Resolve each one that is settled, then "
            f"{AGAIN}: a thread that is resolved without a push wakes nothing"
        )


def judging(files):
    return listed(sorted(filter(judges_pull_requests, files)))


# An answer of the table that begins so is a merge that waits, and no failure of main: the run ends green (ADR-1128).
WAITS = "hold_"
NOT_READY = "this pull request is closed, or a draft. Its Pipeline runs again once it is reopened or marked as ready"
AGAIN = "run the Pipeline of its head again"
# What is said of each answer but "merged": what holds the merge, and what wakes it once that is settled.
HOLDS = {
    "hold_closed": lambda it: f"merge held: {NOT_READY}",
    "hold_draft": lambda it: f"merge held: {NOT_READY}",
    "hold_title": lambda it: f"merge held: the title of this pull request says so. Once it no longer does, {AGAIN}",
    "hold_label": lambda it: f"merge held: a label of this pull request says so. Once it is taken off, {AGAIN}",
    "hold_unapproved": lambda it: f"merge held: {claude_verdict.HOLDS[it.reviews.hold]}",
    "hold_open_thread": lambda it: f"merge held: {it.settling()}",
    # No other run may come for this head, so this one ends red.
    "refuse_old_rules": lambda it: (
        "main judges a merge by other rules since this job took those that it had: "
        f"{listed(it.given.old_rules)}. Run this job again: it takes those that main has then"
    ),
    "hold_other_base": lambda it: (
        f"merge held: {it.given.other_base}. Only a gate of main judges what main gets: merge main into the branch, or "
        f"push to it, and the gate runs again on main. {NEW_HEAD}"
    ),
    "hold_by_hand": lambda it: (
        "merge held: the PR changes what judges pull requests, and the owner merges it by hand: "
        f"{judging(it.given.files)}"
    ),
    "hold_other_judges": lambda it: (
        "merge held: the gate of this head ran with what judges pull requests as the PR changed it, and not as main "
        f"had it: {judging(it.given.judged_files)}. Merge main into the branch: the gate then runs with that of main. "
        f"{NEW_HEAD}"
    ),
    "hold_stale": lambda it: (
        f"merge held: {it.given.why}. Merge main into the branch: the gate then judges the two together. {NEW_HEAD}"
    ),
}


def let_in(judged: Judged):
    """Refuses the merge that something holds, and says what.

    The table of merge_hold.py decides, a proved one: merged exactly when every condition allows it. A finding a person
    left open is one of them: pull request 513 merged 41 minutes after four of them, which became issues 514 to 517,
    with a gate and a review that had passed. Whoever settles a finding resolves its thread."""
    outcome = merge_outcome(judged.pr, judged.asked())
    if outcome != "merged":
        raise (Held if outcome.startswith(WAITS) else PostMergeError)(HOLDS[outcome](judged))


def ready(judged: Judged):
    """The pull request as it was read last, once nothing holds its merge.

    GitHub binds a merge to the head alone. So the rest is read again after what takes time: the base of the pull
    request, its title and its labels, what its reviews say, its threads, and what the merge would change in main as it
    is then. A review that was asked for, that began or that blocked meanwhile holds the merge."""
    let_in(judged)
    last = judged.again()
    # One that someone merged meanwhile has nothing left to be asked, and its commit is there to be tested.
    if last.pr.get("merged") is not True:
        let_in(last)
    return last.pr


# How GitHub refuses a merge that cannot be made, and one of a head that is not that of the branch.
# source: https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request
NOT_MERGEABLE, HEAD_MOVED = 405, 409
# What it says of the first while a check that main requires is missing, runs or failed: `Required status check "merge"
# is expected.`, or for several "2 of 2 required status checks have not succeeded: 1 expected and 1 pending."
# source: https://github.com/renovatebot/renovate, lib/modules/platform/github/index.ts; the messages of GitHub quoted
# in nextcloud/circles#3241, spacedentist/spr#154 and BernydotJar/LUMA#104
REQUIRED_CHECK = re.compile(r'required status checks? (?:"([^"]+)")?', re.IGNORECASE)
# What a person does when no run that is to come asks for the merge again.
ONCE_MORE = "Run this job again. If it is refused again, the page of the pull request says what is missing"


def _waits_for_its_check(exc, head, repository, api):
    """The merge that GitHub refused for a check that main requires, as a wait while a run of the head is to bring that
    check. Once the last one succeeded its end is no more to come, and GitHub answers as before that end."""
    said = f"GitHub refused the merge, for a check that main requires has not succeeded ({exc})"
    try:
        to_come = awaits_its_check(REQUIRED_CHECK.search(exc.why)[1], head, repository, api)
    except FAILURES as fault:
        said = f"{said}, and nothing says whether it is still to come: {fault}"
    else:
        if to_come:
            return Held(f"merge held: {said}. {to_come}")
        said = f"{said}, and no gate and no Pipeline is to end that would bring it"
    return Refused(f"{said}. {ONCE_MORE}", exc.status, exc.why)


def merged_meanwhile(exc, pr, repository, api):
    """The commit of a merge that someone made since the pull request was read, which GitHub refuses to make again.

    Without one, the refusal is a wait when a run that is to come asks for the merge again. The one that gives a check
    which main requires does, by its end. A branch that moved on has a gate of its new head, and a pull request that was
    closed or made a draft since it was read has a Pipeline when it is back. Nothing comes after any other refusal, as
    when main moved while GitHub merged ("Base branch was modified"), or of one that is of another branch than main by
    now, so the run is red unless another pull request of the commit is merged: main lacks nothing of this one then.
    When nothing says whether it was merged, or by which commit, the error is no refusal: the run stops, as after a
    request without an answer."""
    if exc.status == NOT_MERGEABLE and REQUIRED_CHECK.search(exc.why):
        raise _waits_for_its_check(exc, pr["head"]["sha"], repository, api) from exc
    said = f"GitHub refused the merge ({exc})"
    if exc.status in (NOT_MERGEABLE, HEAD_MOVED):
        try:
            now = api.request("GET", f"/repos/{repository}/pulls/{pr['number']}")
        except FAILURES as fault:
            unknown = f"{said}, and nothing says who merged it, if anyone did: {fault}. Run this job again"
            raise PostMergeError(unknown) from fault
        try:
            pr_identity(now, repository, pr["head"]["sha"])
        except Held:
            raise
        except PostMergeError as other:
            raise Refused(f"{said}, and then: {other}", exc.status, exc.why) from other
        if now.get("merged") is True:
            return full_sha(now.get("merge_commit_sha"))
        if now["state"] != "open" or now["draft"]:
            raise Held(f"merge held: {NOT_READY}")
    raise Refused(f"{said}. {ONCE_MORE}", exc.status, exc.why)


def merge(pr, repository, api):
    """Asks GitHub for the merge. Whether someone else had made it by then, and its commit."""
    # Out of Python's hands before GitHub is asked: this process can be killed while the merge is made, and then a later
    # attempt finds it by this line.
    print(asks_for(pr["number"]), flush=True)
    try:
        result = api.request(
            "PUT",
            f"/repos/{repository}/pulls/{pr['number']}/merge",
            {"sha": pr["head"]["sha"], "merge_method": "squash"},
        )
    except Refused as exc:
        return True, merged_meanwhile(exc, pr, repository, api)
    require(result.get("merged") is True, "GitHub did not confirm a completed merge")
    print(names_its_merge(pr["number"]), flush=True)
    return False, full_sha(result.get("sha"))


def _confirm_pr_merge(pr_path, original_pr, sha, api):
    # REST merge constrains only head SHA, not base ref. Re-read after PUT:
    # the PR must report this exact merge commit, the head that was tested and main.
    # It is merged by now, so nothing else that it says is a reason to wait: the run ends red.
    # https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request
    pr = api.request("GET", pr_path)
    before, after = ((one["head"]["sha"], one["base"]["ref"]) for one in (original_pr, pr))
    require(
        pr.get("merged") is True and pr.get("merge_commit_sha") == sha and after == before,
        "PR does not confirm the returned merge commit",
    )


def pushes_of(repository, sha, api):
    """The runs of the Pipeline that a push of `sha` started. A merge by hand normally has one already. They are read
    once: one that is not there yet can cause the same tests twice, and never none."""
    return api.records(
        f"/repos/{repository}/actions/workflows/pipeline.yml/runs?event=push&head_sha={sha}", "workflow_runs"
    )


def judge(number, head, repository, api):
    """The pull request, once everything lets it in. One that is merged already is asked nothing: a gate that runs again
    would leave the commit of its merge without a test.

    A gate can be started again, and a pull request opened again, while the reviews are read. So the last gate is read
    once more, right before the merge is asked. One that still runs wakes the resolver by its end. One that ended and
    judged another merge may have done so already, so everything is asked again of that merge."""
    pr = api.request("GET", f"/repos/{repository}/pulls/{number}")
    pr_identity(pr, repository, head)
    if pr.get("merged") is True:
        return pr
    commit, judged = gate_of(pr, repository, api), None
    with repository_of(f"{SERVER}{repository}.git") as git:
        while commit != judged:
            pr, judged = ready(Judged(pr, api, Git(git, head, commit))), commit
            if pr.get("merged") is True:
                return pr
            commit = gate_of(pr, repository, api)
    return pr


class Tried(NamedTuple):
    """What became of a pull request that was judged: the facts of the section `tried`, then what they are of."""

    was_merged: bool
    let_in: bool = False
    answered: bool = False
    merged: bool = False
    pr: dict | None = None
    sha: str = ""
    error: Exception | None = None


def tried(row, repository, api):
    """Judges a pull request, and asks for its merge once everything lets it in."""
    was_merged = row["merged_at"] is not None
    try:
        pr = judge(row["number"], row["head"]["sha"], repository, api)
        was_merged = pr.get("merged") is True
        if was_merged:
            return Tried(was_merged, let_in=True, pr=pr, sha=full_sha(pr.get("merge_commit_sha")))
    except FAILURES as exc:
        return Tried(was_merged, error=exc)
    try:
        was_merged, sha = merge(pr, repository, api)
        return Tried(was_merged, let_in=True, answered=True, merged=True, pr=pr, sha=sha)
    except FAILURES as exc:
        # An answer that blames the request says that no merge was made. Any other failure says nothing of it.
        refused = isinstance(exc, (Held, Refused))
        if refused:
            print(was_refused(row["number"]), flush=True)
        return Tried(was_merged, let_in=True, answered=refused, error=exc)


def resolve(event, repository: str, api: GitHub, attempt: Attempt):
    """Merges a pull request that the run which woke this one can let in, unless something holds each of them, and says
    who tests it. One merge: main lacks nothing of another one with the same commit after it.

    What is wrong with one says nothing of the others, so they are judged too. From the merge on nothing else is: one
    that may have been made has to be tested, so what fails there ends the run."""
    woken, refused = woken_by(event, repository, api), []
    api = woken.api
    for row in pull_requests_of(woken, attempt, repository):
        one = tried(row, repository, api)
        comes = PROVED.answer("tried", one.was_merged, one.let_in, one.answered, one.merged)
        if comes == "stop":
            print(nothing_says(row["number"]))
            raise one.error
        if comes == "go_on":
            refused.append((row["number"], one.error))
            continue
        if refused:
            print(f"::notice title=Not merged::{one_line(together(refused))}")
        # One that somebody merged while GitHub was asked for its merge is here as it was before, merged by nobody.
        by_a_job = row["merged_at"] is not None and (one.pr.get("merged_by") or {}).get("login") == MERGER
        pushes = partial(pushes_of, repository, one.sha, api)
        wake = Wake(one.was_merged, pushes, not woken.by_gate, by_a_job, attempt.number > 1)
        return confirmed(one.pr, one.sha, wake, api)
    raise together(refused)


def together(refused):
    """What was said of each pull request, as one error: a wait if each of them waits."""
    if len(refused) == 1:
        return refused[0][1]
    kind = Held if all(isinstance(exc, Held) for _, exc in refused) else PostMergeError
    return kind("; ".join(f"#{number}: {exc}" for number, exc in refused))


def confirmed(pr, sha, wake, api):
    """What the next jobs are told, once GitHub confirms the merge."""
    _confirm_pr_merge(f"/repos/{pr['base']['repo']['full_name']}/pulls/{pr['number']}", pr, sha, api)
    run_tests, reason = TESTED_BY[tester_of(sha, wake)]
    return {"tested_sha": sha, "run_tests": run_tests, "pr_number": str(pr["number"]), "reason": reason}


def main():
    status = _decide()
    observe_after_decision()
    return status


def _decide():
    try:
        require(os.environ.get("GITHUB_EVENT_NAME") == "workflow_run", "resolver requires workflow_run")
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
        result = resolve(
            event,
            os.environ["GITHUB_REPOSITORY"],
            GitHub(os.environ.get("GH_TOKEN", "")),
            Attempt(os.environ["GITHUB_RUN_ID"], int(os.environ["GITHUB_RUN_ATTEMPT"])),
        )
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            for key, value in result.items():
                output.write(f"{key}={value}\n")
        print(f"PR #{result['pr_number']}: {result['reason']}; SHA {result['tested_sha']}")
        return 0
    except Held as exc:
        # The review or the gate of this head is not there yet, a newer head has its own run, or a person has to say
        # that it is ready. What brings the missing part wakes the resolver again (ADR-1127), so this is no failure of
        # main (ADR-1128). No output is written: no job runs after this one, and the run is green.
        print(f"::notice title=Merge not made::{one_line(exc)}")
        return 0
    except FAILURES as exc:
        print(f"post-merge: {one_line(exc)}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
