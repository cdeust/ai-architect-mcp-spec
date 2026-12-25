"""What a run that is started again takes for the merge of an earlier attempt (docs/design/proved-ci-decisions.md, "The
commit of a merge is tested, whoever stops"), and what it takes for the end of the run that woke it.

An attempt names the pull request whose merge it asks for. One whose machine was lost, or that was cut, can have named
none, and what a job merged while it ran can be the merge that another run asked for: GitHub makes one late whose
request it answered with a 502. That other run came for pull request 3 here, and the one that is played for 7."""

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
    VERDICT_AS_WRITTEN,
    attempt,
    event,
    gate_run,
    resolver,
    review_job,
    review_run,
    verdict_job,
)
from test_ci_review_wakes_resolver import (
    ASKS_FOR,
    CHECK,
    FAILED,
    MERGED_7,
    NAMED,
    NAMES_7,
    NAMES_ITS,
    NOW,
    REFUSED,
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
    "nothing says what an attempt of this run merged, for it was cut or wrote more than GitHub keeps: a job merged #3 "
    "meanwhile, for this run or, late, for another one. Still open: #7. Start the last Pipeline of #7 again: its end "
    "judges it anew. The merge commit of #3 is tested by the run that asked for that merge; where there is none, start "
    "the last gate of #3 again too"
)
MERGE_7 = "PUT", f"/repos/{REPO}/pulls/{PR}/merge"
# What an attempt writes that merged 7, and what GitHub makes of the lines of a job: a title and a message.
SAID_7, LINES = ASKS_FOR.format(PR) + NAMES_ITS.format(PR), re.compile(r"^::notice title=(.*?)::(.*)$", re.MULTILINE)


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

    def resolved(self, waker, api, number):
        """What the attempt of this number gives the next jobs."""
        self.ns = resolver()
        if not self.reads_the_reviews:
            self.ns["let_in"] = lambda *_: None
        if waker["id"] not in api.reviews and waker["id"] not in [run["id"] for run in api.gate_runs]:
            api.gate_runs.append(waker)
        given = self.ns["resolve"](event(waker), REPO, api, attempt(number))
        return given["pr_number"], given["tested_sha"], given["run_tests"]

    def ends(self, waker, api, number=1):
        """How that attempt ends: the pull request that it gives the next jobs, or the error; and what it wrote on its
        job."""
        with contextlib.redirect_stdout(io.StringIO()) as out:
            try:
                return self.resolved(waker, api, number), out.getvalue()
            except (self.ns["PostMergeError"], OSError) as error:
                return error, out.getvalue()

    @staticmethod
    def no_push_of(sha, api):
        """No push of this commit started a Pipeline, as of any that a job merged."""
        records = api.records
        pushed = f"/repos/{REPO}/actions/workflows/pipeline.yml/runs?event=push&head_sha={sha}"
        api.records = lambda path, key=None: [] if path == pushed else records(path, key)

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
                self.assertEqual(said, SAID_7 + named)

    def test_each_line_is_written_out_before_the_next_request(self):
        """The output of a step is no terminal, so Python keeps what it writes, and a process that is killed then has
        written nothing."""
        decoy, raw, written = gate(8, 9, head_branch="decoy"), io.BytesIO(), {}
        api = self.github(still_open(8, head=head_of("decoy")), gates=[decoy])
        request, eight = api.request, ("PUT", f"/repos/{REPO}/pulls/8/merge")

        def asked(method, path, body=None):
            if raw.getvalue() or method == "PUT":
                written[raw.getvalue().decode()] = (method, path)
            if (method, path) == eight:
                raise self.ns["Refused"]("HTTP 405", 405, "")
            return request(method, path, body)

        api.request, out = asked, io.TextIOWrapper(raw, encoding="utf-8")
        with contextlib.redirect_stdout(out):
            self.resolved(decoy, api, 1)
        refused = ASKS_FOR.format(8) + REFUSED.format(8)
        # By what was written, the last request before the next line.
        self.assertEqual(list(written), [ASKS_FOR.format(8), refused, refused + ASKS_FOR.format(PR), refused + SAID_7])
        self.assertEqual(written[refused + ASKS_FOR.format(PR)], MERGE_7)

    def test_a_merge_that_github_did_not_confirm_is_not_named_as_one(self):
        for answer in ({"merged": False}, {}):
            with self.subTest(answer):
                api = self.github(kind=Answers)
                api.answer = answer
                error, said = self.ends(review_run(), api)
                self.is_red(error, "GitHub did not confirm a completed merge")
                self.assertEqual(said, ASKS_FOR.format(PR) + NAMED.format(PR))

    def test_one_that_github_refused_is_not_the_one_that_it_merged(self):
        """Another run can merge it since, and 7, which this run came for, is still open."""
        api = self.github(still_open(8, head=head_of("decoy")), gates=[gate(8, 9, head_branch="decoy")])
        refuses = resolver()["Refused"]("HTTP 405", 405, "")
        api.fails = {("GET", f"/repos/{REPO}/pulls/{PR}"): OSError("HTTP 502")}
        request = api.request

        def asked(method, path, body=None):
            if method == "PUT" and path.endswith("/8/merge"):
                raise self.ns["Refused"](str(refuses), 405, "")
            return request(method, path, body)

        api.request = asked
        _, said = self.ends(gate_run(id=5), api)
        self.assertEqual(said, ASKS_FOR.format(8) + REFUSED.format(8))
        api.request, api.fails = request, {}
        api.spans, api.notes = [SPAN], {1: LINES.findall(said)}
        api.pulls[1].update({**MADE, "merge_commit_sha": THEIRS})
        self.assertEqual(self.ends(gate_run(id=5), api, number=2)[0], ("7", MERGED, "true"))
        self.assertEqual(api.merges(), [PR])
        # Nor is it that of a later attempt which says nothing of it.
        self.no_push_of(THEIRS, api)
        api.spans, api.notes = [SPAN] * 2, {1: LINES.findall(said), 2: []}
        self.assertEqual(self.ends(gate_run(id=5), api, number=3)[0][0], "7")
        # What one attempt was refused, another one may have merged.
        api.notes[2] = LINES.findall(ASKS_FOR.format(8))
        self.assertEqual(self.ends(gate_run(id=5), api, number=3)[0][0], "8")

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

    def test_it_is_tested_before_one_of_the_same_commit_that_was_merged_meanwhile(self):
        """That one can be the merge of another run, which tests it."""
        for first in (False, True):
            with self.subTest(first=first):
                theirs = late_merge(number=8, head=head_of("decoy"))
                api = self.github(theirs, seven={**MADE, "merged_at": LATE}, first=first)
                api.spans, api.notes, api.ends = [SPAN], {1: LINES.findall(ASKS_FOR.format(PR))}, {1: "cancelled"}
                self.assertEqual(self.ends(review_run(), api, number=2)[0], ("7", MERGED, "true"))


class WhatIsLeftOfAnAttemptThatIsKilled(Played):
    """The process ends while GitHub makes the merge that it asked for: a signal, a job that is cancelled, a machine
    that has no memory left. Then it writes nothing more, and Python keeps what it had not written out."""

    # A draft is held.
    reads_the_reviews = True
    IN_ITS_TIME, SINCE_ITS_END = "2026-12-24T02:05:24Z", "2026-12-24T02:05:27Z"

    def killed(self, waker, api, merged_at, ends):
        """The first attempt, which is killed so. The second one finds its job as GitHub gives it then."""
        request, raw = api.request, io.BytesIO()

        def asked(method, path, body=None):
            answer = request(method, path, body)
            if method == "PUT":
                raise KeyboardInterrupt
            return answer

        api.request, out = asked, io.TextIOWrapper(raw, encoding="utf-8")
        with contextlib.redirect_stdout(out), self.assertRaises(KeyboardInterrupt):
            self.resolved(waker, api, 1)
        # What `out` still has is lost with the process.
        said = LINES.findall(raw.getvalue().decode())
        self.assertEqual(api.merges(), [PR])
        api.pr["merged_at"] = merged_at
        api.request, api.spans = request, [SPAN]
        api.writes.clear()
        # GitHub got nothing of a machine that was lost.
        api.notes, api.ends = {} if ends == LOST else {1: said}, {1: ends}

    def test_the_next_one_tests_that_merge(self):
        """A run that merged one which is not its own, or whose branch has a new pull request since. A step that is
        killed ends as one that failed."""
        draft = still_open(8, head=head_of("decoy"), draft=True)
        for waker, others, since in (
            (pipeline(8, head_branch="decoy"), [draft], None),
            (review_run(), [], {"number": 12, "head": head_of(sha=NOW)}),
        ):
            for ends in ("failure", "cancelled", LOST):
                for merged_at in (self.IN_ITS_TIME, self.SINCE_ITS_END):
                    if (ends, merged_at) == (LOST, self.SINCE_ITS_END):
                        # GitHub ends the job of a lost machine long after it heard of it last.
                        continue
                    with self.subTest(waker["name"], ends=ends, merged_at=merged_at):
                        gates = [gate(8, 9, head_branch="decoy"), gate(12, 10, head_sha=NOW, status="in_progress")]
                        api = self.github(*others, gates=gates)
                        self.killed(waker, api, merged_at, ends)
                        if since:
                            api.another(**still_open(**since))
                        self.assertEqual(self.ends(waker, api, number=2)[0], ("7", MERGED, "true"))
                        self.assertEqual(api.merges(), [])

    def test_that_merge_is_found_when_the_attempt_wrote_more_than_github_keeps(self):
        """GitHub refuses to merge five others of the commit first, and each refusal is two lines of the ten."""
        self.reads_the_reviews = False
        others = range(8, 13)
        gates = [gate(number, number, head_branch=f"decoy-{number}") for number in others]
        api = self.github(gates=gates)
        for number in others:
            api.another(**still_open(number, head=head_of(f"decoy-{number}")))
        api.pulls.append(api.pulls.pop(0))
        request = api.request

        def refuses(method, path, body=None):
            if method == "PUT" and (method, path) != MERGE_7:
                raise self.ns["Refused"]("HTTP 405", 405, "")
            return request(method, path, body)

        api.request = refuses
        self.killed(gates[0], api, self.IN_ITS_TIME, "failure")
        self.assertEqual(len(api.notes[1]), 11)
        self.assertEqual(self.ends(gates[0], api, number=2)[0], ("7", MERGED, "true"))

    def test_beside_the_late_merge_of_another_run_too(self):
        for merged_at in (self.IN_ITS_TIME, self.SINCE_ITS_END):
            with self.subTest(merged_at):
                api = self.github()
                self.killed(gate_run(id=5), api, merged_at, "cancelled")
                api.another(**late_merge())
                self.assertEqual(self.ends(gate_run(id=5), api, number=2)[0], ("7", MERGED, "true"))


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
            (("PUT", f"/repos/{REPO}/pulls/3/merge"), theirs, ASKS_FOR.format(3) + NAMED.format(3)),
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

    def test_and_for_one_that_wrote_as_many_lines_as_github_keeps(self):
        for count, asks in ((9, False), (10, True), (11, True)):
            with self.subTest(count):
                api = self.cut(late_merge(), ends="failure")
                api.notes = {1: [("Merge refused", "#8")] * count}
                self.ends(review_run(), api, number=2)
                self.assertEqual(f"/repos/{REPO}/commits?sha=main&since={SPAN[0]}" in api.asked, asks)

    def test_a_commit_of_another_time_costs_no_request(self):
        """`since` has no end, so main gives every commit until now, and each has its pull requests to ask for."""
        later = late_merge(number=4, merge_commit_sha="d" * 40, merged_at="2026-12-24T02:09:00Z")
        api = self.cut(later, seven={**MADE, "merged_at": LATE})
        self.assertEqual(self.ends(review_run(), api, number=2)[0], ("7", MERGED, "true"))
        asked = [path for path in api.asked if re.fullmatch(r".*/commits/[0-9a-f]{40}/pulls", path)]
        self.assertIn(f"/repos/{REPO}/commits/{MERGED}/pulls", asked)
        self.assertNotIn(f"/repos/{REPO}/commits/{'d' * 40}/pulls", asked)

    @staticmethod
    def with_steps(api, **change):
        """`steps` is optional in the answer of GitHub, which gives the jobs of the run so."""
        records = api.records

        def listed(path, key=None):
            rows = records(path, key)
            if not path.endswith(f"/actions/runs/{RESOLVER_RUN}/jobs?filter=all"):
                return rows
            return [{**{name: row[name] for name in row if name != "steps"}, **change} for row in rows]

        api.records = listed

    def test_a_job_that_did_not_come_to_its_step_merged_nothing_and_said_nothing(self):
        """No machine took it, or the one that did had not begun that step. When a step started is optional too."""
        merging = {"name": "Resolve protected merge", "status": "queued", "conclusion": None}
        for change in (
            *({"runner_id": machine, **none} for machine in (0, None) for none in ({"steps": []}, {"steps": None}, {})),
            {"steps": [merging]},
        ):
            with self.subTest(change):
                api = self.cut(late_merge())
                self.with_steps(api, **change)
                self.assertEqual((self.ends(review_run(), api, number=2)[0][0], api.merges()), ("7", [PR]))
                self.assertEqual([path for path in api.asked if "/check-runs/" in path], [])

    def test_of_one_whose_steps_are_missing_nobody_knows_where_it_stopped(self):
        """A machine took it, so it can have merged. What it said is asked for, and then the time."""
        for change in ({"steps": []}, {"steps": None}, {}):
            for waker, other in (
                (pipeline(8, head_branch="decoy"), still_open(8, head=head_of("decoy"))),
                (review_run(), still_open(12, head=head_of(sha=NOW))),
            ):
                for merged_at, notes in ((LATE, {}), ("2026-12-24T02:05:27Z", {1: [("Merge asked for", f"#{PR}")]})):
                    with self.subTest(change, waker=waker["name"], named=bool(notes)):
                        api = self.cut(other, seven={**MADE, "merged_at": merged_at})
                        api.notes = notes
                        self.with_steps(api, **change)
                        given, _ = self.ends(waker, api, number=2)
                        self.assertEqual((given[:2], api.merges()), (("7", MERGED), []))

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

    def test_the_older_head_of_a_review_tells_nothing_while_its_pull_request_is_open(self):
        """The branch moved on since the review read it, and 8 has the head of before. The run judges 7 first, at the
        head of now, so the merge of 8 can be that of another run."""
        old = "1" * 40
        theirs = late_merge(number=8, head=head_of("decoy", old))
        for first in (False, True):
            with self.subTest(first=first):
                api = self.cut(theirs, first=first)
                error, _ = self.ends(review_run(601, head=old), api, number=2)
                self.is_red(error, UNSURE.replace("#3", "#8"))
                self.assertEqual(api.merges(), [])
        # Nothing is open at another head than its own: then it came for that head, which can be the one of now.
        closed = {"state": "closed"}
        for name, others, seven in (
            ("nothing", [theirs], closed),
            ("one of that head", [theirs, still_open(9, head=head_of("third", old))], closed),
            ("7, and both are at the head of now", [late_merge(number=8, head=head_of("decoy"))], None),
        ):
            with self.subTest(name):
                api = self.cut(*others, seven=seven)
                self.no_push_of(THEIRS, api)
                self.assertEqual(self.ends(review_run(601, head=old), api, number=2)[0][:2], ("8", THEIRS))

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
            ("another run had merged it before", {**MADE, "merged_at": "2026-12-24T01:00:00Z"}, review_run()),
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
        for waker, times in ((gate_run(id=5), 5), (review_run(), 1)):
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

    def test_of_a_pipeline_the_number_of_its_pull_request_alone_is_read(self):
        """It has it from its start on, and no merge rests on that run: main got the check that it gives."""
        for now in (self.STARTED, {**self.STARTED, "run_attempt": 1}, {"run_attempt": 1, "conclusion": "failure"}):
            for others in ([], [still_open(8, head=head_of("decoy"))]):
                with self.subTest(now, others=len(others)):
                    waker = pipeline(run_attempt=2)
                    api = self.older(waker, now)
                    for one in others:
                        api.another(**one)
                    self.assertEqual(self.ends(waker, api)[0], ("7", MERGED, "true"))

    def test_the_jobs_as_they_were_are_no_answer(self):
        """GitHub gives the run as it ended, and can still give its jobs as they were before that end."""
        went_on = [review_job("Claude review budget"), review_job("Claude review input"),
                   review_job(VERDICT_AS_WRITTEN, None)]  # fmt: skip
        for name, number, jobs in (
            ("it goes on", 1, went_on),
            ("none is there", 1, []),
            ("those of the attempt before", 2, [verdict_job("block")]),
            ("both, and the last goes on", 2, [verdict_job("block"), review_job(VERDICT_AS_WRITTEN, None, attempt=2)]),
        ):
            with self.subTest(name):
                waker, api = review_run(run_attempt=number), self.github()
                api.reviews[600], api.jobs_of[600] = waker, jobs
                error, _ = self.ends(waker, api)
                said = f"GitHub GET /repos/{REPO}/actions/runs/600/jobs?filter=all: as it was before the run ended"
                self.is_red(error, f"{said}. Run this job again")
                self.assertEqual(api.merges(), [])
        ended = [review_job(VERDICT_AS_WRITTEN, None), verdict_job("approve", attempt=2)]
        waker, api = review_run(run_attempt=2), self.github()
        api.reviews[600], api.jobs_of[600] = waker, ended
        self.assertEqual(self.ends(waker, api)[0], ("7", MERGED, "true"))

    def test_a_list_of_the_runs_without_the_one_that_ended_is_no_answer(self):
        """What it gives as the last one is another, or none. To wait for a gate of this head would be to wait for the
        end that is here."""
        ended, failed = gate_run(id=59), gate_run(id=9, conclusion="failure")
        listed = f"/repos/{REPO}/actions/workflows/gate.yml/runs?head_sha={HEAD}&event=pull_request"
        for before in ([], [failed], [gate_run(id=9)]):
            for waker in (ended, review_run()):
                with self.subTest(before=[run["conclusion"] for run in before], waker=waker["name"]):
                    api = Github([*before, ended])
                    records = api.records
                    api.records = lambda path, key=None, records=records: [
                        row for row in records(path, key) if path != listed or row["id"] != 59
                    ]
                    end, _ = self.ends(waker, api)
                    if waker is ended:
                        self.is_red(end, f"GitHub GET {listed}: as it was before the run ended. Run this job again")
                        self.assertEqual(api.merges(), [])
                    else:
                        # A review knows of no gate: the end of that one asks again.
                        self.assertEqual(isinstance(end, self.ns["Held"]), before != [gate_run(id=9)])

    def test_a_later_attempt_is_waited_for(self):
        for now, said in (
            ({**self.STARTED, "run_attempt": 2}, RUNS),
            ({"run_attempt": 2, "conclusion": "failure"}, FAILED),
        ):
            with self.subTest(now):
                error, _ = self.ends(gate_run(id=5), self.older(gate_run(id=5), now))
                self.assertEqual((type(error), str(error)[: len(said)]), (self.ns["Held"], said))

    def test_another_run_that_goes_on_is_waited_for(self):
        """The one that ended is not the last of the pull request, whose number begins as its own does."""
        for waker in (gate_run(id=5), pipeline(), review_run()):
            with self.subTest(waker["name"]):
                error, _ = self.ends(waker, self.github(gates=[gate_run(id=51, **self.STARTED)]))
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
