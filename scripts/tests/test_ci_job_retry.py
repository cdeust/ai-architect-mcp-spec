"""A job that GitHub gave no machine is started again: scripts/ci_job_retry.py.

The program is run against a GitHub in memory (job_retry_played.py). What is judged is what the program asks GitHub to
do. The other causes for which a job starts again have their own cases (test_ci_job_retry_causes.py), and so has the
workflow that starts the program (test_ci_job_retry_workflow.py).
"""

from contextlib import redirect_stdout
from datetime import datetime
from io import StringIO
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from job_retry_played import (  # noqa: E402
    HEAD, NO_MACHINE, NOW, OLDER, REPO, ROOT, GitHub, Machines, at, job, judge, on_main, pull, ran, retry, run, swept
)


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
        self.assertEqual(swept(api), ["run 1: GitHub gave a job no machine: attempt 2 started"])
        self.assertEqual(api.started, ["actions/runs/1/rerun-failed-jobs"])

    def test_a_job_that_failed_for_want_of_them_does_not_keep_them_apart(self):
        # The job that needs every lane is red when one had no machine, and so with each run of lanes.
        lanes = [job(11, "gate-lane-1"), job(12, "gate-lane-2"), ran(13, "gate-lane-3")]
        self.started([run(1, [*lanes, judge(10)])], ["actions/runs/1/rerun-failed-jobs"])
        self.started([run(1, [lanes[0], lanes[2], judge(10)])], ["actions/jobs/11/rerun"])
        merge = judge(10, "merge", ["Require the test jobs of this run"], workflow_name="Pipeline")
        self.started([run(1, [*lanes, merge])], ["actions/runs/1/rerun-failed-jobs"])
        # Before a tag, the job that says whether the proof is that of the tested commit runs without the proof too.
        for (workflow, name), step in retry.AGGREGATES.items():
            with self.subTest(workflow=workflow, job=name):
                stands = judge(10, name, [step], workflow_name=workflow)
                self.started([run(1, [*lanes, stands])], ["actions/runs/1/rerun-failed-jobs"])

    def test_a_job_that_failed_at_its_own_work_keeps_them_apart(self):
        lanes = [job(11, "gate-lane-1", ended=9), job(12, "gate-lane-2")]
        for name, others in (
            ("a lane red with the job that needs it",
             [ran(13, "gate-lane-3", "failure", failed=["Run the lane"]), judge(10)]),
            ("a judge that had what it needs", [judge(10, failed=["Judge the lanes"])]),
            ("a judge whose own step came first", [judge(10, failed=["Judge the lanes", "Require all producers"])]),
            ("a judge that failed at a step of its own too",
             [judge(10, failed=["Require all producers", "Keep the receipt"])]),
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
            ("one that asks for a person", ran(10, conclusion="action_required")),
            ("one a person took out of the queue", job(10, "e2e", note="The run was canceled by @someone.")),
        ):
            with self.subTest(name):
                jobs = [job(11, "environment (macos-latest)"), other, job(12, "install (macos-latest)", ended=9)]
                api = GitHub([run(1, jobs)])
                line = "run 1: GitHub gave a job no machine: attempt 2 started, 1 more after it"
                self.assertEqual(swept(api), [line])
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
            ("an original with a machine", ran(11, "install", "cancelled", NO_MACHINE), []),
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
        machine = "job\t0\t0\t0\t1\t1\t1\t1\t0\t0\tqueued"
        for row, other, expected in ((machine, "broken", []),
                                     ("cause\t0\t0\t1\t0\t0\tmachine", "none", []),
                                     ("run\t1\t1\t1\tawaited", "unwanted", []),
                                     ("turn\t1\t0\t1\t0\t1\t0\t0\t0\tstart", "leave", []),
                                     ("request\t0\t0\tone_job", "all_failed", ["actions/runs/1/rerun-failed-jobs"]),
                                     ("request\t0\t0\tone_job", None, None)):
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

    def test_a_name_and_a_title_with_a_character_that_ends_a_line_stop_no_sweep(self):
        # U+0085 and U+2028 end a line to Python. git takes both in the name of a branch, GitHub takes them in a title,
        # and gh writes the first one as it is.
        for character in "\u0085\u2028":
            named = {"display_title": f"fix{character}this", "head_branch": f"feat/{character}x"}
            with self.subTest(ascii(character)):
                self.started([run(1, [job(11)], **named), run(2, [ran(12)], **named)], ["actions/jobs/11/rerun"])

    def test_a_run_of_main_needs_no_pull_request(self):
        self.started([on_main(1, [job(11, "pipeline / install (macos-latest)")])],
                     ["actions/jobs/11/rerun"], pulls=())

    def test_so_does_every_run_of_a_commit_of_this_repository(self):
        for event, branch in (("push", "main"), ("push", "v1.2.3"), ("issue_comment", "main"), ("schedule", "main")):
            with self.subTest(event=event, branch=branch):
                one = run(1, [job(11)], event=event, head_branch=branch)
                self.started([one], ["actions/jobs/11/rerun"], pulls=())
                self.started([{**one, "head_repository": {"full_name": "someone/r"}}], [], pulls=())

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
            ("the words, not at their beginning", job(11, note=f"error: {NO_MACHINE}")),
            ("cancelled on its machine, with the words", ran(11, conclusion="cancelled", note=NO_MACHINE)),
            ("cancelled on a machine before its first step", job(11, runner=7)),
            ("cancelled after a step", job(11, steps=1)),
            ("failed, with the words", job(11, conclusion="failure")),
            ("skipped, with the words", job(11, conclusion="skipped")),
            ("past its time, with the words", job(11, conclusion="timed_out")),
            # GitHub gives 0 for the machine of a job that found none (run 51082036587).
            ("cancelled, with nothing said of its machine", job(11, runner=None)),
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
        others = [run(2, [job(12)], conclusion="success"), on_main(3, [job(13)], conclusion="cancelled")]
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
        self.assertEqual(swept(api), ["run 1: GitHub gave a job no machine: attempt 3 started"])

    def test_the_first_sweep_reads_the_thirty_days_in_which_github_runs_a_run_again(self):
        old = run(1, [job(11)], created_at=at(days=29, hours=23), updated_at=at(days=29))
        past = run(2, [job(12)], created_at=at(days=31), updated_at=at(days=31))
        api = GitHub([old, past], swept=None)
        swept(api)
        self.assertEqual(api.started, ["actions/jobs/11/rerun"])

    def test_github_ends_it_and_a_person_is_told(self):
        told = ["run 1: GitHub gave a job no machine: GitHub runs it again no more, a person starts a new run"]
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
                mock.patch.dict("os.environ", {"GH_REPO": REPO}), redirect_stdout(out):
            status = retry.main()
        self.assertEqual(api.started, ["actions/jobs/12/rerun"])
        self.assertEqual(out.getvalue().splitlines(), [
            "::error title=Job retry::run 1: CalledProcessError",
            "run 2: GitHub gave a job no machine: attempt 2 started",
        ])
        # Not 0: this sweep is not one that succeeded, so the next one reads since the one before.
        self.assertEqual(status, 1)

    def test_a_sweep_that_dealt_with_every_run_succeeds(self):
        api = GitHub([run(1, [job(11)])])
        with mock.patch.object(retry, "gh_api", api), mock.patch.object(retry, "datetime", Clock), \
                mock.patch.dict("os.environ", {"GH_REPO": REPO}), redirect_stdout(StringIO()):
            self.assertEqual(retry.main(), 0)

    def test_a_shape_github_does_not_document_is_an_error_of_that_run(self):
        for name, one, kind in (
            ("a job without an identity", run(1, [{**job(11), "id": None}]), "a job without its number"),
            ("a head that is no commit", run(1, [job(11)], head_sha="main"), "a run without its commit"),
            ("a head cut short", run(1, [job(11)], head_sha=HEAD[:39]), "a run without its commit"),
            ("no head", run(1, [job(11)], head_sha=None), "a run without its commit"),
            ("no time of its end", run(1, [job(11)], updated_at=None), "not a date"),
            ("a time of its end in words", run(1, [job(11)], updated_at="yesterday"), "ValueError"),
        ):
            with self.subTest(name):
                api = GitHub([one, run(2, [job(12)])])
                lines = swept(api)
                self.assertEqual(lines[0], f"::error title=Job retry::run 1: {kind}")
                self.assertEqual(api.started, ["actions/jobs/12/rerun"])

    def test_a_list_that_is_not_runs_ends_the_sweep(self):
        for name, broken in (("an identity", {"id": "1"}), ("an attempt", {"run_attempt": None})):
            with self.subTest(name), self.assertRaisesRegex(retry.RunsError, "^a run without its number$"):
                swept(GitHub([run(1, [job(11)], **broken)]))

    def test_a_call_gives_what_gh_writes_whatever_its_bytes_and_a_failure_is_seen(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.dict("os.environ", {"PATH": folder, "LC_ALL": "C"}):
            for code in (0, 1):
                gh = Path(folder, "gh")
                lines = ["import sys", "sys.stdout.buffer.write((' '.join(sys.argv[1:]) + ' é').encode() + b'\\xff')"]
                gh.write_text("\n".join([f"#!{sys.executable}", *lines, f"sys.exit({code})", ""]), encoding="utf-8")
                gh.chmod(0o755)
                if code:
                    self.assertRaises(subprocess.CalledProcessError, retry.gh_api, ["repos/o/r"])
                else:
                    self.assertEqual(retry.gh_api(["repos/o/r"]), "api repos/o/r é\ufffd")

    def test_a_call_that_hangs_is_ended(self):
        with mock.patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired("gh", 60)) as called:
            self.assertRaises(subprocess.TimeoutExpired, retry.gh_api, ["repos/o/r"])
        self.assertEqual(called.call_args.kwargs["timeout"], retry.AWAITED["REVIEWS"]["GH_TIMEOUT_SECONDS"])


class Clock(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz)


if __name__ == "__main__":
    unittest.main()
