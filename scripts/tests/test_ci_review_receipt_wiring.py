"""Both ends of #361 read trusted code; a block is a review, not a merge."""

from pathlib import Path
import runpy
import sys
import unittest

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import resolver

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"


class WiringTests(unittest.TestCase):
    def test_native_action_and_host_postcondition_are_distinct_and_ordered(self):
        jobs = yaml.safe_load((WORKFLOWS / "claude-review.yml").read_text())["jobs"]
        steps = jobs["review"]["steps"]
        names = [s.get("name") for s in steps]
        take = lambda name: steps[names.index(name)]
        order = ["Restrict Claude Code to reading and guard its comments",
                 "Snapshot earlier verdicts on a rerun", "PR Review",
                 "Verify the published Claude review receipt"]
        self.assertEqual(list(map(names.index, order)), sorted(map(names.index, order)))
        self.assertIn('sudo install -D -m 0644 -o root -g root "$policy/receipt.py" /etc/claude-code/receipt.py',
                      take(order[0])["run"])
        baseline = take(order[1])
        self.assertEqual(baseline["if"], "github.run_attempt != '1'")
        self.assertIn('previous="$(python3 -I /etc/claude-code/receipt.py snapshot)"', baseline["run"])
        self.assertIn('>> "$GITHUB_OUTPUT"', baseline["run"])
        leaf = take(order[3])
        self.assertEqual(leaf["if"], "steps.review.outcome == 'success'")
        self.assertEqual(leaf["run"], "python3 -I /etc/claude-code/receipt.py check")
        self.assertNotIn("continue-on-error", leaf)
        self.assertEqual(leaf["env"]["PREVIOUS_RECEIPTS"], "${{ steps.previous_receipts.outputs.receipts }}")
        self.assertEqual(leaf["env"]["GH_TOKEN"], "${{ github.token }}")

    def test_the_resolver_reads_the_policy_of_main_and_no_code_of_the_pull_request(self):
        job = yaml.safe_load((WORKFLOWS / "pipeline-post-merge.yml").read_text())["jobs"]["resolve"]
        checkout, resolve = job["steps"][:2]
        self.assertRegex(checkout["uses"], "^actions/checkout@[a-f0-9]{40}$")
        self.assertEqual(checkout["with"], {"ref": "refs/heads/main", "persist-credentials": False})
        self.assertEqual(resolve["run"], "python3 -I .github/claude-review/resolver.py")
        # The verdict of a comment is read by the function that wrote the receipt, not by a copy.
        reader = (ROOT / ".github/claude-review/claude_verdict.py").read_text()
        self.assertIn("\nfrom receipt import comment_verdict\n", reader)
        self.assertEqual(resolver().source().count("def comment_verdict("), 1)

    def test_failed_postcondition_does_not_spend_a_review_with_a_successful_action(self):
        budget = runpy.run_path(str(ROOT / "scripts/ci_review_budget.py"))
        def api(args):
            self.assertIn("workflows/claude-review.yml/runs", args[0])
            return '{"id":10,"conclusion":"failure","prs":[3],"head_sha":"abc","created_at":"1"}'
        result = budget["budget"](api, "org/repo", 3, 11, "feature", [])
        self.assertEqual((result["round"], result["skip"], result["reviewed_sha"]), (1, "false", ""))


if __name__ == "__main__":
    unittest.main()
