"""The Claude review of the exact head decides the merge (ADR-1121), read from the runs of the default branch's file and
from no comment (docs/design/reviews-of-any-size.md). What the reviews say together is proved in rattle/review_hold."""

from itertools import product
from pathlib import Path
import re
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import (
    BRANCH,
    HEAD,
    OLD_HEAD,
    REPO,
    START,
    VERDICT_AS_WRITTEN,
    WORKFLOWS,
    FakeGitHub,
    PlayedGit,
    passed_over,
    request_run,
    resolver,
    review_job,
    review_run,
    verdict_job,
)

NO_VERDICT = "the last Claude review of this head gave no verdict. Run it again"
OTHER_BASE = "the last Claude review of this head read it from another base. Run it again"
NONE_RAN = "no Claude review ran on this head"
BLOCKS = "Claude review verdict is block"
OF_ANOTHER = "a Claude review of another head of this pull request was made since the last one"
OTHER = "9" * 40
APPROVE, BLOCK = [verdict_job("approve")], [verdict_job("block")]
NS = resolver()


def refusal(api, start=START):
    """What the resolver says of a pull request that nothing holds but its review; None when it merges it."""
    judged = NS["Judged"](api.pr, api, PlayedGit(start=start))
    outcome = NS["merge_outcome"](api.pr, judged.asked())
    return None if outcome == "merged" else NS["HOLDS"][outcome](judged)


def run(run_id=100, head=HEAD, **changes):
    return review_run(run_id, head, **changes)


class ReviewDictatesMergeTests(unittest.TestCase):
    def check(self, runs, jobs, **has):
        api = FakeGitHub(reviews=runs, jobs_of=jobs, **has)
        self.assertIsNone(refusal(api))
        return api

    def held(self, runs, jobs, said, start=START, **has):
        self.assertEqual(refusal(FakeGitHub(reviews=runs, jobs_of=jobs, **has), start)[: len(said) + 12], f"merge held: {said}")

    def test_approve_on_this_head_allows_the_merge(self):
        self.check([run()], {100: APPROVE})

    def test_block_holds_the_merge(self):
        self.held([run()], {100: BLOCK}, BLOCKS)

    def test_no_review_of_this_head_holds_the_merge(self):
        self.held([], {}, NONE_RAN)
        self.held([run(head=OLD_HEAD)], {100: APPROVE}, NONE_RAN)
        self.held([review_run(100, branch="another")], {100: APPROVE}, NONE_RAN)

    def test_a_run_that_made_no_review_cannot_approve(self):
        budget, writer = review_job("Claude review budget"), review_job("Claude review input")
        unmade = review_job(VERDICT_AS_WRITTEN, "skipped")
        for name, jobs in {
            "nothing ran": [],
            "the budget failed": [review_job("Claude review budget", "failure"), *passed_over()[1:]],
            "the writer of the input failed": [budget, review_job("Claude review input", "failure"), unmade],
            "a session failed": [budget, writer, review_job("Claude review (1 of 1)", "failure"), unmade],
            "it published nothing": [budget, writer, verdict_job()],
            "its steps are unknown": [budget, writer, review_job("Claude review verdict", steps=None)],
            "a session names itself": [budget, writer, verdict_job("approve", name="Claude review (1 of 1)")],
        }.items():
            with self.subTest(name):
                self.held([run()], {100: jobs}, NO_VERDICT)

    def test_a_run_passed_over_on_purpose_says_nothing(self):
        fork = [review_job("Claude review budget", "skipped"), *passed_over()[1:]]
        for name, jobs in {"by its budget": passed_over(), "asked by a fork": fork}.items():
            with self.subTest(name):
                self.held([run()], {100: jobs}, NONE_RAN)
                self.check([run(100), run(101)], {100: APPROVE, 101: jobs})
                self.held([run(100), run(101)], {100: BLOCK, 101: jobs}, BLOCKS)

    def test_no_run_a_pull_request_can_make_approves(self):
        for change in (
            {"event": "pull_request"},
            {"head_branch": BRANCH},
            {"path": ".github/workflows/other.yml"},
            {"display_title": f"PR Review {BRANCH} {HEAD}\n"},
            {"display_title": f"PR Review of {BRANCH} {HEAD}"},
            {"display_title": None},
        ):
            with self.subTest(change):
                self.held([run(**change)], {100: APPROVE}, NONE_RAN)

    def test_the_last_review_decides_and_no_older_one_stands_in_for_it(self):
        jobs = {100: APPROVE, 101: BLOCK, 102: passed_over()}
        self.held([run(100), run(101), run(102)], jobs, BLOCKS)
        jobs[103] = APPROVE
        self.check([run(103), run(100), run(101), run(102)], jobs)
        jobs[104] = [review_job("Claude review budget"), review_job("Claude review input", "failure")]
        self.held([run(103), run(100), run(104), run(101), run(102)], jobs, NO_VERDICT)

    def test_any_number_of_runs_after_an_approval_leaves_it_or_takes_its_place(self):
        for count in (1, 40):
            later = [run(200 + n) for n in range(count)]
            jobs = {100: APPROVE, **{row["id"]: passed_over() for row in later}}
            with self.subTest(count=count):
                self.check([run(100), *later], jobs)
                for place in (0, count - 1):
                    self.held([run(100), *later], {**jobs, 200 + place: []}, NO_VERDICT)

    def test_an_older_run_that_was_started_again_counts_beside_the_last_one(self):
        again = run(100, run_attempt=2, run_started_at="2026-12-03T00:00:00Z")
        runs = [again, run(101)]
        self.held(runs, {100: [*BLOCK, verdict_job("approve", attempt=2)], 101: BLOCK}, BLOCKS)
        self.held(runs, {100: [*APPROVE, verdict_job("block", attempt=2)], 101: APPROVE}, BLOCKS)
        self.check(runs, {100: [*BLOCK, verdict_job("approve", attempt=2)], 101: APPROVE})
        # Both must give a verdict, and on the diff the merge has.
        for jobs, why in (([], NO_VERDICT), ([verdict_job("approve", attempt=2, base=OTHER)], OTHER_BASE)):
            self.held(runs, {100: [*APPROVE, *jobs], 101: APPROVE}, why)
        self.held(runs, {100: [verdict_job("approve", attempt=2)], 101: []}, NO_VERDICT)
        started = {(100, 1): "2026-12-02T00:00:00Z"}
        api = self.check(runs, {100: [*APPROVE, *passed_over(2)], 101: APPROVE}, started=started)
        self.assertEqual(len(api.asked), len(set(api.asked)), "each thing is asked for once")

    def test_the_last_attempt_of_a_run_decides(self):
        first, second = verdict_job("approve"), verdict_job("block", attempt=2)
        again = run(run_attempt=2)
        self.held([again], {100: [first, second]}, BLOCKS)
        self.held([again], {100: [second, first]}, BLOCKS)
        # The second attempt gave none: GitHub skipped the job, or cancelled the run before it was there.
        budget = "Claude review budget"
        self.held([again], {100: [first, review_job(budget), review_job(VERDICT_AS_WRITTEN, "skipped", 2)]}, NO_VERDICT)
        self.held([again], {100: [first, review_job(budget, "cancelled", 2)]}, NO_VERDICT)

    def test_an_attempt_passed_over_leaves_what_the_run_said_before(self):
        # Run 100 approves and run 101, asked with the label, blocks. The label is taken off and 101 is started again:
        # its budget finds a head already reviewed.
        again = run(101, run_attempt=2, run_started_at="2026-12-03T00:00:00Z")
        runs, started = [run(100), again], {(101, 1): "2026-12-02T01:00:00Z"}
        over = passed_over(2)
        for name, last in {"by its budget": over, "asked by a fork": [review_job("Claude review budget", "skipped", 2)]}.items():
            with self.subTest(name):
                self.held(runs, {100: APPROVE, 101: [*BLOCK, *last]}, BLOCKS, started=started)
                self.held(runs, {100: APPROVE, 101: [*last, *BLOCK]}, BLOCKS, started=started)
                self.check(runs, {100: BLOCK, 101: [*APPROVE, *last]}, started=started)
        # What stands is the attempt before: its verdict, the diff it read, and that it gave none.
        other = [verdict_job("approve", base=OTHER)]
        self.held(runs, {100: APPROVE, 101: [*other, *over]}, OTHER_BASE, started=started)
        failed = [review_job("Claude review budget"), review_job("Claude review input", "failure")]
        self.held(runs, {100: APPROVE, 101: [*failed, *over]}, NO_VERDICT, started=started)
        # Started again and reviewed again, it says the last thing; and none made is none.
        self.check(runs, {100: APPROVE, 101: [*BLOCK, verdict_job("approve", attempt=2)]})
        self.check(runs, {100: APPROVE, 101: [*passed_over(), *over]})
        self.held([again], {101: [*passed_over(), *over]}, NONE_RAN)

    def test_any_number_of_attempts_passed_over_leaves_the_last_review(self):
        for count in (1, 40):
            again = run(101, run_attempt=count + 1, run_started_at="2026-12-03T00:00:00Z")
            over = [one for n in range(count) for one in passed_over(n + 2)]
            with self.subTest(count=count):
                jobs = {100: APPROVE, 101: [*BLOCK, *over]}
                self.held([run(100), again], jobs, BLOCKS, started={(101, 1): "2026-12-02T01:00:00Z"})

    def test_the_review_started_last_is_not_the_run_started_last(self):
        # Run 101 approves; run 100 is started again and blocks; then 101 is started again and passed over.
        older = run(100, run_attempt=2, run_started_at="2026-12-03T00:00:00Z")
        newer = run(101, run_attempt=2, run_started_at="2026-12-04T00:00:00Z")
        over = passed_over(2)
        jobs = {100: [*APPROVE, verdict_job("block", attempt=2)], 101: [*APPROVE, *over]}
        self.held([older, newer], jobs, BLOCKS, started={(101, 1): "2026-12-02T01:00:00Z"})
        # Run 100 blocked before run 101 approved: starting it again only to be passed over does not make it the last.
        started = {(100, 1): "2026-12-02T00:00:00Z"}
        self.check([older, run(101)], {100: [*BLOCK, *over], 101: APPROVE}, started=started)

    def test_an_attempt_that_starts_while_the_runs_are_read_is_no_approval(self):
        # The run had ended when GitHub listed it, and was started again before its jobs were read.
        jobs = [*APPROVE, review_job("Claude review budget", None, 2)]
        self.held([run()], {100: jobs}, NO_VERDICT, started={(100, 2): "2026-12-03T00:00:00Z"})

    def merges(self, history, heads=None):
        """Whether the resolver merges after these attempts, one a minute: each a run, whether all its jobs ran or one
        session again, and what it said. `heads` names the runs that reviewed another head."""
        jobs, started, listed = {}, {}, {}
        for minute, (run_id, again, did) in enumerate(history):
            attempt = sum(1 for known, _ in started if known == run_id) + 1
            started[run_id, attempt] = f"2026-12-02T00:{minute:02d}:00Z"
            if not again:
                listed[run_id] = f"2026-12-02T00:{minute:02d}:09Z"
            made = [review_job("Claude review budget", attempt=attempt, started_at=listed[run_id])]
            made += {"over": passed_over(attempt)[1:], "none": []}.get(did, [verdict_job(did, attempt=attempt)])
            jobs.setdefault(run_id, []).extend(made)
        newest = dict(sorted(started))  # the number of the last attempt of each run
        rows = [
            run(one, (heads or {}).get(one, HEAD), run_attempt=n, run_started_at=started[one, n])
            for one, n in newest.items()
        ]
        return refusal(FakeGitHub(reviews=rows, jobs_of=jobs, started=started)) is None

    @staticmethod
    def expected(history, heads=None):
        """The merge, from the whole history: the last review of each run, but those a later budget had listed."""
        last, budget = {}, {}
        for moment, (run_id, again, did) in enumerate(history):
            budget[run_id] = budget[run_id] if again else moment
            if did != "over":
                last[run_id] = moment, budget[run_id], did
        own = [run_id for run_id in last if (heads or {}).get(run_id, HEAD) == HEAD]
        left = [
            did
            for run_id, (moment, _, did) in last.items()
            if not any(other != run_id and at > moment for other, (_, at, _) in last.items())
        ]
        return bool(own) and last[max(own)][2] == "approve" and set(left) == {"approve"}

    def histories(self, length, words):
        """Every history of so many attempts. One session of a run is started again only where the run had one."""
        known = [[]]
        for _ in range(length):
            longer = []
            for history in known:
                runs = sorted({run_id for run_id, _, _ in history})
                last = {run_id: did for run_id, _, did in history}
                for run_id, again in product([*runs, 100 + len(runs)], (False, True)):
                    if not again or last.get(run_id, "over") != "over":
                        longer += [[*history, (run_id, again, did)] for did in words if not again or did != "over"]
            known = longer
        return known

    def test_every_history_of_four_attempts(self):
        """The head merges when the last review of its last run approves, and so does every review no other was given."""
        words = ("approve", "block", "none", "over")
        for history in self.histories(4, ("approve", "block", "over")) + self.histories(3, words):
            expected = self.expected(history)
            if self.merges(history) != expected:
                self.fail(f"{history}: merged is not {expected}")

    def test_every_history_of_two_heads(self):
        for history in self.histories(3, ("approve", "block", "none", "over")):
            for heads in ({100: OLD_HEAD}, {101: OLD_HEAD}, {100: OLD_HEAD, 101: OLD_HEAD}):
                expected = self.expected(history, heads)
                if self.merges(history, heads) != expected:
                    self.fail(f"{history} {heads}: merged is not {expected}")

    def test_a_blocker_found_by_the_run_of_an_older_head_after_the_last_review_holds_the_merge(self):
        older = {100: OLD_HEAD}
        told = [(100, False, "approve"), (101, False, "approve"), (100, True, "block")]
        self.assertFalse(self.merges(told, older))
        # One more review of this head is given what was found, and decides.
        self.assertTrue(self.merges([*told, (102, False, "approve")], older))
        # Found before the last review, it was given to it.
        self.assertTrue(self.merges([told[0], told[2], told[1]], older))
        again = run(100, OLD_HEAD, run_attempt=2, run_started_at="2026-12-03T00:00:00Z")
        kept = review_job("Claude review budget", attempt=2, started_at="2026-12-02T00:00:00Z")
        jobs = {100: [kept, verdict_job("block", attempt=2)], 101: APPROVE}
        self.held([again, run(101)], jobs, OF_ANOTHER)
        self.held([{**again, "status": "in_progress", "conclusion": None}, run(101)], {**jobs, 100: [kept]}, OF_ANOTHER)
        # A budget of the same second may have come first: it is not said to have listed that review.
        at_once = review_job("Claude review budget", started_at=again["run_started_at"])
        self.held([again, run(101)], {**jobs, 101: [at_once, *APPROVE]}, OF_ANOTHER)

    def test_of_the_same_head_two_runs_started_again_must_both_approve(self):
        # Neither was given what the other found: the one that answers last does not speak for the one before it.
        told = [(100, False, "approve"), (101, False, "approve"), (102, False, "approve"), (100, True, "block")]
        self.assertFalse(self.merges([*told, (101, True, "approve")]))
        self.assertTrue(self.merges([*told[:3], (100, True, "approve"), (101, True, "approve")]))

    def test_two_verdicts_at_once_are_none(self):
        self.held([run()], {100: [verdict_job("approve", "block")]}, NO_VERDICT)

    def test_a_verdict_on_another_diff_of_this_head_does_not_count(self):
        # The pull request went to a branch that holds most of it while its review was made, then back to main.
        self.held([run()], {100: [verdict_job("approve", base=OTHER)]}, OTHER_BASE)
        self.held([run()], {100: APPROVE}, OTHER_BASE, start=OTHER)
        for name in ("Claude review verdict", VERDICT_AS_WRITTEN, f"Claude review verdict of the diff from {START} {START}"):
            with self.subTest(name):
                self.held([run()], {100: [verdict_job("approve", name=name)]}, OTHER_BASE)
        self.held([run(100), run(101)], {100: APPROVE, 101: [verdict_job("approve", base=OTHER)]}, OTHER_BASE)

    def test_a_review_of_this_head_that_has_not_ended_is_waited_for(self):
        self.held([run(100), run(101, status="in_progress", conclusion=None)], {100: APPROVE}, "a Claude review of this head has")
        # The queue of the branch lets one review of a pull request run at a time: another one starts after this one.
        self.held([run(100), run(101, OLD_HEAD, status="queued", conclusion=None)], {100: APPROVE, 101: []}, OF_ANOTHER)
        self.check([run(101), run(100, OLD_HEAD, status="queued", conclusion=None)], {101: APPROVE, 100: []})

    def test_what_is_read_does_not_grow_with_the_reviews_of_others(self):
        read = []
        for count in (0, 2500):
            others = [review_run(1000 + number, branch="other") for number in range(count)]
            left = {row["id"]: "claude-review-of-70" for row in others}
            read.append(self.check([run(), *others], {100: APPROVE}, left=left).asked)
        self.assertEqual(read[0], read[1])
        actions = f"/repos/{REPO}/actions"
        asked = f"{actions}/workflows/claude-review-request.yml/runs?event=pull_request&head_sha={HEAD}"
        reads = [asked, f"{actions}/artifacts?name=claude-review-of-7", f"{actions}/runs/100"]
        self.assertEqual(read[0], [*reads, f"{actions}/runs/100/jobs?filter=all", "/graphql"])

    def test_the_last_request_of_the_head_is_waited_for_until_a_run_answers_it(self):
        one, two = "claude-review-asked-by-900-1", "claude-review-asked-by-901-1"
        asked, since = request_run(900), request_run(901)
        for name, requests, left, waits in (
            ("it runs", [request_run(900, status="in_progress")], {}, True),
            ("its review has no machine yet, or got none", [asked], {}, True),
            ("a run answers it, and reviews nothing", [asked], {101: one}, False),
            ("it was started again", [request_run(900, run_attempt=2)], {101: one}, True),
            ("another one came after", [asked, since], {101: one}, True),
            ("in the other order", [since, asked], {101: one}, True),
            ("the last has its answer", [asked, since], {101: two}, False),
            ("it is of another branch", [request_run(900, head_branch="other")], {}, False),
            ("it is a stranger's", [request_run(900, head_repository={"full_name": "someone/x"})], {}, False),
            ("the stranger's repository is gone", [request_run(900, head_repository=None)], {}, False),
        ):
            with self.subTest(name):
                jobs = {100: APPROVE, 101: passed_over()}
                said = refusal(FakeGitHub(reviews=[run(100), run(101)], jobs_of=jobs, left={101: None, **left}, requests=requests))
                self.assertEqual("has no review yet" in (said or ""), waits)
                self.assertEqual(said is None, not waits)

    def test_a_review_that_failed_before_it_filed_itself_does_not_leave_the_one_before_it_to_decide(self):
        # The label asks for one more review; its run answers the request, then its budget cannot be read.
        failed = [review_job("Claude review budget", "failure"), *passed_over()[1:]]
        has = {"left": {101: "claude-review-asked-by-900-1"}, "requests": [request_run(900)]}
        self.held([run(100), run(101)], {100: APPROVE, 101: failed}, NO_VERDICT, **has)

    def test_a_run_that_answers_and_files_itself_is_waited_for(self):
        has = {"left": {100: "claude-review-asked-by-900-1"}, "requests": [request_run(900)]}
        self.held([run(100, status="in_progress"), run(101)], {}, "a Claude review of this head has not ended", **has)

    def test_a_run_of_another_kind_that_leaves_the_name_of_a_review_says_nothing(self):
        forged = run(101, event="pull_request", head_branch=BRANCH)
        self.held([forged], {101: APPROVE}, NONE_RAN)
        self.check([run(), forged], {100: APPROVE, 101: BLOCK})
        # Nor does it answer the last request, whose review has no machine yet.
        has = {"left": {101: "claude-review-asked-by-900-1"}, "requests": [request_run(900)]}
        for other in (forged, run(101, head_branch="other"), run(101, path=".github/workflows/x.yml"), run(101, head="b" * 40)):
            with self.subTest(other=str(other)[:80]):
                self.held([run(), other], {100: APPROVE, 101: passed_over()}, "the last request for a Claude review", **has)

    def test_an_artifact_that_names_no_run_is_refused(self):
        for given in (None, {}, {"id": None}, {"id": True}):
            api = FakeGitHub(reviews=[])
            api.records = lambda path, key=None, given=given: iter([{"workflow_run": given}] if key == "artifacts" else [])
            with self.subTest(given=given), self.assertRaisesRegex(NS["PostMergeError"], "names no run"):
                refusal(api)

    def test_each_hold_of_the_table_has_its_words(self):
        table = (WORKFLOWS.parent / "claude-review/review-hold.table.tsv").read_text().splitlines()
        answers = {line.split("\t")[-1] for line in table if line.startswith("hold\t")} - {"hold"}
        verdict = next(module for module in NS.modules if module.__name__ == "claude_verdict")
        self.assertEqual(answers, {verdict.FREE, *verdict.HOLDS})

    def test_a_head_without_a_review_is_told_what_starts_one(self):
        self.assertEqual(
            refusal(FakeGitHub(reviews=[])),
            "merge held: no Claude review ran on this head. The run of its request (claude-review-request.yml) says why. A "
            "pull request that was turned to main after it was opened has none: merge main into the branch, or push to it. "
            "A branch that has had its three reviews goes on as a new one (docs/agent-guidance.md, "
            '"CI contract for agents and routines", rule 3)',
        )
        self.assertTrue((WORKFLOWS / "claude-review-request.yml").is_file())
        waits = refusal(FakeGitHub(reviews=[], requests=[request_run(900)]))
        [name] = re.findall(r"\((\.github/workflows/[a-z-]+\.yml)\)", waits)
        self.assertTrue((WORKFLOWS.parents[1] / name).is_file())

    def test_the_jobs_read_are_those_of_the_review(self):
        flow = (WORKFLOWS / "claude-review.yml").read_text()
        for name in (NS["BUDGET_JOB"], NS["INPUT_JOB"], VERDICT_AS_WRITTEN):
            self.assertIn(f"    name: {name}\n", flow)
        self.assertEqual(NS["VERDICT_BASE"].fullmatch(verdict_job("approve")["name"])[1], START)
        self.assertIn("      base: ${{ steps.diff.outputs.base }}\n", flow)

    def test_no_comment_is_read(self):
        self.assertNotIn("/comments", NS.source())
        # None of its files names the app. The budget of the reviews asks who opened the pull request, and nothing here does.
        named = [module.__name__ for module in NS.modules if "claude[bot]" in Path(module.__file__).read_text()]
        self.assertEqual(named, [])


if __name__ == "__main__":
    unittest.main()
