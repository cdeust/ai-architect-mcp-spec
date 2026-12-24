"""The Claude review budget: three reviews per PR, counted from the runs of the default branch's file.

Source: ADR-1119, docs/design/reviews-of-any-size.md, scripts/ci_review_runs.py and scripts/ci_review_budget.py. The GitHub played here applies
the `--jq` filters of the scripts with jq, and gives the artifacts of the exact name asked.
"""

from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
FILE = "claude-review.yml"
HEAD, OLD, OLDER = "a" * 40, "b" * 40, "c" * 40
BRANCH = "feat/x"


def load(name="ci_review_budget"):
    spec = importlib.util.spec_from_file_location(name, ROOT / f"scripts/{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def pull(**changes):
    head = {"sha": HEAD, "ref": BRANCH, "repo": {"full_name": "o/r"}}
    base = {"ref": "main", "repo": {"full_name": "o/r"}}
    row = {
        "number": 7, "state": "open", "draft": False, "head": head, "base": base,
        "user": {"login": "someone"}, "author_association": "OWNER", "labels": [],
    }
    return {**row, **changes}


def run(run_id, head, branch=BRANCH, title="PR Review", file=FILE, **changes):
    """A run of a review as GitHub files it: under the default branch and its commit, whatever it reviewed."""
    row = {
        "id": run_id, "status": "completed", "conclusion": "success", "run_attempt": 1, "event": "workflow_run",
        "head_branch": "main", "head_sha": "f" * 40, "path": f".github/workflows/{file}", "display_title": f"{title} {branch} {head}",
    }
    return {**row, **changes}


def session(
    part=1, count=1, outcome="success", attempt=1, name="Claude review", step="Hand the answer over",
    at="2026-12-02T00:00:00Z", ended=None,
):
    """One whose step `step` ended with `outcome`, and so did the job when `ended` does not say otherwise."""
    steps = [{"name": "PR Review", "conclusion": "success"}, {"name": step, "conclusion": outcome}]
    said = {"name": f"{name} ({part} of {count})", "run_attempt": attempt, "started_at": at, "steps": steps}
    return {**said, "conclusion": ended or outcome}


class FakeGitHub:
    """Each run left an artifact named after pull request 7, but those of `left`, which says what the others left.
    `answers` names those that a run holds of its sessions."""

    def __init__(self, pulls=(), runs=(), jobs=None, left=None, answers=None):
        self.pulls, self.runs, self.jobs, self.asked = list(pulls), {row["id"]: row for row in runs}, jobs or {}, []
        self.answers = answers or {}
        self.left = {**{row["id"]: f"{Path(row['path']).stem}-of-7" for row in runs}, **(left or {})}

    def artifacts(self, name):
        rows = [{"id": 5000 + run_id, "workflow_run": {"id": run_id}} for run_id, given in self.left.items() if given == name]
        return {"total_count": len(rows), "artifacts": rows}

    @staticmethod
    def is_listed(row, state, base, head):
        """GitHub gives every pull request when it is asked for a head without its branch."""
        owner, _, branch = head.partition(":")
        assert owner == "o", head
        its = (row["head"]["repo"] or {"full_name": "/"})["full_name"].split("/")[0], row["head"]["ref"]
        return (row["state"], row["base"]["ref"]) == (state, base) and (not branch or its == (owner, branch))

    def document(self, args):
        url = urlsplit(args[0])
        self.asked.append(url.path.partition("/o/r/")[2])
        # A list is asked by the largest pages, and all of them.
        assert "per_page" not in url.query or ("--paginate" in args and parse_qs(url.query)["per_page"] == ["100"])
        if url.path == "repos/o/r/pulls":
            where = {name: values[0] for name, values in parse_qs(url.query).items() if name != "per_page"}
            assert where.keys() == {"state", "base", "head"}, where
            return [row for row in self.pulls if self.is_listed(row, **where)]
        if url.path.endswith("/jobs"):
            assert parse_qs(url.query)["filter"] == ["all"], "a review paid in an earlier attempt is paid"
            jobs = self.jobs.get(int(url.path.split("/")[-2]), [session()])
            return {"jobs": [{"name": "Claude review budget", "run_attempt": 1, "steps": []}, *jobs]}
        if url.path.endswith("/artifacts") and "/actions/runs/" in url.path:
            return {"artifacts": [{"name": name} for name in self.answers.get(int(url.path.split("/")[-2]), ())]}
        if url.path.endswith("/actions/artifacts"):
            return self.artifacts(*parse_qs(url.query)["name"])
        assert url.path.rpartition("/")[0].endswith("/actions/runs"), url.path
        return self.runs[int(url.path.rpartition("/")[2])]

    def __call__(self, args):
        document = json.dumps(self.document(args))
        done = subprocess.run(["jq", "-c", args[args.index("--jq") + 1]], input=document, capture_output=True, text=True, check=True)
        return done.stdout


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class BudgetTests(unittest.TestCase):
    def setUp(self):
        self.ns = load()

    def budget(self, github, file=FILE, run_id=99, attempt=1):
        return self.ns.budget(github, self.ns.Asked("o/r", file, BRANCH, HEAD, run_id, attempt))

    def test_the_first_review_runs_with_nothing_before_it(self):
        out = self.budget(FakeGitHub([pull()]))
        self.assertEqual(
            out,
            {
                "pr": 7, "skip": "false", "round": 1, "cap": 3, "reviews": "[]", "why": "review",
            },
        )

    def test_the_third_review_runs_and_names_those_before_it(self):
        out = self.budget(FakeGitHub([pull()], [run(1, OLDER), run(2, OLD)]))
        self.assertEqual((out["skip"], out["round"]), ("false", 3))
        named = [{"head": OLDER, "run": 1, "attempt": 1}, {"head": OLD, "run": 2, "attempt": 1}]
        self.assertCountEqual(json.loads(out["reviews"]), named)

    def test_a_fourth_review_is_not_run_and_the_label_grants_one_more(self):
        spent = [run(1, "1" * 40), run(2, OLDER), run(3, OLD)]
        self.assertEqual(self.budget(FakeGitHub([pull()], spent))["why"], "budget spent")
        labelled = pull(labels=[{"name": "claude-rereview"}])
        self.assertEqual(self.budget(FakeGitHub([labelled], spent))["skip"], "false")
        fourth = [*spent, run(4, "4" * 40)]
        self.assertEqual(self.budget(FakeGitHub([labelled], fourth))["why"], "budget spent")

    def test_a_head_is_reviewed_once_unless_the_label_asks_again(self):
        done = [run(1, HEAD)]
        self.assertEqual(self.budget(FakeGitHub([pull()], done))["why"], "head reviewed")
        asked = self.budget(FakeGitHub([pull(labels=[{"name": "claude-rereview"}])], done))
        self.assertEqual((asked["skip"], json.loads(asked["reviews"])), ("false", [{"head": HEAD, "run": 1, "attempt": 1}]))

    def test_the_run_itself_is_not_counted(self):
        out = self.budget(FakeGitHub([pull()], [run(99, HEAD)]), run_id=99)
        self.assertEqual((out["skip"], out["round"]), ("false", 1))

    def test_a_review_counts_when_every_part_ran_the_model_in_some_attempt(self):
        """One in which a part gave no answer spends no round, and what the others found is read all the same."""
        jobs = {
            # Its second part was run again.
            1: [
                *(session(1, 2, attempt=attempt) for attempt in (1, 2)), session(2, 2, "failure"),
                session(2, 2, attempt=2, at="2026-12-02T01:00:00Z"),
            ],
            2: [session(1, 2), session(2, 2, "failure")],
            3: [session(1, 1, "skipped")],
            4: [],  # past the cap: no session
        }
        runs = [run(1, "1" * 40), run(2, "2" * 40), run(3, "3" * 40), run(4, "4" * 40)]
        out = self.budget(FakeGitHub([pull()], runs, jobs))
        self.assertEqual((out["round"], out["why"]), (2, "review"))
        read = [(one["run"], one["attempt"]) for one in json.loads(out["reviews"])]
        self.assertEqual(read, [(1, 1), (1, 2), (2, 1)])

    def test_a_head_with_a_part_that_nobody_answered_for_is_not_reviewed(self):
        github = FakeGitHub([pull()], [run(1, HEAD)], {1: [session(1, 2), session(2, 2, "failure")]})
        out = self.budget(github)
        self.assertEqual((out["skip"], out["round"]), ("false", 1))
        self.assertEqual(json.loads(out["reviews"]), [{"head": HEAD, "run": 1, "attempt": 1}])

    def reviews(self, jobs, runs=1, answers=(), **this):
        """The run and the attempt of each review handed over, for runs that each did these jobs."""
        rows, numbers = [run(number, OLD, run_attempt=3) for number in range(1, runs + 1)], range(1, runs + 1)
        github = FakeGitHub([pull()], rows, dict.fromkeys(numbers, jobs), answers=dict.fromkeys(numbers, answers))
        out = self.budget(github, **this)
        return out["round"], sorted((one["run"], one["attempt"]) for one in json.loads(out["reviews"]))

    def test_each_attempt_that_made_a_review_is_handed_over_and_its_run_counts_once(self):
        at = [f"2026-12-02T0{hour}:00:00Z" for hour in range(6)]
        first = [session(1, 2, at=at[0]), session(2, 2, at=at[1])]
        kept = [session(1, 2, attempt=2, at=at[0]), session(2, 2, attempt=2, at=at[1])]
        for name, jobs, attempts in (
            ("a session was run again, and the other is listed as it was", [*first, kept[0], session(2, 2, attempt=2, at=at[3])], [1, 2]),
            ("only the publisher was run again", [*first, *kept], [1]),
            ("all was run again, and no session was asked", [*first, session(outcome="skipped", attempt=2, at=at[3])], [1]),
            ("a session was run again, and failed", [*first, kept[0], session(2, 2, "failure", attempt=2, at=at[3])], [1]),
            ("it failed, then answered", [first[0], session(2, 2, "failure", at=at[1]), kept[0], session(2, 2, attempt=2, at=at[3])], [1, 2]),
            # The second time, what was left to read had another size.
            ("in other parts", [*first, session(1, 1, attempt=2, at=at[3])], [1, 2]),
            ("in other parts, one without an answer", [*first, session(1, 3, attempt=2, at=at[3]), session(2, 3, "failure", attempt=2, at=at[3])], [1, 2]),
            ("no session of it answered", [*first, session(1, 1, "failure", attempt=2, at=at[3])], [1]),
            ("three times", [*first, session(1, 1, attempt=3, at=at[5]), session(1, 1, attempt=2, at=at[4])], [1, 2, 3]),
        ):
            with self.subTest(name):
                self.assertEqual(self.reviews(jobs), (2, [(1, attempt) for attempt in attempts]))
        self.assertEqual(self.reviews([*first, session(1, 1, attempt=2, at=at[3])], runs=2), (3, [(1, 1), (1, 2), (2, 1), (2, 2)]))

    def test_a_session_that_is_cut_once_its_answer_is_there_was_heard(self):
        """The last job takes the answers by their names, whatever became of the job that left them: a Blocker of such a
        session was published, so the next review has to be given it. The session failed, so its attempt is no review."""
        at = [f"2026-12-02T0{hour}:00:00Z" for hour in range(4)]
        cut, other = session(1, 2, "failure", at=at[0]), session(2, 2, "failure", at=at[1])
        name = "claude-review-answer-5001-{}-{}".format
        self.assertEqual(self.reviews([cut, other], answers=[name(1, 1)]), (1, [(1, 1)]))
        # The other part is run again and answers. The first one is listed again as it was, and still failed.
        again = [session(1, 2, "failure", attempt=2, at=at[0]), session(2, 2, attempt=2, at=at[3])]
        self.assertEqual(self.reviews([cut, other, *again], answers=[name(1, 1), name(2, 2)]), (1, [(1, 1), (1, 2)]))
        for left in (
            [], [name(3, 1)], [name(1, 2)], ["claude-review-answer-5001-earlier"], ["claude-review-input-5001-1-1"],
            [name(1, 1) + "-1"], ["claude-security-review-answer-5001-1-1"], ["x" + name(1, 1)],
        ):
            with self.subTest(left=left):
                self.assertEqual(self.reviews([cut, other], answers=left), (1, []))

    def test_a_session_that_fails_once_its_answer_is_handed_over_is_no_review(self):
        """GitHub fails a job whose clean-up step fails. The last job then gives no verdict: this head has no review, and
        can be given one. What the session found was published, so the next review is given it."""
        failed, name = session(ended="failure"), "claude-review-answer-5001-1-1"
        self.assertEqual(self.reviews([failed], answers=[name]), (1, [(1, 1)]))
        out = self.budget(FakeGitHub([pull()], [run(1, HEAD)], {1: [failed]}, answers={1: [name]}))
        self.assertEqual((out["why"], out["round"]), ("review", 1))
        out = self.budget(FakeGitHub([pull()], [run(1, HEAD)], {1: [session()]}))
        self.assertEqual((out["why"], out["round"]), ("head reviewed", 2))

    def test_the_answers_are_asked_for_only_when_a_session_did_not_end_well(self):
        for outcome, asked in (("success", False), ("failure", True)):
            github = FakeGitHub([pull()], [run(1, OLD)], {1: [session(outcome=outcome)]})
            self.budget(github)
            with self.subTest(outcome):
                self.assertEqual("actions/runs/1/artifacts" in github.asked, asked)

    def test_an_attempt_is_handed_what_those_before_it_found_and_not_itself(self):
        jobs = [session(attempt=number, at=f"2026-12-02T0{number}:00:00Z") for number in (1, 2, 3)]
        for attempt in (1, 2, 3):
            with self.subTest(attempt=attempt):
                # The budget does not count them: "Re-run all jobs" asks for that review again.
                self.assertEqual(self.reviews(jobs, run_id=1, attempt=attempt), (1, [(1, one) for one in range(1, attempt)]))

    def test_no_run_a_pull_request_can_make_counts(self):
        forged = [
            run(1, OLD, event="pull_request"),
            run(2, OLD, head_branch=BRANCH),
            run(3, OLD, path=".github/workflows/other.yml"),
            run(4, OLD, branch="another"),
            run(5, OLD, display_title=f"PR Review {BRANCH} {OLD} "),
            run(6, OLD, display_title=f"PR Review x {BRANCH} {OLD}"),
            run(7, OLD, title="Claude security review"),
        ]
        # Any run can leave an artifact of the name that a review leaves.
        github = FakeGitHub([pull()], forged, left={one["id"]: "claude-review-of-7" for one in forged})
        self.assertEqual(self.budget(github)["round"], 1)
        self.assertEqual(github.asked[2:], [f"actions/runs/{number}" for number in range(1, 8)])

    def test_the_security_review_runs_once(self):
        file = "claude-security-review.yml"
        self.assertEqual(self.budget(FakeGitHub([pull()]), file)["skip"], "false")
        done = run(1, OLD, title="Claude security review", file=file)
        jobs = {1: [session(name="Claude security review", step="Hand the answer over")]}
        out = self.budget(FakeGitHub([pull(labels=[{"name": "claude-rereview"}])], [done], jobs), file)
        self.assertEqual((out["skip"], out["cap"]), ("true", 1))

    def test_what_is_read_does_not_grow_with_the_reviews_of_others(self):
        read = []
        for count in (0, 2500):
            others = [run(10 + number, OLD, branch="other") for number in range(count)]
            left = {row["id"]: "claude-review-of-70" for row in others}
            github = FakeGitHub([pull()], [run(1, OLD), *others], left=left)
            out = self.budget(github)
            self.assertEqual((out["round"], [one["run"] for one in json.loads(out["reviews"])]), (2, [1]))
            read.append(github.asked)
        self.assertEqual(read[0], read[1])
        self.assertEqual(read[0], ["pulls", "actions/artifacts", "actions/runs/1", "actions/runs/1/jobs"])

    def leaves(self, github, skip="false", file=FILE):
        return self.ns.leaves(github, self.ns.Asked("o/r", file, BRANCH, HEAD, 99, 1), {"pr": 7, "skip": skip}, (31, 2))

    def test_a_run_leaves_its_name_for_its_request_and_for_the_pull_request_it_goes_on_to_review(self):
        for file, stem in ((FILE, "claude-review"), ("claude-security-review.yml", "claude-security-review")):
            with self.subTest(file=file):
                answers, filed = f"{stem}-asked-by-31-2", f"{stem}-of-7"
                self.assertEqual(self.leaves(FakeGitHub(), file=file), {"filed": filed, "answers": answers})
                self.assertEqual(self.leaves(FakeGitHub(), "true", file), {"filed": "", "answers": answers})

    def test_an_attempt_puts_nothing_in_the_place_of_what_one_before_it_left(self):
        # The names that another run left are no names of this one.
        for left, given in (
            ({99: "claude-review-of-7"}, {"filed": "", "answers": "claude-review-asked-by-31-2"}),
            ({99: "claude-review-asked-by-31-2"}, {"filed": "claude-review-of-7", "answers": ""}),
            ({99: "claude-review-asked-by-31-1"}, {"filed": "claude-review-of-7", "answers": "claude-review-asked-by-31-2"}),
            ({98: "claude-review-of-7"}, {"filed": "claude-review-of-7", "answers": "claude-review-asked-by-31-2"}),
        ):
            with self.subTest(left=left):
                self.assertEqual(self.leaves(FakeGitHub(left=left)), given)

    def test_runs_and_attempts_are_read_from_the_first_to_the_last(self):
        # A set of Python gives 8 before 1.
        github = FakeGitHub([pull()], [run(8, OLD), run(1, OLDER)])
        found = self.ns.runs_module.review_runs(github, "o/r", FILE, 7)
        self.assertEqual([one["id"] for one in found], [1, 8])
        self.assertEqual(self.reviews([session(attempt=8, at="2026-12-03T00:00:00Z"), session()]), (2, [(1, 1), (1, 8)]))

    def test_a_run_that_left_two_artifacts_counts_once(self):
        github = FakeGitHub([pull()], [run(1, OLD)])
        one = github.artifacts("claude-review-of-7")
        github.artifacts = lambda name: {"artifacts": one["artifacts"] * 2}
        self.assertEqual(self.budget(github)["round"], 2)

    def test_an_artifact_that_names_no_run_and_a_run_that_is_another_are_protocol_errors(self):
        github = FakeGitHub([pull()])
        for given in (None, {"id": None}, {"id": "1"}):
            github.artifacts = lambda name, given=given: {"artifacts": [{"id": 5001, "workflow_run": given}]}
            with self.subTest(given=given), self.assertRaisesRegex(self.ns.runs_module.RunsError, "^protocol$"):
                self.budget(github)
        github = FakeGitHub([pull()], [run(1, OLD)])
        github.runs[1] = run(2, OLD)
        with self.assertRaisesRegex(self.ns.runs_module.RunsError, "^protocol$"):
            self.budget(github)

    def test_a_call_goes_through_gh_api(self):
        with mock.patch("subprocess.run", return_value=mock.Mock(stdout="{}\n")) as called:
            self.assertEqual(self.ns.runs_module.gh_api(["repos/o/r"]), "{}\n")
        as_text = {"encoding": "utf-8", "errors": "replace"}
        asked = mock.call(["gh", "api", "repos/o/r"], capture_output=True, **as_text, check=True, timeout=60)
        self.assertEqual(called.call_args, asked)

    def test_an_answer_of_another_shape_is_a_protocol_error(self):
        runs = self.ns.runs_module
        with self.assertRaisesRegex(runs.RunsError, "^protocol$"):
            runs.rows('{}\n[]\n')
        self.assertEqual(runs.rows('{"a": 1}\n\n{}\n'), [{"a": 1}, {}])
        # The characters that end a line to Python and that jq writes as they are, in a title or in a name.
        for held in "\u0085\u2028\u2029":
            self.assertEqual(runs.rows(f'{{"a": "x{held}y"}}\n{{}}\n'), [{"a": f"x{held}y"}, {}])
        for change in ({"number": "7"}, {"labels": None}, {"branch": None}):
            row = {"state": "open", "draft": False, "head": HEAD, "branch": BRANCH, "repo": "o/r", "base": "main",
                   "base_repo": "o/r", "author": "someone", "association": "OWNER", "labels": [], "number": 7, **change}
            with self.subTest(change), self.assertRaisesRegex(runs.RunsError, "^protocol$"):
                self.ns.pull_of(lambda args, row=row: json.dumps(row), "o/r", BRANCH, HEAD)
        good = {"name": "Claude review (1 of 1)", "run_attempt": 1, "started_at": "2026-12-02T00:00:00Z", "answered": True}
        for change in ({"run_attempt": None}, {"answered": None}, {"started_at": None}):
            answer = json.dumps({**good, **change})
            with self.subTest(change), self.assertRaisesRegex(runs.RunsError, "^protocol$"):
                runs.sessions(lambda args, answer=answer: answer, "o/r", FILE, {"id": 1})
        waits = json.dumps({**good, "answered": False, "started_at": None})
        unheard = {1: [{**json.loads(waits), "heard": False}]}
        self.assertEqual(runs.sessions(lambda args: waits, "o/r", FILE, {"id": 1}), unheard)
        # Its answer is there, and GitHub does not say when it started.
        left = json.dumps({"name": "claude-review-answer-5001-1-1"})
        with self.assertRaisesRegex(runs.RunsError, "^protocol$"):
            runs.sessions(lambda args: left if "/artifacts?" in args[0] else waits, "o/r", FILE, {"id": 1})
        with self.assertRaisesRegex(runs.RunsError, "^protocol$"):
            runs.handed(lambda _: '{"name": null}', "o/r", FILE, 1)

    def test_a_pull_request_of_another_branch_on_the_same_commit_takes_no_review_away(self):
        """Anyone who may write here can put a branch on the head of a pull request, and open one of that branch."""
        decoy = pull(number=8, head={"sha": HEAD, "ref": "decoy", "repo": {"full_name": "o/r"}})
        for pulls in ([pull(), decoy], [decoy, pull()]):
            with self.subTest([row["number"] for row in pulls]):
                self.assertEqual(self.budget(FakeGitHub(pulls))["pr"], 7)
                asked = self.ns.Asked("o/r", FILE, "decoy", HEAD, 99, 1)
                self.assertEqual(self.ns.budget(FakeGitHub(pulls), asked)["pr"], 8)

    def test_a_failure_of_the_api_is_not_swallowed(self):
        def broken(args):
            raise subprocess.CalledProcessError(1, "gh")

        with self.assertRaises(subprocess.CalledProcessError):
            self.budget(broken)


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class PullRequestTests(unittest.TestCase):
    """Which pull request a request speaks of: read from the API, by the branch and the head commit of the event."""

    def found(self, *pulls):
        return load().pull_of(FakeGitHub(pulls), "o/r", BRANCH, HEAD)

    def test_the_branch_is_asked_for_by_its_whole_name(self):
        for branch in ("a&state=all", "é#x", "50%2F", "a b", "a\u2028b"):
            with self.subTest(branch):
                ours = pull(head={"sha": HEAD, "ref": branch, "repo": {"full_name": "o/r"}})
                self.assertEqual(load().pull_of(FakeGitHub([pull(number=8), ours]), "o/r", branch, HEAD)["number"], 7)
                self.assertIsNone(load().pull_of(FakeGitHub([pull()]), "o/r", branch, HEAD))

    def test_the_one_open_pull_request_of_a_trusted_author(self):
        for association in ("OWNER", "MEMBER", "COLLABORATOR"):
            with self.subTest(association=association):
                self.assertEqual(self.found(pull(author_association=association))["number"], 7)

    def test_the_app_that_answers_a_mention_is_reviewed(self):
        """GitHub calls it a contributor: pull request 145, the first one that it opened."""
        by_app = {"user": {"login": "claude[bot]"}, "author_association": "CONTRIBUTOR"}
        self.assertEqual(self.found(pull(**by_app))["number"], 7)
        self.assertIsNone(self.found(pull(**{**by_app, "user": {"login": "claude"}})))
        self.assertIsNone(self.found(pull(**by_app, draft=True)))

    def test_any_other_starts_no_review(self):
        fork = {"sha": HEAD, "ref": BRANCH, "repo": {"full_name": "someone/r"}}
        for change in (
            {"state": "closed"}, {"draft": True}, {"head": fork}, {"head": {**fork, "repo": None}},
            {"author_association": "CONTRIBUTOR"}, {"author_association": "NONE"},
            # Whatever GitHub says that account is to the repository, and another bot.
            {"user": {"login": "dependabot[bot]"}}, {"user": {"login": "dependabot[bot]"}, "author_association": "NONE"},
            {"user": {"login": "other[bot]"}, "author_association": "CONTRIBUTOR"},
            {"base": {"ref": "release", "repo": {"full_name": "o/r"}}},
            {"base": {"ref": "main", "repo": {"full_name": "someone/r"}}},
            {"head": {"sha": OLD, "ref": BRANCH, "repo": {"full_name": "o/r"}}},
        ):
            with self.subTest(change=str(change)[:60]):
                self.assertIsNone(self.found(pull(**change)))
        self.assertIsNone(self.found())
        self.assertIsNone(self.found(pull(), pull(number=8)))

    def test_a_stranger_on_the_same_head_takes_no_review_away(self):
        self.assertEqual(self.found(pull(number=8, author_association="NONE"), pull())["number"], 7)
        self.assertIsNone(self.found(pull(number=8, author_association="NONE"), pull(draft=True)))
        updates = pull(number=8, user={"login": "dependabot[bot]"}, author_association="COLLABORATOR")
        self.assertEqual(self.found(updates, pull())["number"], 7)

    def test_a_draft_beside_another_pull_request_is_not_the_one(self):
        self.assertIsNone(self.found(pull(draft=True), pull(number=8)))

    def test_a_head_that_is_no_commit_is_a_protocol_error(self):
        budget = load()
        for head in ("", "main", HEAD + "\n", None):
            with self.subTest(head=head), self.assertRaisesRegex(budget.runs_module.RunsError, "^protocol$"):
                budget.pull_of(FakeGitHub(), "o/r", BRANCH, head)


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class CommandTests(unittest.TestCase):
    def invoke(self, github, file=FILE):
        ns = load()
        with tempfile.TemporaryDirectory() as tmp:
            out_file = Path(tmp) / "out"
            env = {
                "GH_REPO": "o/r", "REVIEW_FILE": file, "RUN_ID": "99", "RUN_ATTEMPT": "1",
                "HEAD_BRANCH": BRANCH, "HEAD_SHA": HEAD,
                "REQUEST_ID": "31", "REQUEST_ATTEMPT": "2",
                "GITHUB_OUTPUT": str(out_file), "RUNNER_TEMP": tmp,
            }
            printed = StringIO()
            with (
                mock.patch.dict(os.environ, env),
                mock.patch.object(ns.runs_module, "gh_api", github),
                redirect_stdout(printed),
            ):
                self.assertEqual(ns.main(), 0)
            return out_file.read_text().splitlines(), printed.getvalue()

    def test_the_outputs_are_plain_key_value_lines(self):
        lines, text = self.invoke(FakeGitHub([pull()], [run(1, OLD)]))
        self.assertEqual(
            lines,
            [
                "pr=7", "skip=false", "round=2", "cap=3", 'reviews=[{"head": "%s", "run": 1, "attempt": 1}]' % OLD,
                "filed=claude-review-of-7", "answers=claude-review-asked-by-31-2",
            ],
        )
        self.assertIn("review 2 of 3 of pull request 7", text)

    def test_the_branch_and_the_head_are_those_of_the_event(self):
        decoy = pull(number=8, head={"sha": HEAD, "ref": "decoy", "repo": {"full_name": "o/r"}})
        lines, _ = self.invoke(FakeGitHub([decoy, pull()]))
        self.assertEqual(lines[0], "pr=7")

    def test_a_spent_budget_says_what_to_do(self):
        lines, text = self.invoke(FakeGitHub([pull()], [run(n, str(n) * 40) for n in (1, 2, 3)]))
        self.assertIn("skip=true", lines)
        self.assertIn("refinement PR", text)
        self.assertIn("claude-rereview", text)

    def test_a_head_that_was_reviewed_says_why_no_review_is_made(self):
        _, text = self.invoke(FakeGitHub([pull()], [run(1, HEAD)]))
        self.assertIn("this head commit was already reviewed; the label claude-rereview asks for one more", text)
        file = "claude-security-review.yml"
        jobs = {1: [session(name="Claude security review", step="Hand the answer over")]}
        done = run(1, OLD, title="Claude security review", file=file)
        _, text = self.invoke(FakeGitHub([pull()], [done], jobs), file)
        self.assertIn("::this pull request already had its review, which runs once\n", text)

    def test_a_file_that_is_no_review_ends_the_step(self):
        with self.assertRaisesRegex(SystemExit, "names no review"):
            self.invoke(FakeGitHub([pull()]), "pipeline.yml")
        done = subprocess.run([sys.executable, "-I", str(ROOT / "scripts/ci_review_budget.py")], capture_output=True,
                              text=True, env={**os.environ, "REVIEW_FILE": "pipeline.yml"})
        self.assertEqual((done.returncode, done.stderr), (1, "REVIEW_FILE names no review\n"))

    def test_no_pull_request_calls_no_model(self):
        lines, text = self.invoke(FakeGitHub())
        self.assertEqual(lines[:2], ["pr=", "skip=true"])
        said = "the branch has no open pull request into main, by an author this repository trusts, with this head"
        self.assertEqual(text, f"::notice title=Claude review not run::{said}\n")
        self.assertEqual(lines[-2:], ["filed=", "answers=claude-review-asked-by-31-2"])
        self.assertIn("no open pull request", text)

    def test_the_output_file_must_sit_inside_the_runner_temp(self):
        runs = load("ci_review_runs")
        with tempfile.TemporaryDirectory() as tmp:
            inside = {"RUNNER_TEMP": tmp, "GITHUB_OUTPUT": f"{tmp}/cmd/out"}
            self.assertEqual(runs.output_file(inside), os.path.realpath(inside["GITHUB_OUTPUT"]))
            for outside in (f"{tmp}-other/out", f"{tmp}/../out", tmp):
                with self.subTest(path=outside), self.assertRaises(SystemExit):
                    runs.output_file({"RUNNER_TEMP": tmp, "GITHUB_OUTPUT": outside})


if __name__ == "__main__":
    unittest.main()
