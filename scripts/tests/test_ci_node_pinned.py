"""Every job that runs the repository's code with Node runs it on the pinned Node.

The Pipeline's unit job ran the unit suite on whatever Node the runner image
shipped (Node.js 24.22.3 on the Ubuntu 26.04 image of 2026-11-29) while every
other job pinned 26.11.1, so it proved nothing about the Node the gate builds
with, and the counted complexity tests, whose counter the V8 of a release
build of Node 24 does not print, read 0 there (run 48552096967). This file
holds the pin: one exact version for every setup-node step of every workflow,
and, in every job, a setup-node step before the first step that runs a command
of ci.json or a Node tool.

Standard library only: the workflows are read as text, job by job.
"""

from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = sorted((ROOT / ".github" / "workflows").glob("*.yml"))
JOB = re.compile(r"^  ([A-Za-z0-9_-]+):\n", re.M)
STEP = re.compile(r"^      - ", re.M)
# A command of ci.json, or a Node tool where a shell starts a command: at the start of a line or after
# `&&`, `||`, `;`, `|` or `$(`; a word such as `pnpm-workspace.yaml` in a script's text is none.
NODE_RUN = re.compile(r"\$CI_COMMAND|(?:^|&&|\|\||;|\||\$\()\s*(?:pnpm|npm|npx|node)(?=\s|$)", re.M)
SETUP = re.compile(r"uses: actions/setup-node@[0-9a-f]{40}\b")
VERSION = re.compile(r"node-version: (\S+)")


def jobs(text):
    """(name, body) of each job of a workflow's `jobs:` mapping."""
    section = text[text.index("\njobs:\n") + len("\njobs:\n"):]
    starts = [(m.group(1), m.start()) for m in JOB.finditer(section)]
    return [(name, section[start:starts[i + 1][1] if i + 1 < len(starts) else len(section)])
            for i, (name, start) in enumerate(starts)]


def steps(job):
    """The text of each step of a job, in order."""
    starts = [m.start() for m in STEP.finditer(job)]
    return [job[start:starts[i + 1] if i + 1 < len(starts) else len(job)] for i, start in enumerate(starts)]


def runs_node(step):
    """Whether a step runs a command of ci.json or a Node tool (a `run:` step, comments left out)."""
    # Match the step's run key (either the first key or a sibling of name), not
    # a nested environment value, and pass only its shell scalar to NODE_RUN.
    lines = step.splitlines()
    for index, line in enumerate(lines):
        match = re.match(r"^(?:      - |        )run:[ \t]*(.*)$", line)
        if match is None:
            continue
        value = match[1].strip()
        if re.fullmatch(r"[|>][+\-1-9]{0,2}(?:\s+#.*)?", value):
            block = []
            for item in lines[index + 1:]:
                if item.strip() and len(item) - len(item.lstrip(" ")) <= 8:
                    break
                if not item.lstrip().startswith("#"):
                    block.append(item.strip())
            value = (" " if value.startswith(">") else "\n").join(block)
        elif len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        return bool(NODE_RUN.search(value))
    return False


def unpinned(text):
    """The jobs of a workflow whose first step that runs Node comes before any setup-node step."""
    found = []
    for name, job in jobs(text):
        for step in steps(job):
            if SETUP.search(step):
                break
            if runs_node(step):
                found.append(name)
                break
    return found


class NodeIsPinned(unittest.TestCase):
    def test_every_setup_node_pins_one_exact_version(self):
        versions = {v for path in WORKFLOWS for v in VERSION.findall(path.read_text(encoding="utf-8"))}
        self.assertEqual(len(versions), 1, versions)
        self.assertRegex(versions.pop(), r"^\d+\.\d+\.\d+$")

    def test_every_job_that_runs_node_sets_it_up_first(self):
        for path in WORKFLOWS:
            with self.subTest(workflow=path.name):
                self.assertEqual(unpinned(path.read_text(encoding="utf-8")), [])

    def test_reads_the_shell_scalar_not_its_yaml_key_or_siblings(self):
        for run in ("node --version", "npm ci", "'pnpm test'", '"npx tool"'):
            with self.subTest(run=run):
                self.assertTrue(runs_node("      - run: " + run))
                self.assertTrue(runs_node("      - name: Check\n        run: " + run))
        self.assertTrue(runs_node("      - run: |\n          # comment\n          node --version"))
        self.assertTrue(runs_node("      - run: >-\n          npm\n          ci"))
        self.assertFalse(runs_node("      - run: echo ok\n        name: $CI_COMMAND"))
        self.assertFalse(runs_node("      - run: |\n          echo ok\n        name: $CI_COMMAND"))
        self.assertFalse(runs_node("      - uses: tool@v1\n        env:\n          run: node --version"))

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
