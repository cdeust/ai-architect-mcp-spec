"""No workflow brings back the quota, the provider routing or the Codex review.

Owner decision 2026-11-30: Spec's CI mirrors architect-os's, where the Claude review is
the one reviewer the resolver reads. The quota measurement, the routing between Claude
and Codex and the Codex review were removed with that decision.
"""

from pathlib import Path
import re
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
# Any mention of Codex, of a quota or of the removed scripts and workflows is refused in a
# workflow, with the one exception below.
FORBIDDEN = re.compile(
    r"codex|quota|review-subscription|subscription decision"
    r"|ci_review_(?:route|subscription|codex|verdict)|ci_native_verdict",
    re.IGNORECASE,
)
# 1. The install of the Claude CLI that `.github/actions/claude-subscription-quota` still
#    locks, for the owner-mention workflow (claude.yml) and the regression job of the two
#    Pipelines. Rule 9 of the CI contract: the Pipeline after merge runs the workflow of the
#    commit before the merge, which installs from that directory, so it moves in two steps.
CLI_INSTALL = re.compile(
    r"^\s*npm ci --prefix (?:control/)?\.github/actions/claude-subscription-quota --no-fund$"
)
# What the removed machinery was called, so that its return is named in the failure.
REMOVED = ("review-subscription", "ci_review_route", "ci_review_subscription", "ci_review_codex",
           "ci_review_verdict", "ci_native_verdict", "Subscription decision", "@codex review",
           "codex-existing", "CODEX_REVIEW", "uses: ./.github/actions/claude-subscription-quota")


def offending(directory=WORKFLOWS):
    found = []
    for path in sorted(Path(directory).glob("*.yml")):
        for number, line in enumerate(path.read_text().splitlines(), 1):
            if CLI_INSTALL.match(line):
                continue
            if FORBIDDEN.search(line):
                named = [token for token in REMOVED if token.lower() in line.lower()]
                found.append(f"{path.name}:{number}: {named or line.strip()}")
    return found


class NoQuotaNorCodexTests(unittest.TestCase):
    def test_no_workflow_references_the_quota_or_the_codex_review(self):
        self.assertEqual(offending(), [])

    def test_the_removed_files_are_gone(self):
        for path in ("scripts/ci_review_codex.py", "scripts/ci_review_route.py",
                     "scripts/ci_review_subscription.py", "scripts/ci_review_verdict.py",
                     "scripts/ci_native_verdict.py", ".github/workflows/review-subscription.yml",
                     ".github/workflows/native-review-acceptance.yml",
                     ".github/actions/claude-subscription-quota/action.yml",
                     ".github/actions/claude-subscription-quota/read.py",
                     "docs/review-subscriptions.md"):
            self.assertFalse((ROOT / path).exists(), path)

    def test_the_reviews_allow_no_bot_but_claude(self):
        # architect-os allows the connector app of OpenAI and Dependabot too; neither opens
        # or updates pull requests here (claude-review.yml gives the reason).
        for name in ("claude-review.yml", "claude-security-review.yml"):
            lines = [line.strip() for line in (WORKFLOWS / name).read_text().splitlines()
                     if line.strip().startswith("allowed_bots:")]
            self.assertIn(lines, (["allowed_bots: \"claude[bot]\""], ["allowed_bots: 'claude[bot]'"]), name)

    def test_the_guard_finds_each_removed_name_and_spares_only_the_exception(self):
        with tempfile.TemporaryDirectory() as directory:
            lines = [f"      run: {token}" for token in REMOVED]
            lines += [
                "          npm ci --prefix .github/actions/claude-subscription-quota --no-fund",
                "          npm ci --prefix control/.github/actions/claude-subscription-quota --no-fund",
                "          allowed_bots: \"claude[bot],chatgpt-codex-connector[bot],dependabot[bot]\"",
                "          npm ci --prefix .github/actions/claude-subscription-quota --no-fund && read.py",
                "      - name: Measure the Claude Quota",
            ]
            Path(directory, "x.yml").write_text("\n".join(lines) + "\n")
            found = offending(directory)
        self.assertEqual(len(found), len(REMOVED) + 3)
        self.assertNotIn(f"x.yml:{len(REMOVED) + 1}:", " ".join(found))
        self.assertNotIn(f"x.yml:{len(REMOVED) + 2}:", " ".join(found))
        self.assertIn(f"x.yml:{len(REMOVED) + 3}:", " ".join(found))


if __name__ == "__main__":
    unittest.main()
