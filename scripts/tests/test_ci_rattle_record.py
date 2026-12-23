"""What scripts/ci-rattle.sh proves, and when a run of main has proved it already (scripts/rattle_record.py).

The whole script runs, in a repository that git holds, and GitHub is a file of answers
(rattle_played.py). docs/design/proved-ci-decisions.md says what is believed of a record.
"""

from pathlib import Path
import re
import tempfile
import unittest

from rattle_played import (
    BUILD,
    LIBRARY,
    PROGRAMS,
    RECORD_TABLE,
    SCRIPTS,
    TABLES,
    WEAKENING,
    Place,
    Played,
    a_program,
    listed,
    refusal,
)

ROOT = SCRIPTS.parent
RECORD = ("python3", "-I", "scripts/rattle_record.py")
MAIN = "b" * 40
OTHER = "c" * 40
# The first parent of the commit that a run of main proved.
BEFORE = "d" * 40
PUSHED = ".github/workflows/pipeline.yml"
MERGED = ".github/workflows/pipeline-after-merge.yml"
JOB = f"proofs of {MAIN}"
AFTER_MERGE = f"pipeline / proofs of {MAIN}"
SOURCE = "rattle/alpha/src/main.rt"
PROVED = "every program proved"
KNOWN = "run 7 of main has proved these very files"
# A reader whose every answer spares a proof.
BELIEVING = """
class Believing(ProvedTable):
    def answer(self, section, *facts):
        return {"entry": "counted", "receipt": "kept"}.get(section, "done")

    def some(self, rows, counts):
        return True

ProvedTable = Believing
"""
# What says that a proof is not made again.
JUDGES = ("scripts/rattle_record.py", "scripts/lib/proved_table.py", RECORD_TABLE)


def artifact(run=7, branch="main", repository=1, expired=False):
    origin = {"id": run, "head_branch": branch, "repository_id": 1, "head_repository_id": repository}
    # The head that main had before a merge, or what a branch names: never the commit that was proved.
    return {"expired": expired, "workflow_run": {**origin, "head_sha": OTHER}}


def job(name=JOB, conclusion="success", record="success"):
    """A job of the proof. `record` is what became of the step that leaves its record."""
    steps = [("Prove the decisions", conclusion), ("Keep the record of what main proved", record)]
    return {"name": name, "conclusion": conclusion, "steps": [dict(zip(("name", "conclusion"), it)) for it in steps]}


def the_same(rows):
    return rows


def held(artifacts=None, event="push", path=PUSHED, jobs=None, tree=the_same, before=the_same, part=None):
    """What GitHub holds: by default a run of main that proved the files of the commit that is judged, which those of
    its first parent judged. `tree` and `before` change the two, and GitHub gives only a part of the tree of `part`."""

    def answers(rows, parent):
        trees = {MAIN: tree(rows), BEFORE: before(parent)}
        return {
            "actions/artifacts": [artifact()] if artifacts is None else artifacts,
            "actions/runs/7": {"id": 7, "event": event, "path": path, "head_sha": OTHER},
            "actions/runs/7/jobs": [job()] if jobs is None else jobs,
            f"git/commits/{MAIN}": {"sha": MAIN, "parents": [{"sha": BEFORE}, {"sha": OTHER}]},
            **{f"git/trees/{sha}": {"tree": found, "truncated": sha == part} for sha, found in trees.items()},
        }

    return answers


def without(name, answers):
    return lambda *trees: {path: body for path, body in answers(*trees).items() if not path.startswith(name)}


def also(commit, answers):
    """The run proved another commit too, whose files were others."""
    return lambda *trees: {
        **answers(*trees),
        f"git/commits/{commit}": {"parents": [{"sha": BEFORE}]},
        f"git/trees/{commit}": {"tree": [], "truncated": False},
    }


def change(name, **fields):
    """The tree of a commit in which the entry at that path differs."""

    def changed(rows):
        assert any(row["path"] == name for row in rows)
        return [{**row, **fields} if row["path"] == name else row for row in rows]

    return changed


def less(name):
    return lambda rows: [row for row in rows if row["path"] != name]


class RecordTests(unittest.TestCase):
    """What lets a run take the proof of an earlier one."""

    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.folder.cleanup)
        cls.place = Place(cls.folder.name)
        cls.record = cls.place.run(*RECORD, "name")[0].stdout.strip()

    def ask(self, held):
        """The run that the program names, whether it failed, and what it asked after the list of the artifacts."""
        result, calls = self.place.run(*RECORD, "ask", self.record, held=held, GITHUB_REPOSITORY="owner/server")
        listed_by = f"gh actions/artifacts?name={self.record}&per_page=100&page="
        requests = [call for call in calls if not call.startswith(listed_by)]
        kinds = [re.sub(r"^gh (actions/|git/)|[?/&].*", "", one) for one in requests]
        return result.stdout.strip(), result.returncode != 0, kinds

    def test_what_a_run_of_main_proved_is_not_proved_again(self):
        played = Played(held=held(), GITHUB_REPOSITORY="owner/server")
        self.assertEqual(played.result.returncode, 0, played.result.stderr)
        self.assertIn(KNOWN, played.result.stdout)
        # Nothing is fetched, built or uploaded, and the gate gets the commit that it compares with its own.
        self.assertEqual([call for call in played.calls if not call.startswith("gh ")], [])
        self.assertEqual(played.outputs, {"commit": played.commit, "record": self.record, "run": "7"})
        self.assertEqual(played.left, [])
        # The script alone, on a machine that can ask.
        alone = Played(held=held(), alone=True, GITHUB_REPOSITORY="owner/server")
        self.assertEqual((alone.result.stdout, alone.outputs["run"], alone.left), (played.result.stdout, "7", []))

    def test_a_run_names_the_record_of_what_it_proved(self):
        for answers in (held(artifacts=[]), held(jobs=[]), None):
            played = Played(held=answers, GITHUB_REPOSITORY="owner/server")
            self.assertEqual(played.result.returncode, 0, played.result.stderr)
            self.assertIn(PROVED, played.result.stdout)
            self.assertRegex(self.record, r"^rattle-proof-[0-9a-f]{64}$")
            self.assertEqual(played.outputs, {"commit": played.commit, "record": self.record, "run": ""})
            self.assertEqual(played.given, {})

    def test_a_commit_does_not_say_that_it_is_proved(self):
        """Its table, its reader and its program say so here, and what main has of them does not."""
        table = (SCRIPTS.parent / RECORD_TABLE).read_text()
        refusals = {"passed_over": "kept", "needed": "done"}
        generous = re.sub("|".join(refusals), lambda found: refusals[found[0]], table)
        reader = (SCRIPTS / "lib/proved_table.py").read_text() + BELIEVING
        program = (SCRIPTS / "rattle_record.py").read_text().replace("kept[0] if kept and is_proved else None", "7")
        none, by_a_branch = held(artifacts=[]), held(artifacts=[artifact(branch="a-branch")])
        self.assertIn("\t0\tdone\n", generous)
        self.assertNotIn("kept[0]", program)
        cases = {
            "the table": ({RECORD_TABLE: table.replace("proof\t0\tneeded", "proof\t0\tdone")}, none),
            "the whole table": ({RECORD_TABLE: generous}, by_a_branch),
            "the program": ({"scripts/rattle_record.py": program}, none),
            "the reader": ({"scripts/lib/proved_table.py": reader}, none),
        }
        for name, (files, answers) in cases.items():
            with self.subTest(name):
                played = Played(files=files, held=answers, GITHUB_REPOSITORY="owner/server")
                self.assertEqual(played.result.returncode, 0, played.result.stderr)
                self.assertIn(PROVED, played.result.stdout)

    def test_a_proof_is_made_when_main_does_not_judge(self):
        """The change that adds what judges, and one that main cannot be asked about."""
        for name in JUDGES:
            for body in (None, Path("elsewhere"), "raise SystemExit(7)\n"):
                with self.subTest(name, body=body):
                    played = Played(parent={name: body}, held=held(), GITHUB_REPOSITORY="owner/server")
                    self.assertEqual(played.result.returncode, 0, played.result.stderr)
                    self.assertIn(PROVED, played.result.stdout)
                    # No later run would look for the record of a commit that nothing judged.
                    self.assertEqual(played.outputs, {"commit": played.commit, "record": "", "run": ""})

    def test_no_table_gives_a_proof_without_a_run_that_counts(self):
        """Not even that of main."""
        table = (SCRIPTS.parent / RECORD_TABLE).read_text()
        for row in ("proof\t0\tneeded", "held\t0\t0\t0"):
            self.assertIn(f"{row}\n", table)
            table = table.replace(row, f"{row.rpartition(chr(9))[0]}\t{'done' if 'proof' in row else 1}")
        for answers in (held(artifacts=[]), held(artifacts=[artifact(branch="a-branch")])):
            played = Played(
                files={RECORD_TABLE: table},
                parent={RECORD_TABLE: table},
                held=answers,
                GITHUB_REPOSITORY="owner/server",
            )
            self.assertEqual(played.result.returncode, 0, played.result.stderr)
            self.assertIn(PROVED, played.result.stdout)

    def test_the_proof_of_a_run_of_main_counts(self):
        by_the_resolver = {"event": "workflow_run", "path": MERGED}
        cases = {
            "a push": held(),
            "a merge by the resolver": held(jobs=[job("pipeline / resolve"), job(AFTER_MERGE)], **by_the_resolver),
            "a branch left one too": held(artifacts=[artifact(6, branch="a-branch"), artifact()]),
            "a run that was deleted left one too": held(artifacts=[{**artifact(), "workflow_run": None}, artifact()]),
            "the job failed first": held(jobs=[job(conclusion="failure"), job()]),
            "the record failed first": held(jobs=[job(conclusion="failure", record="failure"), job()]),
            "it took that proof when it was started again": held(jobs=[job(), job(record="skipped")]),
            "it proved another commit too": also(OTHER, held(jobs=[job(f"proofs of {OTHER}"), job()])),
            "the file of the record is gone": held(artifacts=[artifact(expired=True)]),
            "main had another file elsewhere": held(
                tree=lambda rows: [*rows, {"path": "README.md", "mode": "120000", "type": "blob", "sha": MAIN}]
            ),
            "main was proved by the same, and had other programs": held(before=change(SOURCE, sha=OTHER)),
            "GitHub gives a tree in another order": held(tree=lambda rows: rows[::-1], before=lambda rows: rows[::-1]),
            "GitHub lists it on a second page": held(
                artifacts=[*(artifact(6, branch=f"b{number}") for number in range(100)), artifact()]
            ),
        }
        for name, answers in cases.items():
            with self.subTest(name):
                self.assertEqual(self.ask(answers)[:2], ("7", False))

    def test_no_other_record_counts_and_no_more_is_asked_of_it_than_needed(self):
        run, jobs = ["runs"], ["runs"] * 3
        trees = [*jobs, "commits", "trees", "trees"]
        cases = {
            "there is none": (held(artifacts=[]), []),
            "a branch left it": (held(artifacts=[artifact(branch="a-branch")]), []),
            "the main of a fork left it": (held(artifacts=[artifact(repository=2)]), []),
            "a pull request from main left it": (held(event="pull_request"), run),
            "a person started the run": (held(event="workflow_dispatch"), run),
            "another workflow left it": (held(path=".github/workflows/other.yml"), run),
            "the workflow of a merge, pushed": (held(path=MERGED, jobs=[job(AFTER_MERGE)]), run),
            "the workflow of a push, after another": (held(event="workflow_run"), run),
            "the run has no job": (held(jobs=[]), ["runs"] * 2),
            "the proof failed": (held(jobs=[job(conclusion="failure"), job("unit")]), jobs),
            "the proof has not ended": (held(jobs=[job(conclusion=None)]), jobs),
            "it took the proof of an earlier run": (held(jobs=[job(record="skipped")]), jobs),
            "it took that after an attempt that failed": (
                held(jobs=[job(conclusion="failure"), job(record="skipped")]),
                jobs,
            ),
            "the job names no commit": (held(jobs=[job("proofs")]), jobs),
            "the job names more than a commit": (held(jobs=[job(f"{JOB} ")]), jobs),
            "a job of another name says so": (held(jobs=[job(AFTER_MERGE)]), jobs),
            "the receipt of a merge says so": (
                held(event="workflow_run", path=MERGED, jobs=[job(f"receipt / proofs of {MAIN}")]),
                jobs,
            ),
            "a program was another": (held(tree=change(SOURCE, sha=OTHER)), trees),
            "a weakened set was another": (held(tree=change("rattle/weakened/rule.patch", sha=OTHER)), trees),
            "a table was a link": (held(tree=change(PROGRAMS["alpha"], mode="120000")), trees),
            "a table was a program": (held(tree=change(PROGRAMS["alpha"], mode="100755")), trees),
            "the script was another": (held(tree=change("scripts/ci-rattle.sh", sha=OTHER)), trees),
            "a file was not there": (held(tree=less("rattle/beta_rule/src/main.rt")), trees),
            "there was one more": (
                held(tree=lambda rows: [*rows, {"path": "rattle/x", "mode": "100644", "type": "blob", "sha": MAIN}]),
                trees,
            ),
            **{f"another {name} judged it": (held(before=change(name, sha=OTHER)), trees) for name in JUDGES},
            "nothing judged it": (held(before=less(JUDGES[0])), trees),
            "GitHub doesn't give the whole of its tree": (held(part=MAIN), trees),
            "GitHub doesn't give the whole tree of its parent": (held(part=BEFORE), trees[:-1]),
            "GitHub doesn't know the commit": (without("git/", held()), trees[:-2]),
            "GitHub doesn't know its tree": (without("git/trees", held()), trees[:-1]),
            "GitHub doesn't know the run": (without("actions/runs", held()), run),
            "GitHub doesn't answer": (None, []),
        }
        for name, (answers, asked) in cases.items():
            with self.subTest(name):
                self.assertEqual(self.ask(answers), ("", name.startswith("GitHub doesn't"), asked))

    def test_a_run_is_asked_about_once_however_many_records_it_left(self):
        self.assertEqual(self.ask(held(artifacts=[artifact()] * 3, event="pull_request")), ("", False, ["runs"]))


class InputTests(unittest.TestCase):
    """What is proved is what the commit holds, and its record has a name of its own."""

    def test_each_file_that_can_change_the_answer_changes_the_record(self):
        files = {
            name: (ROOT / name).read_text()
            for name in ("scripts/ci-rattle.sh", "scripts/lib/pinned-fetch.sh", *JUDGES[:2])
        }
        judges = {f"{name}, as main has it": {name: f"{body}\n# another\n"} for name, body in files.items()}
        changes = {
            "nothing": {},
            "another file": {"packages/alpha/alpha.ts": "export {};"},
            "a link that is no input": {"packages/link": Path("alpha")},
            "a source": {"rattle/alpha/proofs/Lib.antt": "-- another"},
            "a name": {"rattle/alpha/proofs/Other.antt": "-- another"},
            "a weakened set": {"rattle/weakened/rule.patch": f"Also {WEAKENING}"},
            "a set with another name": {"rattle/weakened/rule.patch": None, "rattle/weakened/rules.patch": WEAKENING},
            "a table": {PROGRAMS["alpha"]: "another", PROGRAMS["beta_rule"]: "another"},
            "the place of a table": {
                PROGRAMS["alpha"]: None,
                "packages/other.table.ts": "the table",
                TABLES: listed({**PROGRAMS, "alpha": "packages/other.table.ts"}),
            },
            **{f"the program {name}": {name: f"{body}\n# another\n"} for name, body in files.items()},
        }
        records = {}
        for name in (*changes, *judges):
            with tempfile.TemporaryDirectory() as folder:
                place = Place(folder, files=changes.get(name), parent=judges.get(name))
                result, _ = place.run(*RECORD, "name")
                self.assertRegex(result.stdout, r"^rattle-proof-[0-9a-f]{64}\n$", result.stderr)
                records[name] = result.stdout
        # Of the commit before, only what judges counts.
        others = (
            "another file",
            "a link that is no input",
            *(f"{name}, as main has it" for name in ("scripts/ci-rattle.sh", "scripts/lib/pinned-fetch.sh")),
        )
        self.assertEqual({records.pop(name) for name in others}, {records["nothing"]})
        self.assertEqual(len(set(records.values())), len(records))

    def test_an_input_that_is_no_file_of_the_commit_stops_the_stage(self):
        table, pins, reader = PROGRAMS["alpha"], "scripts/rattle-tools.json", JUDGES[1]
        cases = {
            "a table is a link": (
                {"files": {table: Path("other"), "packages/alpha/other": "the table"}},
                f"{table} has the mode 120000",
            ),
            "a source is a link": (
                {"files": {SOURCE: Path("../../other"), "rattle/other": "right\n"}},
                f"{SOURCE} has the mode 120000",
            ),
            "the list is a link": (
                {"files": {TABLES: Path("other"), "rattle/other": listed(PROGRAMS)}},
                f"{TABLES} has the mode 120000",
            ),
            "the pins are a link": ({"files": {pins: Path("other")}}, f"{pins} has the mode 120000"),
            "a program is another repository": (
                {"modules": {"rattle/gamma": OTHER}},
                "rattle/gamma has the mode 160000",
            ),
            "a table is another repository": (
                {
                    "files": {TABLES: listed({**PROGRAMS, "gamma": "packages/gamma"})},
                    "modules": {"packages/gamma": OTHER},
                },
                "packages/gamma has the mode 160000",
            ),
            "the pins are not in the commit": ({"files": {pins: None}}, f"the commit has no {pins}"),
            "a table is not in the commit": ({"files": {table: None}}, f"the commit has no {table}"),
            "a source is beside the commit": ({"beside": {"rattle/alpha/x": ""}}, "?? rattle/alpha/x"),
            "a source differs from the commit": ({"beside": {SOURCE: "right \n"}}, f" M {SOURCE}"),
            "a source of the commit is gone": ({"beside": {SOURCE: None}}, f" D {SOURCE}"),
            "a table differs from the commit": ({"beside": {table: "other"}}, f" M {table}"),
            "the pins differ from the commit": ({"beside": {pins: "{}"}}, f" M {pins}"),
            "the reader differs from the commit": (
                {"beside": {reader: f"{(ROOT / reader).read_text()}\n"}},
                f" M {reader}",
            ),
        }
        for name, (arguments, message) in cases.items():
            with self.subTest(name):
                self.assertIn(message, refusal(**arguments))

    def test_a_file_that_nobody_expects_beside_the_programs_stops_the_stage(self):
        """Bazel reads some of them for itself, wherever they are."""
        read_by_bazel = (".bazelrc", "rules.bzl", "BUILD", "WORKSPACE", "x.bazelrc", "REPO.bazel")
        strays = [
            f"{folder}{name}" for folder in ("", "alpha/", "alpha/src/", "alpha/proofs/") for name in read_by_bazel
        ]
        strays += [
            "alpha/Lib.antt",
            "alpha/main.rt",
            "rule.patch",
            "weakened/x/rule.patch",
            "alpha/tables.tsv",
            "alpha/src/x.rt.bzl",
        ]
        said = refusal(files={f"rattle/{path}": "" for path in strays})
        self.assertEqual(said.strip().partition(" sets, not ")[2].split(", "), sorted(strays))

    def test_a_build_file_that_could_prove_less_stops_the_stage(self):
        build = BUILD.format("alpha")
        module = (ROOT / "rattle/MODULE.bazel").read_text()
        less = ("proved = False", 'axioms = ["Prim.Axiom.lem"]', 'unproved = ["main"]', "proves_on_build = False")
        two = build.replace('["', '[\n        "//beta_rule",\n        "').replace('"],', '",\n    ],')
        cases = {
            "a program has none": ("alpha/BUILD.bazel", None),
            **{
                f"it says {it}": ("alpha/BUILD.bazel", build.replace("    deps", f"    {it},\n    deps")) for it in less
            },
            "a program is a library": ("alpha/BUILD.bazel", build.replace("_binary", "_library")),
            "a program has another name": ("alpha/BUILD.bazel", BUILD.format("beta_rule")),
            "a program depends on a program": ("alpha/BUILD.bazel", two),
            "nothing says where the rules are": ("MODULE.bazel", None),
            "the rules are from elsewhere": ("MODULE.bazel", module.replace("../build", "x")),
        }
        for name, (path, body) in cases.items():
            with self.subTest(name):
                self.assertNotIn(body, (build, module))
                said = refusal(files={f"rattle/{path}": body})
                self.assertIn(f"rattle/{path} is not what proves the programs", said)
                # It says what is.
                self.assertIn(build if "alpha" in path else module, said)

    def test_the_build_file_of_a_library_says_nothing_more_either(self):
        library = BUILD.format("gamma").replace("_binary", "_library")
        library = library.replace("    deps", '    visibility = ["//visibility:public"],\n    deps')
        files = {"rattle/gamma/src/lib.rt": "", "rattle/gamma/BUILD.bazel": library}
        self.assertEqual(Played(files=files).result.returncode, 0)
        for name in ("gamma/BUILD.bazel", LIBRARY):
            less = library.replace("gamma", name.partition("/")[0])
            less = less.replace("    deps", "    proved = False,\n    deps")
            said = refusal(files={**files, f"rattle/{name}": less})
            self.assertIn(f"rattle/{name} is not what proves the programs", said)

    def test_the_programs_of_this_repository_are_proved_whole(self):
        paths = [ROOT / TABLES, *(path for path in (ROOT / "rattle").rglob("*") if path.is_file())]
        paths += [ROOT / line.split("\t")[1] for line in (ROOT / TABLES).read_text().splitlines()]
        real = {path.relative_to(ROOT).as_posix(): path.read_text() for path in paths}
        self.assertGreater(len([name for name in real if name.endswith("/BUILD.bazel")]), len(PROGRAMS))
        played = {name: None for program in PROGRAMS for name in (*a_program(program), "rattle/weakened/rule.patch")}
        with tempfile.TemporaryDirectory() as folder:
            place = Place(folder, files={**played, **real})
            result, _ = place.run(*RECORD, "export", f"{folder}/exported")
            self.assertEqual((result.returncode, result.stderr), (0, ""))
            exported = {
                path.relative_to(f"{folder}/exported").as_posix(): path.read_text()
                for path in Path(folder, "exported").rglob("*")
                if path.is_file()
            }
        self.assertLessEqual(real.items(), exported.items())

    def test_what_the_commit_does_not_hold_is_not_proved(self):
        # git says nothing of either file: it ignores the first, and the second is, but for the ends of its lines,
        # the one it holds. A copy of the working tree would have a program too many, and another table.
        table = PROGRAMS["alpha"]
        played = Played(
            files={
                ".gitignore": "ignored/\n",
                ".gitattributes": "*.table.* text\n",
                table: "the table\r\n",
                PROGRAMS["beta_rule"]: "the table\n",
            },
            beside={"rattle/ignored/src/main.rt": "wrong\n"},
            PRINTS="the table\\n",
        )
        self.assertEqual(played.result.returncode, 0, played.result.stderr)
        self.assertTrue(played.is_unchanged)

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
        for answers, said in ((held(), KNOWN), (held(artifacts=[]), PROVED)):
            with self.subTest(said):
                played = Played(files=planted, held=answers, GITHUB_REPOSITORY="owner/server")
                self.assertEqual(played.result.returncode, 0, played.result.stderr)
                self.assertIn(said, played.result.stdout)
                self.assertNotIn("planted", played.result.stdout + played.result.stderr)

    def test_no_script_or_workflow_lets_the_repository_give_python_a_module(self):
        """The same, of every command of this repository: a text, `-c` or `-m` goes with `-I`."""
        kinds = ("*.sh", ".github/**/*.sh", ".github/**/*.yml", ".github/**/*.yaml", "scripts/**/*.sh", "tools/**/*.sh")
        paths = [ROOT / "ci.json", ROOT / "delivery-gate.json", *(path for kind in kinds for path in ROOT.glob(kind))]
        isolated = 0
        for path in paths:
            for line in re.sub(r'",\s*"', " ", path.read_text()).splitlines():
                # In a comment, or in the text of a program, it is no command.
                for options in re.findall(r"(?<!`)\bpython3?((?:\s+-[A-Za-z]*)+)(?=\s|$)", line.partition("#")[0]):
                    options = options.split()
                    if {"-", "-c", "-m"} & set(options) and "python3 -m pip install" not in line:
                        with self.subTest(path.name, line=line.strip()[:100]):
                            self.assertIn("-I", options)
                            isolated += 1
        self.assertGreater(isolated, 20)


if __name__ == "__main__":
    unittest.main()
