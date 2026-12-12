"""The recurring audit of every committed lockfile, development dependencies included.

Two advisories on minimatch, a devDependency reached through Stryker, sat on main as Dependabot alerts
while ci.json's `pnpm audit --prod --audit-level high` stayed green: it skips development dependencies
and every advisory below high, and it runs on a pull request, so an advisory published against a lockfile
nobody touches is seen by nobody. .github/workflows/dependency-audit.yml audits the whole lockfile from a
moderate advisory, on a schedule and on a change to a lockfile. This file holds it to that:

- the schedule, the manual trigger and a read-only token are there, and no secret is read;
- every action is pinned by commit SHA, as in the other workflows;
- the audit steps are exactly the commands that were measured, with no --prod and no threshold above moderate;
- every package-lock.json git tracks is audited, found by git and not by a list, so a new lockfile cannot be
  forgotten, and none found is a failure; a red audit makes the job red, and the npm lockfiles are each audited
  even when one is red.

`python3 scripts/tests/test_ci_dependency_audit_schedule.py --registry` is the online proof: a lockfile that
holds minimatch 11.0.1 (the version main held) is green under the audit of ci.json and red under this one.
"""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github/workflows/dependency-audit.yml"
DOCUMENT = yaml.safe_load(WORKFLOW.read_text())
# PyYAML reads the key `on` as the boolean True (YAML 1.1).
TRIGGERS = DOCUMENT.get("on", DOCUMENT.get(True))
STEPS = DOCUMENT["jobs"]["audit"]["steps"]
PNPM_AUDIT = "pnpm audit --audit-level moderate"
NPM_AUDIT = 'npm audit --prefix "$directory" --audit-level=moderate'
LOCKFILES = ("package-lock.json", "a/package-lock.json", "b/c/package-lock.json", ".github/d/package-lock.json")
DIRECTORIES = sorted([".", "a", "b/c", ".github/d"])
# The environment of the fixture's git and bash: no configuration of the machine, no GIT_ variable of the caller.
ENV = {
    "PATH": os.environ.get("PATH", ""),
    "HOME": tempfile.gettempdir(),
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
    "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid",
}


def step(name):
    return next(candidate for candidate in STEPS if candidate["name"] == name)


class Definition(unittest.TestCase):
    def test_it_runs_on_a_schedule_and_by_hand(self):
        cron = [entry["cron"] for entry in TRIGGERS["schedule"]]
        self.assertEqual(len(cron), 1, cron)
        # Weekly: five fields, a single weekday, never every minute or hour.
        minute, hour, day, month, weekday = cron[0].split()
        self.assertRegex(minute, r"^\d+$")
        self.assertRegex(hour, r"^\d+$")
        self.assertEqual((day, month), ("*", "*"))
        self.assertRegex(weekday, r"^[0-6]$")
        self.assertIn("workflow_dispatch", TRIGGERS)

    def test_a_change_to_a_lockfile_runs_it_too(self):
        paths = TRIGGERS["pull_request"]["paths"]
        for lockfile in ("pnpm-lock.yaml", "pnpm-workspace.yaml", "**/package-lock.json"):
            self.assertIn(lockfile, paths)

    def test_the_token_reads_the_contents_and_nothing_else(self):
        self.assertEqual(DOCUMENT["permissions"], {"contents": "read"})
        self.assertNotIn("permissions", DOCUMENT["jobs"]["audit"])

    def test_no_secret_is_read_and_no_credential_is_kept(self):
        text = WORKFLOW.read_text()
        self.assertNotIn("secrets.", text)
        self.assertNotIn("GITHUB_TOKEN", text)
        self.assertIs(step("Checkout")["with"]["persist-credentials"], False)

    def test_every_action_is_pinned_by_commit_sha(self):
        used = [candidate["uses"] for candidate in STEPS if "uses" in candidate]
        self.assertTrue(used)
        for reference in used:
            self.assertRegex(reference, r"^[\w.-]+/[\w./-]+@[0-9a-f]{40}$", reference)

    def test_no_step_installs_a_package_by_a_command_scorecard_cannot_pin(self):
        for candidate in STEPS:
            self.assertNotRegex(candidate.get("run", ""), r"(npm|pnpm|pip3?)\s+install", candidate["name"])

    def test_the_job_has_a_time_limit(self):
        self.assertLessEqual(DOCUMENT["jobs"]["audit"]["timeout-minutes"], 15)

    def test_the_pnpm_audit_reads_development_dependencies_from_a_moderate_advisory(self):
        command = step("Audit the pnpm workspace lockfile")["run"]
        self.assertEqual(command, PNPM_AUDIT)
        self.assertNotIn("--prod", command)
        self.assertNotIn("--no-optional", command)
        self.assertNotIn("--ignore", command)

    def test_the_pnpm_version_is_the_one_ci_json_installs(self):
        ci = json.loads((ROOT / "ci.json").read_text())["unit"]
        installed = re.search(r"npm install -g (pnpm@[\d.]+)", ci).group(1)
        self.assertEqual(f"pnpm@{step('Install pnpm')['with']['version']}", installed)

    def test_the_npm_audit_has_no_production_only_flag(self):
        script = step("Audit the npm lockfiles")["run"]
        self.assertIn(NPM_AUDIT, script)
        self.assertNotIn("--omit", script)
        self.assertNotIn("--production", script)


def repository(directory, lockfiles=LOCKFILES):
    """A throwaway repository that tracks `lockfiles`, and one lockfile of installed packages it does not track."""
    def git(*arguments, cwd=directory):
        subprocess.run(["git", *arguments], cwd=cwd, env=ENV, check=True, capture_output=True)

    git("init", "-q")
    for lockfile in (*lockfiles, "node_modules/x/package-lock.json"):
        path = Path(directory, lockfile)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("{}")
    Path(directory, ".gitignore").write_text("node_modules/\n")
    git("add", "-A")
    git("commit", "-q", "-m", "fixture")


def run_steps(pnpm_status=0, failing_npm=(), lockfiles=LOCKFILES):
    """Play both audit steps in bash, in a repository that tracks `lockfiles`, with stand-ins for pnpm and npm."""
    stand_ins = """
pnpm() { echo "pnpm $*"; return "$PNPM_STATUS"; }
npm() {
  echo "npm $*"
  for failing in $FAILING_NPM; do
    case "$*" in "audit --prefix $failing --audit-level=moderate") return 1 ;; esac
  done
  return 0
}
"""
    env = {**ENV, "PNPM_STATUS": str(pnpm_status), "FAILING_NPM": " ".join(failing_npm)}
    with tempfile.TemporaryDirectory() as directory:
        repository(directory, lockfiles)
        return [subprocess.run(
            ["bash", "-eo", "pipefail", "-c", stand_ins + step(name)["run"]],
            cwd=directory, env=env, capture_output=True, text=True)
            for name in ("Audit the pnpm workspace lockfile", "Audit the npm lockfiles")]


def audits(result):
    return sorted(line.split()[-2] for line in result.stdout.splitlines() if line.startswith("npm audit --prefix"))


class Behaviour(unittest.TestCase):
    def test_clean_lockfiles_leave_both_steps_green(self):
        pnpm, npm = run_steps()
        self.assertEqual((pnpm.returncode, npm.returncode), (0, 0), pnpm.stderr + npm.stderr)
        self.assertEqual(pnpm.stdout.splitlines(), [PNPM_AUDIT])

    def test_every_tracked_lockfile_is_audited_and_no_installed_one(self):
        _, npm = run_steps()
        self.assertEqual(audits(npm), DIRECTORIES, npm.stdout)
        self.assertNotIn("node_modules", npm.stdout)

    def test_a_lockfile_added_later_is_audited_without_touching_the_workflow(self):
        _, npm = run_steps(lockfiles=(*LOCKFILES, "tools/new/deep/package-lock.json"))
        self.assertIn("tools/new/deep", audits(npm))

    def test_no_tracked_lockfile_is_a_failure_not_a_pass(self):
        _, npm = run_steps(lockfiles=())
        self.assertEqual(npm.returncode, 1, npm.stdout)
        self.assertIn("nothing to audit", npm.stdout)

    def test_an_advisory_on_the_workspace_lockfile_makes_the_step_red(self):
        pnpm, _ = run_steps(pnpm_status=1)
        self.assertEqual(pnpm.returncode, 1)

    def test_an_advisory_on_one_npm_lockfile_is_red_and_the_others_are_still_audited(self):
        _, npm = run_steps(failing_npm=["a"])
        self.assertEqual(npm.returncode, 1, npm.stdout)
        self.assertEqual(audits(npm), DIRECTORIES)

    def test_every_npm_lockfile_red_is_red(self):
        _, npm = run_steps(failing_npm=DIRECTORIES)
        self.assertEqual(npm.returncode, 1)

    def test_the_npm_step_runs_after_a_red_pnpm_step(self):
        self.assertEqual(step("Audit the npm lockfiles")["if"], "${{ !cancelled() }}")


def check_registry():
    """Online proof of the gap: minimatch 11.0.1, the version main held, is green for ci.json and red here."""
    with tempfile.TemporaryDirectory() as directory:
        manifest = {"name": "audit-fixture", "version": "1.0.0", "private": True,
                    "devDependencies": {"minimatch": "11.0.1"}}
        Path(directory, "package.json").write_text(json.dumps(manifest))
        subprocess.run(["pnpm", "install", "--lockfile-only", "--ignore-scripts",
                        "--ignore-workspace"], cwd=directory, check=True)
        ci_json = subprocess.run(["pnpm", "audit", "--prod", "--audit-level", "high"],
                                 cwd=directory, capture_output=True, text=True)
        here = subprocess.run(PNPM_AUDIT.split(), cwd=directory, capture_output=True, text=True)
        advisories = {"GHSA-cf2h-pxjq-68xw", "GHSA-c859-jr93-m5j4"}
        if ci_json.returncode != 0:
            raise RuntimeError(f"ci.json's audit was expected green:\n{ci_json.stdout}")
        if here.returncode != 1 or not all(ghsa in here.stdout for ghsa in advisories):
            raise RuntimeError(f"the moderate audit was expected red on {advisories}:\n{here.stdout}")
        print(f"minimatch 11.0.1: ci.json audit exit {ci_json.returncode}, this audit exit {here.returncode}")


if __name__ == "__main__":
    if "--registry" in sys.argv:
        sys.argv.remove("--registry")
        check_registry()
    unittest.main()
