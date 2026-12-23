"""A job that GitHub gave no machine is started again: scripts/ci_job_retry.py and job-retry.yml.

The program is run against a GitHub that holds runs, jobs, annotations and pull requests in the shape
of the REST API, and answers as `gh api` does: it applies the filters of the query, gives one page or,
with --paginate, all of them, and passes each through jq, the language of --jq. What is judged is what
the program asks GitHub to do.

The workflow is read for its wiring: it listens to every workflow that asks for a macOS machine and to
no other, holds the permissions it needs and no more, and runs the default branch's own file.
"""

import copy
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
import json
from pathlib import Path
import re
import subprocess
import sys
import unittest
from unittest import mock
from urllib.parse import parse_qs, urlsplit

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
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


def job(identity, name="gate-macos", conclusion="cancelled", runner=0, steps=0, note=LOST, ended=6):
    return {"id": identity, "workflow_name": "gate", "name": name, "conclusion": conclusion, "runner_id": runner,
            "completed_at": at(minutes=ended), "note": note,
            "steps": None if steps is None else [{"name": "Checkout", "conclusion": "success"}] * steps}


def ran(identity, name="gate-linux", conclusion="success", note=None, failed=None):
    """A job a machine ran, which failed at the steps of `failed`."""
    one = job(identity, name, conclusion, runner=7, steps=3, note=note)
    return {**one, "steps": one["steps"] + [{"name": step, "conclusion": "failure"} for step in failed or ()]}


def judge(identity, name="gate-linux", failed=("Require all producers",), **changed):
    return {**ran(identity, name, "failure", failed=failed), **changed}


def run(identity, jobs, **changed):
    fields = {
        "id": identity, "event": "pull_request", "head_branch": "feat/x", "conclusion": "failure",
        "run_attempt": 1, "created_at": at(hours=1), "updated_at": at(minutes=5), "head_sha": HEAD,
        "head_repository": {"full_name": REPO}, "jobs": jobs,
    }
    return {**fields, **changed}


def on_main(identity, jobs, **changed):
    return run(identity, jobs, **{"event": "workflow_run", "head_branch": "main", **changed})


def pull(state="open", head=HEAD, **more):
    return {"number": 5, "state": state, "head": {"sha": head}, **more}


class GitHub:
    """The part of the REST API the program reads, and what it was asked to start."""

    def __init__(self, runs, pulls=(pull(),), swept=at(minutes=30), refused=(), filters=True):
        self.runs, self.pulls, self.refused, self.filters = runs, pulls, refused, filters
        self.sweeps = [{"created_at": at(minutes=1), "conclusion": "failure", "head_branch": "main"}]
        if swept:
            self.sweeps.append({"created_at": swept, "conclusion": "success", "head_branch": "main"})
        self.started, self.calls = [], 0

    def __call__(self, args):
        self.calls += 1
        url = urlsplit(args[0])
        path = url.path.removeprefix(f"repos/{REPO}/").split("/")
        if "--method" in args:
            return self.post("/".join(path), args)
        query = {name: values[-1] for name, values in parse_qs(url.query).items()}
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

    def rows(self, path, query):
        if path[:2] == ["actions", "workflows"]:
            return "workflow_runs", self.search(self.sweeps, query, True)
        if path == ["actions", "runs"]:
            found = self.search(self.runs, query, self.filters)
            return "workflow_runs", [{k: v for k, v in one.items() if k not in ("jobs", "before")} for one in found]
        if path[:2] == ["actions", "runs"] and path[3:] == ["jobs"]:
            of = next(one for one in self.runs if one["id"] == int(path[2]))
            return "jobs", {"latest": [], "all": of.get("before", [])}[query["filter"]] + of["jobs"]
        if path[0] == "check-runs" and path[2:] == ["annotations"]:
            jobs = (one for held in self.runs for one in [*held.get("before", []), *held["jobs"]])
            note = next(one["note"] for one in jobs if one["id"] == int(path[1]))
            return None, [{"message": note, "annotation_level": "failure"}] if note else []
        if path[0] == "commits" and path[2:] == ["pulls"]:
            return None, list(self.pulls)
        raise AssertionError(path)

    @staticmethod
    def search(rows, query, filters):
        first, _, last = query.get("created", "..").partition("..")
        kept = [one for one in rows if first <= one["created_at"] and (not last or one["created_at"] <= last)]
        if not filters:
            return kept
        names = {"branch": "head_branch", "event": "event", "status": "conclusion"}
        asked = {names[name]: value for name, value in query.items() if name in names}
        return [one for one in kept if asked.items() <= one.items()]


class Machines(GitHub):
    """A GitHub that starts the job it is asked for: the next attempt holds that job as `later` says it
    ends, and a copy of each other one, with another id and without its annotations."""

    def __init__(self, one, later):
        super().__init__([one])
        self.later = later

    def post(self, path, args):
        super().post(path, args)
        one, identity = self.runs[0], int(path.split("/")[2])
        started = next(held for held in one["jobs"] if held["id"] == identity)
        one["before"] = [*one.get("before", []), *one["jobs"]]
        turn = 100 * one["run_attempt"]
        one["jobs"] = [self.later.pop(0) if held is started else {**held, "id": turn + held["id"], "note": None}
                       for held in one["jobs"]]
        one["run_attempt"] += 1
        one["conclusion"] = "failure" if any(held["conclusion"] != "success" for held in one["jobs"]) else "success"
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
        self.started([run(1, jobs)], ["actions/runs/1/rerun-failed-jobs"])

    def test_a_job_that_failed_for_want_of_them_does_not_keep_them_apart(self):
        # The job that needs every lane is red when one had no machine, and so with each run of lanes.
        lanes = [job(11, "gate-lane-1"), job(12, "gate-lane-2"), ran(13, "gate-lane-3")]
        self.started([run(1, [*lanes, judge(10)])], ["actions/runs/1/rerun-failed-jobs"])
        self.started([run(1, [lanes[0], lanes[2], judge(10)])], ["actions/jobs/11/rerun"])
        merge = judge(10, "merge", ["Require the test jobs of this run"], workflow_name="Pipeline")
        self.started([run(1, [*lanes, merge])], ["actions/runs/1/rerun-failed-jobs"])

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
            ("a job of that name in another workflow", [judge(10, workflow_name="Pipeline")]),
            ("a judge that says no step of its failure", [judge(10, failed=())]),
            ("another job that says none", [judge(13, "contract", ())]),
            ("a judge cancelled at that step", [judge(10, conclusion="cancelled")]),
            ("a judge cancelled on its machine", [ran(10, conclusion="cancelled")]),
        ):
            with self.subTest(name):
                self.started([run(1, [*lanes, *others])], ["actions/jobs/11/rerun"])

    def test_beside_any_other_bad_job_the_one_that_waited_longest_starts_alone(self):
        # The request that starts them together would start the other one too.
        for name, other in (
            ("a test that failed", ran(10, conclusion="failure")),
            ("one that ran past its time", ran(10, conclusion="timed_out")),
            ("one cancelled on its machine", ran(10, conclusion="cancelled")),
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

    def test_the_proved_table_decides_and_a_question_it_does_not_answer_is_an_error(self):
        # rattle/job_retry proves the table; what the program asks for is what the table says.
        path = ROOT / "scripts/ci_job_retry.table.tsv"
        for row, other, expected in (("again\t1\t0\t0\t0\t0\tone_job", "nothing", []),
                                     ("again\t1\t0\t0\t0\t0\tone_job", "all_failed", ["actions/runs/1/rerun-failed-jobs"]),
                                     ("job\t0\t0\t0\t1\t1\t1\t1\tstopped", "broken", []),
                                     ("run\t0\t1\t1\t1", "0", []),
                                     ("again\t1\t0\t0\t0\t0\tone_job", None, None)):
            text = path.read_text()
            self.assertEqual(text.count(f"{row}\n"), 1)
            changed = f"{row.rpartition(chr(9))[0]}\t{other}\n" if other else ""
            lines = text.replace(f"{row}\n", changed).splitlines()
            with self.subTest(row=row, other=other), mock.patch.object(retry.PROVED, "lines", lines):
                if expected is None:
                    self.assertRaises(LookupError, swept, GitHub([run(1, [job(11)])]))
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
            ("of a fork", fork, pull()),
            ("of the main of a fork", {**fork, "head_branch": "main"}, pull()),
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
        ):
            with self.subTest(name):
                api = GitHub([run(1, [one]), on_main(2, [{**one, "id": 12}])])
                self.assertEqual((swept(api), api.started), ([], []))

    def test_a_run_that_nobody_waits_for(self):
        for name, pulls in (
            ("the pull request is closed", [pull("closed")]),
            ("the pull request has a newer head", [pull(head=OLDER)]),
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
        api = GitHub(month)
        swept(api)
        self.assertEqual(sorted(api.started), ["actions/jobs/11/rerun", "actions/jobs/12/rerun"])
        # Two calls for each half of the period that is read, seven for a run that is looked into.
        self.assertLess(api.calls, 60)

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
                mock.patch.dict("os.environ", {"GH_REPO": REPO}), redirect_stdout(out):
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
                mock.patch.dict("os.environ", {"GH_REPO": REPO}), redirect_stdout(StringIO()):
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
                self.assertEqual(lines[0], "::error title=Job retry::run 1: RetryError")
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


def documents():
    return {path.name: yaml.safe_load(path.read_text()) for path in sorted(WORKFLOWS.glob("*.yml"))}


def triggers(document):
    # PyYAML reads the key `on` as the boolean True (YAML 1.1).
    found = document.get("on", document.get(True))
    return found if isinstance(found, dict) else dict.fromkeys([found] if isinstance(found, str) else found)


def asks_for_macos(name, all_documents):
    """True when a job of that file runs on macOS, itself or in a workflow of this repository it calls."""
    for one in all_documents[name]["jobs"].values():
        if "macos" in json.dumps([one.get("runs-on"), one.get("strategy")]):
            return True
        called = re.search(r"\.github/workflows/([\w.-]+\.yml)", one.get("uses", ""))
        if called and asks_for_macos(called[1], all_documents):
            return True
    return False


def wakes(condition, event, conclusion):
    """The `if` of the job, a list of equalities joined by ||."""
    values = {"github.event_name": event, "github.event.workflow_run.conclusion": conclusion}
    parts = [re.fullmatch(r"([\w.]+) == '(\w+)'", part.strip()) for part in condition.split("||")]
    return any(values[part[1]] == part[2] for part in parts)


def judges(name, all_documents, within=""):
    """The jobs of that file, and of those it calls, that run whatever became of the jobs they need, by the
    name GitHub gives them: the one of a called file comes after the name of the job that calls it."""
    for identity, one in all_documents[name]["jobs"].items():
        shown = within + one.get("name", identity)
        if "always()" in str(one.get("if")) and "needs" in one:
            yield shown, one["steps"]
        called = re.search(r"\.github/workflows/([\w.-]+\.yml)", one.get("uses", ""))
        if called:
            yield from judges(called[1], all_documents, f"{shown} / ")


def aggregates(all_documents):
    """The jobs of that kind in the runs a sweep may start again, each with its steps."""
    return {(one["name"], shown): steps for name, one in all_documents.items()
            if set(triggers(one)) != {"workflow_call"} and asks_for_macos(name, all_documents)
            for shown, steps in judges(name, all_documents)}


def refuses_first(steps, name):
    """True when the step of that name, and no other, comes first and refuses to go on without the jobs it
    needs: it reads nothing else."""
    asks, *others = steps
    needed = re.compile(r"\$\{\{ needs\.[\w-]+\.result \}\}")
    return (asks.get("name") == name and "env" in asks
            and all(needed.fullmatch(value) for value in asks["env"].values())
            and not any(step.get("name") == name for step in others))


STEPS = [
    {
        "name": "Checkout trusted default branch",
        "with": {"ref": "${{ github.sha }}", "fetch-depth": 1, "persist-credentials": False},
    },
    {
        "name": "Start again the jobs that GitHub gave no machine",
        "env": {"GH_TOKEN": "${{ github.token }}", "GH_REPO": "${{ github.repository }}"},
        "run": "python3 -I scripts/ci_job_retry.py",
    },
]


def problems(document, all_documents):
    """What is wrong with this copy of job-retry.yml, by name."""
    found = []
    events = triggers(document)
    waits = sorted(one["name"] for name, one in all_documents.items()
                   if set(triggers(one)) != {"workflow_call"} and asks_for_macos(name, all_documents))
    if events.get("workflow_run") != {"workflows": waits, "types": ["completed"]}:
        found.append("listens to other runs than those that ask for a macOS machine")
    cron = [entry["cron"].split() for entry in events.get("schedule", [])]
    if [fields[1:] for fields in cron] != [["*"] * 4] or not cron[0][0].isdigit():
        found.append("is not swept every hour")
    if not set(events) <= {"workflow_run", "schedule"}:
        found.append("starts on another event")
    if document["permissions"] != {} or list(document["jobs"]) != ["retry"]:
        found.append("gives a permission to more than its job")
    one = document["jobs"]["retry"]
    # Of the job, not of the file: a run that skips the job would push out a sweep that waits.
    if "concurrency" in document or one.get("concurrency") != {"group": "job-retry"}:
        found.append("is not one sweep at a time, each to its end")
    reads = dict.fromkeys(("contents", "checks", "pull-requests"), "read")
    if one["permissions"] != {**reads, "actions": "write"}:
        found.append("holds other permissions than it needs")
    checkout = re.fullmatch(r"actions/checkout@[0-9a-f]{40}", one["steps"][0].get("uses", ""))
    if not checkout or [{k: v for k, v in step.items() if k != "uses"} for step in one["steps"]] != STEPS:
        found.append("runs something else than the program of the default branch")
    if any(wakes(one["if"], "workflow_run", ended) for ended in ("success", "cancelled", "skipped")) or not all(
        wakes(one["if"], event, ended)
        for event, ended in (("workflow_run", "failure"), ("schedule", None))
    ):
        found.append("wakes for the wrong runs")
    return found


class Wiring(unittest.TestCase):
    def setUp(self):
        self.all = documents()
        self.document = self.all["job-retry.yml"]

    def test_the_workflow_is_the_one_described(self):
        self.assertEqual(problems(self.document, self.all), [])

    def test_the_workflows_that_ask_for_macos_are_found_through_the_files_they_call(self):
        asks = {name for name in self.all if asks_for_macos(name, self.all)}
        self.assertEqual(asks, {"gate.yml", "pipeline.yml", "pipeline-after-merge.yml", "pipeline-post-merge.yml"})

    def test_a_job_that_waits_for_others_whatever_became_of_them_asks_for_them_first(self):
        found = aggregates(self.all)
        self.assertEqual(set(found), set(retry.AGGREGATES))
        for where, name in retry.AGGREGATES.items():
            with self.subTest(where):
                steps = found[where]
                self.assertTrue(refuses_first(steps, name))
                first, *others = steps
                for copied in (
                    [{**first, "name": "Judge"}, *others],
                    [{"name": "Checkout"}, *steps],
                    [{**first, "env": {"HEAD": "${{ github.sha }}"}}, *others],
                    [first, {"name": name, "run": "npm test"}],
                ):
                    self.assertFalse(refuses_first(copied, name))
        # One more such job, or one with another name, is not in the table.
        for change in (
            lambda jobs: jobs.update(late={"needs": "gate-linux", "if": "always()", "steps": []}),
            lambda jobs: jobs["gate-linux"].update(name="the judge"),
        ):
            changed = copy.deepcopy(self.all)
            change(changed["gate.yml"]["jobs"])
            self.assertNotEqual(set(aggregates(changed)), set(retry.AGGREGATES))

    def test_a_copy_that_differs_is_rejected(self):
        events = triggers(self.document)
        listens = "listens to other runs than those that ask for a macOS machine"
        runs_else = "runs something else than the program of the default branch"
        for name, change, expected in (
            ("one workflow less", lambda d: triggers(d)["workflow_run"]["workflows"].remove("gate"), listens),
            ("one that asks for no macOS", lambda d: triggers(d)["workflow_run"]["workflows"].append("Release"), listens),
            ("runs that begin", lambda d: triggers(d)["workflow_run"].update(types=["requested"]), listens),
            ("no schedule", lambda d: triggers(d).pop("schedule"), "is not swept every hour"),
            ("once a day", lambda d: triggers(d).update(schedule=[{"cron": "17 3 * * *"}]), "is not swept every hour"),
            ("a pull request", lambda d: triggers(d).update(pull_request_target=None), "starts on another event"),
            ("a sweep cut short", lambda d: d["jobs"]["retry"]["concurrency"].update({"cancel-in-progress": True}),
             "is not one sweep at a time, each to its end"),
            ("a group a skipped run takes too", lambda d: d.update(concurrency=d["jobs"]["retry"].pop("concurrency")),
             "is not one sweep at a time, each to its end"),
            ("a permission for all", lambda d: d.update(permissions={"contents": "read"}),
             "gives a permission to more than its job"),
            ("a write of the contents", lambda d: d["jobs"]["retry"]["permissions"].update(contents="write"),
             "holds other permissions than it needs"),
            ("no right to start", lambda d: d["jobs"]["retry"]["permissions"].update(actions="read"),
             "holds other permissions than it needs"),
            ("the head of the run", lambda d: d["jobs"]["retry"]["steps"][0]["with"].update(
                ref="${{ github.event.workflow_run.head_sha }}"), runs_else),
            ("a checkout by tag", lambda d: d["jobs"]["retry"]["steps"][0].update(uses="actions/checkout@v7"), runs_else),
            ("a text of the run", lambda d: d["jobs"]["retry"]["steps"][1].update(
                run="echo ${{ github.event.workflow_run.head_branch }}"), runs_else),
            ("not for its schedule", lambda d: d["jobs"]["retry"].update(
                {"if": "github.event.workflow_run.conclusion == 'failure'"}), "wakes for the wrong runs"),
            ("the succeeded too", lambda d: d["jobs"]["retry"].update(
                {"if": d["jobs"]["retry"]["if"] + " || github.event.workflow_run.conclusion == 'success'"}),
             "wakes for the wrong runs"),
        ):
            with self.subTest(name):
                changed = copy.deepcopy(self.document)
                change(changed)
                self.assertEqual(problems(changed, self.all), [expected])
        self.assertEqual(events, triggers(self.document))


if __name__ == "__main__":
    unittest.main()
