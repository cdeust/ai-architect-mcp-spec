"""What a run that is started again takes for the merge of an earlier attempt (docs/design/proved-ci-decisions.md, "The
commit of a merge is tested, whoever stops"), and what it takes for the end of the run that woke it.

An attempt names the pull request that it merged. One whose machine was lost, or that was cut, names none, and what a
job merged while it ran can be the merge that another run asked for: GitHub makes one late whose request it answered
with a 502. That other run came for pull request 3 here, and the one that is played for 7."""

import contextlib
import io
from pathlib import Path
import re
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import (
    HEAD,
    LOST,
    MADE,
    MERGED,
    NEVER,
    PR,
    REPO,
    RESOLVER_RUN,
    attempt,
    event,
    gate_run,
    resolver,
    review_run,
)
from test_ci_review_wakes_resolver import (
    CHECK,
    FAILED,
    MERGED_7,
    NAMED,
    NAMES_7,
    NAMES_ITS,
    NOW,
    RUNS,
    Github,
    gate,
    head_of,
    pipeline,
)

THREE, THEIRS, LATE = "1" * 40, "5" * 40, "2026-12-24T02:05:20Z"
SPAN = ("2026-12-24T02:05:12Z", "2026-12-24T02:05:25Z")
# When nothing says whose merge it was that this run could have made.
UNSURE = (
    "nothing says what an attempt of this run merged before it was cut: a job merged #3 meanwhile, for this run or, "
    "late, for another one. Still open: #7. Start the last Pipeline of #7 again: its end judges it anew. The merge "
    "commit of #3 is tested by the run that asked for that merge; where there is none, start the last gate of #3 again "
    "too"
)
MERGE_7 = "PUT", f"/repos/{REPO}/pulls/{PR}/merge"


def late_merge(**changes):
    """Pull request 3, which GitHub merged while the run that is played had the group of the merges."""
    of = {"number": 3, "merged_at": LATE, "merge_commit_sha": THEIRS, "head": head_of("feat/y", THREE)}
    return {**MADE, **of, **changes}


def still_open(number, **changes):
    """One that nobody merged."""
    nothing = {"state": "open", "merged": False, "merged_at": None, "merged_by": None, "merge_commit_sha": None}
    return {**nothing, "number": number, **changes}


class Played(unittest.TestCase):
    # What holds a merge is of no matter here, unless the reviews are what is read.
    reads_the_reviews = False

    def github(self, *others, seven=None, first=False, gates=(), kind=Github):
        """One with the gates of 7 and of 3, and these pull requests, before 7 if `first`. `seven` is what became of
        7."""
        api = kind([gate_run(id=5), gate(3, 4, head_branch="feat/y", head_sha=THREE), *gates])
        for one in others:
            api.another(**one)
        api.pr.update(seven or {})
        api.pulls = api.pulls[1:] + api.pulls[:1] if first else api.pulls
        return api

    def ends(self, waker, api, number=1):
        """How the attempt of this number ends: the pull request that it gives the next jobs, or the error; and what it
        wrote on its job."""
        self.ns = resolver()
        if not self.reads_the_reviews:
            self.ns["let_in"] = lambda *_: None
        if waker["id"] not in api.reviews and waker["id"] not in [run["id"] for run in api.gate_runs]:
            api.gate_runs.append(waker)
        with contextlib.redirect_stdout(io.StringIO()) as out:
            try:
                given = self.ns["resolve"](event(waker), REPO, api, attempt(number))
                return (given["pr_number"], given["tested_sha"], given["run_tests"]), out.getvalue()
            except (self.ns["PostMergeError"], OSError) as error:
                return error, out.getvalue()

    def is_red(self, error, said):
        """It ends red, and is no refusal of GitHub: a person looks."""
        self.assertEqual((str(error), type(error)), (said, self.ns["PostMergeError"]))


class Answers(Github):
    """The same, which gives this answer to a request to merge."""

    answer = {"merged": True, "sha": MERGED}

    def request(self, method, path, body=None):
        given = super().request(method, path, body)
        return self.answer if method == "PUT" else given


class WhatAnAttemptSays(Played):
    def silent_after_the_merge(self, answer):
        """A GitHub that gives no other answer once it has given that one."""
        api = self.github(kind=Answers)
        api.answer, request = answer, api.request

        def silent(method, path, body=None):
            if api.merges():
                raise OSError("cut")
            return request(method, path, body)

        api.request = silent
        return api

    def test_it_names_its_merge_before_anything_else_can_fail(self):
        for answer, named in (
            ({"merged": True, "sha": MERGED}, ""),
            ({"merged": True, "sha": None}, NAMED.format(PR)),
            ({"merged": True}, NAMED.format(PR)),
        ):
            with self.subTest(answer):
                error, said = self.ends(review_run(), self.silent_after_the_merge(answer))
                self.assertIsInstance(error, Exception)
                self.assertEqual(said, NAMES_ITS.format(PR) + named)

    def test_the_line_is_written_out_before_the_next_request(self):
        """The output of a step is no terminal, so Python keeps what it writes, and a machine that is lost then has
        written nothing."""
        api, raw, written = self.github(), io.BytesIO(), []
        request = api.request

        def asked(method, path, body=None):
            if api.merges():
                written.append(raw.getvalue())
            return request(method, path, body)

        api.request = asked
        with contextlib.redirect_stdout(io.TextIOWrapper(raw, encoding="utf-8")):
            resolver()["resolve"](event(review_run()), REPO, api, attempt())
        self.assertEqual(written[0].decode(), NAMES_ITS.format(PR))

    def test_a_merge_that_github_did_not_confirm_is_not_named_as_one(self):
        for answer in ({"merged": False}, {}):
            with self.subTest(answer):
                api = self.github(kind=Answers)
                api.answer = answer
                error, said = self.ends(review_run(), api)
                self.is_red(error, "GitHub did not confirm a completed merge")
                self.assertEqual(said, NAMED.format(PR))

    def test_the_merge_that_it_named_is_its_own_whatever_else_there_is(self):
        """Its step ended, so nothing is asked about the time. The branch has moved on and has a new pull request, and
        GitHub made another merge meanwhile."""
        newer = gate(12, 9, head_sha=NOW)
        for note in (MERGED_7, NAMES_7):
            for waker in (review_run(), review_run(601, head="2" * 40), newer):
                for first in (False, True):
                    with self.subTest(note, waker=waker["id"], first=first):
                        others = late_merge(), still_open(12, head=head_of(sha=NOW))
                        api = self.github(*others, seven=MADE, first=first, gates=[newer])
                        api.spans, api.notes = [SPAN], {1: [note]}
                        given, said = self.ends(waker, api, number=2)
                        self.assertEqual((given[:2], said, api.merges()), (("7", MERGED), "", []))
                        self.assertEqual([path for path in api.asked if "/commits?" in path], [])

    def test_one_that_is_named_leaves_out_what_was_merged_while_another_attempt_was_cut(self):
        for named, cut in ((1, 2), (2, 1)):
            for others in ([], [still_open(12, head=head_of(sha=NOW))]):
                with self.subTest(named=named, others=len(others)):
                    api = self.github(late_merge(), *others, seven=MADE)
                    api.spans = [("2026-12-24T01:00:00Z", "2026-12-24T01:00:09Z")] * 2
                    api.spans[cut - 1], api.notes = SPAN, {named: [MERGED_7]}
                    self.assertEqual(self.ends(review_run(), api, number=3)[0], ("7", MERGED, "true"))


class WhatAJobMergedMeanwhile(Played):
    def cut(self, *others, ends=LOST, **given):
        api = self.github(*others, **given)
        api.spans, api.ends = [SPAN], {1: ends}
        return api

    def test_an_attempt_that_ended_did_not_make_the_merge_that_it_does_not_name(self):
        """Two runs of the resolver stop. One asked for the merge of 3 and got a 502. The other had no answer when it
        read 7, and GitHub merged 3 while its job ran. Both are started again, and nobody else comes for 7."""
        api = self.cut(still_open(3, head=head_of("feat/y", THREE)))
        theirs = gate(3, 4, head_branch="feat/y", head_sha=THREE)
        for asked, waker, wrote in (
            (("PUT", f"/repos/{REPO}/pulls/3/merge"), theirs, NAMED.format(3)),
            (("GET", f"/repos/{REPO}/pulls/{PR}"), review_run(), ""),
        ):
            api.fails = {asked: OSError("HTTP 502")}
            error, said = self.ends(waker, api)
            self.assertEqual((str(error), said), ("HTTP 502", wrote))
        api.fails, api.ends = {}, {1: "failure"}
        for waker in (review_run(), pipeline(), gate_run(id=5)):
            with self.subTest(waker["name"]):
                api.pulls[1].update(late_merge())
                api.pr.update(still_open(PR))
                api.writes.clear()
                self.assertEqual(self.ends(waker, api, number=2)[0], ("7", MERGED, "true"))
                self.assertEqual(api.merges(), [PR])

    def test_the_time_is_asked_about_for_the_attempts_that_were_cut_alone(self):
        for ends, cut in {LOST: True, "cancelled": True, "timed_out": True, "success": False, "failure": False,
                          "skipped": False, NEVER: False}.items():  # fmt: skip
            with self.subTest(ends):
                api = self.cut(late_merge(), ends=ends)
                error, _ = self.ends(review_run(), api, number=2)
                asked = f"/repos/{REPO}/commits?sha=main&since={SPAN[0]}" in api.asked
                self.assertEqual((asked, api.merges()), (cut, [] if cut else [PR]))
                self.assertEqual(isinstance(error, self.ns["PostMergeError"]), cut)

    def test_a_commit_of_another_time_costs_no_request(self):
        """`since` has no end, so main gives every commit until now, and each has its pull requests to ask for."""
        later = late_merge(number=4, merge_commit_sha="d" * 40, merged_at="2026-12-24T02:09:00Z")
        api = self.cut(later, seven={**MADE, "merged_at": LATE})
        self.assertEqual(self.ends(review_run(), api, number=2)[0], ("7", MERGED, "true"))
        asked = [path for path in api.asked if re.fullmatch(r".*/commits/[0-9a-f]{40}/pulls", path)]
        self.assertIn(f"/repos/{REPO}/commits/{MERGED}/pulls", asked)
        self.assertNotIn(f"/repos/{REPO}/commits/{'d' * 40}/pulls", asked)

    def test_a_job_without_steps_merged_nothing_and_said_nothing(self):
        """`steps` is optional in the answer of GitHub, and so is when a step started."""
        merging = {"name": "Resolve protected merge", "status": "queued", "conclusion": None}
        for change in ({"steps": []}, {"steps": None}, {}, {"steps": [merging]}):
            with self.subTest(change):
                api = self.cut(late_merge())
                records = api.records

                def listed(path, key=None, records=records, change=change):
                    rows = records(path, key)
                    if not path.endswith(f"/actions/runs/{RESOLVER_RUN}/jobs?filter=all"):
                        return rows
                    return [{**{name: row[name] for name in row if name != "steps"}, **change} for row in rows]

                api.records = listed
                self.assertEqual((self.ends(review_run(), api, number=2)[0][0], api.merges()), ("7", [PR]))
                self.assertEqual([path for path in api.asked if "/check-runs/" in path], [])

    def test_the_span_is_that_of_the_attempt_that_was_cut(self):
        """The one that spoke ran as 3 was merged, and the one that was cut ran later."""
        api = self.cut(late_merge(), ends="failure")
        api.spans.append(("2026-12-24T02:10:00Z", "2026-12-24T02:20:00Z"))
        self.assertEqual((self.ends(review_run(), api, number=3)[0][0], api.merges()), ("7", [PR]))
        self.assertIn(f"/repos/{REPO}/commits?sha=main&since=2026-12-24T02:10:00Z", api.asked)

    def test_when_one_is_still_open_nothing_says_which_of_them_the_run_was_merging(self):
        moved_on = review_run(601, head="2" * 40)
        for waker in (review_run(), pipeline(), gate_run(id=5), moved_on):
            for first in (False, True):
                for ends in (LOST, "cancelled"):
                    with self.subTest(waker=waker["id"], first=first, ends=ends):
                        api = self.cut(late_merge(), first=first, ends=ends)
                        # The head of now has its review too.
                        api.reviews[601] = moved_on
                        api.jobs_of[601], api.left[601] = api.jobs_of[600], api.left[600]
                        error, said = self.ends(waker, api, number=2)
                        self.is_red(error, UNSURE)
                        self.assertEqual((api.merges(), said), ([], ""))

    def test_each_of_several_is_named(self):
        another = late_merge(number=4, merge_commit_sha="d" * 40, merged_at="2026-12-24T02:05:22Z")
        decoy = head_of("decoy")
        api = self.cut(late_merge(), another, still_open(8, head=decoy))
        error, _ = self.ends(review_run(), api, number=2)
        self.assertIn("a job merged #4, #3 meanwhile", str(error))
        self.assertIn("Still open: #7, #8. Start the last Pipeline of #7, #8 again", str(error))
        # One of the commit that was merged before the attempt is not open, and is none that it was merging.
        before = late_merge(number=8, merged_at="2026-12-24T01:00:00Z", merge_commit_sha="d" * 40, head=decoy)
        self.is_red(self.ends(review_run(), self.cut(late_merge(), before), number=2)[0], UNSURE)

    def test_one_that_the_run_came_for_is_its_own_beside_the_late_merge_of_another(self):
        """By its head, or, for a review, by its branch, which has moved on since the review read it."""
        for name, waker in {
            "the gate of its head": gate_run(id=5),
            "the Pipeline of its head": pipeline(),
            "the review of its head": review_run(),
            "the review of an older head": review_run(601, head="2" * 40),
            "the review of another branch at its head": review_run(601, branch="decoy"),
            "the Pipeline of another pull request at its head": pipeline(8, head_branch="decoy"),
        }.items():
            for at in ("2026-12-24T02:05:18Z", "2026-12-24T02:05:22Z"):
                for others in ([], [still_open(8, head=head_of("decoy"))]):
                    with self.subTest(name, at=at, others=len(others)):
                        api = self.cut(late_merge(), *others, seven={**MADE, "merged_at": at})
                        given, _ = self.ends(waker, api, number=2)
                        self.assertEqual((given[:2], api.merges()), (("7", MERGED), []))

    def test_the_branch_tells_nothing_of_a_run_that_a_gate_or_a_pipeline_woke(self):
        """That run merges the head that was judged and no other. A later head of its pull request was merged by the run
        which that head woke."""
        later = {**MADE, "merged_at": LATE, "head": head_of(sha=NOW)}
        for waker in (gate_run(id=5), pipeline()):
            with self.subTest(waker["name"]):
                api = self.cut(still_open(8, head=head_of("decoy")), seven=later)
                self.assertIn("a job merged #7 meanwhile", str(self.ends(waker, api, number=2)[0]))

    def test_when_none_is_open_it_is_tested(self):
        """The run can have merged it, and a commit that is tested twice does no harm."""
        for name, seven, waker in (
            ("its branch is gone", {"state": "closed", "head": head_of("x", NOW)}, review_run(601, branch="gone")),
            ("the one that it came for was closed", {"state": "closed"}, review_run()),
        ):
            with self.subTest(name):
                api = self.cut(late_merge(), seven=seven)
                pushed = f"/repos/{REPO}/actions/workflows/pipeline.yml/runs?event=push&head_sha={THEIRS}"
                records = api.records
                api.records = lambda path, key=None, records=records: [] if path == pushed else records(path, key)
                self.assertEqual(self.ends(waker, api, number=2)[0], ("3", THEIRS, "true"))


class WhatIsOlderThanTheEvent(Played):
    """The event says that a run ended, at this attempt. GitHub can still give that run as it was before."""

    reads_the_reviews = True
    STARTED = {"status": "in_progress", "conclusion": None}

    def older(self, waker, now, fresh=0):
        """GitHub gives the run that woke the resolver as it ended for that many requests, and then so."""
        api, path, left = self.github(), f"/repos/{REPO}/actions/runs/{waker['id']}", [waker] * fresh
        if waker["id"] in api.reviews:
            api.reviews[waker["id"]] = waker
        else:
            api.gate_runs = [run for run in api.gate_runs if run["id"] != waker["id"]] + [waker]
        request = api.request

        def answers(method, asked, body=None):
            if asked != path:
                return request(method, asked, body)
            return left.pop() if left else {**waker, **now}

        api.request = answers
        return api

    def test_an_answer_that_is_older_than_the_event_is_none(self):
        for waker, times in ((gate_run(id=5), 3), (pipeline(), 1), (review_run(), 1)):
            said = f"GitHub GET /repos/{REPO}/actions/runs/{waker['id']}: the run as it was before it ended. "
            for number, now in (
                (1, self.STARTED),
                (1, {"status": "queued", "conclusion": None}),
                (2, self.STARTED),
                (2, {**self.STARTED, "run_attempt": 1}),
                (2, {"run_attempt": 1, "conclusion": "failure"}),
            ):
                for fresh in range(times):
                    with self.subTest(waker["name"], number=number, now=now, fresh=fresh):
                        api = self.older({**waker, "run_attempt": number}, now, fresh)
                        error, out = self.ends({**waker, "run_attempt": number}, api)
                        self.is_red(error, f"{said}Run this job again")
                        self.assertEqual((api.merges(), out), ([], ""))

    def test_a_later_attempt_is_waited_for(self):
        for now, said in (
            ({**self.STARTED, "run_attempt": 2}, RUNS),
            ({"run_attempt": 2, "conclusion": "failure"}, FAILED),
        ):
            with self.subTest(now):
                error, _ = self.ends(gate_run(id=5), self.older(gate_run(id=5), now))
                self.assertEqual((type(error), str(error)[: len(said)]), (self.ns["Held"], said))

    def test_another_run_that_goes_on_is_waited_for(self):
        """The one that ended is not the last of the pull request."""
        for waker in (gate_run(id=5), pipeline(), review_run()):
            with self.subTest(waker["name"]):
                error, _ = self.ends(waker, self.github(gates=[gate_run(id=9, **self.STARTED)]))
                self.assertEqual((type(error), str(error)), (self.ns["Held"], RUNS))

    def test_the_run_as_it_ended_merges(self):
        for waker in (gate_run(id=5), pipeline(), review_run()):
            with self.subTest(waker["name"]):
                self.assertEqual(self.ends(waker, self.github())[0], ("7", MERGED, "true"))

    def test_the_check_of_the_pipeline_that_woke_it_is_not_waited_for(self):
        """Whether the list still has it as it was before its end, or it is given so by its number."""
        why = 'Required status check "merge" is expected.'
        listed = f"/repos/{REPO}/actions/workflows/pipeline.yml/runs?head_sha={HEAD}&event=pull_request"
        for in_list in (True, False):
            with self.subTest(in_list=in_list):
                api = self.older(pipeline(), self.STARTED, fresh=2 if in_list else 1)
                records = api.records

                def late(path, key=None, records=records, in_list=in_list):
                    rows = records(path, key)
                    return [{**row, **self.STARTED} for row in rows] if in_list and path == listed else rows

                api.records, api.fails = late, {MERGE_7: None}
                request = api.request

                def refuses(method, path, body=None, request=request):
                    if (method, path) == MERGE_7:
                        raise self.ns["Refused"]("HTTP 405", 405, why)
                    return request(method, path, body)

                api.request = refuses
                error, _ = self.ends(pipeline(), api)
                self.assertEqual((type(error), api.merges()), (self.ns["Refused"], []))
                self.assertIn(f"{CHECK}, ", str(error))
                self.assertIn("Run this job again", str(error))

    def test_an_event_without_the_number_of_its_run_or_its_attempt_is_refused(self):
        for waker in (review_run(), pipeline(), gate_run(id=5)):
            for name, said in (("id", "invalid source run ID"), ("run_attempt", "invalid source run attempt")):
                for value in (0, None, True, "1"):
                    with self.subTest(waker["name"], name=name, value=value):
                        api = self.github()
                        api.gate_runs.append({**waker, name: value})
                        self.is_red(self.ends({**waker, name: value}, api)[0], said)
                        self.assertEqual(api.asked, [])


if __name__ == "__main__":
    unittest.main()
