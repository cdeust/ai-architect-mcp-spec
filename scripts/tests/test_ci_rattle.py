"""scripts/ci-rattle.sh, and what it proves (docs/design/proved-ci-decisions.md).

The real proof takes minutes and runs in the jobs `gate-linux-proofs` and `proofs`. Here a stand-in for Bazel plays each
answer the script must act on, so that a script which ignores a failed proof, a table that differs or a checker that
accepts a weakened program fails a test. Nothing is fetched. test_ci_rattle_record.py is about the inputs and the
record, test_ci_rattle_claims.py about what a program and a weakened set may do, test_ci_rattle_workflows.py about
where the script runs.
"""

import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

from rattle_played import PROGRAMS, RATTLE_COMMIT, TABLES, WEAKENING, Place, Played, a_program, listed

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"


class ProofScriptTests(unittest.TestCase):
    def test_proved_programs_that_print_their_tables_pass(self):
        for alone in (False, True):
            with self.subTest(alone=alone):
                played = Played(alone=alone)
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
                # On this machine nobody asks, and there is nothing to leave.
                self.assertEqual(played.outputs, {"commit": played.commit, "record": "", "run": ""})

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
            "a program is not listed": ({"files": a_program("delta")}, "delta"),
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
                self.assertEqual((played.left, played.given), ([], {}))

    def test_each_weakened_set_is_applied_to_the_sources_of_the_commit(self):
        """The same set twice: on what the first left, the second would not apply."""
        played = Played(files={"rattle/weakened/the_same.patch": WEAKENING})
        self.assertEqual(played.result.returncode, 0, played.result.stderr)
        self.assertEqual(len([call for call in played.calls if " build " in call]), 3)

    def test_what_is_proved_is_what_the_first_step_wrote(self):
        """Its programs, its tables, its pins: the working tree has none of them any more."""
        with tempfile.TemporaryDirectory() as folder:
            place = Place(folder)
            script = ("bash", "scripts/ci-rattle.sh")
            written = str(place.folder / "runner/rattle")
            self.assertEqual(place.run(*script, "name", written)[0].returncode, 0)
            for path in (place.root / "scripts/rattle-tools.json", place.root / TABLES, place.root / PROGRAMS["alpha"]):
                path.unlink()
            result, _ = place.run(*script, "prove", written)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("every program proved", result.stdout)

    def test_a_program_finds_nothing_of_the_step_that_runs_it(self):
        played = Played(GH_TOKEN="a token", ANOTHER="a value")
        self.assertEqual(played.result.returncode, 0, played.result.stderr)
        # What the shell of the stand-in sets for itself.
        self.assertEqual({line.partition("=")[0] for line in played.seen} - {"_", "OLDPWD", "SHLVL"}, {"PWD"})

    def played_with_main(self, answer, **env):
        """What main is asked, it says: the name of the record, then that answer. It needs a module of Python."""
        says = f"import hashlib, sys\nprint({{'name': 'a-record', 'ask': {answer!r}}}[sys.argv[1]])\n"
        played = Played(parent={"scripts/rattle_record.py": says}, GITHUB_REPOSITORY="owner/server", **env)
        self.assertEqual(played.result.returncode, 0, played.result.stderr)
        self.assertEqual(played.outputs["record"], "a-record")
        return played

    def test_only_the_number_of_a_run_leaves_the_proof_out(self):
        for answer in ("", "needed", "7 more", "7\nneeded", "-7"):
            with self.subTest(answer):
                played = self.played_with_main(answer)
                self.assertIn("every program proved", played.result.stdout)
                self.assertEqual(played.outputs["run"], "")

    def test_no_folder_that_the_machine_names_gives_python_a_module(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "hashlib.py").write_text("raise SystemExit(7)\n")
            self.assertEqual(self.played_with_main("7", PYTHONPATH=folder).outputs["run"], "7")

    def test_another_command_does_nothing(self):
        for arguments in (["name"], ["prove"], ["other", "folder"], ["name", "folder", "x"], ["folder"], [""]):
            with self.subTest(arguments), tempfile.TemporaryDirectory() as folder:
                command = ["bash", str(SCRIPTS / "ci-rattle.sh"), *arguments]
                run = subprocess.run(command, cwd=folder, capture_output=True, text=True)
                self.assertEqual((run.returncode, run.stdout), (2, ""))
                self.assertIn("usage: ci-rattle.sh", run.stderr)
                self.assertEqual(os.listdir(folder), [])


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
        for digest in (pins["bazel"]["sha256"], rattle["sha256"], *pins["claim"].values()):
            self.assertRegex(digest, r"^[0-9a-f]{64}$")

    def test_bazel_is_the_version_the_workspace_names(self):
        version = (ROOT / "rattle" / ".bazelversion").read_text().strip()
        url = json.loads((SCRIPTS / "rattle-tools.json").read_text())["bazel"]["url"]
        self.assertTrue(re.search(rf"/{re.escape(version)}/bazel-{re.escape(version)}-", url))


if __name__ == "__main__":
    unittest.main()
