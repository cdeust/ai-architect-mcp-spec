"""scripts/ci-rattle.sh, the workflows that run it, and what it proves (docs/design/proved-ci-decisions.md).

The real proof takes minutes and runs in `gate-linux-proofs` and in `regression`. Here a stand-in
for Bazel plays each answer the script must act on, so that a script which
ignores a failed proof, a table that differs or a checker that accepts a weakened
program fails a test. Nothing is fetched. test_ci_rattle_record.py is about the inputs and the record.
"""

import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import tempfile
import unittest

import yaml

from rattle_played import BUILD, PROGRAMS, RATTLE_COMMIT, TABLES, WEAKENING, Played, git, listed

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
WORKFLOWS = ROOT / ".github/workflows"


class ProofScriptTests(unittest.TestCase):
    def test_proved_programs_that_print_their_tables_pass(self):
        played = Played()
        self.assertEqual(played.result.returncode, 0, played.result.stderr)
        self.assertIn("every table compared, every weakened set refused", played.result.stdout)
        self.assertTrue(any(RATTLE_COMMIT in call and "fetch" in call for call in played.calls))
        self.assertEqual(
            [re.sub(r"=\S+", "=", call).split()[1:6] for call in played.calls if call.startswith("bazel")],
            [
                ["--nosystem_rc", "--nohome_rc", "--noworkspace_rc", "--output_user_root=", command]
                for command in ("build", "build", "shutdown")
            ],
        )
        builds = [call for call in played.calls if " build " in call]
        self.assertTrue(all("--lockfile_mode=error" in call for call in builds))
        self.assertEqual(played.left, [])
        self.assertTrue(played.is_unchanged)
        self.assertEqual(played.outputs["commit"], played.commit)

    def test_the_list_of_the_tables_may_end_without_a_newline(self):
        played = Played(files={TABLES: listed(PROGRAMS).rstrip("\n")})
        self.assertEqual(played.result.returncode, 0, played.result.stderr)

    def test_every_other_answer_stops_the_stage(self):
        patch, source = "rattle/weakened/rule.patch", "rattle/beta_rule/src/main.rt"
        unnamed = WEAKENING.replace("Refused", "Changed")
        cases = {
            "a proof fails": ({"PROOF": "fails"}, "Checking the theorem"),
            "a table differs": ({"PRINTS": "another table"}, "commit its output"),
            "the last table differs, and no newline ends its row": (
                {"files": {TABLES: listed(PROGRAMS).rstrip("\n"), PROGRAMS["beta_rule"]: "another"}},
                "commit its output",
            ),
            "no table is listed": ({"files": {TABLES: ""}}, "says"),
            "there is no list": ({"files": {TABLES: None}}, TABLES),
            "a table has no program": ({"files": {"packages/gamma.table.ts": ""}}, "gamma.table.ts"),
            "a program has no table": ({"files": {PROGRAMS["beta_rule"]: None}}, "beta-rule"),
            "a program is not listed": (
                {"files": {"rattle/delta/src/main.rt": "", "rattle/delta/BUILD.bazel": BUILD.format("delta")}},
                "delta",
            ),
            "a program listed is not there": (
                {"files": {TABLES: listed({**PROGRAMS, "epsilon": "a.table.tsv"}), "a.table.tsv": ""}},
                "epsilon",
            ),
            "a table is listed twice": (
                {"files": {TABLES: listed({**PROGRAMS, "beta_rule": PROGRAMS["alpha"]})}},
                "says",
            ),
            "a weakened set is accepted": ({"WEAKENED": "accepted"}, "did not refuse"),
            "one of its programs is accepted": ({"WEAKENED": "partly"}, "did not refuse beta_rule"),
            "it is refused at another place": ({"AT": "BUILD.bazel"}, "did not refuse alpha"),
            "its build fails elsewhere": ({"WEAKENED": "crashes"}, "did not refuse"),
            "a patch no longer applies": ({"files": {source: "other\n"}}, ""),
            "a patch names no file": ({"files": {patch: unnamed}}, "are to be refused"),
            "the compiler is not the pinned one": ({"BODY": "other"}, "pinned body changed"),
            "the system is not Linux": ({"SYSTEM": "Darwin"}, "not Darwin x86_64"),
            "the machine is not x86-64": ({"MACHINE": "aarch64"}, "not Linux aarch64"),
        }
        for name, (change, message) in cases.items():
            with self.subTest(name):
                played = Played(**change)
                self.assertEqual(played.result.returncode, 1, played.result.stderr)
                self.assertIn(message, played.result.stderr)
                self.assertNotIn("every table compared", played.result.stdout)
                self.assertEqual((played.left, played.outputs, played.kept), ([], {}, {}))


class WorkflowTests(unittest.TestCase):
    """Where the script runs, and what is done with what it gives."""

    RECORD = runpy.run_path(str(SCRIPTS / "rattle_record.py"))

    def test_only_a_run_on_main_uploads_the_record(self):
        for name in ("pipeline", "pipeline-post-merge"):
            with self.subTest(name):
                text = (ROOT / f".github/workflows/{name}.yml").read_text()
                self.assertEqual(text.count("steps.regression.outputs.record }}"), 1)
                job = yaml.safe_load(text)["jobs"]["regression"]
                self.assertEqual(job["permissions"], {"contents": "read", "actions": "read"})
                command = next(it for it in job["steps"] if it.get("id") == "regression")
                [upload] = [it for it in job["steps"] if it.get("name") == self.RECORD["KEEPS"]]
                self.assertEqual(command["env"]["GH_TOKEN"], "${{ github.token }}")
                self.assertEqual(
                    upload["if"],
                    "github.ref == 'refs/heads/main' && steps.regression.outputs.record != ''",
                )
                self.assertEqual(
                    upload["with"],
                    {
                        "name": "${{ steps.regression.outputs.record }}",
                        "path": "${{ runner.temp }}/record.txt",
                        "if-no-files-found": "error",
                        "overwrite": True,
                    },
                )

    def test_the_decisions_are_proved_on_the_commit_that_is_judged(self):
        job = yaml.safe_load((ROOT / ".github/workflows/gate.yml").read_text())["jobs"]["gate-linux-proofs"]
        # No condition and no producer before it: nothing leaves it out.
        self.assertEqual(sorted(job), ["name", "outputs", "permissions", "runs-on", "steps", "timeout-minutes"])
        self.assertEqual(job["outputs"], {"commit": "${{ steps.proofs.outputs.commit }}"})
        self.assertEqual(job["permissions"], {"contents": "read", "actions": "read"})
        checkout, prove = job["steps"]
        # The commit of the event, whole: no `ref`, no part of the tree.
        self.assertRegex(checkout["uses"], r"^actions/checkout@[0-9a-f]{40}$")
        # With its parents: main, the first of them, says whether the proof was made before.
        self.assertEqual(checkout["with"], {"fetch-depth": 2, "persist-credentials": False})
        self.assertEqual(
            {key: prove[key] for key in prove if key != "name"},
            {"id": "proofs", "env": {"GH_TOKEN": "${{ github.token }}"}, "run": "bash scripts/ci-rattle.sh"},
        )

    def test_the_gate_refuses_the_proof_of_another_commit(self):
        steps = yaml.safe_load((WORKFLOWS / "gate.yml").read_text())["jobs"]["gate-linux"]["steps"]
        producers, checkout, refuse = steps[:3]
        self.assertEqual((producers["name"], checkout["name"]), ("Require all producers", "Checkout"))
        self.assertEqual(sorted(refuse), ["env", "name", "run"])
        self.assertEqual(refuse["env"], {"PROVED_COMMIT": "${{ needs.gate-linux-proofs.outputs.commit }}"})
        with tempfile.TemporaryDirectory() as folder:
            git(folder, "init", "--quiet")
            commits = []
            for message in ("before", "judged"):
                git(folder, "commit", "--quiet", "--allow-empty", "--message", message)
                commits.append(git(folder, "rev-parse", "HEAD").strip())
            before, judged = commits
            for proved, status in ((judged, 0), (before, 1), ("", 1)):
                with self.subTest(proved):
                    env = {"PATH": os.environ["PATH"], "PROVED_COMMIT": proved}
                    run = subprocess.run(["bash", "-eo", "pipefail", "-c", refuse["run"]], cwd=folder, env=env)
                    self.assertEqual(run.returncode, status)

    def test_the_name_of_the_job_says_the_commit_that_it_checks_out(self):
        """scripts/rattle_record.py believes that name, and the workflow that the event of a run starts."""
        jobs = self.RECORD["JOBS"]
        self.assertEqual(sorted(jobs), ["push", "workflow_run"])
        after = yaml.safe_load((ROOT / jobs["workflow_run"][0]).read_text())
        # Unquoted, the key `on` is read as true.
        self.assertIn("workflow_run", after[True])
        self.assertEqual(after["jobs"]["pipeline"]["uses"], "./.github/workflows/pipeline-post-merge.yml")
        self.assertNotIn("name", after["jobs"]["pipeline"])
        pushed = yaml.safe_load((ROOT / jobs["push"][0]).read_text())
        self.assertEqual(pushed[True]["push"], {"branches": ["main"]})
        called = yaml.safe_load((WORKFLOWS / "pipeline-post-merge.yml").read_text())
        tested = "${{ needs.contract.outputs.tested_sha }}"
        for event, workflow, calls in (("push", pushed, ""), ("workflow_run", called, "pipeline / ")):
            with self.subTest(event):
                job = workflow["jobs"]["regression"]
                self.assertEqual(calls + job["name"], jobs[event][1] + tested)
                [checkout] = [step for step in job["steps"] if step.get("uses", "").startswith("actions/checkout@")]
                self.assertEqual(checkout["with"], {"ref": tested, "fetch-depth": 2, "persist-credentials": False})
                # Before anything else, and no command of the job checks out another.
                self.assertIs(job["steps"][0], checkout)
                self.assertNotRegex(" ".join(step.get("run", "") for step in job["steps"]), r"\bgit\b")

    def test_only_the_pipeline_of_a_pull_request_leaves_the_proof_to_the_gate(self):
        """The run after a merge and the tested receipt prove for themselves."""
        named = {path.name: path.read_text().count("gate-linux-proofs' || ''") for path in WORKFLOWS.glob("*.yml")}
        self.assertEqual({name: count for name, count in named.items() if count}, {"pipeline.yml": 1})
        self.assertIn(
            "PROVED_BY: ${{ github.event_name == 'pull_request' && 'gate-linux-proofs' || '' }}\n",
            (WORKFLOWS / "pipeline.yml").read_text(),
        )
        [prove] = re.findall(
            r"\{ [^{}]*scripts/ci-rattle\.sh; \}", json.loads((ROOT / "ci.json").read_text())["regression"]
        )
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / "scripts").mkdir()
            (Path(folder) / "scripts/ci-rattle.sh").write_text("echo proved\n")
            for by, said in (("gate-linux-proofs", ""), ("", "proved\n"), ("another", "proved\n"), (None, "proved\n")):
                with self.subTest(by):
                    env = {"PATH": os.environ["PATH"], **({} if by is None else {"PROVED_BY": by})}
                    run = subprocess.run(
                        ["bash", "-eo", "pipefail", "-c", prove],
                        cwd=folder,
                        env=env,
                        capture_output=True,
                        text=True,
                        check=True,
                    )
                    self.assertEqual(run.stdout, said)


class SourceTests(unittest.TestCase):
    """The programs, the tables and the weakened sets of this repository."""

    RATTLE = ROOT / "rattle"

    def in_weakened_sets(self, pattern):
        texts = [path.read_text() for path in (self.RATTLE / "weakened").glob("*.patch")]
        return [found for text in texts for found in re.findall(pattern, text, re.M)]

    def test_each_program_and_each_proof_about_one_is_weakened(self):
        named = {path.relative_to(self.RATTLE).as_posix() for path in self.RATTLE.glob("*/src/*.rt")}
        for program in self.RATTLE.glob("*/src/main.rt"):
            proofs = program.parents[1].glob("proofs/*.antt")
            named |= {path.relative_to(self.RATTLE).as_posix() for path in proofs}
        # The theorems of the libraries that no code of theirs needs: how a table is read back, what a search finds.
        named |= {"decision_table/specs/Lemmas/Reading.antt", "row_search/specs/Lemmas/Search.antt"}
        self.assertEqual(set(self.in_weakened_sets(r"^Refused: (.+)$")), named)

    def test_each_section_is_weakened_in_its_rule_and_in_its_meaning(self):
        sections = {("row_search", "held")}
        for line in (ROOT / TABLES).read_text().splitlines():
            name, path = line.split("\t")
            rows = (ROOT / path).read_text().split("= `")[-1]
            sections |= {(name, section) for section in re.findall(r"^(\w+)\t", rows, re.M) if section != "held"}
        self.assertGreater(len(sections), 10)
        for kind in ("rule", "meaning"):
            weakened = set(self.in_weakened_sets(rf"^(\w+): {kind} of (\w+): "))
            self.assertLessEqual(sections, weakened, kind)

    def test_a_set_weakens_a_program_once(self):
        """So that each refusal is of the one change that the set describes."""
        for path in (self.RATTLE / "weakened").glob("*.patch"):
            with self.subTest(path.name):
                text = path.read_text()
                described = re.findall(r"^(\w+): ", text.split("Refused: ")[0], re.M)
                refused = re.findall(r"^Refused: (\w+)/", text, re.M)
                changed = re.findall(r"^\+\+\+ b/(\w+)/", text, re.M)
                self.assertEqual(len(set(refused)), len(refused))
                self.assertEqual((described, set(changed)), (refused, set(refused)))

    def test_no_proof_leaves_a_goal_or_takes_an_axiom(self):
        for path in self.RATTLE.rglob("*"):
            if path.suffix in (".antt", ".rt"):
                text = path.read_text()
                self.assertIsNone(re.search(r"\b(unproved|axiom|postulate)\b|\?\w", text), path)


class PinTests(unittest.TestCase):
    def test_the_release_is_the_one_of_the_pinned_commit(self):
        pins = json.loads((SCRIPTS / "rattle-tools.json").read_text())
        rattle = pins["rattle"]
        self.assertRegex(rattle["commit"], r"^[0-9a-f]{40}$")
        self.assertEqual(rattle["source"], "https://github.com/anthropics/rattle.git")
        self.assertIn(f"/rattle-toolchain-{rattle['commit'][:8]}/", rattle["url"])
        for pin in pins.values():
            self.assertRegex(pin["sha256"], r"^[0-9a-f]{64}$")

    def test_bazel_is_the_version_the_workspace_names(self):
        version = (ROOT / "rattle" / ".bazelversion").read_text().strip()
        url = json.loads((SCRIPTS / "rattle-tools.json").read_text())["bazel"]["url"]
        self.assertTrue(re.search(rf"/{re.escape(version)}/bazel-{re.escape(version)}-", url))


if __name__ == "__main__":
    unittest.main()
