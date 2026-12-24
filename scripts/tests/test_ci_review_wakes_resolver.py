"""The review's completion wakes the resolver too, so the merge does not depend on
which of the review and the gate finishes first (ADR-1127)."""

from pathlib import Path
import re
import sys
import unittest

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import (
    BRANCH,
    HEAD,
    MERGED,
    PR,
    PROVED,
    REPO,
    WORKFLOWS,
    FakeGitHub,
    PlayedGit,
    called,
    event,
    gate_jobs,
    gate_run,
    given,
    resolver,
    review_run,
    thread,
)

PIPELINE = ".github/workflows/pipeline.yml"
NOW = "9" * 40
NOBODY = "merge held: no pull request of this repository into main has this head now"
NO_GATE = "merge held: gate has not succeeded on this head"


def pipeline(number=PR, **changes):
    calls = called("8" * 40, "gate-proof.yml", "proof-record.yml", ref=f"refs/pull/{number}/merge")
    changes = {"id": 77, "name": "Pipeline", "path": PIPELINE, "referenced_workflows": calls, **changes}
    return gate_run(**changes)


def gate(number, run_id, conclusion="success", **changes):
    """A gate of another pull request than the one of the fixture."""
    calls = called(PROVED, "gate-lane.yml", "gate-proof.yml", ref=f"refs/pull/{number}/merge")
    return gate_run(id=run_id, conclusion=conclusion, referenced_workflows=calls, **changes)


class Github(FakeGitHub):
    """One with several gates, whose jobs all passed."""

    def __init__(self, gates, pulls=(), **given):
        super().__init__(gate_runs=list(gates), **given)
        self.pulls = [self.pr, *pulls]

    def records(self, path, key=None):
        match = re.fullmatch(rf"/repos/{REPO}/actions/runs/(\d+)/jobs\?filter=all", path)
        for run in self.gate_runs:
            if match and run["id"] == int(match[1]):
                self.asked.append(path)
                return [{**job, "run_id": run["id"], "head_sha": run["head_sha"]} for job in gate_jobs()]
        return super().records(path, key)

    def another(self, number, **changes):
        """One more pull request on the same commit, open and from this repository unless `changes` say otherwise."""
        self.pulls.append({**self.pr, "number": number, **changes})
        return self


def head_of(branch=BRANCH, sha=HEAD, repo=REPO):
    return {"ref": branch, "sha": sha, "repo": repo and {"full_name": repo}}


class ReviewWakesResolverTests(unittest.TestCase):
    def resolved(self, waker, api):
        """What the resolver does when this run woke it: the pull request that it merged or found merged, or why none.
        `waits` is whether the run then ends green."""
        ns = resolver()
        if waker["id"] not in api.reviews and waker not in api.gate_runs:
            api.gate_runs.append(waker)
        try:
            return ns["resolve"](event(waker), REPO, api, False)["pr_number"]
        except ns["PostMergeError"] as refused:
            self.waits = isinstance(refused, ns["Held"])
            return str(refused)

    def held(self, waker, api, message, waits=True):
        self.assertEqual(self.resolved(waker, api)[: len(message)], message)
        self.assertEqual((self.waits, api.writes), (waits, []))

    def test_whichever_ends_last_the_newest_gate_of_the_pull_request_is_the_one(self):
        # Until the ruleset is applied, main requires the Pipeline's `merge` check: its
        # completion is the one event left after a PUT refused for it.
        for waker in (review_run(), pipeline(), gate_run(id=5)):
            for gates in ([gate_run(id=5), gate_run(id=9)], [gate_run(id=9), gate_run(id=5)]):
                with self.subTest(waker=waker["name"], first=gates[0]["id"]):
                    api = Github(gates)
                    self.assertEqual(self.resolved(waker, api), str(PR))
                    asked = [path for path in api.asked if path.endswith("/jobs?filter=all") and "/600/" not in path]
                    self.assertEqual(asked, [f"/repos/{REPO}/actions/runs/9/jobs?filter=all"])

    def test_a_review_of_an_older_head_wakes_the_merge_of_the_present_one(self):
        # What it read is the head of the event; the branch has moved on since, and that head has its gate and review.
        gates = [gate_run(id=5), gate_run(id=9, head_sha=NOW)]
        others = [
            {"number": 1, "head": head_of("feat/y", "1" * 40)},
            {"number": 2, "head": head_of(sha="2" * 40), "base": {"ref": "next", "repo": {"full_name": REPO}}},
            {"number": 3, "head": head_of(sha="3" * 40, repo="someone/fork")},
        ]
        for more in ([], others):
            with self.subTest(pulls=len(more) + 1):
                api = Github(gates, head=NOW, reviews=[review_run(head=NOW), review_run(601)])
                for one in more:
                    api.another(**one)
                self.assertEqual(self.resolved(review_run(601), api), str(PR))
                self.assertEqual(api.writes[0][2]["sha"], NOW)
                self.assertEqual(api.asked[0], f"/repos/{REPO}/pulls?state=open&base=main&head=cdeust:ci%2Fchange")

    def test_the_gate_of_another_pull_request_on_the_same_commit_is_not_the_one(self):
        """It can be the newest, and it judged another merge: that of a branch put on the commit, of a stranger, or of
        this very branch into another base, which can be an older main."""
        fork = {"full_name": "someone/fork"}
        for name, other in {
            "of another branch": gate(8, 9, head_branch="decoy"),
            "of a stranger": gate(8, 9, head_repository=fork),
            "of a fork that is gone": gate(8, 9, head_repository=None),
            "of this branch into another base": gate(8, 9),
        }.items():
            for waker in (review_run(), pipeline(), pipeline(8), other):
                with self.subTest(name, waker=waker["name"], id=waker["id"]):
                    self.assertEqual(self.resolved(waker, Github([gate_run(id=5), other])), str(PR))
                    # Its own failed, or has not ended.
                    for own in ([gate_run(id=5, conclusion="failure")], []):
                        self.held(waker, Github([*own, other]), NO_GATE)

    def test_a_check_that_ends_lets_in_whatever_pull_request_has_the_commit(self):
        """GitHub keeps a required check with the commit. While that of another pull request runs there, the merge of
        this one is refused, and nothing else would ask for it again."""
        fork, decoy = {"full_name": "someone/fork"}, pipeline(8, head_branch="decoy")
        strangers = pipeline(8, head_branch="x", head_repository=fork)
        for name, changes, waker in (
            ("another branch, closed since", {"state": "closed", "head": head_of("decoy")}, decoy),
            ("another branch, a draft", {"draft": True, "head": head_of("decoy")}, decoy),
            ("a stranger's", {"head": head_of("x", repo="someone/fork")}, strangers),
            ("this branch, into another base", {"base": {"ref": "next", "repo": {"full_name": REPO}}}, pipeline(8)),
        ):
            with self.subTest(name):
                # Its own gate judged it, and is no gate of this one.
                gates = [gate_run(id=5), gate(8, 9, head_branch=waker["head_branch"])]
                self.assertEqual(self.resolved(waker, Github(gates).another(8, **changes)), str(PR))

    def test_its_own_pull_request_comes_first_and_one_is_merged(self):
        decoy = pipeline(8, head_branch="decoy")
        for waker, first in ((decoy, "8"), (pipeline(), str(PR)), (review_run(), str(PR))):
            with self.subTest(first=first):
                ns, tried = resolver(), []
                api = Github([]).another(8, head=head_of("decoy"))
                api.gate_runs = [waker]
                ns["resolve_one"] = lambda number, *_: tried.append(number) or {"pr_number": str(number)}
                self.assertEqual(ns["resolve"](event(waker), REPO, api, False), {"pr_number": first})
                self.assertEqual(tried, [int(first)])

    def test_what_holds_each_of_them_is_said(self):
        api = Github([gate_run()]).another(8, head=head_of("decoy"))
        api.pr["title"] = "do not merge"
        said = "merge held: the title of this pull request says so. Once it no longer does, run the Pipeline of its head"
        self.held(pipeline(), api, f"#7: {said} again; #8: {NO_GATE}")

    def test_a_merge_that_was_made_is_tested_for_its_own_run_alone(self):
        """A second pull request of the branch, into another base, has the commit too: its gate and its Pipeline say
        nothing of the first one, which was merged, tested and has closed its issues."""
        merged = {"state": "closed", "merged": True, "merged_at": "2026-12-24", "merge_commit_sha": MERGED}
        elsewhere = {"base": {"ref": "release/1.0", "repo": {"full_name": REPO}}}
        for waker in (gate(8, 9), pipeline(8)):
            with self.subTest(waker["name"]):
                api = Github([gate_run(id=5), gate(8, 9)]).another(8, **elsewhere)
                api.pr.update(merged)
                self.held(waker, api, NOBODY)
        for waker in (gate_run(id=5), pipeline(), review_run()):
            with self.subTest(waker["name"]):
                api = Github([gate_run(id=5), gate(8, 9)]).another(8, **elsewhere)
                api.pr.update(merged)
                self.assertEqual(self.resolved(waker, api), str(PR))
                self.assertEqual(api.writes, [])

    def test_the_open_one_of_a_branch_comes_before_the_one_that_was_merged(self):
        for order in (1, -1):
            with self.subTest(order):
                api = Github([gate_run()])
                api.another(3, state="closed", merged=True, merged_at="2026-12-24", merge_commit_sha=MERGED)
                api.pulls = api.pulls[::order]
                self.assertEqual(self.resolved(review_run(), api), str(PR))

    def test_no_successful_gate_holds_the_merge(self):
        for waker in (review_run(), pipeline()):
            for gates in ([], [gate_run(head_sha=NOW)], [gate_run(conclusion="failure")]):
                with self.subTest(waker=waker["name"], gates=len(gates)):
                    self.held(waker, Github(gates), NO_GATE)

    def test_a_run_that_failed_or_has_not_ended_is_refused(self):
        for change in ({"conclusion": "failure"}, {"status": "in_progress"}):
            for waker in (review_run(**change), pipeline(**change), gate_run(**change)):
                with self.subTest(change=change, waker=waker["name"]):
                    self.held(waker, Github([gate_run()]), "source run did not complete successfully", waits=False)

    def test_a_head_that_is_no_commit_is_asked_of_nobody(self):
        for waker in (pipeline(head_sha="main"), gate_run(head_sha=None), pipeline(head_sha="a" * 41)):
            with self.subTest(waker["head_sha"]):
                api = Github([gate_run()])
                self.held(waker, api, "GitHub did not return a full commit SHA", waits=False)
                self.assertEqual(api.asked, [])

    def test_a_run_that_is_none_of_the_three_is_no_source(self):
        for waker in (
            review_run(event="pull_request_target"),
            review_run(event="pull_request"),
            review_run(head_branch=BRANCH),
            review_run(path=".github/workflows/other.yml"),
            review_run(display_title="PR Review"),
            pipeline(event="push"),
            gate_run(event="push"),
            gate_run(path=".github/workflows/other.yml"),
        ):
            with self.subTest(waker=waker):
                said = "source is no gate, no Pipeline and no review of a pull request"
                self.held(waker, Github([gate_run()]), said, waits=False)

    def test_the_gate_the_review_and_the_pipeline_wake_the_resolver(self):
        caller = yaml.safe_load((WORKFLOWS / "pipeline-after-merge.yml").read_text())
        # The filter compares the name of the workflow, not the title of its run. No branch is left out: the runs of
        # the review are the default branch's.
        names = ["gate", "PR Review", "Pipeline"]
        self.assertEqual(caller[True], {"workflow_run": {"workflows": names, "types": ["completed"]}})
        for file, name in zip(("gate.yml", "claude-review.yml", "pipeline.yml"), names):
            self.assertEqual(yaml.safe_load((WORKFLOWS / file).read_text())["name"], name)

    def test_the_two_conditions_let_the_same_events_in(self):
        engine = yaml.safe_load((WORKFLOWS / "pipeline-post-merge.yml").read_text())["jobs"]["resolve"]["if"]
        caller = yaml.safe_load((WORKFLOWS / "pipeline-after-merge.yml").read_text())["jobs"]["pipeline"]["if"]
        admitted = (
            """contains(fromJSON('["pull_request", "workflow_run"]'), github.event.workflow_run.event)"""
            " && github.event.workflow_run.conclusion == 'success'"
        )
        self.assertEqual(caller, admitted)
        self.assertEqual(engine, "github.event_name == 'workflow_run' && " + admitted)

    def test_a_merge_refused_for_a_pending_required_check_is_held(self):
        for code in (405, 403, 409, 422, 500):
            with self.subTest(code=code):
                api, ns = FakeGitHub(), resolver()
                request = api.request

                def refuses(method, path, body=None, code=code):
                    if method == "PUT":
                        raise ns["PostMergeError"](f"GitHub PUT {path}: HTTP {code}")
                    return request(method, path, body)

                api.request = refuses
                with self.assertRaises(ns["PostMergeError"]) as caught:
                    ns["merge_open_pr"](ns["Judged"](api.pr, api, PlayedGit()))
                self.assertEqual(isinstance(caught.exception, ns["Held"]), code == 405, caught.exception)


class ReadAgainTests(unittest.TestCase):
    """GitHub binds a merge to the head alone. What else can change is read again right before it."""

    def merges(self, api, says=given()):
        """The refusal, or None when it merges."""
        ns = resolver(says)
        try:
            ns["merge_open_pr"](ns["Judged"](api.pr, api, PlayedGit(says)))
        except ns["PostMergeError"] as refused:
            self.assertEqual(api.writes, [])
            self.waits = isinstance(refused, ns["Held"])
            return str(refused)
        self.assertEqual(len(api.writes), 1)
        return None

    def test_what_changed_while_the_review_was_read_holds_the_merge(self):
        repo = {"full_name": REPO}
        for change, said in (
            ({"title": "ci: x (do not merge)"}, "merge held: the title of this pull request says so"),
            ({"labels": [{"name": "hold"}]}, "merge held: a label of this pull request says so"),
            ({"draft": True}, "merge held: this pull request is closed, or a draft"),
            ({"state": "closed"}, "merge held: this pull request is closed, or a draft"),
            ({"base": {"ref": "next", "repo": repo}}, "PR base is not this main"),
            ({"head": {"ref": BRANCH, "sha": NOW, "repo": repo}}, "PR head advanced after testing"),
        ):
            with self.subTest(change):
                api = FakeGitHub()
                request = api.request

                def changed(method, path, body=None, change=change):
                    given = request(method, path, body)
                    return {**given, **change} if path == f"/repos/{REPO}/pulls/7" else given

                api.request = changed
                self.assertEqual(self.merges(api)[: len(said)], said)
                # A pull request that now goes to another branch than main is not the one that was tested.
                self.assertEqual(self.waits, said != "PR base is not this main")

    def test_a_thread_left_meanwhile_holds_the_merge(self):
        api, read = FakeGitHub(), []
        request = api.request

        def one_more(method, path, body=None):
            if path == "/graphql":
                read.append(path)
                api.threads = [[thread()]] if len(read) == 2 else [[]]
            return request(method, path, body)

        api.request = one_more
        self.assertEqual(self.merges(api), 'merge held: 1 open review thread(s): "scripts/a.py":12')
        self.assertEqual(len(read), 2)

    def test_what_main_became_meanwhile_holds_the_merge(self):
        answers = [given(), given(files=(".github/gate/judge.sh",))]
        said = self.merges(FakeGitHub(), lambda: answers.pop(0))
        self.assertEqual(said[: len("merge held: the PR changes what judges")], "merge held: the PR changes what judges")
        self.assertEqual(answers, [])

    def test_what_is_of_the_head_is_read_once(self):
        api = FakeGitHub()
        self.assertIsNone(self.merges(api))
        reviews = [path for path in api.asked if "/actions/" in path]
        self.assertEqual(len(reviews), len(set(reviews)))
        self.assertEqual(api.asked[-1], f"/repos/{REPO}/pulls/7/merge")


if __name__ == "__main__":
    unittest.main()
