"""The tool installs used before sandboxed tests must verify what they download."""

import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

import yaml


ROOT = Path(__file__).resolve().parents[2]
ACTION = "./.github/gate/setup-pnpm"


def steps(workflow, job):
    path = ROOT / ".github/workflows" / f"{workflow}.yml"
    return yaml.safe_load(path.read_text())["jobs"][job]["steps"]


class ToolchainTests(unittest.TestCase):
    def test_gate_and_evals_use_the_verified_tool_before_installing(self):
        for workflow, job in (("gate", "gate-linux-check"), ("gate", "gate-macos"),
                              ("gate-lane", "mutation"), ("prompt-evals", "offline"), ("prompt-evals", "live")):
            with self.subTest(job=job):
                job_steps = steps(workflow, job)
                uses = [s.get("uses") for s in job_steps]
                self.assertEqual(uses.count(ACTION), 1)
                install = next(i for i, s in enumerate(job_steps) if "pnpm install" in s.get("run", ""))
                self.assertLess(uses.index(ACTION), install)
                if workflow.startswith("gate"):
                    judge = next(i for i, s in enumerate(job_steps) if "judge.sh " in s.get("run", ""))
                    self.assertLess(judge, uses.index(ACTION))
                for step in job_steps:
                    self.assertNotIn("npm install -g", step.get("run", ""))

    def test_corrupt_download_cannot_publish_pnpm_on_path(self):
        action = yaml.safe_load((ROOT / ACTION / "action.yml").read_text())
        script, = action["runs"]["steps"]
        command = json.loads((ROOT / "ci.json").read_text())["unit"]
        version = re.search(r"pnpm@([\d.]+)", command)[1]
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            path = folder / "path"
            path.touch()
            npm = folder / "npm"
            npm.write_text(f"#!/bin/sh\nprintf corrupt > pnpm-{version}.tgz\n")
            npm.chmod(0o700)
            env = {"HOME": str(folder / "home"), "TMPDIR": work, "GITHUB_PATH": str(path),
                   "PATH": os.pathsep.join((work, os.environ["PATH"]))}
            result = subprocess.run(["bash", "-c", script["run"]], env=env, cwd=work, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(f"pnpm-{version}.tgz: FAILED", result.stdout + result.stderr)
            self.assertEqual(path.read_text(), "")

    def test_macos_yaml_is_required_by_hash_from_a_wheel(self):
        script, = [s["run"] for s in steps("gate", "gate-macos") if "pip install" in s.get("run", "")]
        install = next(line for line in script.splitlines() if "pip install" in line)
        for option in ("--require-hashes", "--only-binary=:all:", "--no-deps"):
            self.assertIn(option, install)
        self.assertRegex(script, r"(?i)pyyaml==6\.0\.5\s+--hash=sha256:[0-9a-f]{64}")
        # macos-26-arm64/20261215.0569 uses Python 3.15. An older pin passed
        # on Python 3.14 without a compatible wheel on the hosted runner.
        # Source: https://pypi.org/pypi/PyYAML/6.0.5/json, cp315-cp315-macosx_11_0_arm64.
        hosted = "898692e16e960e3fc48a300f4b005b89041eb6381cfbf09a9fdfc8cdbb03daac"
        requirements = script.split("<<'REQUIREMENTS'\n", 1)[1].split("\nREQUIREMENTS\n", 1)[0]
        self.assertIn(f"--hash=sha256:{hosted}", requirements.split())
        self.assertIn("import yaml", script)
