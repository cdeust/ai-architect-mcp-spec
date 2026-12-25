"""The review's completion wakes the resolver too, so the merge does not depend on
which of the review and the gate finishes first (ADR-1127)."""

import contextlib
import io
import itertools
import json
from pathlib import Path
import re
import sys
import unittest

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import (
    BRANCH,
    HEAD,
    MADE,
    MERGED,
    PR,
    PROVED,
    REPO,
    WAITED,
    WORKFLOWS,
    FakeGitHub,
    PlayedGit,
    attempt,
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
# What an attempt writes of a pull request whose merge it is to ask for, of one that it merged, that GitHub refused, and
# that may be merged; and what GitHub gives of such a line to the next one.
ASKS_FOR = "::notice title=Merge asked for::#{}\n"
REFUSED = "::notice title=Merge refused::#{}\n"
NAMES_ITS = "::notice title=Merged::#{}\n"
MERGED_7 = ("Merged", f"#{PR}")
NAMED = "::notice title=Merge without an answer::#{}\n"
NAMES_7 = ("Merge without an answer", f"#{PR}")
NOW = "9" * 40
NOBODY = "merge held: no pull request of this repository into main has this head now"
AGAIN = "Run this job again. If it is refused again, the page of the pull request says what is missing"
CHECK = "GitHub refused the merge, for a check that main requires has not succeeded (HTTP 405)"
NO_GATE = "merge held: no gate of this pull request ran on this head"
RUNS = "merge held: the last gate of this pull request has not ended on this head"
FAILED = "merge held: the last gate of this pull request did not succeed on this head"
UNNAMED = "merge held: no gate on this head says that it is of this pull request, and one does not say of which it is"
# How the run ends when GitHub refuses a merge for a check that no run is to bring.
NONE_IS_TO_COME = f"{CHECK}, and no gate and no Pipeline is to end that would bring it. {AGAIN}"
# And what it waits for when one is.
NONE_YET = "No run of {} is there yet for this head"
GOES_ON = "Run {} of {} is to bring it by its end"
ENDED_BADLY = "Run {} of {} did not bring it: start it again once its cause is settled, or push to the branch"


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

    def request(self, method, path, body=None):
        """A merge of any of them, as of the first."""
        found = re.fullmatch(rf"/repos/{REPO}/pulls/([0-9]+)/merge", path)
        if method != "PUT" or not found or (method, path) in self.fails:
            return super().request(method, path, body)
        [pr] = [pr for pr in self.pulls if pr["number"] == int(found[1])]
        self.writes.append((method, path, body))
        pr.update(MADE)
        return {"merged": True, "sha": MERGED}

    def merges(self):
        return [int(path.split("/")[-2]) for _, path, _ in self.writes]

    def page_of_threads(self, variables):
        return super().page_of_threads({**variables, "number": PR})

    def rows_of(self, path):
        match = re.fullmatch(rf"/repos/{REPO}/actions/runs/(\d+)/jobs\?filter=all", path)
        for run in self.gate_runs:
            if match and run["id"] == int(match[1]):
                self.asked.append(path)
                of = {"run_id": run["id"], "head_sha": run["head_sha"]}
                return [
                    {**job, **of, "run_attempt": number, "id": 10 * number + job["id"]}
                    for number in range(1, run["run_attempt"] + 1)
                    for job in gate_jobs()
                ]
        return super().rows_of(path)

    def another(self, number, **changes):
        """One more pull request on the same commit, open and from this repository unless `changes` say otherwise."""
        self.pulls.append({**self.pr, "number": number, **changes})
        return self


def head_of(branch=BRANCH, sha=HEAD, repo=REPO):
    return {"ref": branch, "sha": sha, "repo": repo and {"full_name": repo}}


class ReviewWakesResolverTests(unittest.TestCase):
    def resolved(self, waker, api, number=1, ns=None):
        """What the resolver does when this run woke it: the pull request that it merged or found merged, or why none.
        `waits` is whether the run then ends green."""
        ns = ns or resolver()
        if waker["id"] not in api.reviews and waker not in api.gate_runs:
            api.gate_runs.append(waker)
        try:
            self.given = ns["resolve"](event(waker), REPO, api, attempt(number))
            return self.given["pr_number"]
        except (ns["PostMergeError"], OSError, KeyError) as refused:
            self.error, self.waits = refused, isinstance(refused, ns["Held"])
            return str(refused)

    def held(self, waker, api, message, waits=True):
        self.assertEqual(self.resolved(waker, api)[: len(message)], message)
        self.assertEqual((self.waits, api.writes), (waits, []))

    def test_an_older_gate_that_succeeded_stands_in_for_no_newer_one(self):
        """A pull request that is closed and opened again at the same head has a new gate, on the main of then."""
        for change, said in (
            ({"conclusion": "failure"}, FAILED),
            ({"conclusion": "cancelled"}, FAILED),
            ({"status": "in_progress", "conclusion": None}, RUNS),
            ({"status": "queued", "conclusion": None}, RUNS),
        ):
            for waker in (review_run(), pipeline()):
                for gates in ([gate_run(id=5), gate_run(id=9, **change)], [gate_run(id=9, **change), gate_run(id=5)]):
                    with self.subTest(change=change, waker=waker["name"], first=gates[0]["id"]):
                        self.held(waker, Github(gates), said)
                        # And an older one of these takes nothing from one that succeeded since.
                        api = Github([{**run, "id": 14 - run["id"]} for run in gates])
                        self.assertEqual((self.resolved(waker, api), api.merges()), (str(PR), [PR]))

    def test_the_first_run_and_the_first_pull_request_of_a_repository_are_merged_as_any(self):
        """GitHub counts both from 1."""
        for waker in (gate(1, 1), review_run()):
            with self.subTest(waker["name"]):
                api = Github([gate(1, 1)], left={600: "claude-review-of-1"})
                api.pr["number"] = 1
                self.assertEqual((self.resolved(waker, api), api.merges()), ("1", [1]))

    def test_a_gate_that_names_no_pull_request_merges_none_and_keeps_none_from_its_merge(self):
        """This branch goes into a release too, whose older gate.yml calls no proof: GitHub names no pull request in a
        run of it, whatever became of it, and it can be newer than the gate of this one. When it fails, nothing wakes
        the resolver."""
        chosen = {"path": f"{REPO}/.github/workflows/gate-proof.yml@{PROVED}", "sha": PROVED}
        ends = (
            {"status": "queued", "conclusion": None},
            {"status": "in_progress", "conclusion": None},
            {"conclusion": "failure"},
            {"conclusion": "startup_failure"},
            {"conclusion": "success"},
        )
        for end, calls in itertools.product(ends, ([], None, [chosen])):
            unnamed = gate_run(id=9, referenced_workflows=calls, **end)
            for waker in (review_run(), pipeline()):
                with self.subTest(end, calls=calls, waker=waker["name"]):
                    api = Github([gate_run(id=5), unnamed])
                    self.assertEqual((self.resolved(waker, api), api.merges()), (str(PR), [PR]))
                    self.held(waker, Github([unnamed]), UNNAMED)
                    self.held(waker, Github([gate(8, 5), unnamed]), UNNAMED)
                    self.held(waker, Github([gate_run(id=5, conclusion="failure"), unnamed]), FAILED)
                    self.held(waker, Github([gate_run(id=5, status="queued", conclusion=None), unnamed]), RUNS)

    def test_the_gate_that_decides_is_read_after_its_jobs(self):
        """GitHub lists a run, and gives its jobs, for a while as its last attempt left them."""
        for change, said, waits in (
            ({"run_attempt": 2, "status": "queued", "conclusion": None}, RUNS, True),
            ({"run_attempt": 2, "conclusion": "failure"}, FAILED, True),
            ({"id": 6}, "source run identity changed", False),
        ):
            with self.subTest(change):
                api, path = Github([gate_run(id=5)]), f"/repos/{REPO}/actions/runs/5"
                self.reads(api, path, [gate_run(id=5), {**gate_run(id=5), **change}])
                self.held(review_run(), api, said, waits)
                # The jobs of an attempt that ended too are read again, with the run after them.
                again = [f"{path}/jobs?filter=all", path] if change.get("conclusion") else []
                read = [asked for asked in api.asked if asked.startswith(path)]
                self.assertEqual(read, [path, f"{path}/jobs?filter=all", path, *again])

    def test_a_gate_is_of_the_pull_request_that_it_names_when_it_is_read(self):
        """The list and the run are two answers of GitHub, and the last one is what the merge and the notice rest on."""
        theirs = called(PROVED, "gate-lane.yml", "gate-proof.yml", ref="refs/pull/8/merge")
        for name, calls, said in (("none", [], UNNAMED), ("another one", theirs, NO_GATE)):
            with self.subTest(name):
                api, path = Github([gate_run(id=5)]), f"/repos/{REPO}/actions/runs/5"
                self.reads(api, path, [gate_run(id=5, referenced_workflows=calls)])
                self.held(review_run(), api, said)

    def test_a_gate_that_was_started_again_and_ended_well_meanwhile_merges(self):
        """The jobs that count are those of its last attempt alone, which are read again; and once more before the
        merge."""
        api, path = Github([gate_run(id=5)]), f"/repos/{REPO}/actions/runs/5"
        self.reads(api, path, [gate_run(id=5), gate_run(id=5, run_attempt=2)])
        self.assertEqual((self.resolved(review_run(), api), api.merges()), (str(PR), [PR]))
        self.assertEqual(api.asked.count(f"{path}/jobs?filter=all"), 3)

    def test_the_last_gate_is_read_once_more_right_before_the_merge(self):
        """It can be started again while the review is read, and one that is opened again has a new gate. The review is
        read after the gate, and before the pull request is read again."""
        to_come = {"status": "queued", "conclusion": None}
        for name, gates, said in (
            ("started again", [gate_run(id=5, run_attempt=2, **to_come)], RUNS),
            ("started again, and failed", [gate_run(id=5, run_attempt=2, conclusion="failure")], FAILED),
            ("opened again", [gate_run(id=5), gate_run(id=9, **to_come)], RUNS),
            ("started again, and ended well", [gate_run(id=5, run_attempt=2)], None),
            ("opened again, and judged on the same main", [gate_run(id=5), gate_run(id=9)], None),
        ):
            with self.subTest(name):
                api = Github([gate_run(id=5)])
                records = api.records

                def meanwhile(path, key=None, api=api, gates=gates, records=records):
                    if "/actions/artifacts?" in path:
                        api.gate_runs = gates
                    return records(path, key)

                api.records = meanwhile
                if said:
                    self.held(gate_run(id=5), api, said)
                else:
                    self.assertEqual((self.resolved(gate_run(id=5), api), api.merges()), (str(PR), [PR]))

    def test_a_newer_gate_that_judged_another_merge_meanwhile_is_judged_itself(self):
        """That one ended, so what its end asked for can be done already: to wait for it would be to wait for ever. A
        pull request that is opened again has a new gate, on the main of then."""
        others = {9: "7" * 40, 12: "8" * 40}
        stale = given(is_judged=False, is_mains=False, why="nobody proved them together")
        for name, says, ends in (
            ("each lets it in", {}, str(PR)),
            ("the last does not", {others[12]: stale}, "merge held: nobody proved them together"),
            ("the first does not", {PROVED: stale}, "merge held: nobody proved them together"),
        ):
            with self.subTest(name):
                api, ns, judged = Github([gate_run(id=5)]), resolver(), []
                records = api.records

                def meanwhile(path, key=None, api=api, records=records, judged=judged):
                    # One more gate has ended each time that the pull request was judged.
                    if "/workflows/gate.yml/runs?" in path:
                        newer = list(others.items())[: len(judged)]
                        api.gate_runs = [gate_run(id=5), *(gate_run(commit, id=run) for run, commit in newer)]
                    rows = records(path, key)
                    for run, commit in others.items():
                        if f"/runs/{run}/jobs?" in path:
                            rows = [{**row, "name": row["name"].replace(PROVED, commit)} for row in rows]
                    return rows

                def git(_repository, head, commit, says=says, judged=judged):
                    judged.append((head, commit))
                    return PlayedGit(says.get(commit, given()))

                api.records, ns["Git"] = meanwhile, git
                self.assertEqual(self.resolved(gate_run(id=5), api, ns=ns)[: len(ends)], ends)
                self.assertEqual(api.merges(), [PR] if ends == str(PR) else [])
                every = [(HEAD, commit) for commit in (PROVED, *others.values())]
                self.assertEqual(judged, every[:1] if PROVED in says else every)

    def test_nothing_is_asked_between_the_last_gate_and_the_merge(self):
        api, before = Github([gate_run(id=5)]), []
        request = api.request

        def asked(method, path, body=None):
            before.extend(api.asked if method == "PUT" else [])
            return request(method, path, body)

        api.request = asked
        self.assertEqual(self.resolved(review_run(), api), str(PR))
        actions = f"/repos/{REPO}/actions"
        gates, run = f"{actions}/workflows/gate.yml/runs?head_sha={HEAD}&event=pull_request", f"{actions}/runs/5"
        last = [gates, run, f"{run}/jobs?filter=all", run]
        self.assertEqual((before[-len(last) :], before.count(gates)), (last, 2))

    def test_the_gate_of_one_that_was_merged_meanwhile_is_read_no_more(self):
        """Its commit has to be tested, whatever its gate became."""
        api, path = Github([gate_run(id=5)]), f"/repos/{REPO}/pulls/{PR}"
        self.reads(api, path, [dict(api.pr), {**api.pr, **MADE}])
        request = api.request

        def answers(method, asked, body=None):
            if asked == path and api.asked.count(path) == 1:
                api.gate_runs = [gate_run(id=5, run_attempt=2, status="queued", conclusion=None)]
            return request(method, asked, body)

        api.request = answers
        self.assertEqual((self.resolved(gate_run(id=5), api), api.merges()), (str(PR), []))
        self.assertEqual(self.given["tested_sha"], MERGED)

    def test_the_jobs_of_a_gate_that_goes_on_are_not_read(self):
        """They are those of the moment: one that has not ended says nothing of a gate that ends a second later."""
        api, path = Github([gate_run(id=5)]), f"/repos/{REPO}/actions/runs/5"
        self.reads(api, path, [gate_run(id=5, status="in_progress", conclusion=None), gate_run(id=5)])
        self.held(review_run(), api, RUNS)
        self.assertEqual([asked for asked in api.asked if asked.startswith(path)], [path])

    def reads(self, api, path, answers):
        """GitHub gives these answers in turn for that path, and the last one from then on."""
        request, left = api.request, list(answers)

        def now(method, asked, body=None):
            if asked != path:
                return request(method, asked, body)
            api.asked.append(asked)
            return left.pop(0) if len(left) > 1 else left[0]

        api.request = now

    def test_whichever_ends_last_the_newest_gate_of_the_pull_request_is_the_one(self):
        # Until the ruleset is applied, main requires the Pipeline's `merge` check: its
        # completion is the one event left after a PUT refused for it.
        for waker in (review_run(), pipeline(), gate_run(id=5)):
            for gates in ([gate_run(id=5), gate_run(id=9)], [gate_run(id=9), gate_run(id=5)]):
                with self.subTest(waker=waker["name"], first=gates[0]["id"]):
                    api = Github(gates)
                    self.assertEqual(self.resolved(waker, api), str(PR))
                    asked = [path for path in api.asked if path.endswith("/jobs?filter=all") and "/600/" not in path]
                    self.assertEqual(asked, [f"/repos/{REPO}/actions/runs/9/jobs?filter=all"] * 2)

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
                    self.held(waker, Github([gate_run(id=5, conclusion="failure"), other]), FAILED)
                    self.held(waker, Github([other]), NO_GATE)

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
        for waker, first in ((decoy, 8), (pipeline(), PR), (review_run(), PR)):
            with self.subTest(first=first):
                ns = resolver()
                ns["let_in"] = lambda *_: None
                api = Github([gate_run(id=5), gate(8, 9, head_branch="decoy")]).another(8, head=head_of("decoy"))
                self.assertEqual((self.resolved(waker, api, ns=ns), api.merges()), (str(first), [first]))
                [other] = {PR, 8} - {first}
                self.assertNotIn(f"/repos/{REPO}/pulls/{other}", api.asked)

    def test_what_holds_each_of_them_is_said(self):
        api = Github([gate_run()]).another(8, head=head_of("decoy"))
        api.pr["title"] = "do not merge"
        said = "merge held: the title of this pull request says so. Once it no longer does, run the Pipeline of its head"
        self.held(pipeline(), api, f"#7: {said} again; #8: {NO_GATE}")

    def test_a_merge_that_was_made_is_tested_for_its_own_run_alone(self):
        """A second pull request of the branch, into another base, has the commit too: its gate and its Pipeline say
        nothing of the first one, which was merged, tested and has closed its issues."""
        elsewhere = {"base": {"ref": "release/1.0", "repo": {"full_name": REPO}}}
        for waker in (gate(8, 9), pipeline(8)):
            with self.subTest(waker["name"]):
                api = Github([gate_run(id=5), gate(8, 9)]).another(8, **elsewhere)
                api.pr.update(MADE)
                self.held(waker, api, NOBODY)
        for waker in (gate_run(id=5), pipeline(), review_run()):
            with self.subTest(waker["name"]):
                api = Github([gate_run(id=5), gate(8, 9)]).another(8, **elsewhere)
                api.pr.update(MADE)
                self.assertEqual(self.resolved(waker, api), str(PR))
                self.assertEqual(api.writes, [])

    def test_a_merge_that_was_made_is_tested_whatever_its_gate_became(self):
        for gates in ([], [gate_run(id=5), gate_run(id=9, conclusion="failure")], [gate_run(id=5, status="in_progress")]):
            with self.subTest(gates=len(gates)):
                api = Github(gates)
                api.pr.update(MADE)
                self.assertEqual(self.resolved(gate_run(id=11), api), str(PR))
                self.assertEqual((self.given["tested_sha"], self.given["run_tests"]), (MERGED, "true"))

    def test_a_run_that_is_started_again_tests_what_it_merged_whoever_woke_it(self):
        """The run of pull request 8 merged 7, which waited for its check alone, and stopped before it said so."""
        decoy, next_one = head_of("decoy"), {"ref": "next", "repo": {"full_name": REPO}}
        for name, changes, waker in (
            ("this branch, into another base", {"base": next_one}, pipeline(8)),
            ("another branch, that is ready too", {"head": decoy}, pipeline(8, head_branch="decoy")),
            ("another branch, as a draft", {"head": decoy, "draft": True}, pipeline(8, head_branch="decoy")),
            ("a stranger's", {"head": head_of("x", repo="someone/fork")},
             pipeline(8, head_branch="x", head_repository={"full_name": "someone/fork"})),
        ):  # fmt: skip
            for order in (1, -1):
                with self.subTest(name, order=order):
                    api = Github([gate_run(id=5), gate(8, 9, head_branch=waker["head_branch"])]).another(8, **changes)
                    api.pr.update(MADE)
                    api.pulls, api.spans = api.pulls[::order], [("2026-12-24T02:05:45Z", "2026-12-24T02:05:50Z")]
                    self.assertEqual((self.resolved(waker, api, number=2), api.writes), (str(PR), []))
                    self.assertEqual((self.given["tested_sha"], self.given["run_tests"]), (MERGED, "true"))
                    # Nor is another one asked about once this one has no answer.
                    api.fails = {("GET", f"/repos/{REPO}/pulls/{PR}"): OSError("no answer")}
                    self.assertEqual((self.resolved(waker, api, number=2), api.writes), ("no answer", []))

    def test_a_run_that_is_started_again_leaves_what_another_one_merged(self):
        for name, span in {
            "after it": ("2026-12-24T02:05:51Z", "2026-12-24T02:06:00Z"),
            "before it": ("2026-12-24T01:05:45Z", "2026-12-24T02:05:49Z"),
        }.items():
            with self.subTest(name):
                ns = resolver()
                ns["let_in"] = lambda *_: None
                waker = pipeline(8, head_branch="decoy")
                api = Github([gate_run(id=5), gate(8, 9, head_branch="decoy")]).another(8, head=head_of("decoy"))
                api.pr.update(MADE)
                api.spans = [span]
                self.assertEqual((self.resolved(waker, api, number=2, ns=ns), api.merges()), ("8", [8]))

    def test_what_it_merged_is_found_whatever_became_of_the_branch(self):
        """The run that woke it names a branch and a head. Both have moved on since the merge, which nothing else tests:
        the merge of a job starts no run of main."""
        old, newer = "1" * 40, {"number": 12, "head": head_of(sha=NOW)}
        theirs = {"number": 8, "head": head_of("decoy", NOW), "state": "closed"}
        for name, more, waker in (
            ("a review of an older head", None, review_run(601, head=old)),
            ("a new one of the branch", newer, review_run()),
            ("a new one of it, at an older head", newer, review_run(601, head=old)),
            ("another branch of the commit, which moved and is closed", theirs, review_run(601, branch="decoy")),
            ("the same, by an older head", theirs, review_run(601, head=old, branch="decoy")),
        ):
            for order in (1, -1):
                with self.subTest(name, order=order):
                    others = [gate(12, 9, head_sha=NOW), gate(8, 10, head_sha=NOW, head_branch="decoy")]
                    api = Github([gate_run(id=5), *others])
                    if more:
                        api.another(**more)
                    api.pr.update(MADE)
                    api.pulls, api.spans = api.pulls[::order], [("2026-12-24T02:05:45Z", "2026-12-24T02:05:50Z")]
                    self.assertEqual((self.resolved(waker, api, number=2), api.merges()), (str(PR), []))
                    self.assertEqual((self.given["tested_sha"], self.given["run_tests"]), (MERGED, "true"))

    def test_what_github_merged_after_the_attempt_that_asked_for_it_is_found(self):
        """The request ended with a 502, and the merge came once the job had ended. Another pull request of the commit
        woke the run, or a review of an older head."""
        late = {**MADE, "merged_at": "2026-12-24T02:14:00Z"}
        person, moved = {**late, "merged_by": {"login": "cdeust"}}, {"number": 12, "head": head_of(sha=NOW)}
        decoy = {"number": 8, "head": head_of("decoy")}
        for name, its, more, waker in (
            ("another one woke it", late, decoy, pipeline(8, head_branch="decoy")),
            ("an older head", late, None, review_run(601, head="1" * 40)),
            ("the branch moved on", late, moved, review_run()),
            ("another branch, which moved on", late, {"number": 8, "head": head_of("decoy", NOW)},
             review_run(601, branch="decoy")),
            ("a person merged it", person, None, review_run(601, head="1" * 40)),
        ):
            for ended in ("2026-12-24T02:05:50Z", "2026-12-24T02:20:00Z"):
                with self.subTest(name, ended=ended):
                    api = Github([gate_run(id=5)])
                    api.pr.update(its)
                    if more:
                        api.another(**{"state": "open", "merged": False, "merged_at": None, "merged_by": None,
                                       "merge_commit_sha": None, **more})  # fmt: skip
                    api.spans = [("2026-12-24T02:05:45Z", ended)]
                    api.notes = {1: [("Not merged", "#8"), NAMES_7]}
                    self.assertEqual((self.resolved(waker, api, number=2), api.merges()), (str(PR), []))
                    self.assertEqual((self.given["tested_sha"], self.given["run_tests"]), (MERGED, "true"))

    def test_each_earlier_attempt_can_have_named_one(self):
        for rank in (1, 2):
            with self.subTest(rank):
                api = Github([gate_run(id=5)])
                api.pr.update({**MADE, "merged_at": "2026-12-24T03:00:00Z"})
                api.spans = [
                    ("2026-12-24T02:05:45Z", "2026-12-24T02:05:50Z"),
                    ("2026-12-24T02:15:00Z", "2026-12-24T02:15:09Z"),
                ]
                api.notes = {rank: [NAMES_7]}
                found = self.resolved(review_run(601, branch="gone"), api, number=3)
                self.assertEqual((found, api.merges()), (str(PR), []))

    def test_one_that_was_named_and_is_not_merged_into_main_is_judged_as_any_other(self):
        merged = {**MADE, "merge_commit_sha": "5" * 40, "head": head_of("feat/y", "1" * 40)}
        elsewhere, title = {**merged, "base": {"ref": "release/1", "repo": {"full_name": REPO}}}, NAMES_7[0]
        for name, other, note in (
            ("not merged", None, NAMES_7),
            ("merged into a release", elsewhere, (title, "#3")),
            ("another title", merged, ("Not merged", "#3")),
            ("no number", merged, (title, "3")),
            ("more than a number", merged, (title, "#3: HTTP 502")),
            ("no text", merged, (title, None)),
            ("no title", merged, (None, "#3")),
        ):
            with self.subTest(name):
                api = Github([gate_run(id=5)])
                if other:
                    api.another(3, **other)
                api.spans, api.notes = [("2026-12-24T01:15:00Z", "2026-12-24T01:15:09Z")], {1: [note]}
                self.assertEqual((self.resolved(review_run(), api, number=2), api.merges()), (str(PR), [PR]))

    def test_one_that_was_named_and_is_still_open_keeps_no_other_from_its_merge(self):
        """Something holds it by now. The one that is ready on the same commit has no other run to come."""
        for its, said in (([gate_run(id=5, conclusion="failure")], FAILED), ([], NO_GATE)):
            with self.subTest(said):
                ns = resolver()
                ns["let_in"] = lambda *_: None
                api = Github([*its, gate(8, 9, head_branch="decoy")]).another(8, head=head_of("decoy"))
                api.spans, api.notes = [("2026-12-24T02:00:00Z", "2026-12-24T02:00:09Z")], {1: [NAMES_7]}
                with contextlib.redirect_stdout(io.StringIO()) as out:
                    self.assertEqual((self.resolved(review_run(), api, number=2, ns=ns), api.merges()), ("8", [8]))
                self.assertIn(f"{NAMES_ITS.format(8)}::notice title=Not merged::{said}", out.getvalue())

    def test_a_merge_that_github_still_works_on_ends_the_run_until_it_is_made(self):
        """Its answers: 502, then `Merge already in progress` while the pull request is open, then it is merged."""
        ns, waker = resolver(), pipeline(8, head_branch="decoy")
        ns["let_in"] = lambda *_: None
        api = Github([gate_run(id=5), gate(8, 9, head_branch="decoy")]).another(8, head=head_of("decoy"))
        asked = ("PUT", f"/repos/{REPO}/pulls/{PR}/merge")
        for number, said in ((1, "HTTP 502"), (2, "HTTP 405")):
            api.fails = {asked: ns["PostMergeError"](said)}
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(self.resolved(review_run(), api, number=number, ns=ns), said)
            self.assertEqual((self.waits, api.merges()), (False, []))
            self.assertEqual(out.getvalue(), ASKS_FOR.format(PR) + NAMED.format(PR))
            api.spans.append((f"2026-12-24T02:0{number}:00Z", f"2026-12-24T02:0{number}:09Z"))
            api.notes[number] = [NAMES_7]
        api.pr.update({**MADE, "merged_at": "2026-12-24T02:15:00Z"})
        self.assertEqual((self.resolved(waker, api, number=3, ns=ns), api.merges()), (str(PR), []))
        self.assertEqual((self.given["tested_sha"], self.given["run_tests"]), (MERGED, "true"))

    def test_what_a_stopped_run_left_at_the_head_that_the_review_read_is_judged_again(self):
        """The branch of 8 moved while a run was asked for its merge, and that run stopped. This one has the head of
        before, and no other run would come for it."""
        waker = review_run(601, branch="decoy")
        api = Github([gate_run(id=5), gate(8, 9, head_branch="decoy")]).another(8, head=head_of("decoy", NOW))
        api.spans = [("2026-12-24T01:15:00Z", "2026-12-24T01:15:09Z")]
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual((self.resolved(waker, api, number=2), api.merges()), (str(PR), [PR]))
        alone = Github([gate(8, 9, head_branch="decoy")])
        alone.pr["head"] = head_of("decoy", NOW)
        self.held(waker, alone, NO_GATE)

    def test_what_a_person_merged_meanwhile_is_not_its_own(self):
        """It has a run of main, and it would hide the one that this run was started for."""
        span = [("2026-12-24T02:05:45Z", "2026-12-24T02:05:59Z")]
        for who in ({"login": "cdeust"}, None):
            by_hand = {**MADE, "merged_by": who, "merge_commit_sha": "5" * 40, "head": head_of("feat/y", "1" * 40)}
            with self.subTest(who):
                api = Github([gate_run(id=5)]).another(3, **by_hand)
                api.spans = span
                self.assertEqual((self.resolved(review_run(), api, number=2), api.merges()), (str(PR), [PR]))
                # Beside one that it merged itself, whichever was the last.
                for at in ("2026-12-24T02:05:48Z", "2026-12-24T02:05:58Z"):
                    api = Github([gate_run(id=5)]).another(3, **{**by_hand, "merged_at": at})
                    api.pr.update(MADE)
                    api.spans = span
                    self.assertEqual((self.resolved(review_run(), api, number=2), api.merges()), (str(PR), []))

    def test_what_has_the_commit_of_the_merge_without_being_it_is_left_out(self):
        """A pull request that was merged into a release, by another workflow, can hold that commit of main."""
        release = {"ref": "release/1", "repo": {"full_name": REPO}}
        for at in ("2026-12-24T03:00:00Z", "2026-12-24T02:05:47Z"):
            with self.subTest(at):
                other = {**MADE, "merged_at": at, "merge_commit_sha": "5" * 40, "base": release}
                api = Github([gate_run(id=5)]).another(3, **other, head=head_of("y", "1" * 40), under=[MERGED])
                api.pr.update(MADE)
                api.pulls, api.spans = api.pulls[::-1], [("2026-12-24T02:05:45Z", "2026-12-24T02:05:50Z")]
                # A review of an older head, so that none of the two is the one that the run came for.
                found = self.resolved(review_run(601, branch="gone", head="2" * 40), api, number=2)
                self.assertEqual((found, api.merges()), (str(PR), []))

    def test_it_looks_at_main_since_the_first_of_its_attempts(self):
        api = Github([gate_run(id=5)])
        api.pr.update(MADE)
        api.spans = [("2026-12-24T02:05:45Z", "2026-12-24T02:05:50Z"), ("2026-12-24T02:15:00Z", "2026-12-24T02:15:09Z")]
        self.assertEqual(self.resolved(review_run(601, branch="gone"), api, number=3), str(PR))
        self.assertIn(f"/repos/{REPO}/commits?sha=main&since=2026-12-24T02:05:45Z", api.asked)

    def test_its_merge_is_found_in_any_attempt_and_in_any_order(self):
        before = ("2026-12-24T01:15:00Z", "2026-12-24T01:15:09Z")
        made = ("2026-12-24T02:05:45Z", "2026-12-24T02:05:50Z")
        nothing = ("2026-12-24T02:15:00Z", "2026-12-24T02:15:09Z")
        for spans in ([made, nothing], [nothing, made], [before, made]):
            with self.subTest(spans):
                api = Github([gate_run(id=5)])
                api.pr.update(MADE)
                api.spans = spans
                found = self.resolved(review_run(601, branch="gone"), api, number=3)
                self.assertEqual((found, api.merges()), (str(PR), []))

    def test_what_another_run_merged_while_none_of_its_attempts_ran_is_not_its_own(self):
        """Taken for its own, it would be tested twice, and the one that this run came for would never merge."""
        for name, spans in {
            "between two attempts": [
                ("2026-12-24T02:05:00Z", "2026-12-24T02:05:20Z"),
                ("2026-12-24T02:15:00Z", "2026-12-24T02:15:20Z"),
            ],
            # Its job had no machine, or was cancelled in the queue of the merges.
            "while it waited": [("2026-12-24T02:05:40Z", "2026-12-24T02:21:00Z", WAITED)],
            "while it waited, without a machine named": [("2026-12-24T02:05:40Z", "2026-12-24T02:21:00Z", None)],
        }.items():
            with self.subTest(name):
                theirs = {**MADE, "merge_commit_sha": "5" * 40, "head": head_of("feat/y", "1" * 40)}
                api = Github([gate_run(id=5)]).another(3, **theirs)
                api.spans = spans
                found = self.resolved(review_run(), api, number=len(spans) + 1)
                self.assertEqual((found, api.merges()), (str(PR), [PR]))

    def test_what_it_merged_before_it_waited_is_the_one_that_it_tests(self):
        theirs = {**MADE, "merged_at": "2026-12-24T02:16:00Z", "merge_commit_sha": "5" * 40}
        for order in (1, -1):
            with self.subTest(order=order):
                api = Github([gate_run(id=5)]).another(3, **theirs, head=head_of("feat/y", "1" * 40))
                api.pr.update(MADE)
                api.pulls, api.spans = api.pulls[::order], [
                    ("2026-12-24T02:05:45Z", "2026-12-24T02:05:50Z"),
                    ("2026-12-24T02:15:00Z", "2026-12-24T02:21:00Z", WAITED),
                ]
                found = self.resolved(review_run(601, branch="gone"), api, number=3)
                self.assertEqual((found, api.merges()), (str(PR), []))
                self.assertEqual(self.given["tested_sha"], MERGED)

    def test_an_attempt_whose_job_that_merges_never_began_merged_nothing(self):
        api = Github([gate_run(id=5)])
        api.spans = [None]
        self.assertEqual((self.resolved(review_run(), api, number=2), api.merges()), (str(PR), [PR]))
        self.assertFalse([path for path in api.asked if "/commits?" in path])

    def test_a_first_attempt_asks_for_no_earlier_one(self):
        api = Github([gate_run(id=5)])
        self.resolved(review_run(), api)
        self.assertNotIn(f"/repos/{REPO}/actions/runs/900/jobs?filter=all", api.asked)

    def test_a_merge_after_no_refusal_names_itself_and_says_none(self):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(self.resolved(review_run(), Github([gate_run(id=5)])), str(PR))
        self.assertEqual(out.getvalue(), ASKS_FOR.format(PR) + NAMES_ITS.format(PR))

    def two(self, waker, **fails):
        """The resolver, woken by the Pipeline of 8, where 7 waited for that check alone."""
        ns = resolver()
        ns["let_in"] = lambda *_: None
        api = Github([gate_run(id=5), gate(8, 9, head_branch="decoy")]).another(8, head=head_of("decoy"))
        api.fails = {(method, f"/repos/{REPO}/pulls/8{end}"): fail(ns) for (method, end), fail in fails["fails"].items()}
        with contextlib.redirect_stdout(io.StringIO()) as out:
            said = self.resolved(waker, api, ns=ns)
        return ns, api, said, out.getvalue()

    def test_what_is_wrong_with_one_does_not_keep_the_others_from_their_merge(self):
        for name, method, end, fail in (
            ("refused", "GET", "", lambda ns: ns["Refused"]("no", 404, "")),
            ("not answered", "GET", "", lambda ns: ns["PostMergeError"]("HTTP 502")),
            ("git failed", "GET", "", lambda ns: ns["GitError"]("git fetch: no")),
            ("without what it asks for", "GET", "", lambda ns: KeyError("head")),
        ):
            with self.subTest(name):
                ns, api, said, out = self.two(pipeline(8, head_branch="decoy"), fails={(method, end): fail})
                self.assertEqual((said, api.merges()), (str(PR), [PR]))
                merged = ASKS_FOR.format(PR) + NAMES_ITS.format(PR)
                self.assertEqual(out, f"{merged}::notice title=Not merged::{fail(ns)}\n")
        refused = ASKS_FOR.format(8) + REFUSED.format(8)
        for code, why, says in (
            (405, 'Required status check "merge" is expected.', NONE_IS_TO_COME),
            (405, "", f"GitHub refused the merge (HTTP 405). {AGAIN}"),
            (409, "", f"GitHub refused the merge (HTTP 409). {AGAIN}"),
        ):
            with self.subTest(code, why=why):
                busy = {("PUT", "/merge"): lambda ns, code=code, why=why: ns["Refused"](f"HTTP {code}", code, why)}
                _, api, said, out = self.two(pipeline(8, head_branch="decoy"), fails=busy)
                self.assertEqual((said, api.merges()), (str(PR), [PR]))
                self.assertEqual(out, f"{refused}{merged}::notice title=Not merged::{says}\n")

    def test_one_that_was_refused_and_may_have_been_merged_by_another_is_the_last(self):
        """One that is of another branch by now was not merged into main."""
        theirs, asked = f"/repos/{REPO}/pulls/8", f"/repos/{REPO}/pulls/8/merge"
        elsewhere = {"base": {"ref": "next", "repo": {"full_name": REPO}}}
        unknown = ", and nothing says who merged it, if anyone did: "
        for code in (405, 409):
            refusal = f"GitHub refused the merge (HTTP {code})"
            for change, fail, ends in (
                (elsewhere, None, str(PR)),
                ({**MADE, "merge_commit_sha": None}, None, "GitHub did not return a full commit SHA"),
                ({}, lambda ns: ns["PostMergeError"]("502"), f"{refusal}{unknown}502. Run this job again"),
                ({}, lambda ns: ns["Refused"]("403", 403, ""), f"{refusal}{unknown}403. Run this job again"),
                ({}, lambda _: OSError("cut"), f"{refusal}{unknown}cut. Run this job again"),
            ):
                ns, api = resolver(), Github([gate_run(id=5), gate(8, 9, head_branch="decoy")])
                ns["let_in"] = lambda *_: None
                api.another(8, head=head_of("decoy"))
                request = api.request

                def answers(method, path, body=None, ns=ns, api=api, code=code, more=(change, fail), request=request):
                    if (method, path) != ("PUT", asked):
                        return request(method, path, body)
                    api.pulls[1].update(more[0])
                    if more[1]:
                        api.fails["GET", theirs] = more[1](ns)
                    raise ns["Refused"](f"HTTP {code}", code, "")

                api.request = answers
                with self.subTest(code, ends=ends), contextlib.redirect_stdout(io.StringIO()) as out:
                    said, merges = self.resolved(pipeline(8, head_branch="decoy"), api, ns=ns), ends == str(PR)
                    self.assertEqual((said, api.merges()), (ends, [PR] if merges else []))
                    notice = f"::notice title=Not merged::{refusal}, and then: PR base is not this main\n"
                    merged = REFUSED.format(8) + ASKS_FOR.format(PR) + NAMES_ITS.format(PR) + notice
                    self.assertEqual(out.getvalue(), ASKS_FOR.format(8) + (merged if merges else NAMED.format(8)))
                    self.assertTrue(merges or self.waits is False)

    def test_one_that_someone_merged_while_this_run_looked_at_it_is_tested(self):
        """Whoever did: a merge by a job starts no run of main, and one by a person does."""
        push = {
            "event": "push", "head_sha": MERGED, "path": PIPELINE, "head_branch": "main", "status": "queued",
            "conclusion": None,
        }  # fmt: skip
        path = f"/repos/{REPO}/pulls/{PR}"
        for waker in (review_run(), gate_run(id=5)):
            for pushes, tests in ((), "true"), ((push,), "false"):
                for reads in (1, 2):
                    with self.subTest(waker=waker["name"], pushes=len(pushes), reads=reads):
                        api = Github([gate_run(id=5)], pushes=pushes)
                        api.pr["title"] = "ci: a change" if reads == 2 else "do not merge"
                        since = {**api.pr, **MADE, "title": "do not merge"}
                        self.reads(api, path, [*[dict(api.pr)] * (reads - 1), since])
                        self.assertEqual((self.resolved(waker, api), api.merges()), (str(PR), []))
                        self.assertEqual((self.given["tested_sha"], self.given["run_tests"]), (MERGED, tests))

    def test_a_merge_that_may_have_been_made_is_the_last(self):
        for fail in (lambda ns: ns["PostMergeError"]("HTTP 502"), lambda ns: OSError("cut")):
            _, api, said, out = self.two(pipeline(8, head_branch="decoy"), fails={("PUT", "/merge"): fail})
            with self.subTest(said):
                self.assertIn(said, ("HTTP 502", "cut"))
                self.assertEqual((api.writes, self.waits), ([], False))
                self.assertEqual(out, ASKS_FOR.format(8) + NAMED.format(8))

    def test_when_none_merges_the_run_waits_only_if_each_of_them_does(self):
        api = Github([gate_run(id=5)]).another(8, head=head_of("decoy"))
        api.pr["draft"] = True
        ns = resolver()
        api.fails = {("GET", f"/repos/{REPO}/pulls/8"): ns["Refused"]("no", 404, "")}
        said = self.resolved(review_run(), api, ns=ns)
        self.assertRegex(said, r"^#7: merge held: this pull request is closed, or a draft\. .*; #8: no$")
        self.assertEqual((self.waits, type(self.error)), (False, ns["PostMergeError"]))

    def test_whose_the_gate_is_that_woke_it_is_asked_of_github(self):
        """Nothing says that an event has the workflows that its run called."""
        api = Github([gate_run(id=5)])
        api.pr.update(MADE)
        told = {name: value for name, value in gate_run(id=5).items() if name != "referenced_workflows"}
        given = resolver()["resolve"](event(told), REPO, api, attempt())
        self.assertEqual((given["pr_number"], given["run_tests"]), (str(PR), "true"))

    def test_the_job_that_merges_has_the_name_that_github_gives_it(self):
        names = ("pipeline-after-merge.yml", "pipeline-post-merge.yml")
        flows = [yaml.safe_load((WORKFLOWS / name).read_text())["jobs"] for name in names]
        [(caller, calling)] = [
            (name, job) for name, job in flows[0].items() if job["uses"] == "./.github/workflows/pipeline-post-merge.yml"
        ]
        [(name, merging, step)] = [
            (name, job, step["name"])
            for name, job in flows[1].items()
            for step in job.get("steps", ())
            if "claude-review/resolver.py" in step.get("run", "")
        ]
        self.assertEqual([job.get("name") for job in (calling, merging)], [None, None])
        self.assertEqual((resolver()["JOB"], resolver()["STEP"]), (f"{caller} / {name}", step))
        # It reads what its earlier attempts wrote, and a workflow that is called has no right that its caller lacks.
        self.assertEqual([job["permissions"]["checks"] for job in (calling, merging)], ["read", "read"])

    def test_the_open_one_of_a_branch_comes_before_the_one_that_was_merged(self):
        """That one had a gate of its own on this commit, which succeeded."""
        for order in (1, -1):
            for draft in (False, True):
                with self.subTest(order=order, draft=draft):
                    api = Github([gate_run(), gate(3, 4)]).another(3, **MADE)
                    api.pr["draft"] = draft
                    api.pulls = api.pulls[::order]
                    if draft:
                        self.held(review_run(), api, "merge held: this pull request is closed, or a draft.")
                    else:
                        self.assertEqual((self.resolved(review_run(), api), api.merges()), (str(PR), [PR]))

    def test_no_successful_gate_holds_the_merge(self):
        for waker in (review_run(), pipeline()):
            for gates, said in (
                ([], NO_GATE), ([gate_run(head_sha=NOW)], NO_GATE), ([gate_run(conclusion="failure")], FAILED),
            ):  # fmt: skip
                with self.subTest(waker=waker["name"], said=said):
                    self.held(waker, Github(gates), said)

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

    def refused(self, code, why="", moved=None, now=None, runs=()):
        """What is said of a merge that GitHub refuses so, whether it waits, and whether nothing was done. `moved` is
        the head of the branch by then, `now` what else the pull request says, and `runs` are the Pipelines."""
        api, ns = FakeGitHub(gate_runs=[gate_run(), *runs]), resolver()
        api.fails[("PUT", f"/repos/{REPO}/pulls/{PR}/merge")] = ns["Refused"](f"HTTP {code}", code, why)
        merged = {**api.pr}
        if moved:
            api.pr["head"] = {**api.pr["head"], **moved}
        api.pr.update(now or {})
        with self.assertRaises(ns["PostMergeError"]) as caught:
            ns["merge"](merged, REPO, api)
        said = str(caught.exception)
        self.assertFalse(why and why in said, said)
        return said, *(isinstance(caught.exception, ns[kind]) for kind in ("Held", "Refused"))

    def test_a_merge_refused_for_a_required_check_is_held(self):
        """The end of the Pipeline, whose `merge` main requires, asks for it again. None is there yet."""
        for why in (
            'Required status check "merge" is expected.',
            'Required status check "merge" is pending.',
            'Required status check "merge" is failing.',
            "2 of 2 required status checks are expected.",
            "2 of 2 required status checks have not succeeded: 1 expected and 1 pending.",
        ):
            with self.subTest(why):
                self.assertEqual(self.refused(405, why), self.held_or_red(NONE_YET.format("pipeline.yml")))

    def test_it_is_held_while_a_pipeline_of_the_commit_is_to_end_well(self):
        """Once the last one did, its end is here: the event that says so can have woken this very run, and GitHub
        still answers as before it. Green, the run would wait for what does not come again."""
        goes_on, failed = {"status": "in_progress", "conclusion": None}, {"conclusion": "failure"}
        runs_77, runs_78 = (GOES_ON.format(run, "pipeline.yml") for run in (77, 78))
        failed_77, failed_78 = (ENDED_BADLY.format(run, "pipeline.yml") for run in (77, 78))
        for name, runs, waits in (
            ("it runs", [pipeline(**goes_on)], runs_77),
            ("it waits for a machine", [pipeline(status="queued", conclusion=None)], runs_77),
            ("it failed", [pipeline(**failed)], failed_77),
            ("it was cancelled", [pipeline(conclusion="cancelled")], failed_77),
            ("the last one failed", [pipeline(), pipeline(id=78, **failed)], failed_78),
            # That of another pull request of the commit gives the check too.
            ("an older one runs", [pipeline(8, **goes_on), pipeline(id=78)], runs_77),
            ("the last one runs", [pipeline(**failed), pipeline(id=78, **goes_on)], runs_78),
            ("it succeeded", [pipeline()], ""),
            ("the last one succeeded", [pipeline(**failed), pipeline(8, id=78)], ""),
            ("that of another commit runs", [pipeline(), pipeline(id=78, head_sha=NOW, **goes_on)], ""),
            ("another workflow runs", [pipeline(), pipeline(id=78, path=".github/workflows/x.yml", **goes_on)], ""),
            ("a push runs", [pipeline(), pipeline(id=78, event="push", **goes_on)], ""),
        ):
            for order in (1, -1):
                with self.subTest(name, order=order):
                    ended = self.refused(405, 'Required status check "merge" is expected.', runs=runs[::order])
                    self.assertEqual(ended, self.held_or_red(waits))

    @staticmethod
    def held_or_red(waits):
        """What is said of a merge that waits, for what the notice says, or for nothing."""
        return (f"merge held: {CHECK}. {waits}", True, False) if waits else (NONE_IS_TO_COME, False, True)

    def test_a_run_that_github_did_not_start_brings_no_check(self):
        """It has no job: attempt 2 of run 51175005526 of architect-os, and run 30168584039 of this repository. So the
        check that GitHub asks for is that of the last run which began. Of a gate that did not start GitHub gives no
        pull request, and nothing ends that would wake the resolver."""
        unstarted = {"id": 900, "conclusion": "startup_failure", "referenced_workflows": []}
        theirs = gate(8, 800, "failure", head_branch="x")
        no_name = gate_run(id=800, conclusion="failure", referenced_workflows=[])
        linux, merge = ('Required status check "gate-linux" is expected.', 'Required status check "merge" is expected.')
        for name, check, runs, waits in (
            ("beside a gate that succeeded", linux, [gate_run(**unstarted)], ""),
            ("after another one's that failed", linux, [theirs, gate_run(**unstarted)],
             ENDED_BADLY.format(800, "gate.yml")),
            # Its base has an older gate.yml, whose jobs give the check all the same.
            ("after one that names nobody and failed", linux, [no_name, gate_run(**unstarted)],
             ENDED_BADLY.format(800, "gate.yml")),
            ("alone", merge, [pipeline(**unstarted)], ENDED_BADLY.format(900, "pipeline.yml")),
        ):  # fmt: skip
            with self.subTest(name):
                self.assertEqual(self.refused(405, check, runs=runs), self.held_or_red(waits))

    def test_each_check_is_awaited_of_the_workflow_that_gives_it(self):
        """Main can require those of the gate too. When several are missing GitHub names none of them."""
        goes_on = {"status": "in_progress", "conclusion": None}
        fork = {"head_branch": "x", "head_repository": {"full_name": "someone/fork"}}
        ended, runs, failed = pipeline(), pipeline(**goes_on), pipeline(conclusion="failure")
        theirs, theirs_failed = gate(8, 900, **{**fork, **goes_on}), gate(8, 900, "failure", **fork)
        several = "2 of 2 required status checks are expected."
        for name, brings, others in (
            ('Required status check "merge" is expected.', [runs, failed], [theirs, theirs_failed]),
            ('Required status check "gate-linux" is expected.', [theirs, theirs_failed], [runs, failed]),
            ('Required status check "gate-macos" is pending.', [theirs, theirs_failed], [runs, failed]),
            (several, [theirs, theirs_failed, runs, failed], []),
            # That of no workflow which wakes the resolver.
            ('Required status check "license/cla" is expected.', [], [theirs, theirs_failed, runs, failed]),
            (several, [], [gate(8, 900, **fork)]),
        ):
            for one, waits in [(one, True) for one in brings] + [(one, False) for one in others]:
                with self.subTest(name, one=one["name"], ends=one["conclusion"]):
                    beside = [] if one["name"] == "Pipeline" else [ended]
                    said = (ENDED_BADLY if one["conclusion"] else GOES_ON).format(one["id"], Path(one["path"]).name)
                    expected = self.held_or_red(said if waits else "")
                    self.assertEqual(self.refused(405, name, runs=[*beside, one]), expected)
        said = 'Repository rule violations found\n\nRequired status check "gate-linux" is expected.\n\n'
        self.assertEqual(self.refused(405, said, runs=[failed]), self.held_or_red(""))

    def test_each_check_that_main_requires_is_that_of_a_job_of_its_workflow(self):
        """Those of the ruleset, and `merge`, which the protection of main requires until it is applied."""
        ruleset = json.loads((WORKFLOWS.parents[1] / "docs/design/ruleset-main.json").read_text())
        [checks] = [
            rule["parameters"]["required_status_checks"]
            for rule in ruleset["rules"]
            if rule["type"] == "required_status_checks"
        ]
        gives = resolver()["CHECKS"]
        self.assertEqual(gives.keys(), {"merge", *(check["context"] for check in checks)})
        for name, file in gives.items():
            jobs = yaml.safe_load((WORKFLOWS / file).read_text())["jobs"]
            self.assertIn(name, [job.get("name", key) for key, job in jobs.items()])

    def test_a_check_of_which_nothing_says_whether_it_is_to_come_ends_the_run_red(self):
        """The merge was refused, so the others are judged all the same."""
        listed = f"/repos/{REPO}/actions/workflows/pipeline.yml/runs?head_sha={HEAD}&event=pull_request"
        refused = ASKS_FOR.format(PR) + REFUSED.format(PR)
        for others in (0, 1):
            with self.subTest(others=others):
                api, ns = Github([gate_run(id=5), gate(8, 9, head_branch="decoy")]), resolver()
                ns["let_in"] = lambda *_: None
                if others:
                    api.another(8, head=head_of("decoy"))
                why = 'Required status check "merge" is expected.'
                api.fails["PUT", f"/repos/{REPO}/pulls/{PR}/merge"] = ns["Refused"]("HTTP 405", 405, why)
                records = api.records

                def silent(path, key=None, ns=ns, records=records):
                    if path == listed:
                        raise ns["PostMergeError"]("HTTP 502")
                    return records(path, key)

                api.records = silent
                said = f"{CHECK}, and nothing says whether it is still to come: HTTP 502. {AGAIN}"
                with contextlib.redirect_stdout(io.StringIO()) as out:
                    self.assertEqual(self.resolved(review_run(), api, ns=ns), "8" if others else said)
                self.assertEqual(api.merges(), [8] * others)
                if others:
                    merged = refused + ASKS_FOR.format(8) + NAMES_ITS.format(8)
                    self.assertEqual(out.getvalue(), f"{merged}::notice title=Not merged::{said}\n")
                else:
                    self.assertEqual((self.waits, out.getvalue()), (False, refused))

    def test_a_merge_refused_for_another_reason_ends_the_run_red(self):
        """No run is to come that would ask for it again."""
        for code, why in (
            (405, "Base branch was modified. Review and try the merge again."),
            (405, "Pull Request is not mergeable"),
            (405, "At least 1 approving review is required by reviewers with write access."),
            (405, ""),
            (403, "Resource not accessible by integration"),
            (422, 'Required status check "merge" is expected.'),
            (409, "Head branch was modified. Review and try the merge again."),
        ):
            with self.subTest(code, why=why):
                said = f"GitHub refused the merge (HTTP {code}). {AGAIN}"
                self.assertEqual(self.refused(code, why), (said, False, True))

    def test_a_branch_that_moved_meanwhile_waits_for_the_gate_of_its_new_head(self):
        for code in (405, 409):
            said = self.refused(code, "the reason", moved={"sha": NOW})
            self.assertEqual(said, ("PR head advanced after testing", True, False))
        # Of any other refusal the head is not the reason.
        self.assertEqual(self.refused(403, "the reason", moved={"sha": NOW})[1:], (False, True))
        # A branch renamed or deleted meanwhile is no new head.
        self.assertEqual(self.refused(409, "the reason", moved={"repo": {"full_name": "someone/fork"}})[1], False)

    def test_a_pull_request_that_is_not_ready_any_more_waits(self):
        """What a person did in the last second is no failure of main."""
        held = "merge held: this pull request is closed, or a draft. "
        held += "Its Pipeline runs again once it is reopened or marked as ready"
        for now in ({"state": "closed"}, {"draft": True}):
            for code in (405, 409):
                with self.subTest(now, code=code):
                    self.assertEqual(self.refused(code, "the reason", now=now), (held, True, False))
            self.assertEqual(self.refused(403, "the reason", now=now)[1:], (False, True))

    def test_one_that_someone_merged_first_is_tested_unless_its_push_is(self):
        self.assertEqual(self.refused(403, "the reason", now=MADE)[1:], (False, True))
        push = {
            "event": "push", "head_sha": MERGED, "path": PIPELINE, "head_branch": "main", "status": "queued",
            "conclusion": None,
        }  # fmt: skip
        for waker in (review_run(), gate_run(id=5)):
            for code in (405, 409):
                for pushes, tests in ((), "true"), ((push,), "false"):
                    ns, api = resolver(), Github([gate_run(id=5)], pushes=pushes).another(8, head=head_of("decoy"))
                    request = api.request

                    def answers(method, path, body=None, ns=ns, api=api, code=code, request=request):
                        if method != "PUT":
                            return request(method, path, body)
                        api.pr.update(MADE)
                        raise ns["Refused"](f"HTTP {code}", code, "")

                    api.request = answers
                    with self.subTest(code, waker=waker["name"], pushes=len(pushes)):
                        self.assertEqual((self.resolved(waker, api, ns=ns), api.merges()), (str(PR), []))
                        self.assertEqual((self.given["tested_sha"], self.given["run_tests"]), (MERGED, tests))
                        self.assertNotIn(f"/repos/{REPO}/pulls/8", api.asked)


class ReadAgainTests(unittest.TestCase):
    """GitHub binds a merge to the head alone. What else can change is read again right before it."""

    def merges(self, api, says=given()):
        """The refusal, or None when it merges."""
        ns = resolver(says)
        try:
            ns["merge"](ns["ready"](ns["Judged"](api.pr, api, PlayedGit(says))), REPO, api)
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
        said = self.merges(api)
        self.assertEqual(said.split(". ")[0], 'merge held: 1 open review thread(s): "scripts/a.py":12')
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
