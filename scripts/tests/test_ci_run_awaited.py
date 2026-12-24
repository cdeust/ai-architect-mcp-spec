"""Whom a run that failed is for, and whether somebody waits for it: scripts/ci_run_awaited.py.

The program is run through the one that starts jobs again, against a GitHub in memory (job_retry_played.py). A run of a
pull request, and one of a commit of this repository, have their cases in test_ci_job_retry.py.
"""

from datetime import timedelta
from pathlib import Path
import sys
import unittest

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from job_retry_played import (  # noqa: E402
    FORK, HEAD, NOW, OLDER, REPO, ROOT, GitHub, job, mention, pull, retry, review, silent, swept
)

AGAIN = ["actions/jobs/11/rerun"]


class AReviewIsWaitedFor(unittest.TestCase):
    def test_while_the_head_it_names_is_the_one_of_an_open_pull_request(self):
        # GitHub files the review under the default branch: its own commit, OLDER here, is no head of a pull request.
        security = {"path": ".github/workflows/claude-security-review.yml",
                    "display_title": f"Claude security review feat/x {HEAD}"}
        for named in ({}, security):
            for one, started in ((pull(), AGAIN), (pull("closed"), []), (pull(head=OLDER), [])):
                with self.subTest(named, pull=one):
                    api = GitHub([review(1, [job(11)], **named)], pulls=[one])
                    swept(api)
                    self.assertEqual(api.started, started)
                    self.assertIn(f"commits/{HEAD}/pulls?per_page=100", api.asked)

    def test_one_whose_files_are_those_of_a_fork_starts_for_a_machine_and_never_for_a_word(self):
        for one, started, step in ((job(11), AGAIN, "attempt 2 started"), (silent(11), [], retry.BY_HAND)):
            api = GitHub([review(1, [one], **FORK)])
            lines = swept(api)
            self.assertEqual((lines[0].rpartition(": ")[2], len(lines), api.started), (step, 1, started))

    def test_a_title_that_names_no_commit_is_that_of_a_run_of_this_repository(self):
        for changed in ({"display_title": "PR Review"}, {"path": ".github/workflows/pipeline-after-merge.yml"}):
            with self.subTest(changed):
                api = GitHub([review(1, [job(11)], **changed)], pulls=[])
                swept(api)
                self.assertEqual(api.started, AGAIN)
                self.assertEqual([path for path in api.asked if path.startswith("commits/")], [])


class AMentionIsWaitedFor(unittest.TestCase):
    """The answer to a request is published where it was asked. Once that is closed, the job calls a model for nothing:
    prepare reads the event, which says for ever that the issue was open."""

    def test_while_its_issue_is_open(self):
        # A deleted one, one that this token no longer reads, and one that is open in another repository now.
        for state, started in (("open", AGAIN), ("closed", []), (410, []), (404, []), ("o/other", [])):
            for one, line, now in (
                (job(11), "GitHub gave a job no machine: attempt 2 started", started),
                (silent(11, "GITHUB", "No answer"), "a job got no answer: runs again after 2026-12-23T12:50:00Z", []),
            ):
                with self.subTest(state, job=one["name"]):
                    api = GitHub([mention(1, [one])], issues={9: state, 8: "open"})
                    self.assertEqual((swept(api), api.started), ([f"run 1: {line}"] if started else [], now))
                    self.assertEqual([path for path in api.asked if path.startswith("issues/")], ["issues/9"])

    def test_a_refusal_of_github_is_no_word_on_the_issue(self):
        for status in (401, 403, 500, 502):
            with self.subTest(status):
                api = GitHub([mention(1, [job(11)])], issues={9: status})
                said = [(False, "::error title=Job retry::run 1: CalledProcessError")]
                self.assertEqual((list(retry.sweep(api, REPO, NOW)), api.started), (said, []))

    def test_what_it_made_for_the_job_that_publishes_lasts_as_long_as_a_run_can_be_started_again(self):
        kept = []
        for path in sorted((ROOT / ".github/workflows").glob("*.yml")):
            for one in yaml.safe_load(path.read_text(encoding="utf-8"))["jobs"].values():
                for step in one.get("steps", ()):
                    if (days := step.get("with", {}).get("retention-days")) is not None:
                        kept.append(path.name)
                        with self.subTest(path.name, step=step.get("name", step["uses"])):
                            self.assertGreaterEqual(timedelta(days=days), retry.REOPENED)
        self.assertIn(retry.AWAITED["REQUESTS"], kept)

    def test_a_title_that_names_no_issue_is_waited_for_by_nobody(self):
        for title in ("a change", "Claude Code for #", "Claude Code for #9 and more", "About Claude Code for #9", None,
                      "Claude Code for #\u0669"):
            with self.subTest(title):
                api = GitHub([mention(1, [job(11)], display_title=title)], issues={9: "open"})
                self.assertEqual((swept(api), api.started), ([], []))
                self.assertEqual([path for path in api.asked if path.startswith("issues/")], [])

    def test_the_workflow_gives_the_title_that_is_read(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows" / retry.AWAITED["REQUESTS"]).read_text(encoding="utf-8"))
        title = workflow["run-name"].replace("${{ github.event.issue.number }}", "9")
        self.assertEqual(retry.AWAITED["ASKED"].fullmatch(title)[1], "9")
        # Every event that starts it is about an issue, or about a pull request, which GitHub counts among them.
        self.assertEqual(set(workflow[True]), {"issue_comment", "issues"})


if __name__ == "__main__":
    unittest.main()
