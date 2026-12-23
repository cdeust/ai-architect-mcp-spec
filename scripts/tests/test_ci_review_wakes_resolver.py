"""The review's completion wakes the resolver too, so the merge does not depend on
which of the review and the gate finishes first (ADR-1127)."""

from pathlib import Path
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
REPO = "cdeust/ai-architect-mcp-spec"
HEAD = "a" * 40


def resolver():
    text = (WORKFLOWS / "pipeline-post-merge.yml").read_text()
    source = text.split("          python3 -I - <<'PY'\n", 1)[1].split(
        "\n          PY", 1
    )[0]
    namespace = {"__name__": "resolver_test"}
    exec(compile(textwrap.dedent(source), "trusted_resolver", "exec"), namespace)
    return namespace


def review(**changes):
    run = {
        "name": "PR Review",
        "path": ".github/workflows/claude-review.yml",
        "event": "pull_request",
        "status": "completed",
        "conclusion": "success",
        "head_repository": {"full_name": REPO},
        "head_sha": HEAD,
    }
    return {**run, **changes}


class FakeApi:
    def __init__(self, pipelines):
        self.pipelines, self.paths = pipelines, []

    def records(self, path, key=None):
        self.paths.append(path)
        return self.pipelines


class ReviewWakesResolverTests(unittest.TestCase):
    def pipeline_of(self, source, pipelines):
        api = FakeApi(pipelines)
        return resolver()["_pipeline_of_review"](source, REPO, api), api

    def held(self, source, pipelines, message):
        ns = resolver()
        with self.assertRaises(ns["PostMergeError"]) as caught:
            ns["_pipeline_of_review"](source, REPO, FakeApi(pipelines))
        self.assertIn(message, str(caught.exception))

    def test_the_newest_successful_gate_of_the_head_is_the_source(self):
        runs = [{"id": 5, "head_sha": HEAD}, {"id": 9, "head_sha": HEAD}]
        found, api = self.pipeline_of(review(), runs)
        self.assertEqual(found["id"], 9)
        self.assertEqual(
            api.paths,
            [
                f"/repos/{REPO}/actions/workflows/gate.yml/runs"
                f"?head_sha={HEAD}&event=pull_request&status=success"
            ],
        )

    def test_a_gate_of_another_head_does_not_count(self):
        self.held(review(), [{"id": 9, "head_sha": "b" * 40}], "has not succeeded")

    def test_no_successful_gate_holds_the_merge(self):
        self.held(review(), [], "gate has not succeeded on this head")

    def test_a_review_that_failed_or_ran_elsewhere_is_refused(self):
        for change in (
            {"conclusion": "failure"},
            {"status": "in_progress"},
            {"event": "pull_request_target"},
            {"path": ".github/workflows/other.yml"},
        ):
            self.held(review(**change), [], "did not complete successfully")
        fork = review(head_repository={"full_name": "someone/Cortex"})
        self.held(fork, [], "head repository differs")

    def test_a_pr_merged_before_the_review_ended_is_not_tested_twice(self):
        text = (WORKFLOWS / "pipeline-post-merge.yml").read_text()
        body = text.split("def resolve(event", 1)[1].split("def main", 1)[0]
        held = body.split('run.get("woken_by_review")', 1)[1].split("return {", 2)[1]
        self.assertIn('"run_tests": "false"', held)
        self.assertLess(
            body.index('run.get("woken_by_review")'),
            body.index('"run_tests": "true"'),
        )

    def test_the_gate_the_review_and_the_pipeline_wake_the_resolver(self):
        caller = (WORKFLOWS / "pipeline-after-merge.yml").read_text()
        self.assertIn("workflows: [gate, PR Review, Pipeline]\n", caller)
        review_name = (WORKFLOWS / "claude-review.yml").read_text().splitlines()[0]
        self.assertEqual(review_name, "name: PR Review")
        gate = (WORKFLOWS / "gate.yml").read_text()
        self.assertIn("\nname: gate\n", gate)
        pipeline = (WORKFLOWS / "pipeline.yml").read_text()
        self.assertIn("\nname: Pipeline\n", pipeline)

    def test_a_pipeline_completion_is_mapped_to_the_gate_of_its_head(self):
        # Until the ruleset is applied, main requires the Pipeline's `merge` check: its
        # completion is the one event left after a PUT refused for it.
        wake = review(name="Pipeline", path=".github/workflows/pipeline.yml")
        found, _ = self.pipeline_of(wake, [{"id": 9, "head_sha": HEAD}])
        self.assertEqual(found["id"], 9)
        self.held(wake, [], "gate has not succeeded on this head")
        # A name that does not go with its path is neither.
        for name, path in (("Pipeline", ".github/workflows/claude-review.yml"),
                           ("PR Review", ".github/workflows/pipeline.yml"),
                           ("Other", ".github/workflows/pipeline.yml")):
            with self.subTest(name=name, path=path):
                self.held(review(name=name, path=path), [], "did not complete successfully")

    def test_a_merge_refused_for_a_pending_required_check_is_held(self):
        ns = resolver()
        error = ns["PostMergeError"]

        class Refusing:
            def __init__(self, code):
                self.code = code

            def request(self, method, path, body=None):
                assert method == "PUT"
                raise error(f"GitHub PUT {path}: HTTP {self.code}")

            def records(self, path, key=None):
                assert path == "/repos/o/r/pulls/7/files"
                return [{"filename": "README.md"}]

        pr = {"state": "open", "draft": False, "title": "t", "labels": [], "number": 7,
              "user": {"login": "someone", "type": "User"}, "changed_files": 1}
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
