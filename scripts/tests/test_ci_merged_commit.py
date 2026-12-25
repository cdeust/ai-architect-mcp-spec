"""The run after a merge tests the merge, which it takes from the history of main (scripts/ci_merged_commit.sh)."""

import itertools
import json
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

from private_remote import TOKEN, private, programs

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/ci_merged_commit.sh"
WORKFLOWS = ROOT / ".github/workflows"


def git(folder, *arguments):
    said = ("-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false")
    done = subprocess.run(["git", "-C", folder, *said, *arguments], check=True, capture_output=True, text=True)
    return done.stdout.strip()


class MergedCommitTests(unittest.TestCase):
    """GitHub gives the run the commit that main had before the merge. Its checkout holds that one alone."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.origin, self.checkout = Path(folder.name) / "origin", Path(folder.name) / "checkout"
        git(folder.name, "init", "--quiet", "--initial-branch=main", str(self.origin))
        self.first, self.before = self.commit("first"), self.commit("before", SCRIPT.read_text(encoding="utf-8"))
        # As actions/checkout leaves it: the commit of the run, without its history.
        origin = self.origin.as_uri()
        git(folder.name, "clone", "--quiet", "--depth=1", "--branch=main", origin, str(self.checkout))
        git(self.origin, "checkout", "--quiet", "-b", "other")
        self.other = self.commit("other")
        git(self.origin, "checkout", "--quiet", "main")
        self.merged = self.commit("merged")

    def commit(self, text, script="echo another\n" * 200):
        """The commits to take have another script, as when the merge changes it."""
        (self.origin / "file").write_text(text)
        (self.origin / "scripts").mkdir(exist_ok=True)
        (self.origin / "scripts" / SCRIPT.name).write_text(script)
        git(self.origin, "add", ".")
        git(self.origin, "commit", "--quiet", "--message", text)
        return git(self.origin, "rev-parse", "HEAD")

    def take(self, merge, **more):
        script = self.checkout / "scripts" / SCRIPT.name
        environment = {"PATH": "/usr/bin:/bin", "MERGE": merge, **more}
        done = subprocess.run(["bash", script], cwd=self.checkout, env=environment, capture_output=True, text=True)
        return done, git(self.checkout, "rev-parse", "HEAD")

    def test_the_merge_is_taken_from_main(self):
        done, head = self.take(self.merged)
        self.assertEqual((done.returncode, done.stdout, head), (0, "", self.merged), done.stderr)
        self.assertEqual((self.checkout / "file").read_text(), "merged")

    def test_an_older_commit_of_main_is_taken_too(self):
        done, head = self.take(self.first)
        self.assertEqual((done.returncode, head), (0, self.first), done.stderr)

    def test_a_private_repository_gives_it_to_the_token_of_the_step(self):
        git(self.checkout, "remote", "set-url", "origin", private(self.origin))
        # A machine can have a helper of its own, which knows another user.
        own = "!f() { echo username=someone; echo password=theirs; }; f"
        git(self.checkout, "config", "credential.helper", own)
        helpers = programs(self.origin.parent / "bin")
        given = {"PATH": f"{helpers}:/usr/bin:/bin", "GIT_TERMINAL_PROMPT": "0"}
        before = (self.checkout / ".git/config").read_text()
        refused, head = self.take(self.merged, **given, GH_TOKEN="another")
        self.assertEqual((refused.returncode != 0, head), (True, self.before))
        done, head = self.take(self.merged, **given, GH_TOKEN=TOKEN)
        self.assertEqual((done.returncode, done.stdout, head), (0, "", self.merged), done.stderr)
        # Nothing that a later step could read has it.
        self.assertEqual((self.checkout / ".git/config").read_text(), before)

    def test_a_commit_of_another_branch_is_not(self):
        done, head = self.take(self.other)
        self.assertEqual((done.returncode != 0, head), (True, self.before))

    def test_what_names_no_commit_is_refused(self):
        for named in ("", "main", "origin/other", self.merged[:12], f"{self.merged} --force"):
            with self.subTest(named):
                done, head = self.take(named)
                self.assertEqual((done.returncode, head), (1, self.before))


class NoJobIsToldWhatToTestTests(unittest.TestCase):
    """What a checkout takes is the commit of the run, or main. A job that got a commit from another job, or from its
    caller, would run whatever that one names (docs/design/proved-ci-decisions.md, "No job is told what to test")."""

    # The commit of the run, that of its workflow, main, and the head that the event of the run names.
    ALLOWED = (
        "${{ github.sha }}",
        "${{ job.workflow_sha }}",
        "refs/heads/main",
        "${{ github.event.pull_request.head.sha || github.sha }}",
    )
    # The owner's mention is answered on the head of its pull request, which a step of the same job reads and checks
    # (scripts/ci-mention/request.py).
    OWN = {"claude.yml": ["${{ steps.target.outputs.revision }}"]}
    TAKES = "Take the merge to test from the history of main"

    def jobs(self, workflow):
        text = (WORKFLOWS / f"{workflow}.yml").read_text(encoding="utf-8")
        return {name: job.get("steps", []) for name, job in yaml.safe_load(text)["jobs"].items()}

    def test_each_checkout_takes_the_commit_of_the_run_or_main(self):
        for workflow in sorted(WORKFLOWS.glob("*.yml")):
            named = re.findall(r"^ +ref: (.+)$", workflow.read_text(encoding="utf-8"), re.MULTILINE)
            with self.subTest(workflow.name):
                others = [ref for ref in named if ref not in self.ALLOWED]
                self.assertEqual(others, self.OWN.get(workflow.name, []))

    def test_no_checkout_keeps_the_token_of_its_job(self):
        """By default it writes the token in a file that git reads, where every later program of the job can read it.
        source: the log of job 159283975870 of ai-architect-mcp-codebase, `persist-credentials: true`"""
        found = 0
        for workflow in WORKFLOWS.glob("*.yml"):
            for name, steps in self.jobs(workflow.stem).items():
                for step in steps:
                    if "actions/checkout@" in step.get("uses", ""):
                        found += 1
                        with self.subTest(workflow.name, job=name):
                            self.assertIs(step.get("with", {}).get("persist-credentials"), False)
        self.assertGreater(found, 0)

    def test_no_command_of_the_repository_is_given_a_token(self):
        """Neither by its step, nor by its job or the whole workflow, nor by an earlier step that writes what the later
        ones get, in any workflow that runs one. What they may be given is listed: a token has more spellings than a
        list of the refused ones would know."""
        running = {}
        for path in WORKFLOWS.glob("*.yml"):
            for job, refused in self.runs_a_command(yaml.safe_load(path.read_text(encoding="utf-8"))):
                running.setdefault(path.name, set()).add(job)
                with self.subTest(path.name, job=job):
                    self.assertEqual(refused, [])
        every = {"unit", "regression", "e2e", "environment", "install"}
        recipes = {"unit", "regression", "e2e"}
        self.assertEqual(
            running, {"pipeline.yml": every, "pipeline-post-merge.yml": every, "tested-receipt.yml": recipes}
        )

    @staticmethod
    def runs_a_command(flow):
        """The job of each step that has a command of ci.json, whichever environment names it, and what such a step may
        not be given. A step that names GITHUB_ENV gives what it has to those after it."""
        contract = json.loads((ROOT / "ci.json").read_text(encoding="utf-8"))
        commands = "|".join(name for name, value in contract.items() if isinstance(value, str))
        command = re.compile(rf"needs\.(contract|recipes)\.outputs\.({commands})")
        may_be_given = re.compile(r"needs\.[\w-]+\.outputs\.[\w-]+|matrix\.[\w-]+|env\.CI_WORK")
        for name, job in flow["jobs"].items():
            handed_on = []
            for step in job.get("steps", ()):
                given = [flow.get("env"), job.get("env"), *handed_on, step]
                asked = re.findall(r"\$\{\{\s*(.*?)\s*\}\}", str(given))
                if "GITHUB_ENV" in str(step):
                    handed_on.append(step)
                if any(map(command.search, asked)):
                    yield name, [one for one in asked if not may_be_given.fullmatch(one)]

    def test_a_command_that_the_job_or_the_workflow_names_is_found(self):
        names, token = {"CI_COMMAND": "${{ needs.contract.outputs.unit }}"}, {"GH_TOKEN": "${{ github.token }}"}
        for flow, job, step in itertools.permutations((names, token, {})):
            with self.subTest(flow=flow, job=job, step=step):
                played = {"env": flow, "jobs": {"unit": {"env": job, "steps": [{"env": step, "run": "$CI_COMMAND"}]}}}
                self.assertEqual(list(self.runs_a_command(played)), [("unit", ["github.token"])])

    def test_a_token_that_an_earlier_step_hands_on_is_found(self):
        runs = {"env": {"CI_COMMAND": "${{ needs.contract.outputs.unit }}"}, "run": "$CI_COMMAND"}
        writes = 'echo "GH_TOKEN={}" >> "$GITHUB_ENV"'.format
        for name, steps, refused in (
            ("in its text", [{"run": writes("${{ github.token }}")}, runs], ["github.token"]),
            ("of its own environment", [{"env": {"T": "${{ secrets.T }}"}, "run": writes("$T")}, runs], ["secrets.T"]),
            ("some steps before", [{"run": writes("${{ github.token }}")}, {"run": "true"}, runs], ["github.token"]),
            ("a step that keeps it", [{"env": {"GH_TOKEN": "${{ github.token }}"}, "run": "gh api /"}, runs], []),
            ("a step after the command", [runs, {"run": writes("${{ github.token }}")}], []),
        ):
            with self.subTest(name):
                self.assertEqual(list(self.runs_a_command({"jobs": {"unit": {"steps": steps}}})), [("unit", refused)])

    def test_no_job_of_the_pull_request_pipeline_names_a_commit(self):
        steps = [step for steps in self.jobs("pipeline").values() for step in steps]
        checkouts = [step for step in steps if "actions/checkout@" in step.get("uses", "")]
        self.assertGreater(len(checkouts), 5)
        self.assertEqual([step for step in checkouts if "ref" in step.get("with", {})], [])

    def takes(self, steps):
        """The checkout and the step after it, for a job that tests a merge."""
        at = next((n for n, step in enumerate(steps) if step.get("name") == self.TAKES), None)
        return None if at is None else (steps[at - 1], steps[at])

    def test_each_job_that_tests_a_merge_takes_it_right_after_its_checkout(self):
        """The checkout has the main that the run began on, and nothing of it runs but the script."""
        tests = {
            "pipeline-post-merge": {
                **dict.fromkeys(
                    ("unit", "regression", "e2e", "environment", "install"), "needs.contract.outputs.tested_sha"
                ),
                "contract": "needs.resolve.outputs.tested_sha",
            },
            "tested-receipt": dict.fromkeys(("proofs", "unit", "regression", "e2e"), "inputs.tested_sha"),
        }
        for workflow, commits in tests.items():
            found = {name: self.takes(steps) for name, steps in self.jobs(workflow).items()}
            self.assertEqual({name for name, taken in found.items() if taken}, set(commits))
            for name, commit in commits.items():
                with self.subTest(f"{workflow}: {name}"):
                    checkout, takes = found[name]
                    self.assertIn("actions/checkout@", checkout["uses"])
                    self.assertNotIn("fetch-depth", checkout["with"])
                    self.assertEqual(takes["env"], {"MERGE": f"${{{{ {commit} }}}}", "GH_TOKEN": "${{ github.token }}"})
                    # The job has it in no other step, so nothing that tests the commit does.
                    self.assertEqual(json.dumps(self.jobs(workflow)[name]).count("github.token"), 1)
                    self.assertEqual(takes["run"], "bash scripts/ci_merged_commit.sh")
                    self.assertEqual(takes.get("if"), f"{commit} != ''" if workflow == "tested-receipt" else None)


if __name__ == "__main__":
    unittest.main()
