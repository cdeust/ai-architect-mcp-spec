"""The review's completion wakes the resolver too, so the merge does not depend on
which of the review and the gate finishes first (ADR-1127)."""

import contextlib
import io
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
NOW = "9" * 40
NOBODY = "merge held: no pull request of this repository into main has this head now"
NO_GATE = "merge held: no gate of this pull request ran on this head"
RUNS = "merge held: the last gate of this pull request has not ended on this head"
FAILED = "merge held: the last gate of this pull request did not succeed on this head"
MADE = {"state": "closed", "merged": True, "merged_at": "2026-12-24T02:05:50Z", "merge_commit_sha": MERGED}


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
        refused = "source gate calls a workflow that is not of the commit"
        chosen = {"path": f"{REPO}/.github/workflows/gate-proof.yml@{PROVED}", "sha": PROVED}
        for change, said in (
            ({"conclusion": "failure"}, FAILED),
            ({"conclusion": "cancelled"}, FAILED),
            ({"conclusion": "startup_failure", "referenced_workflows": []}, FAILED),
            ({"status": "in_progress", "conclusion": None}, RUNS),
            ({"status": "queued", "conclusion": None, "referenced_workflows": []}, RUNS),
            ({"referenced_workflows": [chosen]}, refused),
        ):
            for waker in (review_run(), pipeline()):
                for gates in ([gate_run(id=5), gate_run(id=9, **change)], [gate_run(id=9, **change), gate_run(id=5)]):
                    with self.subTest(change=change, waker=waker["name"], first=gates[0]["id"]):
                        self.held(waker, Github(gates), said, waits=said != refused)
                        # And an older one of these takes nothing from one that succeeded since.
                        api = Github([{**run, "id": 14 - run["id"]} for run in gates])
                        self.assertEqual((self.resolved(waker, api), api.merges()), (str(PR), [PR]))

    def test_the_gate_that_decides_is_read_after_its_jobs(self):
        """GitHub lists a run, and gives its jobs, for a while as its last attempt left them."""
        for change, said, waits in (
            ({"run_attempt": 2, "status": "queued", "conclusion": None}, RUNS, True),
            ({"run_attempt": 2, "conclusion": "failure"}, FAILED, True),
            ({"id": 6}, "source run identity changed", False),
        ):
            with self.subTest(change):
                api, path = Github([gate_run(id=5)]), f"/repos/{REPO}/actions/runs/5"
                request = api.request
                api.request = lambda method, asked, body=None, change=change, api=api, request=request: (
                    {**request(method, asked, body), **change} if asked == path else request(method, asked, body)
                )
                self.held(review_run(), api, said, waits)
                self.assertLess(api.asked.index(f"{path}/jobs?filter=all"), api.asked.index(path))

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

    def test_a_first_attempt_asks_for_no_earlier_one(self):
        api = Github([gate_run(id=5)])
        self.resolved(review_run(), api)
        self.assertNotIn(f"/repos/{REPO}/actions/runs/900/jobs?filter=all", api.asked)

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
            ("refused", "GET", "", lambda ns: ns["Refused"]("no")),
            ("not answered", "GET", "", lambda ns: ns["PostMergeError"]("HTTP 502")),
            ("git failed", "GET", "", lambda ns: ns["GitError"]("git fetch: no")),
            ("without what it asks for", "GET", "", lambda ns: KeyError("head")),
            ("the branch moved", "PUT", "/merge", lambda ns: ns["Refused"]("HTTP 409")),
        ):
            with self.subTest(name):
                ns, api, said, out = self.two(pipeline(8, head_branch="decoy"), fails={(method, end): fail})
                self.assertEqual((said, api.merges()), (str(PR), [PR]))
                self.assertEqual(out, f"::notice title=Not merged::{fail(ns)}\n")
        busy = {("PUT", "/merge"): lambda ns: ns["Refused"]("GitHub PUT /x: HTTP 405")}
        _, api, said, out = self.two(pipeline(8, head_branch="decoy"), fails=busy)
        self.assertEqual((said, api.merges()), (str(PR), [PR]))
        why = "merge held: GitHub refused the merge (GitHub PUT /x: HTTP 405)"
        self.assertEqual(out, f"::notice title=Not merged::{why}\n")

    def test_a_merge_that_may_have_been_made_is_the_last(self):
        for fail in (lambda ns: ns["PostMergeError"]("HTTP 502"), lambda ns: OSError("cut")):
            _, api, said, out = self.two(pipeline(8, head_branch="decoy"), fails={("PUT", "/merge"): fail})
            with self.subTest(said):
                self.assertIn(said, ("HTTP 502", "cut"))
                self.assertEqual((api.writes, out, self.waits), ([], "", False))

    def test_when_none_merges_the_run_waits_only_if_each_of_them_does(self):
        api = Github([gate_run(id=5)]).another(8, head=head_of("decoy"))
        api.pr["draft"] = True
        ns = resolver()
        api.fails = {("GET", f"/repos/{REPO}/pulls/8"): ns["Refused"]("no")}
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
        [(name, merging)] = [
            (name, job)
            for name, job in flows[1].items()
            if any("claude-review/resolver.py" in step.get("run", "") for step in job.get("steps", ()))
        ]
        self.assertEqual([job.get("name") for job in (calling, merging)], [None, None])
        self.assertEqual(resolver()["JOB"], f"{caller} / {name}")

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

    def test_a_merge_refused_for_a_pending_required_check_is_held(self):
        for code in (405, 403, 409, 422, 500):
            with self.subTest(code=code):
                api, ns = FakeGitHub(), resolver()
                request = api.request

                def refuses(method, path, body=None, code=code):
                    if method == "PUT":
                        raise ns["PostMergeError" if code == 500 else "Refused"](f"GitHub PUT {path}: HTTP {code}")
                    return request(method, path, body)

                api.request = refuses
                with self.assertRaises(ns["PostMergeError"]) as caught:
                    ns["merge"](api.pr, REPO, api)
                self.assertEqual(isinstance(caught.exception, ns["Held"]), code == 405, caught.exception)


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
