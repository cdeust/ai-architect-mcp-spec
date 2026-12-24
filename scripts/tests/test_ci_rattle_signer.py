"""Who signs that scripts/ci-rattle.sh proved the decisions of a commit of main, and what it signs.

docs/design/proved-ci-decisions.md says why.
"""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import yaml

from test_ci_rattle_workflows import RECORD, SIGNS, WORKFLOWS, on, workflow


class SignerTests(unittest.TestCase):
    """Who has the right to sign that main proved, and what it signs."""

    def test_only_a_job_of_main_that_proved_calls_the_one_that_signs(self):
        calls = {}
        for path in WORKFLOWS.glob("*.yml"):
            for name, job in yaml.safe_load(path.read_text())["jobs"].items():
                if job.get("uses", "").partition("@")[0].endswith("proof-record.yml"):
                    calls[path.stem] = (name, job)
        self.assertEqual(sorted(calls), ["pipeline", "pipeline-post-merge"])
        for name, job in calls.values():
            self.assertEqual(name, "proof-record")
            self.assertEqual(
                job,
                {
                    "name": "proof record",
                    "needs": "proofs",
                    # Of a pull request that job is left out, and gives nothing.
                    "if": "needs.proofs.outputs.proved == 'true'",
                    "permissions": SIGNS,
                    "uses": f"./{RECORD['SIGNER']}",
                    "with": {
                        name: f"${{{{ needs.proofs.outputs.{name} }}}}"
                        for name in ("commit", "judge", "manifest", "attempt", "job")
                    },
                },
            )
        self.assertEqual(on(workflow("pipeline"))["push"], {"branches": ["main"]})
        # The one that is called after a merge has the rights of its caller, and no more.
        after = workflow("pipeline-after-merge")
        self.assertIn("workflow_run", on(after))
        self.assertEqual(after["jobs"]["pipeline"]["uses"], "./.github/workflows/pipeline-post-merge.yml")
        self.assertLessEqual(SIGNS.items(), after["jobs"]["pipeline"]["permissions"].items())
        for name, job in workflow("pipeline-post-merge")["jobs"].items():
            with self.subTest(name):
                self.assertEqual("id-token" in job.get("permissions", {}), name == "proof-record")

    def test_the_job_that_signs_runs_nothing_and_reads_nothing_of_what_was_proved(self):
        called = workflow("proof-record")
        self.assertEqual(list(on(called)), ["workflow_call"])
        self.assertEqual((called["permissions"], list(called["jobs"])), ({}, ["sign"]))
        job = called["jobs"]["sign"]
        self.assertEqual(job["permissions"], SIGNS)
        write, attest = job["steps"]
        self.assertRegex(attest["uses"], r"^actions/attest@[0-9a-f]{40}$")
        # What it is given is data: no word of it is in a command.
        self.assertNotIn("${{", write["run"])
        self.assertNotRegex(json.dumps(called), r"secrets|github\.token|checkout|artifact@")

    def test_what_it_signs_is_what_a_later_run_believes(self):
        write, attest = workflow("proof-record")["jobs"]["sign"]["steps"]
        manifest = RECORD["canonical"]({"judged": [["100644", "\u00e9", "a" * 40]], "judging": []})
        given = {"commit": "b" * 40, "judge": "c" * 40, "manifest": manifest, "attempt": "2", "job": "5"}
        self.assertEqual(
            write["env"],
            {name.upper(): f"${{{{ inputs.{name} }}}}" for name in ("commit", "judge", "manifest")}
            | {"ATTEMPT": "${{ inputs.attempt }}", "JOB": "${{ inputs.job }}"},
        )
        with tempfile.TemporaryDirectory() as folder:
            env = {name.upper(): value for name, value in given.items()}
            env |= {"PATH": os.environ["PATH"], "RUNNER_TEMP": folder, "GITHUB_RUN_ID": "7"}
            subprocess.run(["bash", "-eo", "pipefail", "-c", write["run"]], env=env, cwd=folder, check=True)
            subject = Path(attest["with"]["subject-path"].replace("${{ runner.temp }}", folder))
            predicate = json.loads(
                Path(attest["with"]["predicate-path"].replace("${{ runner.temp }}", folder)).read_text()
            )
            self.assertEqual(subject.read_text(), manifest)
            asked = RECORD["Asked"](subject, "owner/server")
            kind = attest["with"]["predicate-type"].replace("${{ github.server_url }}", "https://github.com")
            self.assertEqual(kind.replace("${{ github.repository }}", "owner/server"), asked.kind)
            self.assertEqual(sorted(predicate), sorted(RECORD["SAYS"]))
            certificate = {
                "subjectAlternativeName": asked.signer,
                "sourceRepositoryRef": "refs/heads/main",
                "runInvocationURI": "https://github.com/owner/server/actions/runs/7/attempts/2",
            }
            digest = RECORD["hashlib"].sha256(subject.read_bytes()).hexdigest()
            statement = {
                "predicateType": asked.kind,
                "predicate": predicate,
                "subject": [{"digest": {"sha256": digest}}],
            }
            self.assertTrue(asked.is_kept({"signature": {"certificate": certificate}, "statement": statement}))


if __name__ == "__main__":
    unittest.main()
