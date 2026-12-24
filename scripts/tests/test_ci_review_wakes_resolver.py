"""The review's completion wakes the resolver too, so the merge does not depend on
which of the review and the gate finishes first (ADR-1127)."""

from pathlib import Path
import sys
import unittest

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import (
    BRANCH,
    HEAD,
    REPO,
    WORKFLOWS,
    FakeGitHub,
    PlayedGit,
    event,
    gate_jobs,
    gate_run,
    given,
    resolver,
    review_run,
    thread,
)

NOW = "9" * 40


def pipeline(**changes):
    return gate_run(id=77, name="Pipeline", path=".github/workflows/pipeline.yml", **changes)


class FakeApi:
    """The gates of one or two heads, and the open pull requests of the branch."""

    def __init__(self, gates, pulls=()):
        self.gates, self.pulls, self.paths = gates, pulls, []

    def records(self, path, key=None):
        self.paths.append(path)
        if "/pulls?" in path:
            return self.pulls
        if "/jobs" not in path:
            return self.gates
        number = int(path.split("/runs/")[1].split("/")[0])
        [head] = [run["head_sha"] for run in self.gates if run["id"] == number]
        return [{**job, "run_id": number, "head_sha": head} for job in gate_jobs()]

    def request(self, method, path, body=None):
        self.paths.append(path)
        return next(dict(run) for run in self.gates if path.endswith(f"/actions/runs/{run['id']}"))


class ReviewWakesResolverTests(unittest.TestCase):
    def source_of(self, waker, gates, pulls=()):
        """The run the resolver decides on when this one woke it, and the paths it read."""
        api = FakeApi(gates, pulls)
        return resolver()["source_run"](event(waker), REPO, api), api

    def held(self, waker, gates, message):
        """A gate that is not there yet is waited for. Any other cause is a failure of the run that was woken."""
        ns = resolver()
        with self.assertRaises(ns["PostMergeError"]) as caught:
            ns["source_run"](event(waker), REPO, FakeApi(gates))
        self.assertIn(message, str(caught.exception))
        self.assertEqual(isinstance(caught.exception, ns["Held"]), "has not succeeded" in message)

    def test_the_newest_successful_gate_of_the_head_is_the_source(self):
        # Until the ruleset is applied, main requires the Pipeline's `merge` check: its
        # completion is the one event left after a PUT refused for it.
        for waker in (review_run(), pipeline()):
            for gates in ([gate_run(id=5), gate_run(id=9)], [gate_run(id=9), gate_run(id=5)]):
                with self.subTest(waker=waker["name"], first=gates[0]["id"]):
                    run, api = self.source_of(waker, gates)
                    self.assertEqual((run["id"], run["head_sha"], run["woken_by_review"]), (9, HEAD, True))
                    path = f"/repos/{REPO}/actions/workflows/gate.yml/runs"
                    self.assertIn(f"{path}?head_sha={HEAD}&event=pull_request&status=success", api.paths)

    def test_a_review_of_an_older_head_wakes_the_merge_of_the_present_one(self):
        def pull(head, branch=BRANCH, base="main", repo=REPO):
            return {
                "head": {"ref": branch, "sha": head, "repo": repo and {"full_name": repo}},
                "base": {"ref": base},
            }

        others = [pull("1" * 40, branch="feat/y"), pull("2" * 40, base="next"), pull("3" * 40, repo=None)]
        two = [pull(NOW), pull("4" * 40)]
        gates = [gate_run(id=5), gate_run(id=9, head_sha=NOW)]
        for pulls, head in (([pull(NOW)], NOW), ([*others, pull(NOW)], NOW), (others, HEAD), ([], HEAD), (two, HEAD)):
            with self.subTest(pulls=len(pulls), head=head):
                run, api = self.source_of(review_run(), gates, pulls)
                self.assertEqual(run["head_sha"], head)
                asked = "state=open&base=main&head=cdeust:ci%2Fchange"
                self.assertEqual(api.paths[0], f"/repos/{REPO}/pulls?{asked}")

    def test_the_gate_of_another_branch_on_the_same_commit_is_not_the_one(self):
        """It can be the newest, and its pull request is another one, or that of a stranger."""
        fork = {"full_name": "someone/fork"}
        for other in ({"head_branch": "decoy"}, {"head_repository": fork}, {"head_repository": None}):
            for waker in (review_run(), pipeline()):
                with self.subTest(other=other, waker=waker["name"]):
                    run, _ = self.source_of(waker, [gate_run(id=5), gate_run(id=9, **other)])
                    self.assertEqual(run["id"], 5)
                    self.held(waker, [gate_run(id=9, **other)], "has not succeeded")

    def test_the_gate_is_its_own_source(self):
        run, api = self.source_of(gate_run(), [gate_run()])
        self.assertEqual((run["id"], run["woken_by_review"]), (500, False))
        self.assertNotIn("/workflows/", "".join(api.paths))

    def test_a_gate_of_another_head_does_not_count(self):
        self.held(review_run(), [gate_run(head_sha=NOW)], "has not succeeded")

    def test_no_successful_gate_holds_the_merge(self):
        for waker in (review_run(), pipeline()):
            with self.subTest(waker=waker["name"]):
                self.held(waker, [], "merge held: gate has not succeeded on this head")

    def test_a_review_or_a_pipeline_that_failed_is_refused(self):
        for change in ({"conclusion": "failure"}, {"status": "in_progress"}):
            for waker in (review_run(**change), pipeline(**change)):
                with self.subTest(change=change, waker=waker["name"]):
                    self.held(waker, [gate_run()], "did not complete successfully")

    def test_a_head_that_is_no_commit_is_asked_of_nobody(self):
        ns, api = resolver(), FakeApi([gate_run(head_sha="main")])
        with self.assertRaisesRegex(ns["PostMergeError"], "full commit SHA"):
            ns["source_run"](event(pipeline(head_sha="main")), REPO, api)
        self.assertEqual(api.paths, [])

    def test_a_run_that_is_neither_is_no_source(self):
        fork = pipeline(head_repository={"full_name": "someone/fork"})
        self.held(fork, [gate_run()], "source head repository differs")
        for waker in (
            review_run(event="pull_request_target"),
            review_run(event="pull_request"),
            review_run(head_branch=BRANCH),
            review_run(path=".github/workflows/other.yml"),
            review_run(display_title="PR Review"),
            pipeline(event="push"),
        ):
            with self.subTest(waker=waker):
                self.held(waker, [gate_run()], "source")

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
