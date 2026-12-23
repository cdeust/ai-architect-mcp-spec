"""The review's completion wakes the resolver too, so the merge does not depend on
which of the review and the gate finishes first (ADR-1127)."""

from pathlib import Path
import textwrap
from types import SimpleNamespace
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
REPO = "cdeust/ai-architect-mcp-spec"
HEAD = "a" * 40


def resolver():
    text = (WORKFLOWS / "pipeline-post-merge.yml").read_text()
    source = text.split("          python3 -I - <<'PY'\n", 1)[1].split("\n          PY", 1)[0]
    namespace = {"__name__": "resolver_test"}
    exec(compile(textwrap.dedent(source), "trusted_resolver", "exec"), namespace)
    return namespace


def review(**changes):
    """A run of the review as GitHub gives it: the default branch's, with its title as its name."""
    run = {
        "name": f"PR Review feat/x {HEAD}",
        "display_title": f"PR Review feat/x {HEAD}",
        "path": ".github/workflows/claude-review.yml",
        "event": "workflow_run",
        "status": "completed",
        "conclusion": "success",
        "head_branch": "main",
        "head_sha": "f" * 40,
        "head_repository": {"full_name": REPO},
    }
    return {**run, **changes}


def gate(run_id=9, head=HEAD, **changes):
    run = {
        "id": run_id, "name": "gate", "path": ".github/workflows/gate.yml", "event": "pull_request",
        "status": "completed", "conclusion": "success", "run_attempt": 1, "head_branch": "feat/x", "head_sha": head,
        "head_repository": {"full_name": REPO},
    }
    return {**run, **changes}


def pipeline(**changes):
    return gate(77, name="Pipeline", path=".github/workflows/pipeline.yml", **changes)


def gate_jobs():
    return [
        {"id": rank, "run_id": 9, "run_attempt": 1, "head_sha": HEAD, "name": name, "status": "completed", "conclusion": "success"}
        for rank, name in enumerate(("gate-linux", "gate-macos", "gate-linux-proofs"), 1)
    ]


class FakeApi:
    def __init__(self, gates, pulls=()):
        self.gates, self.pulls, self.paths = gates, pulls, []

    def records(self, path, key=None):
        self.paths.append(path)
        if "/pulls?" in path:
            return self.pulls
        if "/jobs" not in path:
            return self.gates
        heads = {str(run["id"]): run["head_sha"] for run in self.gates}
        number = path.split("/runs/")[1].split("/")[0]
        return [{**job, "run_id": int(number), "head_sha": heads[number]} for job in gate_jobs()]

    def request(self, method, path, body=None):
        self.paths.append(path)
        return next(dict(run) for run in self.gates if path.endswith(f"/actions/runs/{run['id']}"))


class ReviewWakesResolverTests(unittest.TestCase):
    def source_of(self, waker, gates):
        """The run the resolver decides on when this one woke it, and the paths it read."""
        api = FakeApi(gates)
        event = {"repository": {"full_name": REPO}, "workflow_run": waker}
        return resolver()["_source_run"](event, REPO, api), api

    def held(self, waker, gates, message):
        ns = resolver()
        event = {"repository": {"full_name": REPO}, "workflow_run": waker}
        with self.assertRaises(ns["PostMergeError"]) as caught:
            ns["_source_run"](event, REPO, FakeApi(gates))
        self.assertIn(message, str(caught.exception))

    def test_the_newest_successful_gate_of_the_head_is_the_source(self):
        # Until the ruleset is applied, main requires the Pipeline's `merge` check: its
        # completion is the one event left after a PUT refused for it.
        for waker in (review(), pipeline()):
            with self.subTest(waker=waker["name"]):
                run, api = self.source_of(waker, [gate(5), gate(9)])
                self.assertEqual((run["id"], run["head_sha"], run["woken_by_review"]), (9, HEAD, True))
                path = f"/repos/{REPO}/actions/workflows/gate.yml/runs"
                self.assertIn(f"{path}?head_sha={HEAD}&event=pull_request&status=success", api.paths)

    def test_a_review_of_an_older_head_wakes_the_merge_of_the_present_one(self):
        def pull(head, branch="feat/x", base="main", repo=REPO):
            return {"head": {"ref": branch, "sha": head, "repo": repo and {"full_name": repo}}, "base": {"ref": base}}

        now, others = "b" * 40, [pull("c" * 40, branch="feat/y"), pull("d" * 40, base="next"), pull("e" * 40, repo=None)]
        for pulls, head in (([pull(now)], now), ([*others, pull(now)], now), (others, HEAD), ([], HEAD)):
            with self.subTest(pulls=len(pulls)):
                api = FakeApi([gate(5, HEAD), gate(9, now)], pulls)
                event = {"repository": {"full_name": REPO}, "workflow_run": review(display_title=f"PR Review feat/x {HEAD}")}
                self.assertEqual(resolver()["_source_run"](event, REPO, api)["head_sha"], head)
                asked = "state=open&base=main&head=cdeust:feat%2Fx"
                self.assertEqual(api.paths[0], f"/repos/{REPO}/pulls?{asked}")

    def test_the_gate_is_its_own_source(self):
        run, api = self.source_of(gate(), [gate()])
        self.assertEqual((run["id"], run["woken_by_review"]), (9, False))
        self.assertNotIn("/workflows/", "".join(api.paths))

    def test_a_gate_of_another_head_does_not_count(self):
        self.held(review(), [gate(head="b" * 40)], "has not succeeded")

    def test_no_successful_gate_holds_the_merge(self):
        for waker in (review(), pipeline()):
            with self.subTest(waker=waker["name"]):
                self.held(waker, [], "merge held: gate has not succeeded on this head")

    def test_a_review_or_a_pipeline_that_failed_is_refused(self):
        for change in ({"conclusion": "failure"}, {"status": "in_progress"}):
            for waker in (review(**change), pipeline(**change)):
                with self.subTest(change=change, waker=waker["name"]):
                    self.held(waker, [gate()], "did not complete successfully")

    def test_a_run_that_is_neither_is_no_source(self):
        fork = pipeline(head_repository={"full_name": "someone/fork"})
        self.held(fork, [gate()], "source head repository differs")
        for waker in (
            review(event="pull_request_target"),
            review(event="pull_request"),
            review(head_branch="feat/x"),
            review(path=".github/workflows/other.yml"),
            review(display_title="PR Review"),
            pipeline(event="push"),
        ):
            with self.subTest(waker=waker):
                self.held(waker, [gate()], "source")

    def test_a_pr_merged_before_the_review_ended_is_not_tested_twice(self):
        text = (WORKFLOWS / "pipeline-post-merge.yml").read_text()
        body = text.split("def resolve(event", 1)[1].split("def main", 1)[0]
        held = body.split('run.get("woken_by_review")', 1)[1].split("return {", 2)[1]
        self.assertIn('"run_tests": "false"', held)
        self.assertLess(body.index('run.get("woken_by_review")'), body.index('"run_tests": "true"'))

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
        ns = resolver()
        error = ns["PostMergeError"]

        side = {"repo": {"full_name": "o/r"}}
        pr = {"state": "open", "draft": False, "title": "t", "labels": [], "number": 7,
              "user": {"login": "someone", "type": "User"}, "head": {**side, "sha": HEAD}, "base": {**side, "ref": "main"}}

        class Refusing:
            token = "a token"

            def __init__(self, code):
                self.code = code

            def request(self, method, path, body=None):
                if method == "GET":
                    return pr
                raise error(f"GitHub {method} {path}: HTTP {self.code}")

        ns["Git"] = lambda *_: SimpleNamespace(merged=lambda head: "a tree", changed=lambda tree: ["README.md"])
        ns["_review_refusal"] = lambda *_: None
        ns["_review_threads"] = lambda *_: ()
        with self.assertRaises(error) as caught:
            ns["_merge_open_pr"](pr, "/repos/o/r/pulls/7/merge", HEAD, Refusing(405), "o/r")
        self.assertTrue(str(caught.exception).startswith(ns["WAITING"]), caught.exception)
        for code in (403, 409, 422, 500):
            with self.subTest(code=code):
                with self.assertRaises(error) as other:
                    ns["_merge_open_pr"](pr, "/repos/o/r/pulls/7/merge", HEAD, Refusing(code), "o/r")
                self.assertFalse(str(other.exception).startswith(ns["WAITING"]), other.exception)


if __name__ == "__main__":
    unittest.main()
