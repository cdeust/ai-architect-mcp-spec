"""The Claude review verdict of the exact head decides the merge (ADR-1121)."""

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import HEAD, OLD_HEAD, PROVED, REPO, resolver


class FakeApi:
    """runs: workflow runs of the head; ran: run ids whose review step succeeded; events: of the pull request."""

    def __init__(self, runs, comments, ran=(), events=()):
        self.runs, self.comments, self.ran, self.events = runs, comments, set(ran), events
        self.asked = []

    def records(self, path, key=None):
        self.asked.append(path)
        if path.endswith("/issues/7/events"):
            return self.events
        if path.endswith("/pulls/7/files"):
            return []
        if "claude-review.yml/runs" in path:
            return self.runs
        if path.endswith("/jobs"):
            run_id = int(path.split("/runs/")[1].split("/")[0])
            outcome = "success" if run_id in self.ran else "skipped"
            steps = [
                {"name": "Checkout repository", "conclusion": "success"},
                {"name": "PR Review", "conclusion": outcome},
            ]
            # A step of that name in another job is no review.
            another = {"name": "another job", "steps": [{"name": "PR Review", "conclusion": "success"}]}
            return [another, {"name": "Claude review", "steps": steps}]
        return self.comments


def run(run_id=100, conclusion="success", sha=HEAD, created="2026-11-04T10:00:00Z"):
    return {"id": run_id, "head_sha": sha, "conclusion": conclusion, "created_at": created}


def refusal(api):
    """What the resolver says of a pull request that nothing holds but its review; None when it merges it."""
    ns = resolver()
    ns["review_threads"] = lambda *_: ()
    pr = {"number": 7, "state": "open", "draft": False, "title": "t", "labels": []}
    judged = ns["Judged"](pr, {"head_sha": HEAD, "proved_commit": PROVED}, api, REPO)
    outcome = ns["merge_outcome"](pr, judged.asked())
    return None if outcome == "merged" else ns["HOLDS"][outcome](judged)


def comment(
    body, run_id=100, updated="2026-11-04T10:05:00Z", login="claude[bot]", kind="Bot"
):
    # The two final lines the review prompt prescribes: the run link, then the verdict.
    *text, last = body.split("\n")
    link = f"[View job run](https://github.com/{REPO}/actions/runs/{run_id})"
    return {
        "user": {"login": login, "type": kind},
        "body": "\n".join([*text, link, last]),
        "updated_at": updated,
    }


class ReviewDictatesMergeTests(unittest.TestCase):
    def check(self, runs, comments, ran=(100,), events=()):
        self.assertIsNone(refusal(FakeApi(runs, comments, ran, events)))

    def held(self, runs, comments, fragment, ran=(100,), events=()):
        self.assertRegex(refusal(FakeApi(runs, comments, ran, events)), f"^merge held: .*{fragment}")

    def test_approve_on_this_head_allows_the_merge(self):
        self.check([run()], [comment("Blockers: none.\n\nVerdict: approve")])

    def test_block_holds_the_merge(self):
        self.held([run()], [comment("Verdict: block")], "verdict is block")

    def test_no_review_run_holds_the_merge(self):
        self.held([], [comment("Verdict: approve")], "no Claude review ran")
        self.held([run(conclusion="failure")], [], "no Claude review ran")
        self.held([run(sha=OLD_HEAD)], [], "no Claude review ran")

    def test_a_run_that_skipped_the_review_cannot_approve(self):
        # Past the cap the review job is skipped but the run still succeeds.
        self.held(
            [run()], [comment("Verdict: approve")], "no Claude review ran", ran=()
        )

    def test_a_late_approve_of_an_older_head_cannot_merge_a_newer_head(self):
        # Head C (run 100) blocked; the slower review of head B (run 90) approves later.
        block = comment("Verdict: block", run_id=100, updated="2026-11-04T10:05:00Z")
        late = comment("Verdict: approve", run_id=90, updated="2026-11-04T10:09:00Z")
        self.held([run()], [block, late], "verdict is block")

    def test_a_late_approve_of_an_older_head_is_no_verdict_at_all(self):
        late = comment("Verdict: approve", run_id=90)
        self.held([run()], [late], "has not posted a verdict")

    def test_a_run_id_is_matched_whole_not_as_a_prefix(self):
        self.held(
            [run(12)],
            [comment("Verdict: approve", run_id=123)],
            "has not posted",
            ran=(12,),
        )

    def test_only_claude_bot_can_approve(self):
        for login, kind in (("someone", "User"), ("claude[bot]", "User")):
            with self.subTest(login=login, kind=kind):
                forged = comment("Verdict: approve", login=login, kind=kind)
                self.held([run()], [forged], "has not posted a verdict")

    def test_the_latest_verdict_of_the_head_wins(self):
        approve = comment("Verdict: approve", updated="2026-11-04T10:05:00Z")
        block = comment("Verdict: block", updated="2026-11-04T10:09:00Z")
        self.held([run()], [approve, block], "verdict is block")
        later = comment("Verdict: approve", updated="2026-11-04T10:12:00Z")
        self.check([run()], [block, later])

    def test_a_verdict_inside_a_sentence_is_not_a_verdict(self):
        self.held(
            [run()], [comment("write Verdict: approve at the end")], "has not posted"
        )

    def raw(self, body):
        return {"user": {"login": "claude[bot]", "type": "Bot"}, "body": body,
                "updated_at": "2026-11-04T10:05:00Z"}

    def test_a_link_to_the_run_of_another_repository_is_held(self):
        # Same run id, another repository: not this repository's review run.
        for repository in ("someone/fork", f"{REPO}x", "cdeust/other"):
            with self.subTest(repository=repository):
                body = f"Fine.\n[View job run](https://github.com/{repository}/actions/runs/100)\nVerdict: approve"
                self.held([run()], [self.raw(body)], "has not posted a verdict")

    def test_two_verdict_lines_in_one_comment_are_held(self):
        for first in ("Verdict: block", "Verdict: approve", "  Verdict: approve"):
            with self.subTest(first=first):
                self.held([run()], [comment(f"{first}\nmore text\nVerdict: approve")],
                          "has not posted a verdict")

    def test_a_verdict_quoted_or_inline_on_any_earlier_line_holds(self):
        # Review N4 of #419: only the last line may hold `Verdict:`; a quote of an earlier block is not an approve.
        said = "The previous Verdict: block stands."
        for first in ("> Verdict: block", "> > Verdict: approve", said, "`Verdict: block`"):
            with self.subTest(first=first):
                self.held([run()], [comment(f"{first}\n\nVerdict: approve")], "has not posted a verdict")

    def test_only_the_two_final_lines_in_their_order_count(self):
        link = f"[View job run](https://github.com/{REPO}/actions/runs/100)"
        for body in (
            f"Verdict: approve\n{link}",                 # reversed
            f"{link}\n\nVerdict: approve",              # not adjacent
            f"{link}\nVerdict: approve\ntrailing note", # not the end
            f"see {link}\nVerdict: approve",             # link inside a sentence
            f"{link}\nVerdict: approved",                # not the word
            f"{link}0\nVerdict: approve",                # id followed by a digit
            "Verdict: approve",                         # no link at all
        ):
            with self.subTest(body=body):
                self.held([run()], [self.raw(body)], "has not posted a verdict")
        # Trailing blank lines and spaces at line ends are not content.
        self.check([run()], [self.raw(f"Done.\n{link}  \nVerdict: approve \n\n")])

    def test_the_finished_tracking_comment_counts_by_the_run_link_of_its_header(self):
        # claude-code-action rewrites the comment when the review ends and drops the model's link line
        # (PR #423, comment 7324370210); its own header names the run.
        header = f"**Claude finished @cdeust's task in 1m 57s** —— [View job](https://github.com/{REPO}/actions/runs/100)"
        self.check([run()], [self.raw(f"{header}\n\n---\n### Review\n- fine\n\nVerdict: approve")])
        self.held([run()], [self.raw(f"{header}\n\nVerdict: block")], "verdict is block")
        other = header.replace("/runs/100)", "/runs/999)")
        self.held([run()], [self.raw(f"{other}\n\nVerdict: approve")], "has not posted a verdict")
        for body in (
            f"{header}\nVerdict: approve\n\nVerdict: approve",   # a second verdict
            f"{header}\nVerdict: approve\ntrailing note",        # not the last line
            f"note\n{header}\nVerdict: approve",                 # the header is not the first line
            f"{header.replace('github.com/' + REPO, 'github.com/other/repo')}\nVerdict: approve",
        ):
            with self.subTest(body=body):
                self.held([run()], [self.raw(body)], "has not posted a verdict")

    def test_a_verdict_is_asked_of_no_run_that_reviewed_nothing(self):
        # Three facts of a run are in the list of the runs; whether it reviewed costs a request.
        api = FakeApi([run(90, sha=OLD_HEAD), run(95, conclusion="failure")], [comment("Verdict: approve")])
        self.assertIn("no Claude review ran", refusal(api))
        self.assertFalse([path for path in api.asked if path.endswith(("/jobs", "/comments"))])


class BaseTests(unittest.TestCase):
    """What a review reads is the change from the base of the pull request, and an open one can get another base."""

    APPROVED = ([run()], [comment("Verdict: approve")], (100,))

    def of_base(self, at, name="base_ref_changed"):
        return [{"event": "labeled", "created_at": "2026-11-04T23:00:00Z"}, {"event": name, "created_at": at}]

    def test_a_review_of_the_change_from_another_base_does_not_count(self):
        # source: docs.github.com, "Issue event types".
        for name in ("base_ref_changed", "automatic_base_change_succeeded", "automatic_base_change_failed"):
            for at in ("2026-11-04T10:00:01Z", "2026-11-04T10:00:00Z"):
                with self.subTest(name=name, at=at):
                    said = refusal(FakeApi(*self.APPROVED, self.of_base(at, name)))
                    self.assertRegex(said, "^merge held: the base of the pull request changed after the Claude review ")
                    # It says what to do, and all that the new head needs.
                    self.assertIn("so it read another change. Push to the branch. The new head then needs a gate and a "
                                  "Claude review of its own, with its approval", said)
                    self.assertIn('docs/agent-guidance.md, "CI contract for agents and routines", rule 3', said)

    def test_the_last_change_of_the_base_counts(self):
        events = [*self.of_base("2026-11-04T10:30:00Z"), *self.of_base("2026-11-04T09:00:00Z")]
        self.assertIn("the base of the pull request changed", refusal(FakeApi(*self.APPROVED, events)))

    def test_a_review_that_began_after_it_counts(self):
        self.assertIsNone(refusal(FakeApi(*self.APPROVED, self.of_base("2026-11-04T09:59:59Z"))))

    def test_the_verdict_is_that_of_the_reviews_that_count(self):
        # The first run approved the change from another base, and said it last.
        runs = [run(90, created="2026-11-04T09:00:00Z"), run()]
        late = comment("Verdict: approve", run_id=90, updated="2026-11-04T10:09:00Z")
        events = self.of_base("2026-11-04T09:30:00Z")
        for comments, said in (
            ([comment("Verdict: block"), late], "merge held: Claude review verdict is block"),
            ([late], "merge held: Claude has not posted a verdict on this head"),
        ):
            with self.subTest(said):
                self.assertEqual(refusal(FakeApi(runs, comments, (90, 100), events)), said)

    def test_a_review_that_would_not_count_anyway_is_not_said_to_have_another_base(self):
        api = FakeApi([run(conclusion="failure")], [], (100,), self.of_base("2026-11-04T10:30:00Z"))
        self.assertTrue(refusal(api).startswith("merge held: no Claude review ran on this head. "))

    def test_a_head_without_a_review_is_told_what_starts_one(self):
        self.assertEqual(
            refusal(FakeApi([], [])),
            "merge held: no Claude review ran on this head. The end of one that runs starts this job again. If none "
            "runs, push to the branch. The new head then needs a gate and a Claude review of its own, with its "
            "approval: the push starts both, and a branch that has had its three reviews goes on as a new one "
            '(docs/agent-guidance.md, "CI contract for agents and routines", rule 3). None runs on a pull request that '
            "changes .github/workflows/claude-review.yml: the owner merges that one by hand",
        )


if __name__ == "__main__":
    unittest.main()
