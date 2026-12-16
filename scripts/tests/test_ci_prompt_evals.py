"""Contract tests for .github/workflows/prompt-evals.yml.

Verifies secret isolation (ANTHROPIC_API_KEY never reaches pull_request code or
dependency install steps), distinct concurrency groups so manual dispatches on
main cannot cancel scheduled live runs, cancellation only on pull_request, and
prompt/verification trigger paths.
"""

from pathlib import Path
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github/workflows/prompt-evals.yml"


class PromptEvalsWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.doc = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
        self.events = self.doc[True]  # YAML 1.1 reads `on` as True.
        self.jobs = self.doc["jobs"]

    def test_concurrency_separates_events_and_cancels_only_pull_requests(self):
        concurrency = self.doc["concurrency"]
        self.assertEqual(
            concurrency["group"],
            "prompt-evals-${{ github.event_name }}-${{ github.ref }}",
        )
        self.assertEqual(
            concurrency["cancel-in-progress"],
            "${{ github.event_name == 'pull_request' }}",
        )

    def test_offline_job_holds_no_secrets_and_live_job_runs_only_on_main_non_pr(self):
        offline_text = yaml.safe_dump(self.jobs["offline"])
        self.assertNotIn("secrets.", offline_text)

        live = self.jobs["live"]
        self.assertEqual(
            live["if"],
            "github.event_name != 'pull_request' && github.ref == 'refs/heads/main'",
        )
        steps_with_secrets = [
            step["name"] for step in live["steps"] if "secrets." in yaml.safe_dump(step)
        ]
        self.assertEqual(len(steps_with_secrets), 1)
        self.assertEqual(steps_with_secrets[0], live["steps"][-1]["name"])
        self.assertIn("--i-accept-model-cost", live["steps"][-1]["run"])

    def test_pull_request_paths_cover_prompt_and_verification_sources(self):
        paths = set(self.events["pull_request"]["paths"])
        for required in (
            "CLAUDE.md",
            "REVIEW.md",
            "packages/meta-prompting/**",
            "packages/verification/src/judge-prompt.ts",
            "packages/orchestration/src/handlers/self-check-dispatch.ts",
            "packages/benchmark/real-run/plans/prompt-evals.json",
            ".github/workflows/prompt-evals.yml",
        ):
            self.assertIn(required, paths)


if __name__ == "__main__":
    unittest.main()
