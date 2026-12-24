"""Who tests the commit that a merge gives main (.github/claude-review/resolver.py, rattle/merge_hold, section `after`).

A run that merges tests what it merged. When it stops between the two, GitHub starts it again and finds the pull request
merged: a green run that tests nothing would then be all that main has of that commit.
"""

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import (
    HEAD,
    MADE,
    MERGED,
    OLD_HEAD,
    REPO,
    FakeGitHub,
    attempt,
    event,
    gate_run,
    resolver,
    review_run,
)

TESTS = "Test the confirmed protected merge commit"
HAS_A_PUSH = "An exact-SHA main push Pipeline already exists"
BY_THE_MERGE = "Another run merged it, and tests the merge commit"


def push(**changes):
    run = {
        "event": "push",
        "head_sha": MERGED,
        "path": ".github/workflows/pipeline.yml",
        "head_branch": "main",
        "status": "completed",
        "conclusion": "success",
    }
    return {**run, **changes}


def merged(**given):
    """A GitHub whose pull request was merged before the run asks."""
    api = FakeGitHub(**given)
    api.pr.update(MADE)
    return api


class MergeIsTestedTests(unittest.TestCase):
    def of(self, api, source=None, started_again=False):
        if started_again and not api.spans:
            # Its first attempt ended before the merge, which another run made.
            api.spans = [("2026-12-24T01:15:00Z", "2026-12-24T01:15:09Z")]
        result = resolver()["resolve"](event(source or gate_run()), REPO, api, attempt(2 if started_again else 1))
        self.assertEqual((result["tested_sha"], result["pr_number"]), (MERGED, "7"))
        self.assertEqual(result["run_tests"], "true" if result["reason"] == TESTS else "false")
        return result["reason"]

    def test_the_run_that_merges_tests_and_asks_for_no_push(self):
        for source in (gate_run(), review_run()):
            for started_again in (False, True):
                with self.subTest(source["name"], started_again=started_again):
                    api = FakeGitHub()
                    asked, records = [], api.records
                    api.records = lambda path, key=None: (asked.append(path), records(path, key))[1]
                    self.assertEqual(self.of(api, source, started_again), TESTS)
                    self.assertEqual(len(api.writes), 1)
                    self.assertFalse([path for path in asked if "pipeline.yml" in path])

    def test_a_run_that_merged_and_stopped_tests_once_it_is_started_again(self):
        for source in (gate_run(), review_run()):
            with self.subTest(source["name"]):
                api = FakeGitHub()
                request = api.request
                calls = []

                def stops(method, path, body=None):
                    calls.append(method)
                    if calls.count("PUT") == 1 and method == "GET":
                        raise OSError("the machine is gone")
                    return request(method, path, body)

                api.request = stops
                with self.assertRaises(OSError):
                    self.of(api, source)
                self.assertEqual(len(api.writes), 1)
                api.request = request
                self.assertEqual(self.of(api, source, started_again=True), TESTS)
                # It merges nothing more.
                self.assertEqual(len(api.writes), 1)

    def test_what_ends_after_the_merge_and_is_no_gate_tests_nothing_again(self):
        """The run that the gate woke merged it, and tests. Two suites of one commit would wait for each other."""
        for source in (review_run(), gate_run(name="Pipeline", path=".github/workflows/pipeline.yml")):
            with self.subTest(source["name"]):
                self.assertEqual(self.of(merged(), source), BY_THE_MERGE)

    def test_a_merge_by_hand_that_no_push_tests_is_tested(self):
        """The push of a person's merge starts a run of main, which can be cancelled, or which the message turns off."""
        for source in (gate_run(), review_run(), gate_run(name="Pipeline", path=".github/workflows/pipeline.yml")):
            for by in ({"login": "someone"}, None):
                for pushes in ([], [push(conclusion="cancelled")]):
                    api = merged(pushes=pushes)
                    api.pr["merged_by"] = by
                    with self.subTest(source["name"], by=by, pushes=len(pushes)):
                        self.assertEqual(self.of(api, source), TESTS)

    def test_a_push_that_tests_it_or_has_is_enough(self):
        for status in ("queued", "in_progress", "waiting", "pending", "requested"):
            with self.subTest(status):
                api = merged(pushes=[push(status=status, conclusion=None)])
                self.assertEqual(self.of(api, started_again=True), HAS_A_PUSH)
        for conclusion in ("success", "failure"):
            with self.subTest(conclusion):
                api = merged(pushes=[push(conclusion="cancelled"), push(conclusion=conclusion)])
                self.assertEqual(self.of(api, started_again=True), HAS_A_PUSH)
                self.assertEqual(self.of(api, review_run()), HAS_A_PUSH)

    def test_a_push_that_says_nothing_of_it_leaves_it_to_this_run(self):
        for name, change in {
            **{
                it: {"conclusion": it} for it in ("cancelled", "skipped", "timed_out", "startup_failure", "stale", None)
            },
            "a status that GitHub does not name": {"status": "other", "conclusion": None},
            "one that waits and has said": {"status": "other"},
            "another commit": {"head_sha": HEAD},
            "another branch": {"head_branch": "release"},
            "another workflow": {"path": ".github/workflows/other.yml"},
            "no push": {"event": "workflow_dispatch"},
        }.items():
            for started_again in (False, True):
                with self.subTest(name, started_again=started_again):
                    self.assertEqual(self.of(merged(pushes=[push(**change)]), started_again=started_again), TESTS)

    def test_a_merge_that_github_does_not_confirm_is_a_fault_of_the_run(self):
        """What GitHub answers to the request, then what it says of the pull request. The request names the head that
        was judged, and the commit that is tested is the one that both answers give."""
        confirmed = {"merged": True, "sha": MERGED}
        said = {"merged": True, "merge_commit_sha": MERGED}
        for name, answer, after, cause in (
            ("no merge", {**confirmed, "merged": False}, said, "^GitHub did not confirm a completed merge$"),
            ("no commit", {**confirmed, "sha": None}, said, "^GitHub did not return a full commit SHA$"),
            ("still open", confirmed, {**said, "merged": False}, "^PR does not confirm the returned merge commit$"),
            ("another commit", confirmed, {**said, "merge_commit_sha": HEAD}, "^PR does not confirm the returned"),
            ("another head", confirmed, {**said, "head": {"sha": OLD_HEAD}}, "^PR does not confirm the returned"),
            ("another base", confirmed, {**said, "base": {"ref": "next"}}, "^PR does not confirm the returned"),
        ):
            with self.subTest(name):
                api = FakeGitHub()
                request = api.request

                def answers(method, path, body=None):
                    given = request(method, path, body)
                    if method != "PUT":
                        return given
                    api.pr.update(after)
                    return answer

                api.request = answers
                with self.assertRaisesRegex(Exception, cause) as raised:
                    self.of(api)
                # The commit is there, so the run must not end green as one that waits.
                self.assertEqual(type(raised.exception).__name__, "PostMergeError")
                self.assertEqual([body for *_, body in api.writes], [{"sha": HEAD, "merge_method": "squash"}])

    def test_a_merge_without_its_commit_is_a_fault_of_the_run(self):
        api = merged()
        api.pr["merge_commit_sha"] = None
        with self.assertRaisesRegex(Exception, "^GitHub did not return a full commit SHA$"):
            self.of(api)

    def test_a_pull_request_merged_at_another_head_is_not_this_run_s(self):
        api = merged()
        api.pr["head"]["sha"] = OLD_HEAD
        with self.assertRaisesRegex(Exception, "^merge held: no pull request of this repository into main has this head"):
            self.of(api)


if __name__ == "__main__":
    unittest.main()
