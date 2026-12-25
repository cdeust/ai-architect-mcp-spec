"""The resolver acts on one run of the gate, its jobs and one pull request (.github/claude-review/gate_run.py,
pull_request.py). Whatever GitHub answers of another one, or of no whole one, merges nothing and ends the run red."""

import itertools
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import (
    HEAD,
    MERGED,
    OLD_HEAD,
    PR,
    PROVED,
    REPO,
    FakeGitHub,
    attempt,
    called,
    event,
    gate_jobs,
    gate_run,
    resolver,
    review_run,
)

FORK = {"full_name": "somebody/a-fork"}


NO_GATE = "^merge held: no gate of this pull request ran on this head$"
RUNS = "^merge held: the last gate of this pull request has not ended on this head$"
FAILED = "^merge held: the last gate of this pull request did not succeed on this head. An older one that did is no longer asked"
UNNAMED = (
    "^merge held: no gate on this head says that it is of this pull request, and one does not say of which it is: it did "
    "not start, it called no workflow, or it called one that is not of the commit that it ran on. Merge main into the "
    "branch, or push to it: a new gate then judges it$"
)


class OneSourceTests(unittest.TestCase):
    def refused(self, cause, source=None, repository=REPO, **given):
        """Nothing is merged, and the run does not end green as one that waits."""
        api = given.pop("api", None) or FakeGitHub(**given)
        ns = resolver()
        with self.assertRaisesRegex(ns["PostMergeError"], cause) as raised:
            ns["resolve"](source or event(gate_run()), repository, api, attempt())
        self.assertNotIsInstance(raised.exception, ns["Held"])
        self.assertEqual(api.writes, [])

    def held(self, cause, api, source=None):
        """Nothing is merged, and the run ends green as one that waits."""
        ns = resolver()
        with self.assertRaisesRegex(ns["Held"], cause):
            ns["resolve"](source or event(gate_run()), REPO, api, attempt())
        self.assertEqual(api.writes, [])

    def merges(self, source=None, **given):
        api = given.pop("api", None) or FakeGitHub(**given)
        self.assertEqual(resolver()["resolve"](source or event(gate_run()), REPO, api, attempt())["tested_sha"], MERGED)

    def test_the_run_that_woke_it_is_named_by_github(self):
        self.merges()
        for number in (0, -1, True, "500", None):
            with self.subTest(number):
                self.refused("^invalid source run ID$", event(gate_run(id=number)))

    def test_a_gate_is_one_that_github_says_is(self):
        """What the list gives is read again: a filter that was dropped would let another run in."""
        for change, said in (
            ({"event": "push"}, NO_GATE),
            # Started again since it ended: at the attempt that ended, that answer would be older than the event.
            ({"status": "in_progress", "run_attempt": 2}, RUNS),
            ({"conclusion": "failure"}, FAILED),
            ({"head_sha": OLD_HEAD}, NO_GATE),
            ({"head_branch": "other"}, NO_GATE),
            ({"head_repository": FORK}, NO_GATE),
            ({"path": ".github/workflows/other.yml"}, NO_GATE),
        ):
            with self.subTest(change):
                api = FakeGitHub()
                api.gate_runs = [gate_run(**change)]
                records = api.records
                api.records = lambda path, key=None, records=records, gates=api.gate_runs: (
                    gates if "/gate.yml/runs?" in path else records(path, key)
                )
                self.held(said, api)

    def test_any_two_gates_come_to_the_rule_written_a_second_way(self):
        """Each fact of a gate is right or wrong, and GitHub names this pull request, another one, or none. The newest
        that names this one says it all. Without one, a gate that names none is what the merge waits for."""
        ends = ({}, {"status": "queued"}, {"conclusion": "failure"})
        elsewhere = ({"path": "x.yml"}, {"event": "push"}, {"head_repository": FORK}, {"head_branch": "other"},
                     {"head_sha": OLD_HEAD})  # fmt: skip
        wrong = (*ends, *elsewhere)
        named = {
            "this": called(PROVED, "gate-lane.yml", "gate-proof.yml"),
            "another": called(PROVED, "gate-lane.yml", "gate-proof.yml", ref="refs/pull/8/merge"),
            "unnamed": [{"path": f"{REPO}/.github/workflows/gate-proof.yml@{PROVED}", "sha": PROVED}],
        }
        api, ns = FakeGitHub(), resolver()
        for pair in itertools.product(itertools.product(range(len(wrong)), named), repeat=2):
            gates = [
                gate_run(id=number, referenced_workflows=named[name], **wrong[change])
                for number, (change, name) in enumerate(pair, 500)
            ]
            # GitHub gives them all, whatever it is asked for.
            api.gate_runs = gates
            api.records = lambda path, key=None, gates=gates: (
                gates if "/gate.yml/runs?" in path
                else asked.append(int(path.split("/")[6]))
                or [{**job, "run_id": asked[-1]} for job in gate_jobs()]
            )  # fmt: skip
            here = [(500 + place, *one) for place, one in enumerate(pair) if one[0] < len(ends)]
            last, end, _ = next((one for one in reversed(here) if one[2] == "this"), (None, None, None))
            alone = UNNAMED if any(name == "unnamed" for *_, name in here) else NO_GATE
            asked = []
            with self.subTest(pair):
                if end == 0:
                    self.assertEqual((ns["gate_of"](api.pr, REPO, api), asked), (PROVED, [last]))
                    continue
                with self.assertRaisesRegex(ns["Held"], {None: alone, 1: RUNS, 2: FAILED}[end]):
                    ns["gate_of"](api.pr, REPO, api)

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
            "of two pull requests": [*ours, *called(PROVED, "gate-proof.yml", ref="refs/pull/8/merge")],
        }.items():
            with self.subTest(name):
                self.held(UNNAMED, FakeGitHub(**self.judged(*calls)))
        for calls in ([], None):
            with self.subTest(calls=calls):
                self.held(UNNAMED, FakeGitHub(gate_runs=[gate_run(referenced_workflows=calls)]))
        unproved = "^source gate proved no decision, .* Merge main into the branch, or push to it"
        self.refused(unproved, **self.judged(ours[0]))
        for sha in (None, "main", PROVED[:39]):
            with self.subTest(sha):
                self.held(UNNAMED, FakeGitHub(**self.judged({**ours[1], "sha": sha})))
        for change in ({"path": None}, {"ref": None}, {"path": ours[1]["path"][:-1]}, {"ref": "refs/pull/x/merge"}):
            with self.subTest(change):
                self.held(UNNAMED, FakeGitHub(**self.judged({**ours[1], **change})))
        # One that says nothing takes nothing from one that does, whichever is newer.
        for number in (3, 900):
            with self.subTest(number):
                self.merges(gate_runs=[gate_run(), gate_run(id=number, referenced_workflows=[chosen])])
        # GitHub says one commit, and a job has the name of another: the proof is not of what was judged.
        self.refused(f"requires exactly one job gate-linux-proofs of {OLD_HEAD} / proof, as the gate.yml of main",
                     **self.judged(*called(OLD_HEAD, "gate-lane.yml", "gate-proof.yml")))

    def test_the_pull_request_is_the_one_that_github_names_in_the_gate(self):
        """GitHub lists with a run each open pull request of its branch or of its commit. One of another branch that
        was put on the same commit is there too, so that list is not read."""
        ours = FakeGitHub().pr
        decoy = gate_run(pull_requests=[{"number": 8}, {"number": PR}])
        self.merges(event(decoy), gate_runs=[decoy])
        closed = {**ours, "number": 6, "state": "closed", "merged_at": "2026-12-24"}
        older = {**closed, "number": 5, "head": {**ours["head"], "sha": OLD_HEAD}, "under": [HEAD]}
        for pulls in ([ours], [closed, ours], [ours, closed], [older, closed, ours], [ours, older]):
            with self.subTest([pr["number"] for pr in pulls]):
                self.merges(pulls=pulls)

    def test_a_commit_that_is_the_head_of_none_merges_nothing(self):
        nobody = "^merge held: no pull request of this repository into main has this head now"
        ours, here = FakeGitHub().pr, {"full_name": REPO}
        for change in (
            {"head": {**ours["head"], "sha": OLD_HEAD}, "under": [HEAD]},
            {"head": {**ours["head"], "repo": FORK}},
            {"head": {**ours["head"], "repo": None}},
            {"base": {"ref": "next", "repo": here}},
            {"state": "closed"},
        ):
            with self.subTest(change):
                self.held(nobody, FakeGitHub(pulls=[{**ours, **change}]))
        self.held(nobody, FakeGitHub(pulls=[]))

    def test_a_pull_request_without_its_number_is_refused(self):
        for number in (0, None, True, "7"):
            with self.subTest(number):
                pulls = [{**FakeGitHub().pr, "number": number}]
                self.refused("^invalid PR number$", pulls=pulls)

    def test_what_it_became_since_it_was_listed_merges_nothing(self):
        ours, here = FakeGitHub().pr, {"full_name": REPO}
        for change, cause in (
            ({"head": {**ours["head"], "repo": FORK}}, "^PR head repository differs$"),
            ({"base": {"ref": "next", "repo": here}}, "^PR base is not this main$"),
            ({"base": {"ref": "main", "repo": FORK}}, "^PR base is not this main$"),
        ):
            with self.subTest(change):
                api = FakeGitHub(pulls=[ours])
                api.pr.update(change)
                self.refused(cause, api=api)
        api = FakeGitHub(pulls=[ours])
        api.pr["head"] = {**ours["head"], "sha": OLD_HEAD}
        self.held("^PR head advanced after testing$", api)

    def test_a_review_that_wakes_it_is_one_that_ended_well(self):
        self.merges(event(review_run()))
        for change in ({"status": "in_progress"}, {"conclusion": "failure"}):
            with self.subTest(change):
                self.refused("^source run did not complete successfully$", event(review_run(**change)))
        # A run that is none of a review is no gate either.
        for change in ({"event": "push"}, {"path": ".github/workflows/other.yml"}, {"head_branch": "ci/change"}):
            with self.subTest(change):
                self.refused("^source is no gate, no Pipeline and no review", event(review_run(**change)))


if __name__ == "__main__":
    unittest.main()
