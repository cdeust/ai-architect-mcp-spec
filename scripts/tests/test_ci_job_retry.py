"""A job that GitHub gave no machine is started again: scripts/ci_job_retry.py.

The program is run against a GitHub that holds runs, jobs, annotations and pull requests in the shape
of the REST API, and answers as `gh api` does: it applies the filters of the query, gives one page or,
with --paginate, all of them, and passes each through jq, the language of --jq. What is judged is what
the program asks GitHub to do. The workflow that starts it has its own cases
(test_ci_job_retry_workflow.py).
"""

from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from functools import cache
from io import StringIO
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from urllib.parse import parse_qs, urlsplit

import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import ci_job_retry as retry  # noqa: E402

REPO = "o/r"
NOW = datetime(2026, 12, 23, 12, 0, 0, tzinfo=timezone.utc)
HEAD, OLDER = "a" * 40, "b" * 40
LOST = "The job was not acquired by Runner of type hosted even after multiple attempts"
# What GitHub answers to a search holds 1,000 results at most (retry.SEARCH).
RESULTS = 1000


def at(**ago):
    return (NOW - timedelta(**ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


@cache
def named_in(file):
    """The name of a workflow, that of its file when it has none, and whether it gives a title to its runs."""
    flow = yaml.safe_load(file.read_text(encoding="utf-8")) if file.is_file() else {}
    return flow.get("name", str(file.relative_to(ROOT))), "run-name" in flow


def named_by_github(one):
    """What GitHub gives as the `name` of a run and as the `workflow_name` of each of its jobs: the title of the run
    when the workflow has a `run-name`, and else the name of the workflow (run 51668544113 of ai-architect-mcp-codebase,
    a review: "PR Review claude/lost-jobs-179810785710995 ab187025bc76b9f2647f50175bb526c36c625bc2"). The file of a pull
    request is the one that it has: `titled` says that it gives a title there."""
    name, has_title = named_in(ROOT / one["path"])
    return one["display_title"] if has_title or one.get("titled") else name


def job(identity, name="gate-macos", conclusion="cancelled", runner=0, steps=0, note=LOST, ended=6):
    return {"id": identity, "name": name, "conclusion": conclusion, "runner_id": runner,
            "completed_at": at(minutes=ended), "note": note,
            "steps": None if steps is None else [{"name": "Checkout", "conclusion": "success"}] * steps}


def ran(identity, name="gate-linux", conclusion="success", note=None, failed=None):
    """A job a machine ran, which failed at the steps of `failed` and skipped the one after them."""
    one = job(identity, name, conclusion, runner=7, steps=3, note=note)
    ends = [(step, "failure") for step in failed or ()] + [("Say what was judged", "skipped")]
    return {**one, "steps": one["steps"] + [{"name": step, "conclusion": end} for step, end in ends]}


def judge(identity, name="gate-linux", failed=("Require all producers",), **changed):
    return {**ran(identity, name, "failure", failed=failed), **changed}


def run(identity, jobs, **changed):
    """A gate of a pull request, each of a branch of its own unless `changed` says otherwise."""
    fields = {
        "id": identity, "event": "pull_request", "head_branch": f"feat/{identity}", "conclusion": "failure",
        "run_attempt": 1, "created_at": at(hours=1), "updated_at": at(minutes=5), "head_sha": HEAD,
        "head_repository": {"full_name": REPO}, "path": ".github/workflows/gate.yml", "jobs": jobs,
        "referenced_workflows": [], "display_title": "ci: a change",
    }
    return {**fields, **changed}


def in_file(file, identity, jobs, **changed):
    """A run of another workflow of the pull request."""
    return run(identity, jobs, path=f".github/workflows/{file}", **changed)


def on_main(identity, jobs, **changed):
    of_main = {"event": "workflow_run", "head_branch": "main", "path": ".github/workflows/pipeline-after-merge.yml"}
    return run(identity, jobs, **{**of_main, **changed})


def pull(state="open", head=HEAD, branch="feat/1", repo=REPO, **more):
    """A pull request, that of the run 1 unless something else is said."""
    return {"number": 5, "state": state, "head": {"sha": head, "ref": branch, "repo": {"full_name": repo}}, **more}


def called(number, merge=HEAD, repo=REPO):
    """What GitHub keeps of the workflows that a run of this pull request called with `./`."""
    path, ref = f"{repo}/.github/workflows/gate-proof.yml@{merge}", f"refs/pull/{number}/merge"
    return [{"path": path, "sha": merge, "ref": ref}]


def pull_of(one):
    """The pull request of a run, open on its head, with the number that GitHub gives in the run if it gives one."""
    calls = one["referenced_workflows"]
    named = {"number": int(calls[0]["ref"].split("/")[2])} if calls else {}
    return pull(head=one["head_sha"], branch=one["head_branch"], repo=one["head_repository"]["full_name"], **named)


def sweep_of(created_at, event="schedule", repo=REPO, conclusion="success"):
    """A run of job-retry.yml on a branch called main."""
    return {"created_at": created_at, "event": event, "conclusion": conclusion, "head_branch": "main",
            "head_repository": repo and {"full_name": repo}}


class GitHub:
    """The part of the REST API the program reads, and what it was asked to start. Each pull request is open on the
    head of its run, unless `pulls` are given. `unlisted` are the runs that no list has yet."""

    def __init__(self, runs, pulls=None, swept=at(minutes=30), refused=(), filters=True, unlisted=()):
        self.runs, self.refused, self.filters, self.unlisted = runs, refused, filters, set(unlisted)
        self.pulls = [pull_of(one) for one in runs if one["event"] == "pull_request"] if pulls is None else pulls
        self.sweeps = [sweep_of(at(minutes=1), conclusion="failure")]
        if swept:
            self.sweeps.append(sweep_of(swept))
        self.started, self.asked = [], []

    def __call__(self, args):
        self.asked.append(args[0].removeprefix(f"repos/{REPO}/"))
        url = urlsplit(self.asked[-1])
        path = url.path.split("/")
        if "--method" in args:
            return self.post("/".join(path), args)
        query = {name: values[-1] for name, values in parse_qs(url.query).items()}
        if path[:-1] in (["actions", "runs"], ["pulls"]):
            return self.jq(args[args.index("--jq") + 1], self.one(*path))
        key, rows = self.rows(path, query)
        size = int(query.get("per_page", 30))
        starts = range(0, max(len(rows[:RESULTS]), 1), size) if "--paginate" in args else [0]
        pages = [rows[start:start + size] for start in starts]
        answers = [{"total_count": len(rows), key: page} if key else page for page in pages]
        return "".join(self.jq(args[args.index("--jq") + 1], answer) for answer in answers)

    @staticmethod
    def jq(expression, answer):
        done = subprocess.run(["jq", "-c", expression], input=json.dumps(answer), text=True,
                              capture_output=True, check=True)
        return done.stdout

    def post(self, path, args):
        if args[1:] != ["--method", "POST"]:
            raise AssertionError(args)
        if path in self.refused:
            raise subprocess.CalledProcessError(1, "gh")
        self.started.append(path)
        return ""

    def one(self, *path):
        """The run, or the pull request, that has this number. GitHub answers 404 for one that is not there."""
        name, rows = ("number", self.pulls) if path[0] == "pulls" else ("id", self.runs)
        found = [row for row in rows if row[name] == int(path[-1])]
        if not found:
            raise subprocess.CalledProcessError(1, "gh")
        return self.shown(found[0])

    @staticmethod
    def shown(row):
        """What GitHub gives of a run. One that has no conclusion goes on."""
        kept = {name: value for name, value in row.items() if name not in ("jobs", "before")}
        return {"status": "completed" if row.get("conclusion") else "in_progress", **kept}

    def rows(self, path, query):
        if path == ["actions", "workflows", "job-retry.yml", "runs"]:
            latest = sorted(self.sweeps, key=lambda one: one["created_at"], reverse=True)
            return "workflow_runs", self.search(latest, query, self.filters)
        if path[:2] == ["actions", "workflows"] and path[3:] == ["runs"]:
            if query.keys() != {"event", "branch", "created", "per_page"} or not query["created"].startswith(">="):
                raise AssertionError(query)
            of_file = [one for one in self.runs if one["path"] == f".github/workflows/{path[2]}"]
            return "workflow_runs", self.search(of_file, query, self.filters)
        if path == ["actions", "runs"]:
            listed = [one for one in self.runs if one["id"] not in self.unlisted]
            return "workflow_runs", [self.shown(one) for one in self.search(listed, query, self.filters)]
        if path[:2] == ["actions", "runs"] and path[3:] == ["jobs"]:
            of = next(one for one in self.runs if one["id"] == int(path[2]))
            found = {"latest": [], "all": of.get("before", [])}[query["filter"]] + of["jobs"]
            return "jobs", [{**one, "workflow_name": named_by_github(of)} for one in found]
        if path[0] == "check-runs" and path[2:] == ["annotations"]:
            jobs = (one for held in self.runs for one in [*held.get("before", []), *held["jobs"]])
            note = next(one["note"] for one in jobs if one["id"] == int(path[1]))
            return None, [{"message": note, "annotation_level": "failure"}] if note else []
        if path[0] == "commits" and path[2:] == ["pulls"]:
            return None, [one for one in self.pulls if path[1] in (one["head"]["sha"], *one.get("under", ()))]
        raise AssertionError(path)

    @staticmethod
    def search(rows, query, filters):
        first, _, last = query.get("created", "..").removeprefix(">=").partition("..")
        kept = [one for one in rows if first <= one["created_at"] and (not last or one["created_at"] <= last)]
        if not filters:
            return kept
        names = {"branch": "head_branch", "event": "event", "status": "conclusion"}
        asked = {names[name]: value for name, value in query.items() if name in names}
        return [one for one in kept if asked.items() <= one.items()]


class Machines(GitHub):
    """A GitHub that starts the job it is asked for: the next attempt holds that job as `later` says it
    ends, and a copy of each other one, with another id and without its annotations. The copy of one that
    had no machine has `null` for the 0 of the original, and GitHub ends an attempt with a copy of a cancelled
    job `cancelled`, whatever failed beside it (attempt 2 of the run 51537229102 of ai-architect-mcp-codebase)."""

    def __init__(self, one, later):
        super().__init__([one])
        self.later = later

    def post(self, path, args):
        super().post(path, args)
        one, identity = self.runs[0], int(path.split("/")[2])
        started = next(held for held in one["jobs"] if held["id"] == identity)
        one["before"] = [*one.get("before", []), *one["jobs"]]
        turn = 100 * one["run_attempt"]
        copies = [{**held, "id": turn + held["id"], "note": None, "runner_id": held["runner_id"] or None}
                  for held in one["jobs"] if held is not started]
        one["jobs"] = [self.later.pop(0), *copies]
        one["run_attempt"] += 1
        bad = {held["conclusion"] for held in one["jobs"]} - {"success"}
        cut = any(held["conclusion"] == "cancelled" for held in copies)
        one["conclusion"] = "cancelled" if cut else "failure" if bad else "success"
        return ""


def swept(github, now=NOW):
    return [line for _, line in retry.sweep(github, REPO, now)]


class WhatStartsAgain(unittest.TestCase):
    def started(self, runs, expected, **github):
        api = GitHub(runs, **github)
        swept(api)
        self.assertEqual(api.started, expected)

    def test_the_job_without_a_machine_starts_again_alone(self):
        self.started([run(1, [ran(10), job(11), ran(12, "gate-linux-plan")])], ["actions/jobs/11/rerun"])

    def test_a_job_that_failed_beside_it_is_left_as_it_is(self):
        self.started([run(1, [ran(10, conclusion="failure"), job(11)])], ["actions/jobs/11/rerun"])

    def test_two_jobs_without_a_machine_start_in_one_attempt(self):
        # A second call would be refused: the run is in progress after the first.
        others = [ran(10), ran(13, conclusion="skipped"), ran(14, conclusion="neutral")]
        jobs = [job(11, "environment (macos-latest)"), *others, job(12, "install (macos-latest)")]
        api = GitHub([run(1, jobs)])
        self.assertEqual(swept(api), ["run 1: attempt 2 started, GitHub gave a job no machine"])
        self.assertEqual(api.started, ["actions/runs/1/rerun-failed-jobs"])

    def test_a_job_that_failed_for_want_of_them_does_not_keep_them_apart(self):
        # The job that needs every lane is red when one had no machine, and so with each run of lanes.
        lanes = [job(11, "gate-lane-1"), job(12, "gate-lane-2"), ran(13, "gate-lane-3")]
        self.started([run(1, [*lanes, judge(10)])], ["actions/runs/1/rerun-failed-jobs"])
        self.started([run(1, [lanes[0], lanes[2], judge(10)])], ["actions/jobs/11/rerun"])
        merge = judge(10, "merge", ["Require the test jobs of this run"])
        self.started([in_file("pipeline.yml", 1, [*lanes, merge])], ["actions/runs/1/rerun-failed-jobs"])
        # Before a tag, the job that says whether the proof is that of the tested commit runs without the proof too.
        for (file, name), step in retry.AGGREGATES.items():
            for titled in (False, True):
                with self.subTest(file=file, job=name, titled=titled):
                    of = in_file(file, 1, [*lanes, judge(10, name, [step])], titled=titled)
                    self.started([of], ["actions/runs/1/rerun-failed-jobs"])

    def test_a_job_that_failed_at_its_own_work_keeps_them_apart(self):
        lanes = [job(11, "gate-lane-1", ended=9), job(12, "gate-lane-2")]
        for name, others in (
            ("a lane red with the job that needs it", [ran(13, "gate-lane-3", "failure", failed=["Run the lane"]), judge(10)]),
            ("a judge that had what it needs", [judge(10, failed=["Judge the lanes"])]),
            ("a judge whose own step came first", [judge(10, failed=["Judge the lanes", "Require all producers"])]),
            ("a judge that failed at a step of its own too", [judge(10, failed=["Require all producers", "Keep the receipt"])]),
            # Review of pull request 518: another job may ask for something else in the same words.
            ("a check whose step begins alike", [ran(13, "contract", "failure", failed=["Require a signed contract"])]),
            ("a judge that asks for something else", [judge(10, failed=["Require a signed contract"])]),
            ("another job with a step of that name", [judge(13, "contract")]),
            ("a judge that says no step of its failure", [judge(10, failed=())]),
            ("another job that says none", [judge(13, "contract", ())]),
            ("a judge cancelled at that step", [judge(10, conclusion="cancelled")]),
            ("a judge cancelled on its machine", [ran(10, conclusion="cancelled")]),
        ):
            with self.subTest(name):
                self.started([run(1, [*lanes, *others])], ["actions/jobs/11/rerun"])
        # What a workflow is called does not say which one it is: this run has the name of the gate.
        for titled in (False, True):
            with self.subTest("a job of that name in another workflow", titled=titled):
                other = in_file("pipeline.yml", 1, [*lanes, judge(10)], titled=titled, display_title="gate")
                self.started([other], ["actions/jobs/11/rerun"])

    def test_beside_any_other_bad_job_the_one_that_waited_longest_starts_alone(self):
        # The request that starts them together would start the other one too.
        for name, other in (
            ("a test that failed", ran(10, conclusion="failure")),
            ("one that ran past its time", ran(10, conclusion="timed_out")),
            ("one cancelled on its machine", ran(10, conclusion="cancelled")),
            ("one that asks for a person", ran(10, conclusion="action_required")),
            ("one a person took out of the queue", job(10, "e2e", note="The run was canceled by @someone.")),
        ):
            with self.subTest(name):
                jobs = [job(11, "environment (macos-latest)", ended=6), other, job(12, "install (macos-latest)", ended=9)]
                api = GitHub([run(1, jobs)])
                self.assertEqual(swept(api), ["run 1: attempt 2 started, GitHub gave a job no machine, 1 more after it"])
                self.assertEqual(api.started, ["actions/jobs/12/rerun"])

    def test_each_has_its_turn_from_attempt_to_attempt_and_the_failure_none(self):
        jobs = [job(1, "environment", ended=9), ran(2, "e2e", "failure"), job(3, "install", ended=6)]
        # The first finds no machine again, so the other one, which has waited longer now, comes next.
        later = [job(4, "environment", ended=5), ran(5, "install"), ran(6, "environment")]
        api = Machines(run(1, jobs), later)
        for _ in range(5):
            swept(api)
        self.assertEqual(api.started, ["actions/jobs/1/rerun", "actions/jobs/103/rerun", "actions/jobs/204/rerun"])
        self.assertEqual([one["name"] for one in api.runs[0]["jobs"] if one["conclusion"] != "success"], ["e2e"])

    def test_a_copy_is_told_by_the_name_and_the_end_of_the_original(self):
        copied = job(20, "install", note=None, ended=9)
        for name, original, expected in (
            ("its original", job(11, "install", ended=9), ["actions/jobs/20/rerun"]),
            ("another job", job(11, "environment", ended=9), []),
            ("the same job, at another attempt", job(11, "install", ended=30), []),
            ("an original with a machine", ran(11, "install", "cancelled", LOST), []),
            ("an original a person cancelled", job(11, "install", note="canceled", ended=9), []),
        ):
            with self.subTest(name):
                self.started([run(1, [copied], run_attempt=2, before=[original])], expected)

    def test_what_is_known_of_a_job_is_not_asked_again(self):
        copies = [job(20, "install", note=None, ended=9), job(21, "environment", note=None)]
        before = [job(11, "install", ended=9), job(12, "environment")]
        for name, one, expected in (
            ("a first attempt holds no copy", run(1, [job(11, note="canceled")]), ["latest", "11"]),
            ("the jobs of every attempt are read once", run(1, copies, run_attempt=2, before=before),
             ["latest", "20", "all", "11", "21", "12"]),
            ("a copy is no original of itself",
             run(1, copies[:1], run_attempt=2, before=[job(11, "install", note="canceled", ended=9)]),
             ["latest", "20", "all", "11"]),
        ):
            with self.subTest(name):
                api = GitHub([one])
                swept(api)
                asked = [re.search(r"jobs\?filter=(\w+)|check-runs/(\d+)/", path) for path in api.asked]
                self.assertEqual([found[1] or found[2] for found in asked if found], expected)

    def test_the_proved_table_decides_and_a_question_it_does_not_answer_is_an_error(self):
        # rattle/job_retry proves the table; what the program asks for is what the table says.
        path = ROOT / "scripts/ci_job_retry.table.tsv"
        for row, other, expected in (("again\t1\t0\t0\t0\t0\t0\t0\tone_job", "nothing", []),
                                     ("again\t1\t0\t0\t0\t0\t0\t0\tone_job", "all_failed",
                                      ["actions/runs/1/rerun-failed-jobs"]),
                                     ("job\t0\t0\t0\t1\t1\t1\t1\tstopped", "broken", []),
                                     ("run\t0\t0\t1\t1\t0\t1", "0", []),
                                     ("again\t1\t0\t0\t0\t0\t0\t0\tone_job", None, None)):
            text = path.read_text()
            self.assertEqual(text.count(f"{row}\n"), 1)
            changed = f"{row.rpartition(chr(9))[0]}\t{other}\n" if other else ""
            with tempfile.TemporaryDirectory() as folder:
                other_table = Path(folder) / "a.table.tsv"
                other_table.write_text(text.replace(f"{row}\n", changed))
                proved = type(retry.PROVED)(other_table)
            with self.subTest(row=row, other=other), mock.patch.object(retry, "PROVED", proved):
                if expected is None:
                    api = GitHub([run(1, [job(11)])])
                    self.assertEqual(swept(api), ["::error title=Job retry::run 1: LookupError"])
                    self.assertEqual(api.started, [])
                else:
                    self.started([run(1, [job(11)])], expected)

    def test_it_finds_its_table_as_the_workflow_runs_it(self):
        done = subprocess.run([sys.executable, "-I", "-c", "import runpy, sys; runpy.run_path(sys.argv[1])",
                               "scripts/ci_job_retry.py"], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual((done.returncode, done.stderr), (0, ""))

    def test_a_job_past_the_first_page_is_seen(self):
        self.started([run(1, [ran(n) for n in range(100, 350)] + [job(11)])], ["actions/jobs/11/rerun"])

    def test_a_run_of_main_needs_no_pull_request(self):
        self.started([on_main(1, [job(11, "pipeline / install (macos-latest)")])],
                     ["actions/jobs/11/rerun"], pulls=())

    def test_any_open_pull_request_is_waited_for(self):
        fork = {"head_repository": {"full_name": "someone/r"}}
        for name, one, of in (
            ("draft", {}, pull(draft=True)),
            ("into another branch than main", {}, pull(base={"ref": "stage"})),
            ("of a fork", fork, pull(repo="someone/r")),
            ("of the main of a fork", {**fork, "head_branch": "main"}, pull(branch="main", repo="someone/r")),
        ):
            with self.subTest(name):
                self.started([run(1, [job(11)], **one)], ["actions/jobs/11/rerun"], pulls=[of])

    def test_the_open_one_of_several_pull_requests_is_found(self):
        self.started([run(1, [job(11)])], ["actions/jobs/11/rerun"], pulls=[pull("closed")] * 150 + [pull()])

    def test_a_job_whose_answer_has_no_list_of_steps(self):
        # "steps" is optional in the schema of a job (docs.github.com, "REST API endpoints for workflow jobs").
        self.started([run(1, [job(11, steps=None)])], ["actions/jobs/11/rerun"])


class WhatDoesNot(unittest.TestCase):
    def test_a_job_that_stopped_for_another_reason(self):
        for name, one in (
            ("cancelled in the queue by a person", job(11, note="The run was canceled by @someone.")),
            ("cancelled in the queue without a word", job(11, note=None)),
            ("the words, not at their beginning", job(11, note=f"error: {LOST}")),
            ("cancelled on its machine, with the words", ran(11, conclusion="cancelled", note=LOST)),
            ("cancelled on a machine before its first step", job(11, runner=7)),
            ("cancelled after a step", job(11, steps=1)),
            ("failed, with the words", job(11, conclusion="failure")),
            ("skipped, with the words", job(11, conclusion="skipped")),
            ("past its time, with the words", job(11, conclusion="timed_out")),
        ):
            with self.subTest(name):
                api = GitHub([run(1, [one]), on_main(2, [{**one, "id": 12}])])
                self.assertEqual((swept(api), api.started), ([], []))

    def test_a_run_that_nobody_waits_for(self):
        for name, pulls in (
            ("the pull request is closed", [pull("closed")]),
            ("the pull request has a newer head", [pull(head=OLDER, under=[HEAD])]),
            ("no pull request", []),
        ):
            with self.subTest(name):
                api = GitHub([run(1, [job(11)])], pulls=pulls)
                self.assertEqual((swept(api), api.started), ([], []))

    def test_a_run_cancelled_whole_by_a_person_or_a_newer_commit(self):
        jobs = [job(11), ran(12, "gate-linux-lane-1 / mutation", "cancelled")]
        api = GitHub([run(1, jobs, conclusion="cancelled"), on_main(2, [job(13)], conclusion="cancelled")])
        self.assertEqual((swept(api), api.started), ([], []))

    def test_the_main_of_a_fork_is_not_the_default_branch(self):
        # The search by branch gives it: its name is `main` too.
        of_fork = run(1, [job(11)], head_branch="main", head_repository={"full_name": "someone/r"})
        api = GitHub([of_fork], pulls=[pull("closed")])
        self.assertEqual((swept(api), api.started), ([], []))

    def test_a_filter_the_api_drops_lets_no_run_in(self):
        others = [
            run(1, [job(11)], event="push"),
            on_main(4, [job(14)], head_branch="stage"),
            run(2, [job(12)], conclusion="success"),
            on_main(3, [job(13)], conclusion="cancelled"),
        ]
        api = GitHub(others, filters=False)
        self.assertEqual((swept(api), api.started), ([], []))


class ARunThatANewerOneStandsFor(unittest.TestCase):
    """The workflow lets the newer run of a pull request cancel the older: started again, the older would be the last,
    and cancel the newer."""

    AGAIN = ["actions/jobs/11/rerun"]
    LATER = {"head_branch": "feat/x", "conclusion": "success", "created_at": at(minutes=20)}

    def started(self, older, *others):
        github = GitHub([older, *others])
        self.assertEqual({done for done, _ in retry.sweep(github, REPO, NOW)} - {True}, set())
        return github.started

    @staticmethod
    def of(number, identity, merge=HEAD, **changed):
        """A gate of this pull request, on this merge of it, or one in which GitHub names none."""
        calls = called(number, merge) if number else []
        ended = "failure" if identity == 1 else "success"
        return run(identity, [job(10 + identity)],
                   **{"head_branch": "feat/x", "conclusion": ended, "referenced_workflows": calls, **changed})

    def test_the_gate_of_a_pull_request_that_was_opened_again_is_left_alone(self):
        """Nothing else changed: the head is the same, and the pull request is open."""
        fork = {"head_repository": {"full_name": "someone/r"}}
        other = {"path": ".github/workflows/pipeline.yml"}
        for name, newer, expected in (
            ("no other run", None, self.AGAIN),
            ("one after it", {}, []),
            ("one after it, that failed", {"conclusion": "failure", "updated_at": at(hours=1)}, []),
            ("one after it, that still runs", {"conclusion": None}, []),
            ("one of the same second", {"created_at": at(hours=1)}, []),
            ("one of another branch", {"head_branch": "feat/y"}, self.AGAIN),
            ("one of a fork's branch of that name", fork, self.AGAIN),
            ("one that a push started", {"event": "push"}, self.AGAIN),
            ("one of another workflow", other, self.AGAIN),
        ):
            with self.subTest(name):
                others = [] if newer is None else [run(2, [], **{**self.LATER, **newer})]
                self.assertEqual(self.started(run(1, [job(11)], head_branch="feat/x"), *others), expected)

    def test_the_last_one_is_started_again(self):
        """Its machine can be the one that was missing, and the older one stands for nothing."""
        older = run(1, [], head_branch="feat/x", created_at=at(hours=2), conclusion="success")
        self.assertEqual(self.started(run(2, [job(11)], head_branch="feat/x"), older), self.AGAIN)
        both = [run(1, [job(11)], head_branch="feat/x"), run(2, [job(12)], head_branch="feat/x")]
        self.assertEqual(self.started(*both), ["actions/jobs/12/rerun"])

    def test_that_of_another_pull_request_of_the_branch_stands_for_none(self):
        """A branch can have one into main and one into a release: the group of the gate is the number."""
        for name, ours, theirs, expected in (
            ("the same one", 7, 7, []),
            ("another one", 7, 8, self.AGAIN),
            # GitHub gives no number: the branch is all that is known.
            ("one without its number", 7, None, []),
            ("this one without its number", None, 7, []),
        ):
            with self.subTest(name):
                self.assertEqual(self.started(self.of(ours, 1), self.of(theirs, 2)), expected)
        # One that is opened again after main moved has another merge, and is the same one.
        self.assertEqual(self.started(self.of(7, 1), self.of(7, 2, OLDER)), [])
        # Of any number of them, one of its own is enough.
        self.assertEqual(self.started(self.of(7, 1), self.of(8, 2), self.of(7, 3), self.of(8, 4)), [])
        self.assertEqual(self.started(self.of(7, 1), self.of(8, 2), self.of(9, 3)), self.AGAIN)
        many = [self.of(8, identity) for identity in range(2, 150)]
        self.assertEqual(self.started(self.of(7, 1), *many, self.of(7, 150)), [])

    def test_a_filter_that_the_api_drops_lets_no_other_run_stand_for_it(self):
        for name, newer in (("a push", {"event": "push"}), ("a fork", {"head_repository": {"full_name": "someone/r"}})):
            with self.subTest(name):
                both = [run(1, [job(11)], head_branch="feat/x"), run(2, [], **{**self.LATER, **newer})]
                api = GitHub(both, filters=False)
                swept(api)
                self.assertEqual(api.started, self.AGAIN)

    def test_a_branch_of_any_name_is_asked_for_by_that_name(self):
        for branch in ("fix/a&event=push", "a+b#c", "50%"):
            with self.subTest(branch):
                named = {"head_branch": branch}
                self.assertEqual(self.started(run(1, [job(11)], **named), run(2, [], **{**self.LATER, **named})), [])
                self.assertEqual(self.started(run(1, [job(11)], **named), run(2, [], **self.LATER)), self.AGAIN)

    def test_a_workflow_that_cancels_none_runs_each_and_asks_for_no_other(self):
        for file, event, branch in (
            ("tested-receipt-pilot.yml", "pull_request", "feat/x"),
            ("dependency-audit.yml", "pull_request", "feat/x"),
            ("gone.yml", "pull_request", "feat/x"),
            # It cancels the older one of a pull request, and nothing on main.
            ("pipeline.yml", "push", "main"),
        ):
            with self.subTest(file):
                of = {"path": f".github/workflows/{file}", "event": event, "head_branch": branch}
                api = GitHub([run(1, [job(11)], **of), run(2, [], **{**self.LATER, **of})])
                swept(api)
                self.assertEqual(api.started, self.AGAIN)
                asked = [path for path in api.asked if path.startswith(f"actions/workflows/{file}")]
                self.assertEqual(asked, [])

    def test_a_pull_request_from_main_stands_for_no_run_of_main(self):
        """The branch is `main` for both: it can go into a release."""
        into_release = run(2, [], head_branch="main", conclusion="success", path=".github/workflows/pipeline.yml")
        pushed = on_main(1, [job(11)], event="push", path=".github/workflows/pipeline.yml")
        self.assertEqual(self.started(pushed, into_release), self.AGAIN)

    def test_the_other_runs_are_asked_for_only_when_somebody_waits_for_this_one(self):
        for name, one, pulls in (
            ("swept before", {"updated_at": at(minutes=31)}, [pull()]),
            ("closed", {}, [pull("closed")]),
        ):
            with self.subTest(name):
                api = GitHub([run(1, [job(11)], **one)], pulls=pulls)
                swept(api)
                self.assertEqual([path for path in api.asked if "workflows/gate.yml" in path], [])

    def test_every_workflow_says_it_in_a_form_that_is_read(self):
        """For every event, or for that of a pull request alone. The group is that of the pull request."""
        found = {}
        for path in retry.WORKFLOWS.glob("*.yml"):
            text = path.read_text(encoding="utf-8")
            document = yaml.safe_load(text)
            whole = document.get("concurrency") or {}
            says = whole.get("cancel-in-progress", False)
            self.assertIn(says, (True, False, "${{ github.event_name == 'pull_request' }}"), path.name)
            self.assertEqual(retry.CANCELS.search(text) is not None, says is not False, path.name)
            for name, one in document["jobs"].items():
                self.assertFalse((one.get("concurrency") or {}).get("cancel-in-progress"), f"{path.name}: {name}")
            if says:
                found[path.name] = whole["group"]
            if says is True:
                self.assertEqual({*document[True]}, {"pull_request"}, path.name)
        for name, group in found.items():
            self.assertRegex(group, r"github\.ref }}|github\.event\.pull_request\.number", name)
        self.assertLessEqual({"gate.yml", "pipeline.yml"}, found.keys())


class WhenAndHowOften(unittest.TestCase):
    def test_an_attempt_is_looked_into_once(self):
        # The last sweep that succeeded was 30 minutes ago; the one that failed a minute ago does not count.
        # GitHub gives its times to the second: a run that ended in that one second may be new to this sweep.
        again = ["actions/jobs/11/rerun"]
        for ended, expected in ((31 * 60, []), (30 * 60 + 1, []), (30 * 60, again), (29 * 60, again)):
            with self.subTest(seconds=ended):
                api = GitHub([run(1, [job(11)], updated_at=at(seconds=ended))])
                swept(api)
                self.assertEqual(api.started, expected)

    def test_a_run_started_again_in_the_second_two_sweeps_share_is_not_started_twice(self):
        api = Machines(run(1, [job(11)], updated_at=at(minutes=30)), [ran(12)])
        self.assertEqual([len(swept(api)) for _ in range(2)], [1, 0])

    def test_a_job_that_finds_no_machine_again_starts_again(self):
        api = GitHub([run(1, [job(11)], run_attempt=2)])
        self.assertEqual(swept(api), ["run 1: attempt 3 started, GitHub gave a job no machine"])

    def test_the_first_sweep_reads_the_thirty_days_in_which_github_runs_a_run_again(self):
        old = run(1, [job(11)], created_at=at(days=29, hours=23), updated_at=at(days=29))
        past = run(2, [job(12)], created_at=at(days=31), updated_at=at(days=31))
        api = GitHub([old, past], swept=None)
        swept(api)
        self.assertEqual(api.started, ["actions/jobs/11/rerun"])

    def test_github_ends_it_and_a_person_is_told(self):
        told = ["run 1: no machine, GitHub runs it again no more, a person starts a new run"]
        for name, one, expected in (
            ("the 50th time", {"run_attempt": 50}, ["actions/jobs/11/rerun"]),
            ("past the 50th time", {"run_attempt": 51}, []),
            ("within thirty days", {"created_at": at(days=29, hours=23)}, ["actions/jobs/11/rerun"]),
            ("thirty days later", {"created_at": at(days=30)}, []),
        ):
            with self.subTest(name):
                api = GitHub([run(1, [job(11)], **one)])
                lines = swept(api)
                self.assertEqual(api.started, expected)
                self.assertEqual(lines == told, not expected, lines)


class Scale(unittest.TestCase):
    def test_thousands_of_runs_cost_a_few_calls_and_none_is_missed(self):
        # 6,000 runs of the month, more than one search gives; the two that ended since the last sweep are
        # the oldest and the newest.
        month = [run(n, [ran(10_000 + n)], created_at=at(minutes=7 * n), updated_at=at(minutes=31))
                 for n in range(1, 6001)]
        month[0].update(jobs=[job(11)], updated_at=at(minutes=5))
        month[-1].update(jobs=[job(12)], updated_at=at(minutes=5))
        api = GitHub(month, pulls=[pull(branch="feat/1"), pull(branch="feat/6000")])
        swept(api)
        self.assertEqual(sorted(api.started), ["actions/jobs/11/rerun", "actions/jobs/12/rerun"])
        # Two calls for each half of the period that is read, and a few for a run that is looked into.
        self.assertLess(len(api.asked), 60)

    def test_a_name_that_holds_what_python_takes_for_the_end_of_a_line_stops_nothing(self):
        # Anyone names the branch of a pull request, and the steps of its jobs.
        for end in ("\u2028", "\u2029", "\u0085", "\u001c"):
            with self.subTest(ascii(end)):
                named = run(1, [ran(10, conclusion="failure", failed=[f"a{end}b"])], head_branch=f"a{end}b")
                api = GitHub([named, run(2, [job(20)])])
                swept(api)
                self.assertEqual(api.started, ["actions/jobs/20/rerun"])

    def test_a_run_in_the_second_two_halves_share_is_started_once(self):
        middle = at(days=15)
        month = [run(n, [job(10_000 + n)], created_at=middle) for n in (1,)]
        month += [run(n, [], created_at=at(minutes=n), updated_at=at(days=1)) for n in range(2, 1500)]
        api = GitHub(month)
        swept(api)
        self.assertEqual(api.started, ["actions/jobs/10001/rerun"])


class WhatFails(unittest.TestCase):
    def test_a_run_github_refuses_holds_back_no_other_and_is_looked_into_again(self):
        api = GitHub([run(1, [job(11)]), run(2, [job(12)])], refused=["actions/jobs/11/rerun"])
        out = StringIO()
        with mock.patch.object(retry, "gh_api", api), mock.patch.object(retry, "datetime", Clock), \
                mock.patch.dict("os.environ", {"GH_REPO": REPO, "ENDED_RUN": ""}), redirect_stdout(out):
            status = retry.main()
        self.assertEqual(api.started, ["actions/jobs/12/rerun"])
        self.assertEqual(out.getvalue().splitlines(), [
            "::error title=Job retry::run 1: CalledProcessError",
            "run 2: attempt 2 started, GitHub gave a job no machine",
        ])
        # Not 0: this sweep is not one that succeeded, so the next one reads since the one before.
        self.assertEqual(status, 1)

    def test_a_sweep_that_dealt_with_every_run_succeeds(self):
        api = GitHub([run(1, [job(11)])])
        with mock.patch.object(retry, "gh_api", api), mock.patch.object(retry, "datetime", Clock), \
                mock.patch.dict("os.environ", {"GH_REPO": REPO, "ENDED_RUN": ""}), redirect_stdout(StringIO()):
            self.assertEqual(retry.main(), 0)

    def test_a_shape_github_does_not_document_is_an_error_of_that_run(self):
        for name, one in (
            ("a job without an identity", run(1, [{**job(11), "id": None}])),
            ("a head that is no commit", run(1, [job(11)], head_sha="main")),
            ("no time of its end", run(1, [job(11)], updated_at=None)),
        ):
            with self.subTest(name):
                api = GitHub([one, run(2, [job(12)])])
                lines = swept(api)
                self.assertEqual(lines[0], "::error title=Job retry::run 1: GitHub gave an answer of another shape")
                self.assertEqual(api.started, ["actions/jobs/12/rerun"])

    def test_a_list_that_is_not_runs_ends_the_sweep(self):
        for name, broken in (("an identity", {"id": "1"}), ("an attempt", {"run_attempt": None})):
            with self.subTest(name), self.assertRaises(retry.RetryError):
                swept(GitHub([run(1, [job(11)], **broken)]))
        with self.assertRaises(retry.RetryError):
            retry.rows('{"id": 1}\n[2]\n')

    def test_a_call_goes_through_gh_api_and_its_failure_is_seen(self):
        done = subprocess.CompletedProcess([], 0, stdout="{}\n")
        with mock.patch.object(subprocess, "run", return_value=done) as called:
            self.assertEqual(retry.gh_api(["repos/o/r"]), "{}\n")
        self.assertEqual(called.call_args.args[0], ["gh", "api", "repos/o/r"])
        self.assertIs(called.call_args.kwargs["check"], True)
        self.assertEqual(called.call_args.kwargs["timeout"], retry.GH_TIMEOUT_SECONDS)


class Clock(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz)


if __name__ == "__main__":
    unittest.main()
