"""Offline public review receipt contract; no provider call or GitHub mutation."""

import contextlib
import io
import json
import runpy
import subprocess
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
POLICY = ROOT / ".github/claude-review/receipt.py"
ns = runpy.run_path(str(POLICY))
ENV = {"GITHUB_REPOSITORY": "example/project", "GITHUB_RUN_ID": "42", "PR": "3",
       "GITHUB_RUN_ATTEMPT": "1", "PREVIOUS_RECEIPTS": ""}
LINK = "https://github.com/example/project/actions/runs/42"
DATE = "2026-11-18T16:50:55Z"
LATER = "2026-11-18T16:51:50Z"


def record(verdict="approve", link=LINK, rewritten=False, login="claude[bot]",
           kind="Bot", identity=23, stamp=DATE):
    title = (f"**Claude finished the review** —— [View job]({link})"
             if rewritten else f"Review complete.\n[View job run]({link})")
    return {"id": identity, "user": {"login": login, "type": kind},
            "body": f"{title}\nVerdict: {verdict}", "updated_at": stamp}


class ReceiptTests(unittest.TestCase):
    def command(self, responses, args=("check",), **env):
        reads = mock.Mock(side_effect=responses)
        sleep = mock.Mock()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = ns["main"](list(args), ENV | env, reads, sleep)
        return rc, out.getvalue(), reads, sleep

    def test_completed_approve_and_block_use_both_supported_link_locations(self):
        for rewritten in (False, True):
            for verdict in ("block", "approve"):
                with self.subTest(rewritten=rewritten, verdict=verdict):
                    rc, _, reads, sleep = self.command([[record(verdict, rewritten=rewritten)]])
                    self.assertEqual(rc, 0)
                    reads.assert_called_once_with("example/project", "3")
                    sleep.assert_not_called()

    def test_silent_success_like_360_and_wrong_sources_do_not_spend_a_round(self):
        progress = record() | {"body": f"**Claude finished a task** —— [View job]({LINK})\n- [ ] Review the commits"}
        other = [progress, record(link=LINK + "0"), record(link=LINK.replace("example", "other")),
                 record(login="user"), record(kind="User"), record() | {"body": "Verdict: approve"},
                 record() | {"body": record()["body"] + "\nAdditional text"},
                 record() | {"body": "> Verdict: block\n" + record()["body"]}]
        rc, output, reads, sleep = self.command([other] * ns["READS"])
        self.assertEqual(rc, 1)
        self.assertNotIn("Review the commits", output)
        self.assertEqual(reads.call_count, 3)
        self.assertEqual(sleep.call_args_list, [mock.call(10), mock.call(10)])

    def test_transient_api_and_delayed_comment_are_retried_but_never_green_by_default(self):
        error = subprocess.CalledProcessError(1, ["gh"])
        rc, _, reads, sleep = self.command([error, [], [record()]])
        self.assertEqual((rc, reads.call_count, sleep.call_count), (0, 3, 2))
        with self.assertRaises(subprocess.CalledProcessError):
            self.command([[], [], error])
        with self.assertRaises((ValueError, KeyError)):
            self.command([[record() | {"updated_at": "bad"}]])

    def test_rerun_checks_freshness_without_losing_a_genuine_in_place_update(self):
        rc, snapshot, _, _ = self.command([[record()]], ("snapshot",), GITHUB_RUN_ATTEMPT="2")
        self.assertEqual((rc, json.loads(snapshot)), (0, {"23": DATE}))
        for result, expected in ((record(), 1), (record(stamp=LATER), 0), (record(identity=24), 0)):
            with self.subTest(result=result):
                rc, _, _, _ = self.command([[result]] * 3, GITHUB_RUN_ATTEMPT="2",
                                           PREVIOUS_RECEIPTS=snapshot)
                self.assertEqual(rc, expected)
        with self.assertRaises(ValueError):
            self.command([[record()]], GITHUB_RUN_ATTEMPT="2", PREVIOUS_RECEIPTS="")

    def test_all_api_pages_are_read_with_bounded_timeout_and_comment_bodies_not_printed(self):
        response = subprocess.CompletedProcess([], 0, stdout=json.dumps([[], [record()]]).encode())
        with mock.patch.object(subprocess, "run", return_value=response) as run:
            self.assertEqual(list(ns["fetch"]("example/project", "3")), [record()])
        command = run.call_args.args[0]
        self.assertIn("--paginate", command)
        self.assertIn("--slurp", command)
        self.assertEqual(command[-1], "repos/example/project/issues/3/comments?per_page=100")
        self.assertEqual(run.call_args.kwargs["timeout"], 60)
        self.assertTrue(run.call_args.kwargs["check"])


if __name__ == "__main__":
    unittest.main()
