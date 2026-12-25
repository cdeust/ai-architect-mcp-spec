"""The hosted gate in lanes, as architect-os runs its own (CONTRIBUTING.md, "Continuous integration").

gate-linux is the judge of producers that run at the same time: gate-linux-plan, one
gate-linux-check-<name> per check, one gate-linux-lane-<n> per part of the mutation plan. These
tests read gate.yml and gate-lane.yml for the wiring, then run the gate itself (scripts/gate/gate.mjs)
and .github/gate/judge.sh in a throwaway repository: the plan of a change with no production file is
one lane with no file and passes; an announced plan that differs from the one the judge derives is
refused; a pull request that edits its gate is judged by the gate of its first parent.
"""

import ast
import json
import math
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
GATE_FILES = ("scripts/gate", "delivery-gate.json", "stryker.config.json")
NODE = shutil.which("node")
BASH = shutil.which("bash")
# Every directory these tests make is under this one, removed when the interpreter exits.
SCRATCH = tempfile.TemporaryDirectory(prefix="gate-lanes-tests-")


def load(name):
    return yaml.safe_load((WORKFLOWS / name).read_text())


def runs(job):
    return "\n".join(step.get("run", "") for step in job.get("steps", []))


class WiringTests(unittest.TestCase):
    def setUp(self):
        self.jobs = load("gate.yml")["jobs"]

    def test_the_required_checks_keep_their_names_and_no_producer_takes_one(self):
        names = {key: job["name"] for key, job in self.jobs.items()}
        self.assertEqual(names, {
            "gate-linux-plan": "gate-linux-plan",
            "gate-linux-check": "gate-linux-check-${{ matrix.check }}",
            "gate-linux-lane": "gate-linux-lane-${{ matrix.lane }}",
            "gate-linux-proofs": "gate-linux-proofs of ${{ github.sha }}",
            "gate-linux": "gate-linux",
            "gate-macos": "gate-macos",
        })
        self.assertEqual(load("gate-lane.yml")["jobs"]["mutation"]["name"], "mutation")

    def test_the_judge_requires_the_success_of_every_producer_and_runs_whatever_they_did(self):
        judge = self.jobs["gate-linux"]
        self.assertEqual(judge["needs"], ["gate-linux-plan", "gate-linux-check", "gate-linux-lane", "gate-linux-proofs"])
        self.assertEqual(judge["if"], "${{ always() }}")
        first = judge["steps"][0]
        self.assertEqual(first["name"], "Require all producers")
        self.assertEqual(first["env"], {
            "PLAN_RESULT": "${{ needs.gate-linux-plan.result }}",
            "CHECKS_RESULT": "${{ needs.gate-linux-check.result }}",
            "LANES_RESULT": "${{ needs.gate-linux-lane.result }}",
            "PROOFS_RESULT": "${{ needs.gate-linux-proofs.result }}",
        })
        # Each result must be success: failure, cancelled and skipped are red.
        self.assertEqual(first["run"], 'test "$PLAN_RESULT" = success && test "$CHECKS_RESULT" = success '
                                       '&& test "$LANES_RESULT" = success && test "$PROOFS_RESULT" = success')
        script = Path(tempfile.mkdtemp(dir=SCRATCH.name)) / "require.sh"
        script.write_text(first["run"])
        names = ("PLAN_RESULT", "CHECKS_RESULT", "LANES_RESULT", "PROOFS_RESULT")
        red = [{name: result} for name in names for result in ("failure", "cancelled", "skipped", "")]
        for results, status in ([({}, 0)] + [(one, 1) for one in red]):
            env = {**dict.fromkeys(names, "success"), **results}
            out = subprocess.run(["sh", str(script)], env={"PATH": os.environ["PATH"], **env})
            self.assertEqual(out.returncode, status, results)

    def test_the_matrices_start_from_the_plan_and_the_judge_compares_it_through_env(self):
        self.assertEqual(self.jobs["gate-linux-check"]["strategy"]["matrix"]["check"],
                         "${{ fromJSON(needs.gate-linux-plan.outputs.plan).checks }}")
        self.assertEqual(self.jobs["gate-linux-lane"]["strategy"]["matrix"]["lane"],
                         "${{ fromJSON(needs.gate-linux-plan.outputs.plan).lanes }}")
        for key in ("gate-linux-check", "gate-linux-lane"):
            self.assertIs(self.jobs[key]["strategy"]["fail-fast"], False)
        self.assertEqual(self.jobs["gate-linux-lane"]["uses"], "./.github/workflows/gate-lane.yml")
        gate = self.jobs["gate-linux"]["steps"][-1]
        self.assertEqual(gate["env"], {"GATE_ANNOUNCED_PLAN": "${{ needs.gate-linux-plan.outputs.plan }}"})
        self.assertEqual(gate["run"], 'node "$GATE_JUDGE_DIR/scripts/gate/gate.mjs" collect "$GATE_ANNOUNCED_PLAN" "$GATE_RECEIPTS"')
        # No expression is written into a command.
        for name in ("gate.yml", "gate-lane.yml"):
            for job in load(name)["jobs"].values():
                for step in job.get("steps", []):
                    self.assertNotIn("${{", step.get("run", ""), (name, step.get("name")))

    def test_every_job_runs_the_gate_written_out_of_the_first_parent_from_a_copy_outside_the_home(self):
        jobs = dict(self.jobs)
        jobs["lane mutation"] = load("gate-lane.yml")["jobs"]["mutation"]
        # The first calls that file, and the second runs no gate.
        del jobs["gate-linux-lane"], jobs["gate-linux-proofs"]
        for key, job in jobs.items():
            text = runs(job)
            self.assertEqual(job["env"]["GATE_JUDGE"], "1", key)
            self.assertEqual(job["env"]["GATE_WORK"], "/tmp/gate-work", key)
            self.assertIn('git update-ref "$GATE_BASE" HEAD^1', text, key)
            # judge.sh reads the whole history of the first parent, and refuses a shallow clone.
            checkout = next(step for step in job["steps"] if step.get("name") == "Checkout")
            self.assertEqual(checkout["with"]["fetch-depth"], 0, key)
            self.assertIn('cp -a "$GITHUB_WORKSPACE/." "$GATE_WORK/"', text, key)
            self.assertIn('.github/gate/judge.sh "$GATE_JUDGE_DIR"', text, key)
            gate_calls = [line for line in text.splitlines() if "gate.mjs" in line]
            self.assertTrue(gate_calls, key)
            for line in gate_calls:
                self.assertIn('"$GATE_JUDGE_DIR/scripts/gate/gate.mjs"', line, key)
            self.assertNotIn("pnpm gate", text, key)

    def test_no_install_runs_a_script_or_a_pnpmfile_and_the_judge_is_written_out_before_it(self):
        # pnpm 10.34.9 runs the repository's own postinstall scripts at `pnpm install --frozen-lockfile` even when
        # onlyBuiltDependencies lists another package; outside the sandbox, a pull request would run its code there.
        jobs = dict(self.jobs)
        jobs["lane mutation"] = load("gate-lane.yml")["jobs"]["mutation"]
        installs = 0
        for key, job in jobs.items():
            names = [step.get("name") for step in job.get("steps", [])]
            for index, step in enumerate(job.get("steps", [])):
                if "pnpm install" not in step.get("run", ""):
                    continue
                installs += 1
                self.assertIn("pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile\n", step["run"], key)
                self.assertLess(names.index("Write out the gate that judges"), index, key)
        self.assertEqual(installs, 3)
        config = json.loads((ROOT / "delivery-gate.json").read_text())
        self.assertEqual(config["checks"][0]["name"], "native")
        self.assertEqual(config["hosted"]["before"], ["native", "build"])

    def test_the_sandbox_runtime_comes_from_the_commit_whose_gate_judges(self):
        # Review item 3 of #419 at 9c64532: the runtime the gate starts outside the sandbox was the pull request's.
        jobs = {key: self.jobs[key] for key in ("gate-linux-check", "gate-macos")}
        jobs["lane mutation"] = load("gate-lane.yml")["jobs"]["mutation"]
        for key, job in jobs.items():
            self.assertEqual(job["env"]["GATE_RUNTIME_SRC"], "/tmp/gate-runtime", key)
            self.assertEqual(job["env"]["GATE_RUNTIME"], "/tmp/gate-runtime/node_modules/@anthropic-ai/sandbox-runtime", key)
            steps = job["steps"]
            judge = next(step for step in steps if step.get("name") == "Write out the gate that judges")
            self.assertIn('.github/gate/judge.sh "$GATE_JUDGE_DIR" "$GATE_RUNTIME_SRC"\n', judge["run"], key)
            install = next(step for step in steps if step.get("name") == "Install (lockfile)")
            self.assertEqual(install["env"], {"npm_config_manage_package_manager_versions": "false"}, key)
            lines = install["run"].splitlines()
            runtime = lines.index('(cd "$GATE_RUNTIME_SRC" && pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile)')
            locked = lines.index('sudo chown -R root "$GATE_RUNTIME_SRC"')
            pull_request = lines.index("pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile")
            self.assertLess(runtime, locked, key)
            self.assertLess(locked, pull_request, key)
            self.assertIn('chmod -R a-w "$GATE_RUNTIME_SRC"', lines, key)

    def test_the_receipts_travel_as_artifacts_of_the_run_by_pinned_actions(self):
        check = self.jobs["gate-linux-check"]["steps"][-1]
        lane = load("gate-lane.yml")["jobs"]["mutation"]["steps"][-1]
        self.assertEqual(check["with"]["name"], "gate-check-${{ matrix.check }}")
        self.assertEqual(lane["with"]["name"], "gate-lane-${{ inputs.lane }}")
        for step in (check, lane):
            self.assertRegex(step["uses"], r"^actions/upload-artifact@[0-9a-f]{40}$")
            self.assertEqual(step["with"]["if-no-files-found"], "error")
        fetch = next(s for s in self.jobs["gate-linux"]["steps"] if s.get("uses", "").startswith("actions/download-artifact@"))
        self.assertRegex(fetch["uses"], r"^actions/download-artifact@[0-9a-f]{40}$")
        # One directory whatever the number of artifacts (download-artifact extracts a lone artifact at the root
        # unless merge-multiple is set: src/download-artifact.ts of v8.0.2).
        self.assertEqual(fetch["with"], {"pattern": "gate-*", "path": "${{ env.GATE_RECEIPTS }}", "merge-multiple": True})
        self.assertEqual(load("gate.yml")["permissions"], {"contents": "read"})
        self.assertEqual(load("gate-lane.yml")["permissions"], {"contents": "read"})

    def test_the_macos_job_stays_whole_as_architect_os_s(self):
        macos = self.jobs["gate-macos"]
        self.assertNotIn("needs", macos)
        self.assertNotIn("strategy", macos)
        self.assertEqual(macos["steps"][-1]["run"], 'node "$GATE_JUDGE_DIR/scripts/gate/gate.mjs" checks')


class NoNetworkTests(unittest.TestCase):
    """The gate plays the Python tests without a network. On macOS a port of the machine itself is refused then, and on
    Linux it is not: a test that opens one passes there, and stops the job of macOS a quarter of an hour later."""

    OPENS = {"http.server", "socket", "socketserver"}

    def imported(self, path):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                yield from (name.name for name in node.names)
            if isinstance(node, ast.ImportFrom):
                yield from (node.module or "", *(f"{node.module}.{name.name}" for name in node.names))

    def test_no_python_test_opens_a_port(self):
        checks = json.loads((ROOT / "delivery-gate.json").read_text(encoding="utf-8"))["checks"]
        self.assertEqual([one["profile"] for one in checks if "scripts/tests" in one["command"]], ["offline"])
        # The Pipeline plays the two others by themselves, on Linux alone.
        played = [path for path in (ROOT / "scripts/tests").glob("*.py") if not path.name.startswith("native_")]
        self.assertEqual({path.name: names for path in played if (names := self.OPENS & {*self.imported(path)})}, {})


def git(cwd, *args, env=None):
    out = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True,
                         env={**GIT_ENV, **(env or {})})
    if out.returncode != 0:
        raise AssertionError(f"git {' '.join(args)}: {out.stderr}")
    return out.stdout.strip()


GIT_ENV = {
    "PATH": os.environ.get("PATH", ""),
    "HOME": tempfile.gettempdir(),
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
    "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid",
}


class Repository:
    """A repository with this gate on main, and refs/remotes/origin/main on it, as gate.yml sets it."""

    def __init__(self, config=None):
        self.path = Path(tempfile.mkdtemp(prefix="gate-lanes-", dir=SCRATCH.name))
        for name in GATE_FILES:
            source = ROOT / name
            if source.is_dir():
                shutil.copytree(source, self.path / name, ignore=shutil.ignore_patterns("*.test.mjs"))
            else:
                (self.path / name).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy(source, self.path / name)
        if config is not None:
            (self.path / "delivery-gate.json").write_text(json.dumps(config))
        (self.path / "README.md").write_text("start\n")
        git(self.path, "init", "-q", "-b", "main")
        git(self.path, "add", ".")
        git(self.path, "commit", "-q", "-m", "base")
        git(self.path, "update-ref", "refs/remotes/origin/main", "HEAD")

    def commit(self, files, message="change"):
        for name, text in files.items():
            (self.path / name).parent.mkdir(parents=True, exist_ok=True)
            (self.path / name).write_text(text)
        git(self.path, "add", ".")
        git(self.path, "commit", "-q", "-m", message)

    def gate(self, *args):
        """The gate of the repository's main, run directly as the jobs run the written-out one."""
        env = {**GIT_ENV, "GATE_JUDGE": "1"}
        return subprocess.run([NODE, str(self.path / "scripts/gate/gate.mjs"), *args], cwd=self.path,
                              capture_output=True, text=True, env=env, timeout=60)


@unittest.skipIf(NODE is None, "node is not on PATH")
class PlanAndJudgeTests(unittest.TestCase):
    CHECKS = json.loads((ROOT / "delivery-gate.json").read_text())["checks"]
    NAMES = [check["name"] for check in CHECKS]

    def receipts(self, repo, lanes):
        """The receipts the producers of `lanes` leave for this head and base, as the judge reads them."""
        head = git(repo.path, "rev-parse", "HEAD")
        base = git(repo.path, "rev-parse", "refs/remotes/origin/main")
        root = Path(tempfile.mkdtemp(prefix="gate-receipts-", dir=SCRATCH.name))
        for name in self.NAMES:
            (root / f"gate-check-{name}").mkdir()
            (root / f"gate-check-{name}/manifest.json").write_text(
                json.dumps({"check": name, "head": head, "base": base}, separators=(",", ":")) + "\n")
        for lane, files in lanes.items():
            (root / f"gate-lane-{lane}").mkdir()
            (root / f"gate-lane-{lane}/manifest.json").write_text(
                json.dumps({"lane": lane, "lanes": len(lanes), "head": head, "base": base, "files": files}, separators=(",", ":")) + "\n")
        return root

    def test_a_change_with_no_production_file_is_one_lane_with_no_file_and_passes(self):
        repo = Repository()
        repo.commit({"docs/note.md": "a note\n"})
        plan = repo.gate("plan")
        self.assertEqual(plan.returncode, 0, plan.stderr)
        self.assertEqual(plan.stdout, json.dumps({"checks": self.NAMES, "lanes": [1]}, separators=(",", ":")) + "\n")
        judged = repo.gate("collect", plan.stdout.strip(), str(self.receipts(repo, {1: []})))
        self.assertEqual(judged.returncode, 0, judged.stderr)
        self.assertIn("[gate] mutation: the change touches no production line", judged.stderr)

    def test_a_change_is_planned_as_many_lanes_as_its_changed_lines_ask_for_and_its_output_stays_the_plan(self):
        lane = json.loads((ROOT / "delivery-gate.json").read_text())["hosted"]["lane"]
        # (files, lines in each, lanes the lines ask for): the files do not count, and past the 256 jobs of a
        # matrix the plan says so on the log, never in what the workflow reads.
        for files, lines in ((2, 1), (1, 1_440), (40, 36), (100, 1_000)):
            wanted = max(1, math.ceil(files * lines * lane["secondsPerChangedLine"] / lane["mutationSeconds"]))
            repo = Repository()
            repo.commit({f"packages/p/src/f{n}.ts": "export const a = 1;\n" * lines for n in range(files)})
            plan = repo.gate("plan")
            self.assertEqual(plan.returncode, 0, plan.stderr)
            self.assertEqual(plan.stdout.count("\n"), 1)
            self.assertEqual(json.loads(plan.stdout), {"checks": self.NAMES, "lanes": list(range(1, min(wanted, 256) + 1))})
            self.assertIn(f"[gate] plan: {files * lines} changed line(s) in {files} production file(s)", plan.stderr)
            self.assertEqual(wanted > 256, f"the change asks for {wanted} lanes" in plan.stderr)

    def test_an_announced_plan_that_differs_from_the_one_the_judge_derives_is_refused(self):
        repo = Repository()
        repo.commit({"docs/note.md": "a note\n"})
        receipts = str(self.receipts(repo, {1: []}))
        derived = json.dumps({"checks": self.NAMES, "lanes": [1]}, separators=(",", ":"))
        for announced in (json.dumps({"checks": self.NAMES, "lanes": [1, 2]}, separators=(",", ":")),
                          json.dumps({"checks": self.NAMES, "lanes": [1]}),
                          json.dumps({"checks": self.NAMES[:1], "lanes": [1]}, separators=(",", ":"))):
            out = repo.gate("collect", announced, receipts)
            self.assertEqual(out.returncode, 2, announced)
            self.assertIn(f"is not the plan of this checkout ({derived})", out.stderr)

    def test_a_receipt_missing_or_outside_the_plan_is_refused(self):
        repo = Repository()
        repo.commit({"docs/note.md": "a note\n"})
        announced = json.dumps({"checks": self.NAMES, "lanes": [1]}, separators=(",", ":"))
        extra = self.receipts(repo, {1: [], 2: []})
        out = repo.gate("collect", announced, str(extra))
        self.assertEqual(out.returncode, 2)
        self.assertIn("outside the plan gate-lane-2", out.stderr)
        missing = self.receipts(repo, {1: []})
        shutil.rmtree(missing / f"gate-check-{self.NAMES[0]}")
        out = repo.gate("collect", announced, str(missing))
        self.assertEqual(out.returncode, 2)
        self.assertIn(f"missing gate-check-{self.NAMES[0]}", out.stderr)

    def test_a_receipt_is_read_only_as_the_regular_file_it_is_not_through_a_link_or_a_pipe(self):
        repo = Repository()
        repo.commit({"docs/note.md": "a note\n"})
        announced = json.dumps({"checks": self.NAMES, "lanes": [1]}, separators=(",", ":"))
        good = self.receipts(repo, {1: []})
        self.assertEqual(repo.gate("collect", announced, str(good)).returncode, 0)
        # The same bytes behind a link: no receipt. (scripts/gate/gate.mjs opens it with O_NOFOLLOW and reads the
        # descriptor it checked: CodeQL js/file-system-race, alert 586.)
        linked = self.receipts(repo, {1: []})
        manifest = linked / "gate-lane-1/manifest.json"
        moved = Path(tempfile.mkdtemp(dir=SCRATCH.name)) / "manifest.json"
        manifest.rename(moved)
        manifest.symlink_to(moved)
        out = repo.gate("collect", announced, str(linked))
        self.assertEqual(out.returncode, 2)
        self.assertIn("lane 1 ran another plan, head or base than those of this checkout", out.stderr)
        # A pipe in its place is not waited on.
        piped = self.receipts(repo, {1: []})
        (piped / "gate-lane-1/manifest.json").unlink()
        os.mkfifo(piped / "gate-lane-1/manifest.json")
        out = repo.gate("collect", announced, str(piped))
        self.assertEqual(out.returncode, 2)
        self.assertIn("lane 1 ran another plan", out.stderr)

    def test_the_gate_refuses_a_head_that_changes_what_judges_it(self):
        lock = "lockfileVersion: '9.0'\n\npackages:\n\n  better-sqlite3@12.11.1:\n    resolution: {integrity: sha512-B}\n"
        workspace = "packages:\n  - 'packages/*'\n\nonlyBuiltDependencies:\n  - better-sqlite3\n"
        no_hosted = json.loads((ROOT / "delivery-gate.json").read_text())
        del no_hosted["hosted"]
        for change, reason in (
            ({"pnpm-lock.yaml": lock.replace("sha512-B", "sha512-C")}, "it changes the lockfile entries of better-sqlite3, whose build runs"),
            ({"pnpm-workspace.yaml": workspace + "  - esbuild\n"}, "it changes onlyBuiltDependencies of pnpm-workspace.yaml"),
            ({"delivery-gate.json": json.dumps(no_hosted)}, "it removes the hosted lanes of delivery-gate.json"),
            ({"package.json": '{"name": "x", "packageManager": "pnpm@9.15.0"}'},
             "it changes the packageManager or pnpm field of package.json, which steer the install"),
        ):
            repo = Repository()
            repo.commit({"pnpm-lock.yaml": lock, "pnpm-workspace.yaml": workspace, "package.json": '{"name": "x"}'}, "the base")
            git(repo.path, "update-ref", "refs/remotes/origin/main", "HEAD")
            repo.commit(change)
            for args in (("plan",), ("collect", "{}", "/nowhere")):
                out = repo.gate(*args)
                self.assertEqual(out.returncode, 2, (change, args))
                self.assertIn(f"this commit changes what judges it, and the owner merges such a change by hand: {reason}", out.stderr)
        repo = Repository()
        repo.commit({"pnpm-lock.yaml": lock, "pnpm-workspace.yaml": workspace}, "the base")
        git(repo.path, "update-ref", "refs/remotes/origin/main", "HEAD")
        repo.commit({"pnpm-lock.yaml": lock + "\n  other@1.0.0:\n    resolution: {integrity: sha512-O}\n"})
        self.assertEqual(repo.gate("plan").returncode, 0)

    def test_a_hosted_command_refuses_arguments_it_was_not_given(self):
        repo = Repository()
        for args, usage in ((("check", "build"), "check <name> <receipts directory>"),
                            (("lane",), "lane <number> <receipts directory>"),
                            (("collect", "{}"), "collect <announced plan> <receipts directory>"),
                            (("plan", "x"), "plan")):
            out = repo.gate(*args)
            self.assertEqual(out.returncode, 2, args)
            self.assertIn(f"usage: gate.mjs {usage}", out.stderr)


@unittest.skipIf(BASH is None, "bash is not on PATH")
class JudgeOfTheEventTests(unittest.TestCase):
    """.github/gate/judge.sh writes out the gate of HEAD^1, the commit the pull request merges into."""

    def judge(self, repo):
        dest = Path(tempfile.mkdtemp(prefix="gate-judge-", dir=SCRATCH.name)) / "gate"
        out = subprocess.run([BASH, str(ROOT / ".github/gate/judge.sh"), str(dest)], cwd=repo.path,
                             capture_output=True, text=True, env=GIT_ENV, timeout=60)
        return out, dest

    def merge_of(self, repo, files):
        """The merge commit GitHub builds for a pull request: first parent main, second the pull request."""
        git(repo.path, "checkout", "-q", "-b", "pr")
        repo.commit(files, "the pull request")
        git(repo.path, "checkout", "-q", "main")
        git(repo.path, "merge", "-q", "--no-ff", "-m", "merge", "pr")

    def test_a_pull_request_that_edits_its_gate_its_configuration_or_its_base_is_judged_by_the_gate_it_replaces(self):
        repo = Repository()
        weaker = json.loads((repo.path / "delivery-gate.json").read_text())
        weaker["base"] = "HEAD"
        weaker["mutation"]["production"] = "^$"
        self.merge_of(repo, {
            "delivery-gate.json": json.dumps(weaker),
            "scripts/gate/gate.mjs": "process.exit(0);\n",
            "scripts/gate/gate-lib.mjs": "export const runGate = () => 0;\n",
            "scripts/gate/gate-acceptance.table.mjs": "export const GATE_ACCEPTANCE_TABLE = '';\n",
            "stryker.config.json": "{}\n",
        })
        out, dest = self.judge(repo)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertNotIn("::warning::", out.stdout)
        base = git(repo.path, "rev-parse", "HEAD^1")
        self.assertIn(f"of {base}", out.stdout)
        for name in ("delivery-gate.json", "scripts/gate/gate.mjs", "scripts/gate/gate-lib.mjs", "stryker.config.json",
                     "scripts/gate/acceptance.mjs", "scripts/gate/gate-acceptance.table.mjs",
                     "scripts/gate/canary.mjs", "scripts/gate/profiles/offline.json"):
            self.assertEqual((dest / name).read_bytes(), (ROOT / name).read_bytes(), name)
        self.assertFalse((dest / "README.md").exists())
        # Review L2 of #419: read-only once written out (gate.yml then gives it to root).
        for path in [dest, *dest.rglob("*")]:
            self.assertEqual(self.write_bits(path), 0, path)

    def test_the_runtime_manifests_are_the_first_parent_s_not_the_pull_request_s(self):
        repo = Repository()
        repo.commit({"package.json": '{"name": "base"}\n', "pnpm-lock.yaml": "base lock\n",
                     "pnpm-workspace.yaml": "packages: []\n", "packages/a/package.json": '{"name": "a"}\n',
                     "packages/a/src/x.ts": "x\n", "patches/p.patch": "base patch\n"}, "the base")
        self.merge_of(repo, {"package.json": '{"name": "pr", "packageManager": "pnpm@9.15.0"}\n',
                             "pnpm-lock.yaml": "pr lock\n", "patches/p.patch": "pr patch\n", ".npmrc": "store-dir=/x\n"})
        dest = Path(tempfile.mkdtemp(dir=SCRATCH.name))
        out = subprocess.run([BASH, str(ROOT / ".github/gate/judge.sh"), str(dest / "gate"), str(dest / "runtime")],
                             cwd=repo.path, capture_output=True, text=True, env=GIT_ENV, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        written = sorted(str(p.relative_to(dest / "runtime")) for p in (dest / "runtime").rglob("*") if p.is_file())
        self.assertEqual(written, ["package.json", "packages/a/package.json", "patches/p.patch", "pnpm-lock.yaml", "pnpm-workspace.yaml"])
        self.assertEqual((dest / "runtime/package.json").read_text(), '{"name": "base"}\n')
        self.assertEqual((dest / "runtime/pnpm-lock.yaml").read_text(), "base lock\n")
        self.assertEqual((dest / "runtime/patches/p.patch").read_text(), "base patch\n")
        # The runtime directory stays writable: the job installs into it, then makes it read-only.
        self.assertTrue(self.write_bits(dest / "runtime") & stat.S_IWUSR)

    @staticmethod
    def write_bits(path):
        """Who may write `path` by its mode: `os.access` answers yes to root whatever the mode says."""
        return stat.S_IMODE(path.lstat().st_mode) & (stat.S_IWUSR | stat.S_IWGRP | stat.S_IWOTH)

    @staticmethod
    def without_hosted():
        config = json.loads((ROOT / "delivery-gate.json").read_text())
        del config["hosted"]
        return config

    def test_a_first_parent_whose_history_never_had_hosted_lanes_lets_the_commit_s_gate_run_the_jobs(self):
        # The pull request that brings the lanes (#419), on a main that moved since it branched, at any commit.
        repo = Repository(self.without_hosted())
        repo.commit({"README.md": "main moved\n"}, "main moves")
        repo.commit({"delivery-gate.json": json.dumps({**self.without_hosted(), "base": "refs/remotes/origin/main"})},
                    "main edits its gate, still without lanes")
        self.merge_of(repo, {"delivery-gate.json": (ROOT / "delivery-gate.json").read_text()})
        out, dest = self.judge(repo)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("::warning::no commit of the first parent's history had hosted lanes", out.stdout)
        self.assertIn(f"of {git(repo.path, 'rev-parse', 'HEAD')}", out.stdout)
        self.assertEqual((dest / "delivery-gate.json").read_text(), (ROOT / "delivery-gate.json").read_text())

    def dropped(self):
        """A main whose history had the hosted lanes and whose tip dropped them, and a pull request on it."""
        repo = Repository()
        had = git(repo.path, "rev-parse", "HEAD")
        repo.commit({"delivery-gate.json": json.dumps(self.without_hosted())}, "main drops its lanes")
        repo.commit({"README.md": "main moved\n"}, "main moves")
        self.merge_of(repo, {"delivery-gate.json": (ROOT / "delivery-gate.json").read_text()})
        return repo, had

    def test_a_first_parent_whose_history_had_hosted_lanes_and_dropped_them_fails(self):
        repo, had = self.dropped()
        out, dest = self.judge(repo)
        self.assertEqual(out.returncode, 1)
        parent = git(repo.path, "rev-parse", "HEAD^1")
        self.assertIn(f"the first parent ({parent}) has no hosted gate, and its history had one at {had}", out.stderr)
        self.assertNotIn("::warning::", out.stdout)
        self.assertFalse(dest.exists())

    def test_a_shallow_clone_is_refused_before_the_exception_is_read(self):
        # Depth 2, as the jobs checked out before: the history that had the lanes is cut off.
        repo, _ = self.dropped()
        clone = Path(tempfile.mkdtemp(prefix="gate-shallow-", dir=SCRATCH.name)) / "clone"
        git(SCRATCH.name, "clone", "-q", "--depth", "2", f"file://{repo.path}", str(clone))
        self.assertEqual(git(clone, "rev-parse", "--is-shallow-repository"), "true")
        dest = Path(tempfile.mkdtemp(dir=SCRATCH.name)) / "gate"
        out = subprocess.run([BASH, str(ROOT / ".github/gate/judge.sh"), str(dest)], cwd=clone,
                             capture_output=True, text=True, env=GIT_ENV, timeout=60)
        self.assertEqual(out.returncode, 1)
        self.assertIn("the clone is shallow: judge.sh reads the whole history of the first parent", out.stderr)
        self.assertNotIn("::warning::", out.stdout)
        self.assertFalse(dest.exists())

    def test_a_first_parent_with_hosted_lanes_judges(self):
        repo = Repository()
        self.merge_of(repo, {"delivery-gate.json": json.dumps(self.without_hosted())})
        out, dest = self.judge(repo)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertNotIn("::warning::", out.stdout)
        self.assertIn(f"of {git(repo.path, 'rev-parse', 'HEAD^1')}", out.stdout)
        self.assertEqual((dest / "delivery-gate.json").read_text(), (ROOT / "delivery-gate.json").read_text())

    def test_it_refuses_a_directory_that_is_there_or_not_absolute(self):
        repo = Repository()
        repo.commit({"x.md": "x\n"})
        out = subprocess.run([BASH, str(ROOT / ".github/gate/judge.sh"), "relative"], cwd=repo.path,
                             capture_output=True, text=True, env=GIT_ENV)
        self.assertEqual(out.returncode, 2)
        there = tempfile.mkdtemp(dir=SCRATCH.name)
        out = subprocess.run([BASH, str(ROOT / ".github/gate/judge.sh"), there], cwd=repo.path,
                             capture_output=True, text=True, env=GIT_ENV)
        self.assertNotEqual(out.returncode, 0)


if __name__ == "__main__":
    unittest.main()
