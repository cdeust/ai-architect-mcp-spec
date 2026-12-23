"""When a run of main has proved already what scripts/ci-rattle.sh is about to prove (scripts/rattle_record.py).

The whole script runs, in a repository that git holds, and what GitHub has signed is a file of statements
(rattle_played.py). docs/design/proved-ci-decisions.md says what is believed of a record.
"""

import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

from rattle_played import (
    ASKS,
    PROGRAMS,
    RECORD_TABLE,
    SCRIPTS,
    SURFACE,
    TABLES,
    WEAKENING,
    WORKFLOW,
    Place,
    Played,
    git,
    listed,
    surface,
)

ROOT = SCRIPTS.parent
HERE = "https://github.com/owner/server"
KIND = f"{HERE}/proof-record/v1"
SIGNER = f"{HERE}/.github/workflows/proof-record.yml@refs/heads/main"
# The commit that a run of main proved, and the one whose files judged it.
MAIN, BEFORE = "b" * 40, "d" * 40
PROVED = "every program proved"
KNOWN = "run 7 of main has proved these very files"
# A reader whose every answer spares a proof.
BELIEVING = """
class Believing(ProvedTable):
    def answer(self, section, *facts):
        return {"entry": "counted", "listed": "exported", "receipt": "kept"}.get(section, "done")

    def some(self, rows, counts):
        return True

ProvedTable = Believing
"""
# What says that a proof is not made again.
JUDGES = tuple(f"scripts/{name}" for name in ("lib/proved_table.py", "lib/surface.py", "rattle-record.table.tsv"))
JUDGES += ("scripts/rattle_record.py",)
PROOF = (WORKFLOW, "scripts/ci-rattle.sh", "scripts/lib/pinned-fetch.sh")


def record(attempt=1, signed=None, certificate=None, statement=None, **said):
    """What `gh attestation verify` gives of one statement: by default, that run 7 of main proved, at its first
    attempt, the very manifest that is asked about. `signed` is the attempt that had it signed."""
    predicate = {"attempt": attempt, "commit": MAIN, "job": 5, "judge": BEFORE, "manifest": "<manifest>", "run": 7}
    predicate = {key: value for key, value in {**predicate, **said}.items() if value is not None}
    by = {
        "subjectAlternativeName": SIGNER,
        "sourceRepositoryRef": "refs/heads/main",
        "runInvocationURI": f"{HERE}/actions/runs/7/attempts/{signed or attempt}",
        **(certificate or {}),
    }
    subject = [{"name": "proof-manifest.json", "digest": {"sha256": "<digest>"}}]
    told = {"predicateType": KIND, "subject": subject, "predicate": predicate, **(statement or {})}
    return {"attestation": {}, "verificationResult": {"signature": {"certificate": by}, "statement": told}}


def played(*records, **arguments):
    return Played(held=list(records), GITHUB_REPOSITORY="owner/server", **arguments)


class RecordTests(unittest.TestCase):
    """What lets a run take the proof of an earlier one."""

    def is_proved_again(self, it):
        self.assertEqual(it.result.returncode, 0, it.result.stderr)
        self.assertIn(PROVED, it.result.stdout)
        self.assertEqual(it.outputs["run"], "")

    def test_what_a_run_of_main_proved_is_not_proved_again(self):
        it = played(record())
        self.assertEqual(it.result.returncode, 0, it.result.stderr)
        self.assertIn(KNOWN, it.result.stdout)
        # Nothing is fetched or built, and GitHub is asked once, for this signer alone.
        [asked] = it.calls
        self.assertRegex(
            asked,
            rf"^gh attestation verify \S+/manifest --repo owner/server --cert-identity {re.escape(SIGNER)}"
            rf" --source-ref refs/heads/main --predicate-type {re.escape(KIND)} --deny-self-hosted-runners"
            r" --format json$",
        )
        self.assertEqual((it.outputs["run"], it.outputs["commit"], it.left), ("7", it.commit, []))
        # The script alone asks nobody.
        alone = played(record(), alone=True)
        self.assertIn(PROVED, alone.result.stdout)

    def test_what_nobody_proved_is_named_for_the_one_who_signs(self):
        """The commit, the commit that judges it and the manifest, before a program of the commit runs."""
        for records in ([], [record(run=6)]):
            it = played(*records)
            self.is_proved_again(it)
            self.assertEqual(sorted(json.loads(it.outputs["manifest"])), ["judged", "judging"])
            self.assertRegex(it.outputs["judge"], "^[0-9a-f]{40}$")
            self.assertNotEqual(it.outputs["judge"], it.outputs["commit"])

    def test_what_github_does_not_say_is_proved(self):
        """It knows of none, as for each new manifest, or does not answer: `gh` says which. The other answer is no list
        of statements."""
        nobody, unread = "no run of main says that it has proved these files", "what main has proved could not be read"
        for records, is_read in ((None, True), ([{}], False)):
            with self.subTest(records=records):
                it = Played(held=records, GITHUB_REPOSITORY="owner/server")
                self.is_proved_again(it)
                self.assertIn(nobody, it.said)
                self.assertEqual([unread in it.said, "Traceback" in it.said], [not is_read] * 2)
                self.assertEqual("gh: HTTP 404: Not Found" in it.said, is_read)

    def test_a_commit_does_not_say_that_it_is_proved(self):
        """Its table, its reader and its program say so here, and what main has of them does not."""
        table = (ROOT / RECORD_TABLE).read_text()
        refusals = {"passed_over": "kept", "needed": "done"}
        generous = re.sub("|".join(refusals), lambda found: refusals[found[0]], table)
        reader = (SCRIPTS / "lib/proved_table.py").read_text() + BELIEVING
        program = (SCRIPTS / "rattle_record.py").read_text().replace("kept[0] if kept and is_proved else None", "7")
        self.assertIn("\t0\tdone\n", generous)
        self.assertNotIn("kept[0]", program)
        of_a_branch = record(certificate={"sourceRepositoryRef": "refs/heads/a-branch"})
        cases = {
            "the table": ({RECORD_TABLE: table.replace("proof\t0\tneeded", "proof\t0\tdone")}, []),
            "the whole table": ({RECORD_TABLE: generous}, [of_a_branch]),
            "the program": ({"scripts/rattle_record.py": program}, []),
            "the reader": ({"scripts/lib/proved_table.py": reader}, [of_a_branch]),
        }
        for name, (files, records) in cases.items():
            with self.subTest(name):
                self.is_proved_again(played(*records, files=files))

    def test_a_proof_is_made_when_main_does_not_judge(self):
        """The change that adds what judges, and one that main cannot be asked about."""
        for name in JUDGES:
            for body in (None, Path("elsewhere"), "print(7)\nraise SystemExit(7)\n"):
                with self.subTest(name, body=body):
                    it = played(record(), parent={name: body})
                    self.is_proved_again(it)
                    self.assertIn("the commit before this one does not say what its proof rests on", it.said)
                    # No later run would look for the record of a commit that nothing judged.
                    self.assertEqual(it.outputs, {"commit": it.commit, "judge": "", "manifest": "", "run": ""})

    def test_no_table_gives_a_proof_without_a_run_that_counts(self):
        """Not even that of main."""
        table = (ROOT / RECORD_TABLE).read_text()
        for row in ("proof\t0\tneeded", "held\t0\t0\t0"):
            self.assertIn(f"{row}\n", table)
            table = table.replace(row, f"{row.rpartition(chr(9))[0]}\t{'done' if 'proof' in row else 1}")
        for records in ([], [record(run=6)]):
            self.is_proved_again(played(*records, files={RECORD_TABLE: table}, parent={RECORD_TABLE: table}))


class ReceiptTests(unittest.TestCase):
    """Which statements count, in one repository."""

    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.place = Place(folder.name)
        cls.manifest = named(cls.place)
        cls.file = cls.place.folder / "manifest"
        cls.file.write_text(cls.manifest)

    def ask(self, *records):
        command = ("python3", "-I", "scripts/rattle_record.py", "ask", str(self.file))
        result, _ = self.place.run(*command, held=list(records), GITHUB_REPOSITORY="owner/server")
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def test_the_proof_of_a_run_of_main_counts(self):
        manifest = json.loads(self.manifest)
        branch = record(run=6, certificate={"subjectAlternativeName": f"{SIGNER[:-4]}a-branch"})
        cases = {
            "it proved, then signed": [record()],
            "it signed when it was started again": [record(signed=2)],
            "it proved and signed when it was started again": [record(attempt=3)],
            "it proved at an attempt, and signed at the tenth": [record(attempt=9, signed=10)],
            "GitHub gives its keys in another order": [record(manifest=dict(reversed(manifest.items())))],
            "a run signed for another one first": [record(run=6), record()],
            "another signed first": [branch, record()],
            "two runs proved it": [record(), record(run=8, certificate={"runInvocationURI": f"{HERE}/x"})],
        }
        for name, records in cases.items():
            with self.subTest(name):
                self.assertEqual(self.ask(*records), "7\n")

    def test_no_other_record_counts(self):
        manifest = json.loads(self.manifest)
        invocation = f"{HERE}/actions/runs/7/attempts/1"
        cases = {
            "it is a statement of another kind": record(statement={"predicateType": f"{HERE}/proof-record/v2"}),
            "another file of main signed": record(
                certificate={"subjectAlternativeName": SIGNER.replace("proof-record", "tested-receipt")}
            ),
            "the file of a pull request signed": record(
                certificate={"subjectAlternativeName": SIGNER.replace("heads/main", "pull/519/merge")}
            ),
            "the file of another repository signed": record(
                certificate={"subjectAlternativeName": SIGNER.replace("server", "servers")}
            ),
            "a pull request had the file of main sign": record(
                certificate={"sourceRepositoryRef": "refs/pull/519/merge"}
            ),
            "a branch had the file of main sign": record(certificate={"sourceRepositoryRef": "refs/heads/main2"}),
            "it is the record of another run": record(run=6),
            "the run that signed has another number": record(
                certificate={"runInvocationURI": invocation.replace("/7/", "/77/")}
            ),
            "the run that signed is of another repository": record(
                certificate={"runInvocationURI": invocation.replace("server", "servers")}
            ),
            "nothing says which attempt signed": record(
                certificate={"runInvocationURI": f"{HERE}/actions/runs/7/attempts/"}
            ),
            "more is said after the attempt": record(certificate={"runInvocationURI": f"{invocation}/x"}),
            "it signed before it proved": record(attempt=2, signed=1),
            "it signed another manifest": record(statement={"subject": [{"digest": {"sha256": "0" * 64}}]}),
            "it signed two": record(
                statement={"subject": [{"digest": {"sha256": "<digest>"}}, {"digest": {"sha256": "0" * 64}}]}
            ),
            "it signed none": record(statement={"subject": []}),
            "it signed with another digest": record(statement={"subject": [{"digest": {"sha512": "<digest>"}}]}),
            "it says another manifest": record(manifest={**manifest, "judged": manifest["judged"][1:]}),
            "it says nothing": record(statement={"predicate": None}),
            "it says a list": record(statement={"predicate": [7]}),
        }
        for name, one in cases.items():
            with self.subTest(name):
                self.assertEqual(self.ask(one), "\n")

    def test_a_record_says_all_that_it_has_to_and_nothing_else(self):
        numbers = (0, -1, "7", 7.0, True, [7], None)
        commits = ("", "b" * 39, "b" * 41, "B" * 40, f"{MAIN}\n", 7, None)
        others = {
            **dict.fromkeys(("attempt", "job", "run"), numbers),
            **dict.fromkeys(("commit", "judge"), commits),
            "manifest": ([], "a manifest", 7, None),
            "more": ("a word", 7),
        }
        for field, values in others.items():
            for value in values:
                with self.subTest(field, value=value):
                    self.assertEqual(self.ask(record(**{field: value})), "\n")


def another(name):
    """The text of a file of this repository, and a line that changes nothing of what it does."""
    row = "held\t0\t0\t0\n" if name == RECORD_TABLE else "\n# another\n"
    return f"{(ROOT / name).read_text()}{row}"


def named(place):
    """The manifest of the proof, as the script gives it."""
    result, _ = place.run("bash", "scripts/ci-rattle.sh", "name", str(place.folder / "x"), str(place.workflow))
    assert result.returncode == 0, result.stderr
    return place.outputs()["manifest"]


class StandsTests(unittest.TestCase):
    """Whether the proof of a run is of the commit that the run tested."""

    def said(self, **env):
        env = {"PROOF_RESULT": "success", "TESTED_COMMIT": MAIN, "PROVED_COMMIT": MAIN, **env}
        command = [sys.executable, "-I", str(SCRIPTS / "rattle_record.py"), "stands"]
        done = subprocess.run(command, env=env, capture_output=True, text=True)
        self.assertEqual(done.stdout, "")
        return done.returncode, done.stderr

    def test_the_proof_of_the_tested_commit_stands(self):
        self.assertEqual(self.said(), (0, ""))

    def test_no_other_proof_does_and_the_run_says_why(self):
        for name, env, why in (
            (
                "a job that failed",
                {"PROOF_RESULT": "failure"},
                "the job that proves the decisions did not succeed ('failure')",
            ),
            ("one that was left out", {"PROOF_RESULT": "skipped", "PROVED_COMMIT": ""}, "did not succeed ('skipped')"),
            ("no result", {"PROOF_RESULT": ""}, "did not succeed ('')"),
            ("no tested commit", {"TESTED_COMMIT": ""}, "the run names no commit that it tested ('')"),
            (
                "neither, which are the same",
                {"TESTED_COMMIT": "", "PROVED_COMMIT": ""},
                "names no commit that it tested ('')",
            ),
            ("a name that is no digest", {"TESTED_COMMIT": "main", "PROVED_COMMIT": "main"}, "that it tested ('main')"),
            ("no proved commit", {"PROVED_COMMIT": ""}, "the job that proves the decisions names no commit ('')"),
            ("a part of the digest", {"PROVED_COMMIT": MAIN[:7]}, f"names no commit ('{MAIN[:7]}')"),
            (
                "another commit",
                {"PROVED_COMMIT": BEFORE},
                f"the decisions of {BEFORE} are proved, and {MAIN} is the commit that was tested",
            ),
        ):
            with self.subTest(name):
                status, said = self.said(**env)
                self.assertEqual(status, 1)
                self.assertRegex(said, f"^rattle: .*{re.escape(why)}\n$")

    def test_a_fact_that_nobody_gives_is_no_answer(self):
        done = subprocess.run(
            [sys.executable, "-I", str(SCRIPTS / "rattle_record.py"), "stands"],
            env={"PROOF_RESULT": "success", "TESTED_COMMIT": MAIN},
            capture_output=True,
            text=True,
        )
        self.assertEqual((done.returncode, "KeyError: 'PROVED_COMMIT'" in done.stderr), (1, True))


class ManifestTests(unittest.TestCase):
    """A proof stands for the same files and the same way to prove them, and for no others."""

    def of(self, **arguments):
        with tempfile.TemporaryDirectory() as folder:
            return named(Place(folder, **arguments))

    def test_it_is_each_file_with_its_mode_and_its_digest(self):
        with tempfile.TemporaryDirectory() as folder:
            place = Place(folder, parent={"scripts/lib/surface.py": f"{(ROOT / JUDGES[1]).read_text()}\n"})
            text = named(place)

            def row(path, root=place.root, commit="HEAD"):
                mode, kind, digest = git(root, "ls-tree", "--full-tree", commit, "--", path).split()[:3]
                self.assertEqual(kind == "tree", mode == "040000")
                return [mode, path, digest]

            manifest = json.loads(text)
            self.assertEqual(text, json.dumps(manifest, sort_keys=True, separators=(",", ":")))
            self.assertEqual(sorted(manifest), ["judged", "judging"])
            self.assertEqual(
                manifest["judging"], [*(row(path, commit="HEAD^1") for path in JUDGES), row(WORKFLOW, place.workflow)]
            )
            for path in (*PROOF, *JUDGES, SURFACE, TABLES, "scripts/rattle-tools.json", *PROGRAMS.values()):
                with self.subTest(path):
                    self.assertIn(row(path), manifest["judged"])
            for name in (*PROGRAMS, "decision_table", "weakened"):
                self.assertIn(row(f"rattle/{name}"), manifest["judged"])
            # A line for a program, however many files it has.
            self.assertNotIn("proofs", text)

    def test_each_file_that_can_change_the_answer_changes_it(self):
        more = {name: another(name) for name in (*PROOF, "scripts/rattle_export.py", *JUDGES)}
        table, moved = PROGRAMS["alpha"], "packages/other.table.ts"
        changes = {
            "a source": {"rattle/alpha/proofs/Lib.antt": (ROOT / "rattle/proof_record/proofs/Lib.antt").read_text()},
            "a weakened set": {"rattle/weakened/rule.patch": f"Also {WEAKENING}"},
            "a set with another name": {"rattle/weakened/rule.patch": None, "rattle/weakened/rules.patch": WEAKENING},
            "a table": {table: "another", PROGRAMS["beta_rule"]: "another"},
            "the place of a table": {
                table: None,
                moved: "the table",
                TABLES: listed({**PROGRAMS, "alpha": moved}),
                SURFACE: surface(moved, PROGRAMS["beta_rule"]),
            },
            **{f"{name} of the commit": {name: body} for name, body in more.items()},
        }
        manifests = {"nothing": self.of()}
        manifests |= {name: self.of(files=files) for name, files in changes.items()}
        manifests |= {f"{name} of main": self.of(parent={name: more[name]}) for name in JUDGES}
        # The proof is started another way: the workflow that the run has, whichever the commit has.
        manifests["the workflow of the run"] = self.of(workflow=more[WORKFLOW])
        self.assertEqual(len(set(manifests.values())), len(manifests))
        # The list is the commit's.
        self.assertIn(f'"{moved}"', manifests["the place of a table"])

    def test_a_file_that_is_gone_can_not_leave_the_manifest_as_it_was(self):
        """Each path that is there has its line, and the list of the paths has one: with the same lines the list is the
        same, and so is what it lacks. A commit that lacks one of its list is refused before it has a manifest."""
        before = json.loads(self.of())
        proof = [path for part in ("proves", "proved") for path in json.loads(surface(*PROGRAMS.values()))[part]]
        lines = [path for _, path, _ in before["judged"]]
        self.assertEqual([path for path in proof if path != "rattle" and path not in lines], [])
        said = record(manifest=before)
        # The first starts the others, and without the workflow there is no job.
        for path in [path for path in proof if path not in ("scripts/ci-rattle.sh", "rattle")]:
            with self.subTest(path):
                it = Played(held=[said], files={path: None}, GITHUB_REPOSITORY="owner/server")
                self.assertNotEqual(it.result.returncode, 0)
                self.assertEqual((it.calls, it.outputs, it.given), ([], {}, {}))

    def test_there_is_none_without_the_workflow_of_the_run(self):
        """A record could not say how the proof was started, nor a later run compare it."""
        with tempfile.TemporaryDirectory() as folder:
            place = Place(folder)
            (place.workflow / WORKFLOW).rename(place.workflow / "elsewhere.yml")
            git(place.workflow, "add", "--all")
            git(place.workflow, "commit", "--quiet", "--message", "another place")
            result, _ = place.run("python3", "-I", "scripts/rattle_record.py", "name", str(place.workflow))
        self.assertEqual((result.returncode, result.stdout), (1, ""))
        self.assertIn(f"{WORKFLOW} or one of {', '.join(JUDGES)} is not there", result.stderr)

    def test_no_other_file_does(self):
        cases = {
            "what asks a table": {"files": {ASKS: "export {};"}},
            "another file": {"files": {"packages/other.ts": "export {};"}},
            "a link that is no input": {"files": {"packages/link": Path("alpha")}},
            **{f"{name} of main": {"parent": {name: another(name)}} for name in PROOF},
        }
        nothing = self.of()
        for name, arguments in cases.items():
            with self.subTest(name):
                self.assertEqual(self.of(**arguments), nothing)

    def test_the_proof_of_other_files_is_not_taken_for_this_one(self):
        """GitHub would not name it: its subject is another. Here it does, and that is not enough."""
        before = self.of()
        said = record(manifest=json.loads(before))
        said["verificationResult"]["statement"]["subject"][0]["digest"]["sha256"] = hashlib.sha256(
            before.encode()
        ).hexdigest()
        self.assertIn(KNOWN, played(said).result.stdout)
        # What it does not rest on is another: the same proof stands.
        self.assertIn(KNOWN, played(said, files={"README.md": "another"}).result.stdout)
        for name, change in {
            "a program is another": {"files": {"rattle/weakened/rule.patch": f"Also {WEAKENING}"}},
            "it is started another way": {"workflow": another(WORKFLOW)},
            "the commit starts it another way": {"files": {WORKFLOW: another(WORKFLOW)}},
            "another table judges": {"parent": {RECORD_TABLE: another(RECORD_TABLE)}},
        }.items():
            with self.subTest(name):
                it = played(said, **change)
                self.assertEqual(it.result.returncode, 0, it.result.stderr)
                self.assertIn(PROVED, it.result.stdout)


class ModuleTests(unittest.TestCase):
    def test_no_module_of_the_repository_is_read_for_one_of_python(self):
        """Python looks first in the working directory for what a program given as a text, or a module, imports."""
        modules = (
            "collections",
            "functools",
            "hashlib",
            "json",
            "os",
            "pathlib",
            "re",
            "runpy",
            "subprocess",
            "typing",
        )
        planted = {
            f"{folder}{name}.py": 'raise SystemExit("planted")\n'
            for name in modules
            for folder in ("", "scripts/", "scripts/lib/")
        }
        for answers, said in (([record()], KNOWN), ([], PROVED)):
            with self.subTest(said):
                it = played(*answers, files=planted)
                self.assertEqual(it.result.returncode, 0, it.result.stderr)
                self.assertIn(said, it.result.stdout)
                self.assertNotIn("planted", it.result.stdout + it.result.stderr)

    def test_no_command_of_this_repository_lets_a_file_of_it_stand_for_a_module(self):
        """Without `-I`, Python looks for each module in the folder of its program first, or in the working directory
        when it is given a text (`-`, `-c`) or a module (`-m`): a hashlib.py there is what `import hashlib` gives."""
        kinds = ("*.sh", "*.json", *(f".github/**/*.{kind}" for kind in ("sh", "yml", "yaml", "json")))
        paths = [path for kind in (*kinds, "scripts/**/*.sh", "tools/**/*.sh") for path in ROOT.glob(kind)]
        isolated = 0
        for path in paths:
            for line in re.sub(r'",\s*"', " ", path.read_text()).splitlines():
                # In a comment, or in the text of a program, it is no command. The validators of Codex are alone in a
                # folder that their script has just made.
                for option in re.findall(r"(?<![`\w./-])python3?\s+(?!\"\$scratch/)(\S+)", line.partition("#")[0]):
                    with self.subTest(path.name, line=line.strip()[:100]):
                        self.assertEqual(option, "-I")
                        isolated += 1
        self.assertGreater(isolated, 30)

    def test_no_program_of_the_gate_that_judges_takes_a_module_by_a_bare_name(self):
        """Node looks for one in the node_modules of the checkout, which a pull request can bring. What runs in the
        sandbox (mutants.mjs, stryker.lane.mjs, vitest.config.mts) asks the tools of the checkout, and judges nothing."""
        programs = [ROOT / "scripts/gate" / name for name in ("gate.mjs", "gate-lib.mjs", "canary.mjs")]
        for path in (*programs, *(ROOT / "scripts").glob("check-*[a-z].mjs")):
            text = path.read_text()
            taken = re.findall(r"""^(?:import|export)\b(?:[^"'=(]*\bfrom)?\s*["']([^"']+)["']""", text, re.M)
            with self.subTest(path.name):
                self.assertTrue(taken)
                self.assertEqual([name for name in taken if not re.match(r"node:|\.\.?/", name)], [])
                self.assertNotRegex(text, r"\brequire\(|createRequire|\bimport\([\"']")


if __name__ == "__main__":
    unittest.main()
