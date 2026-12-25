"""What starts again in a run that GitHub calls cancelled (scripts/ci_job_retry.py).

It says so of an attempt that only copied a job without a machine, and of a run that somebody cancelled."""

from datetime import datetime
from pathlib import Path
import re
import sys
import unittest

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_ci_job_retry import LOST, GitHub, job, on_main, ran, retry, run, swept  # noqa: E402
from test_ci_job_retry_workflow import wakes  # noqa: E402

# Who cancelled the other job, in words that GitHub wrote, and one that had not begun, of which it writes nothing.
SOMEBODY = {
    "a person took it out of the queue": job(12, "merge", note="The run was canceled by @someone."),
    "a newer run stopped it": ran(
        12, "merge", "cancelled", "Canceling since a higher priority waiting request for gate-pr-522 exists"
    ),
    "its time was over": ran(
        12, "merge", "cancelled", "The job has exceeded the maximum execution time of 1h0m0s"
    ),
    "it had not begun": job(12, "merge", runner=None, note=None),
}


def second(jobs, **changed):
    """The attempt after the first of a run that was started again, which ended cancelled."""
    return run(1, jobs, **{"conclusion": "cancelled", "run_attempt": 2, **changed})


class TheRun51537229102(unittest.TestCase):
    """The Pipeline of the pull request 659 of ai-architect-mcp-codebase, 24 December 2026, as GitHub gave it, less the
    jobs that did the same as the first. It had two jobs without a machine and a failure of its own. This repository
    asks for the same machines, and its Pipeline has the same `merge`."""

    @staticmethod
    def attempt(*jobs):
        fields = ("id", "name", "conclusion", "runner_id", "steps", "completed_at", "note")
        found = [dict(zip(fields, one)) for one in jobs]
        return [{**one, "completed_at": f"2026-12-24T{one['completed_at']}Z"} for one in found]

    def setUp(self):
        def steps(count, failed):
            ran_well = [{"name": f"step {number}", "conclusion": "success"} for number in range(1, count)]
            return [*ran_well, {"name": failed, "conclusion": "failure"}]

        unit = steps(8, "Read the parts of the unit command as one run")
        merge = steps(5, "Require the test jobs of this run")
        error = "Process completed with exit code 1."
        first = self.attempt(
            (159279558118, "install (macos-latest)", "cancelled", 0, [], "08:07:15", LOST),
            (159279558257, "environment (macos-latest)", "cancelled", 0, [], "08:09:47", LOST),
            (159287703390, "unit", "failure", 1000142199, unit, "07:57:03", error),
            (159295035766, "merge", "failure", 1000142239, merge, "08:10:20", error),
        )
        done = [{"name": "Install", "conclusion": "success"}]
        second_one = self.attempt(
            (159296808463, "install (macos-latest)", "success", 1000142251, done, "08:17:07", None),
            (159296886824, "environment (macos-latest)", "cancelled", None, [], "08:09:47", None),
            (159296814188, "unit", "failure", 1000142199, unit, "07:57:03", None),
            (159299008217, "merge", "failure", 1000142258, merge, "08:22:00", error),
        )
        self.first, self.second = first, second_one

    def told(self, now, jobs, **changed):
        times = {"created_at": "2026-12-24T07:35:12Z", "path": ".github/workflows/pipeline.yml"}
        api = GitHub([run(51537229102, jobs, **times, **changed)], swept="2026-12-24T07:59:00Z")
        return swept(api, datetime.fromisoformat(f"2026-12-24T{now}+00:00")), api.started

    def test_each_of_the_two_jobs_without_a_machine_has_its_turn(self):
        said = "run 51537229102: attempt {} started, GitHub gave a job no machine"
        told = self.told("08:10:23", self.first, updated_at="2026-12-24T08:10:21Z")
        self.assertEqual(told, ([f"{said.format(2)}, 1 more after it"], ["actions/jobs/159279558118/rerun"]))
        ended = {"run_attempt": 2, "conclusion": "cancelled", "updated_at": "2026-12-24T08:22:01Z"}
        told = self.told("08:22:03", self.second, before=self.first, **ended)
        self.assertEqual(told, ([said.format(3)], ["actions/jobs/159296886824/rerun"]))


class ARunThatEndedCancelled(unittest.TestCase):
    def test_one_that_somebody_cancelled_is_left_as_it_is(self):
        """Its job without a machine would have started again in a run that nobody cancelled."""
        copied = job(20, runner=None, note=None)
        for who, stopped in SOMEBODY.items():
            for what, one, before in (("its own", job(11), []), ("a copy", copied, [job(11)])):
                for ended, starts in (("cancelled", 0), ("failure", 1)):
                    with self.subTest(what, who=who, ended=ended):
                        api = GitHub([second([one, stopped], conclusion=ended, before=before)])
                        self.assertEqual((len(swept(api)), len(api.started)), (starts, starts))

    def test_past_the_end_of_github_no_person_is_asked_for_one_that_somebody_cancelled(self):
        for conclusion, expected in (("cancelled", 0), ("failure", 1)):
            with self.subTest(conclusion):
                jobs = [job(11), SOMEBODY["it had not begun"]]
                self.assertEqual(len(swept(GitHub([second(jobs, conclusion=conclusion, run_attempt=51)]))), expected)

    def test_two_that_were_only_copied_start_together(self):
        jobs = [job(11), job(12, "install (macos-latest)"), ran(10)]
        copies = [{**one, "id": 100 + one["id"], "runner_id": one["runner_id"] or None, "note": None} for one in jobs]
        api = GitHub([second(copies, before=jobs)])
        swept(api)
        self.assertEqual(api.started, ["actions/runs/1/rerun-failed-jobs"])

    def test_of_main_it_is_looked_into_too(self):
        api = GitHub([on_main(1, [job(11)], conclusion="cancelled", run_attempt=2)])
        swept(api)
        self.assertEqual(api.started, ["actions/jobs/11/rerun"])

    def test_a_first_attempt_that_ended_so_is_not_looked_into(self):
        """It copied no job: one of its own was cancelled."""
        for attempt, looked in ((1, []), (2, ["actions/runs/1/jobs?filter=latest&per_page=100"])):
            with self.subTest(attempt=attempt):
                api = GitHub([second([SOMEBODY["its time was over"]], run_attempt=attempt)])
                self.assertEqual(swept(api), [])
                self.assertEqual([path for path in api.asked if "/jobs?" in path], looked)

    def test_the_failed_and_the_cancelled_ones_are_each_asked_for_by_their_end(self):
        """GitHub takes one end in a question, and gives the runs of every end when it is asked for none."""
        api = GitHub([])
        swept(api)
        asked = [re.search(r"actions/runs\?(\w+)=\w+&status=(\w+)&.*per_page=1$", path) for path in api.asked]
        kinds = [(found[1], found[2]) for found in asked if found]
        self.assertEqual(kinds, [(of, end) for of in ("branch", "event") for end in ("failure", "cancelled")])

    def test_the_end_of_a_run_wakes_the_program_exactly_when_it_reads_that_run(self):
        document = yaml.safe_load((retry.WORKFLOWS / retry.SELF).read_text(encoding="utf-8"))
        condition = document["jobs"]["retry"]["if"]
        self.assertTrue(wakes(condition, "schedule", None, None))
        # source: https://docs.github.com/en/rest/checks/runs#create-a-check-run, `conclusion`
        ends = ("failure", "cancelled", "success", "neutral", "skipped", "stale", "timed_out", "action_required")
        for end in (*ends, "startup_failure"):
            for attempt in (1, 2, 3):
                with self.subTest(end, attempt=attempt):
                    reads = retry.ended_badly({"conclusion": end, "run_attempt": attempt})
                    self.assertIs(wakes(condition, "workflow_run", end, attempt), reads)


if __name__ == "__main__":
    unittest.main()
