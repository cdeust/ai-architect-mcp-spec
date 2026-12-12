"""Every job that runs the repository's code with Node runs it on the pinned Node.

The Pipeline's unit job ran the unit suite on whatever Node the runner image
shipped (Node.js 24.22.3 on the Ubuntu 26.04 image of 2026-11-29) while every
other job pinned 26.11.1, so it proved nothing about the Node the gate builds
with, and the counted complexity tests, whose counter the V8 of a release
build of Node 24 does not print, read 0 there (run 48552096967). This file
holds the pin: one exact version for every setup-node step of every workflow,
and, in every job, a setup-node step before the first step that runs a command
of ci.json or a Node tool.

The same PyYAML loader as the other CI-contract tests resolves workflow scalars.
"""

from pathlib import Path
import re
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = sorted((ROOT / ".github" / "workflows").glob("*.yml"))
# A command of ci.json, or a Node tool where a shell starts a command: at the start of a line or after
# `&&`, `||`, `;`, `|` or `$(`; a word such as `pnpm-workspace.yaml` in a script's text is none.
NODE_RUN = re.compile(r"\$CI_COMMAND|(?:^|&&|\|\||;|\||\$\()\s*(?:pnpm|npm|npx|node)(?=\s|$)", re.M)
SETUP = re.compile(r"actions/setup-node@[0-9a-f]{40}")


def jobs(text):
    return yaml.safe_load(text)["jobs"]


def runs_node(step):
    """Apply the shell-command rule to the actual run scalar, not other YAML fields."""
    script = step.get("run", "")
    return bool(NODE_RUN.search("\n".join(line.strip() for line in script.splitlines()
                                          if not line.lstrip().startswith("#"))))


def unpinned(text):
    found = []
    for name, job in jobs(text).items():
        for step in job.get("steps", []):
            if SETUP.fullmatch(step.get("uses", "")):
                break
            if runs_node(step):
                found.append(name)
                break
    return found


class NodeIsPinned(unittest.TestCase):
    def test_every_setup_node_pins_one_exact_version(self):
        versions = set()
        for path in WORKFLOWS:
            for job in jobs(path.read_text(encoding="utf-8")).values():
                for step in job.get("steps", []):
                    uses = step.get("uses", "")
                    if uses.startswith("actions/setup-node@"):
                        self.assertRegex(uses, r"^actions/setup-node@[0-9a-f]{40}$")
                        versions.add(step.get("with", {}).get("node-version"))
        self.assertEqual(len(versions), 1, versions)
        self.assertRegex(versions.pop(), r"^\d+\.\d+\.\d+$")

    def test_every_job_that_runs_node_sets_it_up_first(self):
        for path in WORKFLOWS:
            with self.subTest(workflow=path.name):
                self.assertEqual(unpinned(path.read_text(encoding="utf-8")), [])

    def test_reads_the_shell_scalar_not_its_yaml_key_or_siblings(self):
        def detected(step):
            workflow = "on: push\njobs:\n  sample:\n    steps:\n" + step
            return unpinned(workflow) == ["sample"]

        for run in ("node --version", "npm ci", "'pnpm test'", '"npx tool"',
                    '"node --version" # Print selected version'):
            with self.subTest(run=run):
                self.assertTrue(detected("      - run: " + run))
                self.assertTrue(detected("      - name: Check\n        run: " + run))
        self.assertTrue(detected("      - run: |\n          # comment\n          node --version"))
        self.assertTrue(detected("      - run: >-\n          npm\n          ci"))
        self.assertTrue(detected("      - run: >-\n          echo ok\n\n          node --version"))
        self.assertFalse(detected("      - run: echo ok\n        name: $CI_COMMAND"))
        self.assertFalse(detected("      - run: |\n          echo ok\n        name: $CI_COMMAND"))
        self.assertFalse(detected("      - uses: tool@v1\n        env:\n          run: node --version"))

    def test_a_job_that_runs_a_ci_command_before_its_setup_is_refused(self):
        workflow = (
            "on: push\njobs:\n  unit:\n    runs-on: ubuntu-latest\n    steps:\n"
            "      - uses: actions/checkout@" + "a" * 40 + "\n"
            "      - name: Run the unit command\n        env:\n          CI_COMMAND: x\n"
            "        run: bash -eo pipefail -c \"$CI_COMMAND\"\n"
            "      - uses: actions/setup-node@" + "b" * 40 + "\n        with:\n          node-version: 26.11.1\n"
            "  docs:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo pnpm-workspace.yaml\n"
        )
        self.assertEqual(unpinned(workflow), ["unit"])
        self.assertEqual(unpinned(workflow.replace('-c "$CI_COMMAND"', "-c true")), [])
        self.assertEqual(unpinned(workflow.replace('bash -eo pipefail -c "$CI_COMMAND"', "npm ci && node x.js")), ["unit"])


if __name__ == "__main__":
    unittest.main()
