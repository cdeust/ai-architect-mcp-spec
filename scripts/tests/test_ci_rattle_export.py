"""What the commit gives scripts/ci-rattle.sh to be proved, and what stops it (scripts/rattle_export.py).

The whole script runs, in a repository that git holds (rattle_played.py). test_ci_rattle_claims.py has two more of the
nine facts of that decision: what a program claims, and what a weakened set changes. docs/design/proved-ci-decisions.md
says why each is one.
"""

import json
from pathlib import Path
import tempfile
import unittest

from rattle_played import (
    BUILD,
    LIBRARY,
    PROGRAMS,
    PROVES,
    SCRIPTS,
    SURFACE,
    TABLES,
    Place,
    Played,
    a_program,
    listed,
    refusal,
    surface,
)

ROOT = SCRIPTS.parent
OTHER = "c" * 40
SOURCE, PINS = "rattle/alpha/src/main.rt", "scripts/rattle-tools.json"
ALPHA, BETA = PROGRAMS["alpha"], PROGRAMS["beta_rule"]


class ExportTests(unittest.TestCase):
    """What is proved is what the commit holds, or nothing is."""

    def refuses(self, cases):
        for name, (arguments, message) in cases.items():
            with self.subTest(name):
                self.assertIn(message, refusal(**arguments))

    def test_a_path_that_is_no_file_of_the_commit_stops_the_stage(self):
        no_file = "an input of the proof is a file"
        self.refuses(
            {
                "a table is a link": (
                    {"files": {ALPHA: Path("other"), "packages/alpha/other": "the table"}},
                    f"{ALPHA} has the mode 120000: {no_file}",
                ),
                "a source is a link": (
                    {"files": {SOURCE: Path("../../../scripts/x"), "scripts/x": "right\n"}},
                    f"{SOURCE} has the mode 120000: {no_file}",
                ),
                "the list of the tables is a link": (
                    {"files": {TABLES: Path("../x"), "x": listed(PROGRAMS)}},
                    f"{TABLES} has the mode 120000: {no_file}",
                ),
                "the pins are a link": ({"files": {PINS: Path("other")}}, f"{PINS} has the mode 120000: {no_file}"),
                "a program is another repository": (
                    {"modules": {"rattle/gamma": OTHER}},
                    f"rattle/gamma has the mode 160000: {no_file}",
                ),
                "a table is another repository": (
                    {"files": {SURFACE: surface(ALPHA, BETA, "packages/gamma")}, "modules": {"packages/gamma": OTHER}},
                    f"packages/gamma has the mode 160000: {no_file}",
                ),
                "the pins are not there": ({"files": {PINS: None}}, f"{PINS} is in {SURFACE}, and the commit has none"),
                "a table is not there": ({"files": {ALPHA: None}}, f"{ALPHA} is in {SURFACE}, and the commit has none"),
                "a name is another's beginning": (
                    {"files": {SURFACE: surface(ALPHA, BETA, "scripts/lib/pinned")}},
                    f"scripts/lib/pinned is in {SURFACE}, and the commit has none",
                ),
            }
        )

    def test_a_file_that_differs_from_the_commit_stops_the_stage(self):
        changed = "is not here what it is in the commit: the proof is that of the commit"
        reader = "scripts/lib/proved_table.py"
        self.refuses(
            {
                "a source is beside it": ({"beside": {"rattle/alpha/x y": ""}}, f"  rattle/alpha/x y {changed}"),
                "a source is another": ({"beside": {SOURCE: "right \n"}}, f"  {SOURCE} {changed}"),
                "a source is gone": ({"beside": {SOURCE: None}}, f"  {SOURCE} {changed}"),
                "a table is another": ({"beside": {ALPHA: "other"}}, f"  {ALPHA} {changed}"),
                "the pins are others": ({"beside": {PINS: "{}"}}, f"  {PINS} {changed}"),
                "the reader is another": (
                    {"beside": {reader: f"{(ROOT / reader).read_text()}\n"}},
                    f"  {reader} {changed}",
                ),
            }
        )

    def test_the_programs_and_the_tables_are_one_for_one(self):
        gamma = "packages/gamma.table.ts"
        self.refuses(
            {
                "no table is listed": ({"files": {TABLES: ""}}, f"{ALPHA} is a table of the commit, and has 0 rows in"),
                "nor any program": ({"files": {TABLES: ""}}, "rattle/alpha is a program, and has 0 rows in"),
                "there is no list": ({"files": {TABLES: None}}, f"{TABLES} is in {SURFACE}, and the commit has none"),
                "a table has no program": (
                    {"files": {gamma: "", SURFACE: surface(ALPHA, BETA, gamma)}},
                    f"{gamma} is a table of the commit, and has 0 rows in",
                ),
                "a table has no program, and no list names it": (
                    {"files": {gamma: ""}},
                    f"{gamma} is a table of the commit, and has 0 rows in",
                ),
                "a program has no table": (
                    {"files": {BETA: None}},
                    f"{BETA} is no table of the commit, and has 1 rows in",
                ),
                "a program is not listed": (
                    {"files": a_program("delta")},
                    "rattle/delta is a program, and has 0 rows in",
                ),
                "a program that is listed is not there": (
                    {"files": {TABLES: listed({**PROGRAMS, "epsilon": gamma}), gamma: ""}},
                    "rattle/epsilon is no program, and has 1 rows in",
                ),
                "a table is listed twice": (
                    {"files": {TABLES: listed({**PROGRAMS, "beta_rule": ALPHA})}},
                    f"{ALPHA} is a table of the commit, and has 2 rows in",
                ),
                "a program is listed twice": (
                    {"files": {TABLES: f"{listed(PROGRAMS)}alpha\t{gamma}\n", gamma: ""}},
                    "rattle/alpha is a program, and has 2 rows in",
                ),
                "the list of what a proof rests on leaves one out": (
                    {"files": {SURFACE: surface(ALPHA)}},
                    f"{BETA} is a table that {SURFACE} does not name",
                ),
            }
        )

    def test_nothing_is_proved_when_the_commit_does_not_say_what_a_proof_rests_on(self):
        said = json.loads(surface(ALPHA, BETA))
        self.refuses(
            {
                "it has no list": ({"files": {SURFACE: None}}, "nothing says what the proof of the commit rests on"),
                "its list is no list": (
                    {"files": {SURFACE: "["}},
                    "nothing says what the proof of the commit rests on",
                ),
                "a part is missing": (
                    {"files": {SURFACE: json.dumps({"proves": said["proves"], "proved": said["proved"]})}},
                    "is not proves, proved, asks, each a list of paths",
                ),
                "it does not name itself": (
                    {"files": {SURFACE: surface(ALPHA, BETA, proves=[it for it in PROVES if it != SURFACE])}},
                    "does not name itself",
                ),
            }
        )

    def test_every_file_at_fault_is_named_whichever_the_fact(self):
        less = BUILD.format("alpha").replace("    deps", "    proved = False,\n    deps")
        patches = ("rattle/weakened/empty.patch", "rattle/weakened/other.patch")
        said = refusal(
            files={
                BETA: None,
                "packages/gamma.table.ts": "",
                "rattle/.bazelrc": "",
                "rattle/BUILD": "",
                "rattle/alpha/BUILD.bazel": less,
                "rattle/beta_rule/BUILD.bazel": None,
                "rattle/alpha/proofs/Guarantee.antt": "",
                "rattle/beta_rule/proofs/Guarantee.antt": None,
                **dict.fromkeys(patches, "nothing"),
                PINS: "{}",
            },
            beside={SOURCE: "other\n", "rattle/x": ""},
            modules={"rattle/m": OTHER, "rattle/n": OTHER},
        )
        named = [line.split(" ")[2] for line in said.splitlines() if line.startswith("  ")]
        for path in (
            *("rattle/m", "rattle/n", BETA, SOURCE, "rattle/x", "rattle/.bazelrc", "rattle/BUILD", ALPHA),
            *("packages/gamma.table.ts", "rattle/alpha/BUILD.bazel", "rattle/beta_rule/BUILD.bazel", PINS, *patches),
            *(f"rattle/{name}/proofs/Guarantee.antt" for name in ("alpha", "beta_rule")),
        ):
            with self.subTest(path):
                self.assertEqual(path in named, path != ALPHA)

    def test_what_makes_the_toolchain_is_pinned(self):
        pins = json.loads((SCRIPTS / "rattle-tools.json").read_text())
        held = {(part, it): value for part, said in pins.items() for it, value in said.items()}
        # What only says of the toolchain, and is not read.
        self.assertEqual(len(held), 8)
        for (part, it), value in held.items():
            for name, other in (("none", None), ("a longer one", f"{value} x"), ("a part of it", str(value)[:7])):
                with self.subTest(f"{part} {it}", other=name):
                    said = {**pins, part: {**pins[part], it: other}}
                    self.assertIn(f"{PINS} has no {part} {it} that is one", refusal(files={PINS: json.dumps(said)}))
        for text in ("", "[]", "7", '{"bazel": 7}'):
            with self.subTest(text):
                self.assertIn(f"{PINS} has no rattle commit that is one", refusal(files={PINS: text}))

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
        self.assertEqual(
            [line.partition(" is no part of a program,")[0] for line in said.splitlines() if " is no part of " in line],
            [f"  rattle/{path}" for path in sorted(strays)],
        )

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
        # A folder that has nothing else is built too.
        for name, files in (("gamma/BUILD.bazel", files), (LIBRARY, files), ("gamma/BUILD.bazel", {})):
            less = library.replace("gamma", name.partition("/")[0])
            less = less.replace("    deps", "    proved = False,\n    deps")
            said = refusal(files={**files, f"rattle/{name}": less})
            self.assertIn(f"rattle/{name} is not what proves the programs", said)

    def test_the_programs_of_this_repository_are_proved_whole(self):
        paths = [ROOT / TABLES, *(path for path in (ROOT / "rattle").rglob("*") if path.is_file())]
        paths += [ROOT / line.split("\t")[1] for line in (ROOT / TABLES).read_text().splitlines()]
        paths += [ROOT / PINS, *(ROOT / path for path in PROVES)]
        real = {path.relative_to(ROOT).as_posix(): path.read_text() for path in paths}
        self.assertGreater(len([name for name in real if name.endswith("/BUILD.bazel")]), len(PROGRAMS))
        played = {name: None for program in PROGRAMS for name in (*a_program(program), PROGRAMS[program])}
        played["rattle/weakened/rule.patch"] = None
        with tempfile.TemporaryDirectory() as folder:
            place = Place(folder, files={**played, **real})
            result, _ = place.run("python3", "-I", "scripts/rattle_export.py", f"{folder}/exported")
            self.assertEqual((result.returncode, result.stderr), (0, ""))
            exported = {
                path.relative_to(f"{folder}/exported").as_posix(): path.read_text()
                for path in Path(folder, "exported").rglob("*")
                if path.is_file()
            }
            # A folder may be named from where the script runs.
            result, _ = place.run("python3", "-I", "scripts/rattle_export.py", "../beside")
            self.assertEqual((result.returncode, result.stderr), (0, ""))
        self.assertLessEqual(real.items(), exported.items())

    def test_nothing_is_proved_without_a_weakened_set(self):
        """A checker that accepts anything would not be seen."""
        said = refusal(files={"rattle/weakened/rule.patch": None})
        self.assertIn("rattle/weakened/ has no weakened set", said)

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


if __name__ == "__main__":
    unittest.main()
