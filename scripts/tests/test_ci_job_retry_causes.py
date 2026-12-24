"""A job that GitHub lost, or that what it asked did not answer, is started again too: scripts/ci_job_retry.py.

The program is run against a GitHub in memory (job_retry_played.py): NOW is noon, and a run was created an hour before
and ended five minutes before, so a wait ends fifty minutes after noon.
"""

from datetime import timedelta
from pathlib import Path
import sys
import unittest

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from job_retry_played import (  # noqa: E402
    CUT, DOWN, FORK, HEAD, NOW, OLDER, SEEN, SESSION, GitHub, at, failed_at, job, lost, on_main, pull, ran, retry,
    review, run, silent, swept, unserved
)

CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"
IMAGE = "Pull ghcr.io/ossf/scorecard-action:v2.6.0"
AGAIN = ["actions/jobs/11/rerun"]
# What the steps that ask write when what they ask for is not there, or may not be had: read by
# cdeust/ai-architect-mcp-codebase in the sources of the runner and of the actions that both repositories use.
REFUSED = (
    "Unable to resolve action `actions/checkout@" + "5" * 40 + "`, unable to find version `" + "5" * 40 + "`",
    "An action could not be found at the URI 'https://codeload.github.com/o/r/tar.gz/x' (1F40:3E8)",
    "No files were found with the provided path: reports/timeout-503.json. No artifacts will be uploaded.",
    "Failed to CreateArtifact: Received non-retryable error: Failed request: (409) Conflict: an artifact with this "
    "name already exists on the workflow run",
    "Unable to download artifact(s): Artifact not found for name: review",
    "Failed to download archive 'https://codeload.github.com/o/r/tar.gz/x' after 1 attempts.",
    "InternalError: error creating signing certificate - (400) Bad Request",
    "InternalError: error creating tlog entry - (409) Conflict",
    'missing "id-token" permission. Please add "permissions: id-token: write" to your workflow.',
    "Response status code does not indicate success: 404 (Not Found).",
    "Unexpected HTTP response from blob storage: 403 Forbidden",
    "A branch or tag with the name 'claude/fix-error-503' could not be found",
    "couldn't find remote ref refs/pull/7/merge",
    "remote error: upload-pack: not our ref " + HEAD,
    "unable to access 'https://github.com/o/r/': The requested URL returned error: 403",
    "The process '/usr/bin/git' failed with exit code 128",
    "Resource not accessible by integration",
    "Process completed with exit code 1.",
)
# What they write when nothing answered them, each message with one word that says it. The first four are whole.
WORDS = (
    "Unable to download artifact(s): Unable to download and extract artifact: Artifact download failed after 5 "
    "retries.",
    "Unexpected HTTP response from blob storage: 503 Service Unavailable",
    "Response status code does not indicate success: 503 (Service Unavailable).",
    "OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to github.com:443 ",
    *("Failed to connect to x", "Couldn't connect to x", "Could not resolve host: github.com"),
    *("Recv failure: Connection reset by peer", "Connection refused", "Action 'x' download has timed out."),
    *("kex_exchange_identification: Connection closed by remote host", "Connection died, tried 5 times"),
    *("Request timeout: /twirp", "SSL connection timeout", "Connection timeout after 300 ms"),
    *("Immediate connect fail for 140.82.121.3: Network is unreachable", "No route to host"),
    *("Send failure: Broken pipe", "socket hang up", "Operation too slow. Less than 1000 bytes/sec"),
    *("Empty reply from server", "transfer closed with 90 bytes remaining to read", "early EOF"),
    *("the remote end hung up unexpectedly", "HTTP/2 stream 1 was not closed cleanly: CANCEL (err 8)"),
    *("The TLS connection was non-properly terminated.", "GnuTLS recv error (-110): cut"),
    *("OpenSSL SSL_read: SSL_ERROR_SYSCALL, errno 0", "error:0A000126:SSL routines::unexpected eof while reading"),
    *("Failure when receiving data from the peer", "read ECONNRESET", "connect ECONNREFUSED 140.82.121.3:443"),
    *("write ECONNABORTED", "connect ETIMEDOUT", "connect EHOSTUNREACH", "connect ENETUNREACH", "write EPIPE"),
    *("getaddrinfo ENOTFOUND api.github.com", "getaddrinfo EAI_AGAIN api.github.com"),
    *("The requested URL returned error: 429", "Unexpected HTTP response: 502", "Failed request: (503) No"),
    *("Unexpected status 500", "HTTP 504", "Failed to download archive 'x' after 3 attempts.", "x after 12 attempts"),
    *("Upload progress stalled.", "The server is busy.\nRequestId:1", "Ingress is over the account limit."),
    *("Operation could not be completed within the specified time.\nR", "InternalError: error creating timestamp"),
    *("InternalError: error creating signing certificate", "InternalError: error retrieving identity token"),
    *("InternalError: error creating tlog entry\n", "error creating signing certificate - (429) x"),
    *("error creating timestamp - (503) x", "Docker pull failed with exit code 1"),
    *("Failed to resolve action download info.", "Can't use 'tar -xzf' extract archive file: /x.tar.gz"),
)
# When the wait of a run ends that is as old as those here.
OVER = NOW + timedelta(minutes=50)


class AJobThatGitHubLost(unittest.TestCase):
    def sweeps(self, one, lines, started, now=NOW, **github):
        api = GitHub([one], **github)
        self.assertEqual((swept(api, now), api.started), (lines, started))

    def test_it_starts_again_at_once_the_first_time(self):
        for name, one in (
            ("a machine lost in the middle of a step", lost(11)),
            ("a machine that was shut down", lost(11, note="The runner has received a shutdown signal. This can")),
            # As the job 89662246301 of cdeust/ai-architect-mcp-codebase ended: cancelled, on a machine, without a step.
            ("one that an error of GitHub cut", job(11, runner=7, note=CUT)),
            ("one that it cut in the middle of a step", job(11, runner=7, steps=2, note=CUT)),
            ("a machine lost while it asked", lost(11, "Take the input of the review", more=[(None, DOWN)])),
            ("the set-up of the job", unserved(11, "Set up job")),
            ("a checkout without a name", unserved(11, f"Run {CHECKOUT}")),
            ("an artifact handed over", unserved(11, "Hand the answer over")),
            ("the image of an action", unserved(11, IMAGE, note=SEEN[0])),
            ("the end of a checkout", unserved(11, "Post Checkout the default branch's commit of this run")),
            ("one that asked, and one that failed for it", unserved(11, "Hand the answer over", "Run the shard")),
        ):
            with self.subTest(name):
                self.sweeps(run(1, [one, ran(12)]), ["run 1: GitHub lost a job: attempt 2 started"], AGAIN)

    def test_in_a_run_of_a_fork_no_name_of_a_step_says_that_a_job_was_lost(self):
        # Its author wrote the names, and GitHub asks nobody to agree again when a run starts again.
        for step in ("Set up job", IMAGE, "Hand the answer over"):
            for of, started in ((FORK, []), ({}, AGAIN)):
                with self.subTest(step, of=of):
                    api = GitHub([run(1, [unserved(11, step)], **of)])
                    swept(api)
                    self.assertEqual(api.started, started)
        # What GitHub says of its machine counts there too, beside no step that failed.
        for one, started in ((lost(11), AGAIN), (lost(11, "Set up job", more=[(None, DOWN)]), [])):
            api = GitHub([run(1, [one], **FORK)])
            swept(api)
            self.assertEqual(api.started, started)

    def test_a_failure_of_the_commit_stays_one(self):
        for name, one in (
            ("a test that failed", failed_at(11, "Run the shard")),
            ("a test that failed before an artifact", unserved(11, "Run the shard", "Hand the answer over")),
            ("a test that failed on a machine lost after it", lost(11, "Run the shard")),
            ("a step whose name holds that of one that asks", unserved(11, "Pull the image", "Set up job")),
            ("one that says no step and no loss", failed_at(11, note="Process completed with exit code 1.")),
            ("one that ran past its time on a machine lost", lost(11, conclusion="timed_out")),
            ("one that ran past its time and was cut", lost(11, conclusion="timed_out", note=CUT)),
            ("one that a person cancelled on its machine", ran(11, conclusion="cancelled", note="The run was")),
            ("one that says the words after others", lost(11, note=f"error: {CUT}")),
        ):
            with self.subTest(name):
                self.sweeps(run(1, [one]), [], [])

    def test_a_step_that_asked_was_lost_only_when_no_service_answered(self):
        # Neither the address of GitHub nor the title of a note is a word on the service.
        nothing = [*REFUSED, "https://www.githubstatus.com", None]
        for note, started in [(note, AGAIN) for note in SEEN] + [(note, []) for note in nothing]:
            with self.subTest(note):
                api = GitHub([run(1, [failed_at(11, "Set up job", note="x", title="timed out", more=[(None, note)])])])
                swept(api)
                self.assertEqual(api.started, started)

    def test_a_note_past_the_first_thirty_is_read(self):
        # GitHub gives thirty annotations on a page when it is not asked for more, and a hundred at most.
        for others in (30, 100, 250):
            with self.subTest(others):
                more = [*[(None, "a warning of a tool")] * (others - 1), (None, DOWN)]
                api = GitHub([run(1, [failed_at(11, "Set up job", note="a warning of a tool", more=more)])])
                swept(api)
                self.assertEqual(api.started, AGAIN)

    def test_a_silence_that_an_earlier_step_got_over_counts_beside_the_refusal_that_ended_the_job(self):
        # The API gives the annotations of a job, and of none the step that wrote it: the four of the job 155424470322
        # of cdeust/architect-os name none. The next attempt writes its own, so such a job starts once too often.
        refusal = "Unable to resolve action `actions/checkout@v9`, unable to find version `v9`"
        one = failed_at(11, "Set up job", note=refusal, more=[(None, DOWN)])
        self.sweeps(run(1, [one]), ["run 1: GitHub lost a job: attempt 2 started"], AGAIN)
        self.sweeps(run(1, [failed_at(12, "Set up job", note=refusal)], run_attempt=2, before=[one]), [], [])

    def test_each_word_of_a_service_that_did_not_answer_counts_by_itself(self):
        for message in WORDS:
            with self.subTest(message):
                self.assertTrue(retry.Notes(lambda _, message=message: [{"message": message}], {}, list).no_service())

    def test_it_waits_as_long_as_the_run_lasts_when_the_run_was_started_again_already(self):
        one = run(1, [lost(11)], run_attempt=2)
        lines = ["run 1: GitHub lost a job again: runs again after 2026-12-23T12:50:00Z"]
        self.sweeps(one, lines, [])
        self.sweeps(one, [], [], now=OVER - timedelta(seconds=1), swept=at(minutes=1))
        lines = ["run 1: GitHub lost a job again: attempt 3 started"]
        self.sweeps(one, lines, AGAIN, now=OVER, swept=at(minutes=1))
        self.sweeps(one, [], [], now=OVER + timedelta(hours=1), swept="2026-12-23T12:50:00Z")

    def test_one_that_no_machine_ran_comes_first(self):
        lines = ["run 1: GitHub gave a job no machine: attempt 2 started"]
        self.sweeps(run(1, [lost(12), job(11)]), lines, AGAIN)

    def test_several_start_together_unless_another_job_failed(self):
        both = [lost(12), {**unserved(11, "Set up job"), "completed_at": at(minutes=9)}]
        self.sweeps(run(1, both), ["run 1: GitHub lost a job: attempt 2 started"], ["actions/runs/1/rerun-failed-jobs"])
        lines = ["run 1: GitHub lost a job: attempt 2 started, 1 more after it"]
        self.sweeps(run(1, [*both, failed_at(13, "Run the shard")]), lines, AGAIN)


class TheStepsThatAsk(unittest.TestCase):
    def test_they_are_those_of_the_actions_of_github(self):
        documents = [yaml.safe_load(path.read_text(encoding="utf-8")) for path in retry.WORKFLOWS.glob("*.yml")]
        steps = [step for one in documents for job in one["jobs"].values() for step in job.get("steps", [])]
        of_github = [step for step in steps if step.get("uses", "").startswith("actions/")]
        asking = {step.get("name", f"Run {step['uses']}") for step in of_github}
        self.assertEqual(retry.asking_steps(), asking)
        self.assertLessEqual({"Checkout the default branch's commit of this run", f"Run {CHECKOUT}"}, asking)
        # A step that runs a command never bears the name of one that asks: its failure would be taken for a loss.
        others = [step for step in steps if not step.get("uses", "").startswith("actions/")]
        self.assertGreater(len(others), 100)
        self.assertEqual([step for step in others if retry.asks(step.get("name", "Run it"))], [])

    def test_a_name_is_taken_whole(self):
        for name, asks in (("Set up job", True), ("Set up job 2", False), ("Post Set up job", False),
                           (IMAGE, True), (f"{IMAGE} and run it", False), (f"Then {IMAGE}", False), ("Pull ", False),
                           ("Hand the answer over", True), ("Post Hand the answer over", True),
                           ("Hand the answer over again", False)):
            with self.subTest(name):
                self.assertIs(retry.asks(name), asks)


class AJobThatGotNoAnswer(unittest.TestCase):
    def test_every_part_without_an_answer_starts_again_together_once_the_wait_is_over(self):
        jobs = [silent(11), silent(12, "PROVIDER"), ran(13), ran(14, "Claude review verdict of the diff from " + OLDER)]
        for now, since, line, started in (
            (NOW, at(minutes=30), "runs again after 2026-12-23T12:50:00Z", []),
            (OVER, at(minutes=1), "attempt 2 started", ["actions/runs/1/rerun-failed-jobs"]),
        ):
            with self.subTest(now=now):
                api = GitHub([review(1, jobs)], swept=since)
                self.assertEqual(swept(api, now), [f"run 1: a job got no answer: {line}"])
                self.assertEqual(api.started, started)

    def test_a_merge_that_github_left_without_an_answer_is_asked_again(self):
        merge = silent(11, "GITHUB", "No answer", name="pipeline / resolve", workflow_name="Pipeline after merge")
        api = GitHub([on_main(1, [merge])], swept=at(minutes=1))
        self.assertEqual(swept(api, OVER), ["run 1: a job got no answer: attempt 2 started"])
        self.assertEqual(api.started, AGAIN)

    def test_what_is_written_on_a_job_is_read_once_and_on_its_original_only_when_there_is_one(self):
        # Whether a service was silent, and whether the job says that it got no answer, are both read in the second one.
        for one in (silent(11, None), unserved(11, "Set up job", note="Unable to resolve action, no such version")):
            with self.subTest(one["name"]):
                api = GitHub([review(1, [one, ran(12)])])
                self.assertEqual(swept(api), [])
                read = [path for path in api.asked if path.startswith("check-runs/") or "filter=all" in path]
                self.assertEqual(read, ["check-runs/11/annotations?per_page=100"])

    def test_no_other_word_starts_anything(self):
        words = ("AUTH", "ACCOUNT", "MODEL", "REQUEST", "OUTPUT", "UNCLASSIFIED", "UNAVAILABLE", "rate_limit")
        for title, word in (*((SESSION, word) for word in words), ("Another notice", "RATE_LIMIT"),
                            ("No answer", "RATE_LIMIT"), (SESSION, "GITHUB"), (None, "RATE_LIMIT")):
            for now in (NOW, OVER):
                with self.subTest(title, word=word, now=now):
                    api = GitHub([review(1, [silent(11, word, title)])], swept=None)
                    self.assertEqual((swept(api, now), api.started), ([], []))

    def test_a_job_of_a_pull_request_or_of_a_tag_that_writes_the_word_starts_nothing_and_is_named_once(self):
        told = ["run 1: a job says that it got no answer: what a branch writes starts nothing, a person or an agent "
                "runs its failed jobs again"]
        for changed in ({}, {"head_branch": "main"}, {"event": "push", "head_branch": "v0.17.0"},
                        {"head_branch": "main", **FORK}):
            for jobs in ([silent(11)], [silent(11, "GITHUB", "No answer"), silent(12)]):
                with self.subTest(changed, jobs=len(jobs)):
                    api = GitHub([run(1, jobs, **changed)])
                    self.assertEqual((swept(api), api.started), (told, []))
                    # A wait of as long as it lasted ends then: nothing more is said.
                    api = GitHub([run(1, jobs, **changed)], swept=at(minutes=1))
                    self.assertEqual((swept(api, OVER), api.started), ([], []))
        # Past the end that GitHub sets, its failed jobs can no more be run again, by anybody.
        api = GitHub([run(1, [silent(11)], run_attempt=51)])
        self.assertEqual(swept(api), ["run 1: a job says that it got no answer: GitHub runs it again no more, a person "
                                      "starts a new run"])
        # And nobody is told of what nobody waits for.
        api = GitHub([run(1, [silent(11)])], pulls=[pull("closed")])
        self.assertEqual(swept(api), [])

    def test_a_loss_beside_it_starts_first_and_at_once(self):
        api = GitHub([review(1, [silent(12), lost(11)])])
        self.assertEqual(swept(api), ["run 1: GitHub lost a job: attempt 2 started"])
        self.assertEqual(api.started, AGAIN)

    def test_the_end_is_the_one_of_github_at_the_moment_it_would_start(self):
        # Ended 20 days after its creation: twice that is past the 30 days that GitHub gives.
        late = {"created_at": at(days=20, minutes=5)}
        api = GitHub([review(1, [silent(11)], **late)])
        line = "run 1: a job got no answer: GitHub runs it again no more, a person starts a new run"
        self.assertEqual((swept(api), api.started), ([line], []))
        # One that starts at once is within them.
        api = GitHub([review(1, [job(11)], **late)])
        self.assertEqual(swept(api), ["run 1: GitHub gave a job no machine: attempt 2 started"])


class WhatIsReadOfARun(unittest.TestCase):
    def test_it_is_read_when_it_ended_and_when_its_wait_ends_and_never_between(self):
        one = run(1, [failed_at(11, "Run the shard")])
        ended = NOW - timedelta(minutes=5)
        for since, now, looked in (
            (ended + timedelta(seconds=1), OVER - timedelta(seconds=1), 0),
            (ended + timedelta(seconds=1), OVER, 1),
            (OVER - timedelta(seconds=1), OVER + timedelta(seconds=1), 1),
            (OVER, OVER + timedelta(minutes=17), 0),
        ):
            with self.subTest(since=since, now=now):
                api = GitHub([one], swept=retry.written(since))
                self.assertEqual(swept(api, now), [])
                self.assertEqual(len([path for path in api.asked if "/jobs?" in path]), looked)

    def test_a_judge_that_failed_for_the_others_costs_no_question(self):
        judge = {"id": 1, "workflow_name": "gate", "name": "gate-linux", "conclusion": "failure", "runner_id": 7,
                 "steps": 2, "failed": ["Require all producers"]}
        notes = retry.Notes(lambda _: self.fail("it failed for the others"), judge, list)
        self.assertEqual(retry.kind_of(judge, notes, True), "waited")

    def test_a_note_that_only_a_copy_lacks_is_read_on_the_original_that_is_the_same(self):
        original = lost(11)
        copied = {**original, "id": 21, "note": None}
        for name, changed, started in (("the same", {}, 1), ("of another file", {"workflow_name": "Pipeline"}, 0),
                                       ("with another end", {"conclusion": "cancelled"}, 0),
                                       ("on another machine", {"runner_id": 8}, 0),
                                       ("with other steps", {"steps": original["steps"][1:]}, 0)):
            with self.subTest(name):
                one = run(1, [copied], run_attempt=2, before=[{**original, **changed}])
                self.assertEqual(len(swept(GitHub([one]))), started)


if __name__ == "__main__":
    unittest.main()
