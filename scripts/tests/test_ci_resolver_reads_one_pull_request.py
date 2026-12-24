"""The resolver acts on one run of the gate, its jobs and one pull request (.github/claude-review/gate_run.py,
pull_request.py). Whatever GitHub answers of another one, or of no whole one, merges nothing and ends the run red."""

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import (
    BRANCH,
    GATE_RUN,
    HEAD,
    MERGED,
    OLD_HEAD,
    PR,
    PROVED,
    REPO,
    FakeGitHub,
    called,
    event,
    gate_jobs,
    gate_run,
    resolver,
    review_run,
)

FORK = {"full_name": "somebody/a-fork"}


class OneSourceTests(unittest.TestCase):
    def refused(self, cause, source=None, repository=REPO, **given):
        """Nothing is merged, and the run does not end green as one that waits."""
        api = given.pop("api", None) or FakeGitHub(**given)
        ns = resolver()
        with self.assertRaisesRegex(ns["PostMergeError"], cause) as raised:
            ns["resolve"](source or event(gate_run()), repository, api, False)
        self.assertNotIsInstance(raised.exception, ns["Held"])
        self.assertEqual(api.writes, [])

    def merges(self, source=None, **given):
        api = given.pop("api", None) or FakeGitHub(**given)
        self.assertEqual(resolver()["resolve"](source or event(gate_run()), REPO, api, False)["tested_sha"], MERGED)

    def test_a_run_that_is_no_gate_of_a_pull_request_is_refused(self):
        for change, cause in (
            ({"event": "push"}, "^source event is not pull_request$"),
            ({"status": "in_progress"}, "^source gate did not complete successfully$"),
            ({"conclusion": "failure"}, "^source gate did not complete successfully$"),
            ({"head_repository": FORK}, "^source head repository differs$"),
            ({"path": ".github/workflows/other.yml"}, "^source workflow differs$"),
            ({"name": "other"}, "^source workflow differs$"),
            *(({"head_branch": branch}, "^source must be a PR branch") for branch in (None, "", "main")),
            *(({"id": number}, "^invalid source run ID$") for number in (0, -1, True, "500")),
            *(({"run_attempt": number}, "^invalid source run attempt$") for number in (0, -1, True, None)),
            *(({"head_sha": sha}, "^GitHub did not return a full commit SHA$") for sha in (None, "a" * 39, "a" * 41)),
        ):
            with self.subTest(change):
                self.refused(cause, event(gate_run(**change)))

    def test_the_run_is_read_again_and_has_to_be_the_same(self):
        self.merges()
        for change, cause in (
            ({"conclusion": "failure"}, "^source gate did not complete successfully$"),
            ({"head_sha": OLD_HEAD}, "^source run identity changed$"),
            ({"run_attempt": 2}, "^source run has a newer attempt$"),
        ):
            with self.subTest(change):
                self.refused(cause, gate_runs=[gate_run(**change)])
        api = FakeGitHub()
        api.request = lambda method, path, request=api.request: (
            gate_run(id=501) if path.endswith(f"/actions/runs/{GATE_RUN}") else request(method, path)
        )
        self.refused("^source run identity changed$", api=api)

    def test_an_event_of_another_repository_or_without_a_run_is_refused(self):
        self.refused("^event repository differs$", {**event(gate_run()), "repository": FORK})
        self.refused("^missing workflow_run$", event(None))
        self.refused("^invalid repository$", repository="a/b/c")

    def test_the_jobs_are_those_of_this_run_and_the_last_of_each_name(self):
        jobs = gate_jobs()
        one, *others = jobs
        for change, cause in (
            *(({"run_attempt": number}, "^invalid job attempt$") for number in (0, 2, None, True)),
            *(({"id": number}, "^invalid or duplicate job identity$") for number in (0, None, True, others[0]["id"])),
            ({"run_id": 1}, "^job source identity differs$"),
            ({"head_sha": OLD_HEAD}, "^job source identity differs$"),
            ({"name": None}, "^invalid job name$"),
        ):
            with self.subTest(change):
                self.refused(cause, jobs=[{**one, **change}, *others])
        self.refused("^duplicate job name in one attempt$", jobs=[*jobs, {**one, "id": 9}])
        # A run that was started again keeps the jobs that had passed, and lists those of each attempt in any order.
        again = gate_run(run_attempt=2)
        for earlier, last in (("failure", "success"), ("success", "failure")):
            both = [{**one, "conclusion": earlier}, {**one, "id": 9, "run_attempt": 2, "conclusion": last}]
            for listed in (both, both[::-1]):
                with self.subTest(earlier=earlier, first=listed[0]["run_attempt"]):
                    how = {"source": event(again), "gate_runs": [again], "jobs": [*listed, *others]}
                    if last == "success":
                        self.merges(**how)
                    else:
                        self.refused("^source merge gate requires completed gate-linux$", **how)

    def judged(self, *calls):
        return {"gate_runs": [gate_run(referenced_workflows=list(calls))]}

    def test_what_the_gate_judged_is_said_by_github_and_not_by_the_gate(self):
        """The gate.yml of another branch names its jobs as it likes, and calls the proof of the commit that it likes."""
        gates = f"{REPO}/.github/workflows/"
        ours = called(PROVED, "gate-lane.yml", "gate-proof.yml")
        self.merges(**self.judged(*ours))
        self.merges(**self.judged(ours[1]))
        chosen = {"path": f"{gates}gate-proof.yml@{PROVED}", "sha": PROVED}
        elsewhere = "source gate calls a workflow that is not of the commit that it ran on"
        for name, calls in {
            "of a chosen digest, which has no ref": [chosen],
            "of a chosen digest, beside one of its own": [chosen, *ours],
            "of a branch": [{**chosen, "path": f"{gates}gate-proof.yml@main", "ref": "refs/heads/main"}],
            # The workflow that it calls so calls the proof with `./`, from the commit of that pull request.
            "of the merge of another pull request, which calls the proof": [
                {"path": f"{gates}around.yml@refs/pull/8/merge", "sha": PROVED, "ref": "refs/pull/8/merge"},
                *called(PROVED, "gate-proof.yml", ref="refs/pull/8/merge"),
            ],
            "of a branch, which calls the proof": [
                {"path": f"{gates}around.yml@next", "sha": PROVED, "ref": "refs/heads/next"},
                *called(PROVED, "gate-proof.yml", ref="refs/heads/next"),
            ],
            "of another repository": [{**ours[1], "path": ours[1]["path"].replace(REPO, "somebody/a-fork")}],
            "of two commits": [*ours, *called(OLD_HEAD, "gate-proof.yml")],
        }.items():
            with self.subTest(name):
                self.refused(elsewhere, **self.judged(*calls))
        for calls in (ours[:1], [], None):
            with self.subTest(calls=calls):
                unproved = "^source gate proved no decision, .* Merge main into the branch, or push to it"
                self.refused(unproved, gate_runs=[gate_run(referenced_workflows=calls)])
        for sha in (None, "main", PROVED[:39]):
            with self.subTest(sha):
                self.refused("^GitHub did not return a full commit SHA$", **self.judged({**ours[1], "sha": sha}))
        # GitHub says one commit, and a job has the name of another: the proof is not of what was judged.
        self.refused(f"requires exactly one job gate-linux-proofs of {OLD_HEAD} / proof, as the gate.yml of main",
                     **self.judged(*called(OLD_HEAD, "gate-lane.yml", "gate-proof.yml")))

    def test_the_pull_request_is_that_of_the_branch_and_the_commit_of_the_run(self):
        """GitHub lists with a run each open pull request of its branch or of its commit. One of another branch that
        was put on the same commit is there too, so what the run says is not read."""
        ours = {**FakeGitHub().pr, "merged_at": None}
        decoy = gate_run(pull_requests=[{"number": 8}, {"number": PR}])
        self.merges(event(decoy), gate_runs=[decoy])
        # The branch had other pull requests, opened before this one or after it. A closed one is never the one while
        # an open one is there, and neither is one of another head.
        closed = {**ours, "number": 6, "state": "closed"}
        older = {**closed, "number": 5, "head": {**ours["head"], "sha": OLD_HEAD}}
        for pulls in ([ours], [closed, ours], [ours, closed], [older, closed, ours], [ours, older]):
            with self.subTest([pr["number"] for pr in pulls]):
                self.merges(pulls=pulls)

    def test_without_an_open_one_the_last_that_was_closed_on_this_commit_is_the_one(self):
        ns, api = resolver(), FakeGitHub()
        ours = {**api.pr, "state": "closed"}
        first, other = {**ours, "number": 3}, {**ours, "number": 9, "head": {**ours["head"], "sha": OLD_HEAD}}
        api.pulls = [other, ours, first]
        self.assertEqual(ns["pull_request_of"](gate_run(), REPO, api)[0], PR)

    def test_a_branch_that_moved_on_waits_for_the_gate_of_its_new_head(self):
        ns, api = resolver(), FakeGitHub(head=OLD_HEAD)
        with self.assertRaisesRegex(ns["Held"], "^PR head advanced after testing$"):
            ns["pull_request_of"](gate_run(), REPO, api)

    def test_a_branch_without_a_pull_request_merges_nothing(self):
        self.refused("^source run is of no PR into main$", pulls=[])
        for number in (0, None, True, "7"):
            with self.subTest(number):
                self.refused("^invalid PR number$", pulls=[{**FakeGitHub().pr, "number": number}])

    def test_the_branch_is_asked_for_by_its_whole_name(self):
        ns, asked = resolver(), []
        api = FakeGitHub()
        api.records = lambda path: asked.append(path) or [api.pr]
        ns["pull_request_of"](gate_run(head_branch="a&b/é#"), REPO, api)
        self.assertEqual(asked, [f"/repos/{REPO}/pulls?state=all&base=main&head=cdeust:a%26b%2F%C3%A9%23"])

    def test_a_pull_request_of_a_fork_or_into_another_branch_is_refused(self):
        for change, cause in (
            ({"head": {"ref": BRANCH, "sha": HEAD, "repo": FORK}}, "^PR head repository differs$"),
            ({"base": {"ref": "next", "repo": {"full_name": REPO}}}, "^PR base is not this main$"),
            ({"base": {"ref": "main", "repo": FORK}}, "^PR base is not this main$"),
        ):
            with self.subTest(change):
                api = FakeGitHub()
                api.pr.update(change)
                self.refused(cause, api=api)

    def test_a_review_that_wakes_it_is_one_that_ended_well(self):
        self.merges(event(review_run()))
        for change in ({"status": "in_progress"}, {"conclusion": "failure"}):
            with self.subTest(change):
                self.refused("^source review did not complete successfully$", event(review_run(**change)))
        # A run that is none of a review is no gate either.
        for change in ({"event": "push"}, {"path": ".github/workflows/other.yml"}, {"head_branch": "ci/change"}):
            with self.subTest(change):
                self.refused("^source event is not pull_request$", event(review_run(**change)))


if __name__ == "__main__":
    unittest.main()
