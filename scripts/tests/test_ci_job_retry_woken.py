"""Which runs a sweep looks into (scripts/ci_job_retry.py), played from its start as job-retry.yml starts it.

The end of a run wakes it, and a list of GitHub can lack that run for a few seconds more: run 51703929510 of
ai-architect-mcp-codebase ended at 02:08:20 on 25 December 2026. Its own endpoint gave it as ended at 02:08:21, and the
list of the runs had it at 02:08:25, not yet at 02:08:23."""

from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import subprocess
import sys
import unittest
from unittest import mock
from urllib.parse import parse_qsl, urlsplit

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_ci_job_retry import (  # noqa: E402
    HEAD, OLDER, REPO, Clock, GitHub, Machines, at, called, job, on_main, pull, ran, retry, run,
    sweep_of,
)

AGAIN = ["actions/jobs/11/rerun"]
# The run whose end woke the sweep, as the workflow gives it: its number, and its attempt. The schedule has none.
SCHEDULE = ("", "")
TOO_OLD = "GitHub still gave it as it was before its end, and the next sweep reads it again"


def played(github, ended=SCHEDULE):
    """How the program ends for this GitHub, and what it writes."""
    out, named = StringIO(), dict(zip(("ENDED_RUN", "ENDED_ATTEMPT"), map(str, ended)))
    with mock.patch.object(retry, "gh_api", github), mock.patch.object(retry, "datetime", Clock), \
            mock.patch.dict("os.environ", {"GH_REPO": REPO, **named}), redirect_stdout(out):
        return retry.main(), out.getvalue().splitlines()


class Answers(GitHub):
    """A GitHub that gives these answers to what is asked, by how the question begins, and its own to the rest."""

    def __init__(self, runs, says, **more):
        super().__init__(runs, **more)
        self.says = says

    def __call__(self, args):
        asked = args[0].removeprefix(f"repos/{REPO}/")
        for begins, answer in self.says.items():
            if asked.startswith(begins):
                if isinstance(answer, Exception):
                    raise answer
                return answer
        return super().__call__(args)


class TheRunThatWokeTheSweep(unittest.TestCase):
    def test_it_is_looked_into_though_no_list_has_it_yet(self):
        for name, one in (("of a pull request", run(1, [job(11)])), ("of main", on_main(1, [job(11)]))):
            with self.subTest(name):
                api = GitHub([one], unlisted=[1])
                self.assertEqual(played(api, (1, 1)), (0, ["run 1: attempt 2 started, GitHub gave a job no machine"]))
                self.assertEqual(api.started, AGAIN)

    def test_a_sweep_that_no_list_told_of_it_takes_nothing_from_the_one_that_its_end_woke(self):
        """The hourly one began right after that end, and succeeded without it."""
        api = GitHub([run(1, [job(11)], updated_at=at(minutes=2))], unlisted=[1])
        self.assertEqual((played(api), api.started), ((0, []), []))
        api.unlisted = set()
        api.sweeps.append(sweep_of(at(minutes=1)))
        # No other sweep looks into it any more.
        self.assertEqual((played(api), api.started), ((0, []), []))
        self.assertEqual((played(api, (1, 1))[0], api.started), (0, AGAIN))

    def test_one_that_a_list_has_too_is_started_once(self):
        api = GitHub([run(1, [job(11)]), run(2, [job(12)])])
        self.assertEqual(played(api, (1, 1))[0], 0)
        self.assertEqual(api.started, [*AGAIN, "actions/jobs/12/rerun"])
        # Once it was started again, by this sweep or by the one before, it goes on.
        again = Machines(run(1, [job(11)]), [ran(12)])
        self.assertEqual([played(again, (1, 1))[0] for _ in range(2)], [0, 0])
        self.assertEqual(again.started, AGAIN)

    def test_the_others_are_still_looked_into_once(self):
        """The last sweep began 30 minutes ago."""
        api = GitHub([run(1, [job(11)], updated_at=at(hours=1)), run(2, [job(12)], updated_at=at(hours=1))])
        self.assertEqual((played(api, (1, 1))[0], api.started), (0, AGAIN))

    def test_an_answer_that_is_older_than_its_end_is_none(self):
        """The sweep ends red, so the next one reads again all that ended since the last that succeeded."""
        for name, changed, attempt in (
            ("it goes on", {"conclusion": None}, 1),
            ("the attempt before", {}, 2),
            ("it goes on, at that attempt", {"conclusion": None, "run_attempt": 2}, 2),
        ):
            with self.subTest(name):
                api = GitHub([run(1, [job(11)], **changed), run(2, [job(12)])], unlisted=[1])
                status, lines = played(api, (1, attempt))
                self.assertEqual((status, lines[0]), (1, f"::error title=Job retry::run 1: {TOO_OLD}"))
                self.assertEqual(api.started, ["actions/jobs/12/rerun"])

    def test_one_that_somebody_started_again_since_is_no_error(self):
        later = {"run_attempt": 2, "conclusion": None}
        self.assertEqual(played(GitHub([run(1, [job(11)], **later)]), (1, 1)), (0, []))
        # The end of that attempt can be here before this sweep.
        api = GitHub([run(1, [job(11)], run_attempt=2)])
        self.assertEqual((played(api, (1, 1))[0], api.started), (0, AGAIN))

    def test_it_is_held_to_what_is_asked_of_any_other(self):
        for name, one, more in (
            ("a branch that is not main", run(1, [job(11)], event="push"), {}),
            ("the main of a fork", on_main(1, [job(11)], head_repository={"full_name": "someone/r"}), {}),
            ("one that succeeded", run(1, [job(11)], conclusion="success"), {}),
            ("a first attempt that was cancelled", run(1, [job(11)], conclusion="cancelled"), {}),
            ("a pull request that is closed", run(1, [job(11)]), {"pulls": [pull("closed")]}),
        ):
            with self.subTest(name):
                api = GitHub([one], **more)
                self.assertEqual((played(api, (1, 1)), api.started), ((0, []), []))

    def test_one_that_is_gone_keeps_the_others_from_nothing(self):
        api = GitHub([run(2, [job(12)])])
        status, lines = played(api, (1, 1))
        self.assertEqual((status, lines[0]), (1, "::error title=Job retry::run 1: CalledProcessError"))
        self.assertEqual(api.started, ["actions/jobs/12/rerun"])


class FromWhenASweepLooks(unittest.TestCase):
    """The run of the pull request ended 5 minutes ago, and the last sweep began 30 minutes ago."""

    def test_a_run_of_this_workflow_that_a_pull_request_made_is_no_sweep(self):
        """A pull request can add an event of its own to job-retry.yml, from a branch that it names `main`: its run
        has the file, the branch and the end of a sweep, and began when its author wanted."""
        made = (
            ("from a fork", {"event": "pull_request", "repo": "someone/r"}),
            ("from here", {"event": "pull_request"}),
            ("from a repository that is gone", {"event": "pull_request", "repo": None}),
            ("with the event of a sweep", {"event": "schedule", "repo": "someone/r"}),
        )
        for name, changed in made:
            # GitHub can drop a filter: what it gives is read again.
            for filters in (True, False):
                with self.subTest(name, filters=filters):
                    api = GitHub([run(1, [job(11)])], filters=filters)
                    # The newest of all, so that it is the one given where a filter is dropped.
                    api.sweeps.append(sweep_of(at(seconds=30), **changed))
                    self.assertEqual((played(api)[0], api.started), (0, AGAIN))

    def test_the_last_sweep_is_the_newest_of_its_two_events(self):
        for event in retry.OWN_EVENTS:
            for other in retry.OWN_EVENTS:
                with self.subTest(event, other=other):
                    api = GitHub([run(1, [job(11)])], swept=None)
                    api.sweeps += [sweep_of(at(minutes=1), event), sweep_of(at(hours=1), other)]
                    self.assertEqual((played(api), api.started), ((0, []), []))

    def test_the_last_one_of_each_event_is_asked_for_and_no_other(self):
        """This workflow had 101 runs on 24 December 2026, and a sweep needs one of them."""
        api = GitHub([])
        played(api)
        asked = [urlsplit(path) for path in api.asked if path.startswith(f"actions/workflows/{retry.SELF}/")]
        self.assertEqual([dict(parse_qsl(one.query)) for one in asked], [
            {"branch": "main", "event": event, "status": "success", "per_page": "1"} for event in retry.OWN_EVENTS])

    def test_the_events_of_a_sweep_are_those_of_its_file(self):
        document = yaml.safe_load((retry.WORKFLOWS / retry.SELF).read_text(encoding="utf-8"))
        self.assertEqual(sorted(document[True]), sorted(retry.OWN_EVENTS))


class OneRunThatCannotBeRead(unittest.TestCase):
    """One kind of error left out would stop this sweep, and each later one, at the same run."""

    def test_it_is_named_and_stops_no_other(self):
        jobs, notes = "actions/runs/1/jobs", "check-runs/11/"
        for name, says, changed, error in (
            ("an answer cut in the middle", {jobs: '{"id": 11, "na'}, {}, "JSONDecodeError"),
            ("an answer that is no JSON", {notes: "<html>"}, {}, "JSONDecodeError"),
            ("no memory to start gh", {jobs: OSError(12, "Cannot allocate memory")}, {}, "OSError"),
            ("no answer in time", {jobs: subprocess.TimeoutExpired("gh", 60)}, {}, "TimeoutExpired"),
            ("a time of its end that is none", {}, {"updated_at": "yesterday"}, "ValueError"),
            ("a time of a job that is none", {}, {"jobs": [{**job(11), "completed_at": "late"}]}, "ValueError"),
            ("a job without steps or end", {jobs: '{"id": 11}'}, {}, "KeyError"),
        ):
            with self.subTest(name):
                api = Answers([run(1, [job(11)]) | changed, run(2, [job(12)])], says)
                status, lines = played(api)
                self.assertEqual((status, lines[0]), (1, f"::error title=Job retry::run 1: {error}"))
                self.assertEqual(api.started, ["actions/jobs/12/rerun"])


class ThePullRequestOfARun(unittest.TestCase):
    """Another branch can be put on the commit of a pull request, and have one of its own."""

    def started(self, pulls, **changed):
        api = GitHub([run(1, [job(11)], **changed)], pulls=pulls)
        self.assertEqual(played(api)[0], 0)
        return api.started

    def test_one_that_is_closed_is_not_open_by_another_on_the_same_commit(self):
        for is_open, expected in ((4, AGAIN), (5, [])):
            pulls = [pull("open" if number == is_open else "closed", number=number, branch=f"feat/{number}")
                     for number in (4, 5)]
            with self.subTest("by the number that GitHub gives", is_open=is_open):
                self.assertEqual(self.started(pulls, head_branch="feat/4", referenced_workflows=called(4)), expected)
            with self.subTest("by its branch, without a number", is_open=is_open):
                self.assertEqual(self.started(pulls, head_branch="feat/4"), expected)

    def test_the_number_tells_two_of_one_branch_apart(self):
        """One into `main` and one into another branch, at the same head."""
        for is_open, expected in ((4, AGAIN), (5, [])):
            with self.subTest(is_open=is_open):
                pulls = [pull("open" if number == is_open else "closed", number=number) for number in (4, 5)]
                self.assertEqual(self.started(pulls, referenced_workflows=called(4)), expected)

    def test_without_a_number_the_branch_is_of_its_repository(self):
        for name, of, expected in (("its own", REPO, AGAIN), ("a fork", "someone/r", [])):
            with self.subTest(name):
                self.assertEqual(self.started([pull(repo=of)]), expected)

    def test_with_its_number_it_is_open_on_the_head_of_the_run(self):
        for head, expected in ((HEAD, AGAIN), (OLDER, [])):
            with self.subTest(head=head):
                moved = pull(head=head, number=4, under=[HEAD])
                self.assertEqual(self.started([moved], referenced_workflows=called(4)), expected)


if __name__ == "__main__":
    unittest.main()
