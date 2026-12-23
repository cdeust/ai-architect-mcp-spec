"""rattle/surface.json, the list of what turns a fact into a decision, against the repository, and what a commit has
of it (scripts/lib/surface.py, docs/design/proved-ci-decisions.md)."""

import ast
import json
from pathlib import Path
import re
import runpy
import sys
import tempfile
import unittest

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from rattle_played import git, write
from resolver_played import REPO, ROOT, WORKFLOWS, resolver

SURFACE = runpy.run_path(str(ROOT / "scripts/lib/surface.py"))
LISTED = json.loads((ROOT / SURFACE["LIST"]).read_text())
EVERY = [path for part in LISTED.values() for path in part]
TABLES = [line.split("\t")[1] for line in (ROOT / "rattle/tables.tsv").read_text().splitlines()]
# A file that names one of these asks for a decision, reads a table, or says how the proof is made: the programs, a
# table by its name without its last ending, what reads one, what proves and what merges.
READERS = (r"proved[-_]table", "decisions/policy-status", "merge_hold", "merge_result", r"lib/surface\.py")
PROVERS = (r"ci-rattle\.sh", r"rattle_(record|export)\.py", r"rattle-tools\.json", r"(gate-proof|proof-record)\.yml")
NAMES = re.compile(
    "|".join(("rattle/", *(re.escape(Path(table).stem) + r"\b" for table in TABLES), *READERS, *PROVERS))
)
# What only tells of them, or tries them.
APART = re.compile(r"docs/.*|.*\.md|scripts/tests/.*|.*\.test\.\w+|.*/__tests__/.*")
# The bundle has the TypeScript of the list in it, and names their tables. The gate builds it again from them and
# refuses another (scripts/check-dist-in-sync.mjs): it can decide nothing that they do not. On the list it would hold
# most pull requests for their other code (docs/design/proved-ci-decisions.md has the count).
BUILT = "mcp-server/index.js"


def the_files():
    """Those of this repository, but for what .gitignore names. The gate runs this on the files of a commit alone, with
    no repository of git around them: one that knows of none of them lists them all."""
    with tempfile.TemporaryDirectory() as folder:
        git(folder, "init", "--quiet", "--bare")
        listed = git(
            folder,
            "--work-tree",
            str(ROOT),
            "-C",
            str(ROOT),
            "--git-dir",
            folder,
            "ls-files",
            "-z",
            "--others",
            "--exclude-standard",
        )
    return [path for path in listed.split("\0") if path and (ROOT / path).is_file()]


def covers(path):
    return any(path == one or path.startswith(f"{one}/") for one in EVERY)


def is_missed(path, text):
    """Whether a file names what decides, is no document and no test, and is not on the list."""
    return NAMES.search(text) is not None and not APART.fullmatch(path) and not covers(path)


def texts_of(path):
    """What a file says, or each file of a folder."""
    return [(ROOT / it).read_text(encoding="utf-8") for it in files_of(path)]


def files_of(path):
    return [it for it in the_files() if it == path or it.startswith(f"{path}/")]


def calls_of(text):
    """The workflows of this repository that one calls, by either name that GitHub knows them by.
    source: docs.github.com, "Reuse workflows", `jobs.<job_id>.uses`.
    """
    used = [job.get("uses", "") for job in (yaml.safe_load(text) or {}).get("jobs", {}).values()]
    named = (re.fullmatch(rf"(?:\./|{REPO}/)(\.github/workflows/[^@]+)(?:@.*)?", one) for one in used)
    return {match[1] for match in named if match}


def callers_of(names, texts):
    """Each workflow that starts one of `names`, itself or through others."""
    calls = {path: calls_of(text) for path, text in texts.items()}
    reached = set(names)
    while more := {path for path, called in calls.items() if called & reached} - reached:
        reached |= more
    return reached - set(names)


WORKFLOW_TEXTS = {f".github/workflows/{path.name}": path.read_text() for path in WORKFLOWS.glob("*.yml")}
# The workflows that name what decides, and those that only start one of them, with what they give it.
NAMING = {path for path, text in WORKFLOW_TEXTS.items() if NAMES.search(text)}
STARTERS = callers_of(NAMING, WORKFLOW_TEXTS) - NAMING


def strings_of(path):
    """What a program says to others, and what a workflow runs and says, neither with what it tells of itself."""
    text = (ROOT / path).read_text()
    if not path.endswith(".py"):
        return strings_in(yaml.safe_load(text))
    tree = ast.parse(text)
    alone = {id(it.value) for it in ast.walk(tree) if isinstance(it, ast.Expr)}
    strings = (it for it in ast.walk(tree) if isinstance(it, ast.Constant) and id(it) not in alone)
    return [it.value for it in strings if isinstance(it.value, str)]


def strings_in(value):
    if isinstance(value, dict | list):
        return [one for it in (value.values() if isinstance(value, dict) else value) for one in strings_in(it)]
    return [value] if isinstance(value, str) else []


def named_in(strings, files):
    """The files and the folders that these name: whole, or after what stands before them, as in /contents/ci.json.
    A command that begins with a slash is the file that Claude Code runs for it.
    source: https://code.claude.com/docs/en/slash-commands, "Project commands".
    """
    there = {str(one) for path in files for one in (Path(path), *Path(path).parents)}
    named = set()
    for word in (word for one in strings for word in re.findall(r"[\w./-]+", one.replace("\\", ""))):
        parts = word.strip("/").rstrip(".").split("/")
        ends = ("/".join(parts[at:]) for at in range(len(parts)))
        named |= {next((end for end in ends if end in there - {"."}), None), f".claude/commands{word}.md"} & there
    return named


# What a merge is judged by beside the tables: what the resolver names, and what the review names, which it counts.
# tested_receipt.py decides nothing, and docs/ is where a message sends its reader.
REVIEWED_BY = ".github/workflows/claude-review.yml"
JUDGED_BY = sorted({REVIEWED_BY, *files_of(".github/claude-review")} - {".github/claude-review/tested_receipt.py"})
POLICY = {
    path
    for one in JUDGED_BY
    if one.endswith((".py", ".yml"))
    for path in named_in(strings_of(one), the_files())
    if not path.startswith("docs/")
}


class ListTests(unittest.TestCase):
    def test_whatever_the_merge_is_judged_by_is_on_it(self):
        """A pull request can change one of them while main changes another, and nobody judged the two together."""
        self.assertLessEqual(
            {"ci.json", REVIEWED_BY, "REVIEW.md", "CLAUDE.md", ".claude/commands/review-pr.md", ".github/gate"}
            | {"scripts/ci_review_budget.py", "pnpm-workspace.yaml", "rattle/surface.json", "scripts/lib"},
            POLICY,
        )
        # A folder is, when each file of it is.
        self.assertEqual({it for path in POLICY for it in files_of(path) if not covers(it)}, set())
        # The agents that the command starts, by a name of theirs that is no path.
        self.assertTrue(covers(".claude/agents"))

    def test_whatever_the_owner_merges_by_hand_is_on_it(self):
        judges = resolver()["judges_the_pull_request"]
        by_hand = [path for path in the_files() if judges(path)]
        self.assertIn(".github/workflows/gate-lane.yml", by_hand)
        self.assertEqual([path for path in by_hand if not covers(path)], [])

    def test_a_path_is_found_however_it_is_named(self):
        files = ["ci.json", "docs/a.md", "scripts/a_b.py", ".github/x/y.yml", ".claude/commands/look.md"]
        for text, named in (
            ("/repos/{repository}/contents/ci.json", {"ci.json"}),
            ("python3 -I scripts/a_b.py && x", {"scripts/a_b.py"}),
            ("./scripts/a_b.py", {"scripts/a_b.py"}),
            ("review-config/.github/x/", {".github/x"}),
            (r"\.github/x/y\.yml", {".github/x/y.yml"}),
            ("See docs/a.md.", {"docs/a.md"}),
            ("/look at: 7", {".claude/commands/look.md"}),
            ("scripts", {"scripts"}),
            ("a script, ci-json, my.json and . or /", set()),
        ):
            with self.subTest(text):
                self.assertEqual(named_in([text], files), named)

    def test_what_a_program_tells_of_itself_names_nothing(self):
        said = strings_of(".github/claude-review/low_risk.py")
        self.assertIn("low_risk_files", said)
        self.assertFalse([one for one in said if "Dependabot minor or patch" in one])
        self.assertEqual(strings_in({"a": ["x", {"b": "y", "c": 7}], "d": None}), ["x", "y"])

    def test_every_file_that_names_what_decides_is_on_it(self):
        files = the_files()
        self.assertLessEqual({SURFACE["LIST"], BUILT, *TABLES}, {*files})
        missed = [
            path for path in files if is_missed(path, (ROOT / path).read_text(encoding="utf-8", errors="replace"))
        ]
        self.assertEqual(missed, [BUILT])

    def test_the_bundle_is_held_to_the_files_that_it_is_built_from(self):
        checks = json.loads((ROOT / "delivery-gate.json").read_text())["checks"]
        self.assertIn(["node", "scripts/check-dist-in-sync.mjs", "--rebuild"], [check["command"] for check in checks])
        self.assertIn(BUILT, (ROOT / "scripts/check-dist-in-sync.mjs").read_text())

    def test_a_file_that_names_one_of_them_is_missed(self):
        for text in (
            "rattle/merge_hold",
            *(f"./{Path(table).stem}.js" for table in TABLES),
            "lib/proved_table.py",
            "./proved-table.mjs",
            "../decisions/policy-status.js",
            'run_path("merge_hold.py")',
            "merge_result.py",
            "scripts/lib/surface.py",
            "bash scripts/ci-rattle.sh",
            "rattle_record.py",
            "rattle_export.py",
            "rattle-tools.json",
            "uses: ./.github/workflows/gate-proof.yml",
            "proof-record.yml",
        ):
            with self.subTest(text):
                self.assertTrue(is_missed("scripts/new.py", text))
                for apart in (
                    "docs/new.txt",
                    "README.md",
                    "scripts/tests/new.py",
                    "packages/a/src/a.test.ts",
                    "packages/a/src/__tests__/a.ts",
                    "rattle/new/src/main.rt",
                    ".github/claude-review/merge_hold.py",
                ):
                    self.assertFalse(is_missed(apart, text))
        self.assertFalse(is_missed("scripts/new.py", "a rattlesnake, a table, a merge"))

    def test_it_names_nothing_twice_and_nothing_that_is_not_there(self):
        self.assertEqual(len(set(EVERY)), len(EVERY))
        for part, paths in LISTED.items():
            with self.subTest(part):
                self.assertEqual(paths, sorted(paths))
                self.assertEqual([path for path in paths if not (ROOT / path).exists()], [])

    def test_every_table_is_proved_and_every_program_that_asks_one_names_it(self):
        self.assertEqual(sorted({"rattle", *TABLES} - {"scripts/rattle-record.table.tsv"}), LISTED["proved"])
        self.assertIn("scripts/rattle-record.table.tsv", LISTED["proves"])
        judges = resolver()["judges_the_pull_request"]
        by_hand = {path for path in the_files() if judges(path)}

        def is_asked(path):
            return path in STARTERS or bool({path, *files_of(path)} & (POLICY | by_hand))

        idle = [path for path in LISTED["asks"] if not any(map(NAMES.search, texts_of(path))) and not is_asked(path)]
        self.assertEqual(idle, [])

    def test_every_workflow_that_starts_one_of_the_list_is_on_it(self):
        """What starts it says when, on which commit and with what rights: tested-receipt-pilot.yml does, and names no
        table."""
        self.assertEqual({path for path in STARTERS if not covers(path)}, set())
        self.assertEqual(STARTERS, {".github/workflows/tested-receipt-pilot.yml"})
        started = callers_of([path for path in EVERY if path in WORKFLOW_TEXTS], WORKFLOW_TEXTS)
        self.assertEqual({path for path in started if not covers(path)}, set())

    def test_a_workflow_that_starts_one_through_others_is_found(self):
        def calls(*used):
            return yaml.safe_dump({"jobs": {f"a{number}": {"uses": one} for number, one in enumerate(used)}})

        folder = ".github/workflows"
        texts = {
            f"{folder}/proof.yml": yaml.safe_dump({"jobs": {"a": {"runs-on": "x", "steps": []}}}),
            f"{folder}/one.yml": calls(f"./{folder}/proof.yml"),
            f"{folder}/two.yml": calls("another/server/.github/workflows/x.yml@main", f"{REPO}/{folder}/one.yml@main"),
            f"{folder}/three.yml": calls(f"./{folder}/two.yml"),
            # Two that call each other, and one of another repository that has the name of one of these.
            f"{folder}/round.yml": calls(f"./{folder}/about.yml"),
            f"{folder}/about.yml": calls(f"./{folder}/round.yml"),
            f"{folder}/apart.yml": calls(f"another/server/{folder}/proof.yml@main"),
        }
        self.assertEqual(
            callers_of([f"{folder}/proof.yml"], texts), {f"{folder}/{name}.yml" for name in ("one", "two", "three")}
        )

    def test_what_the_resolver_judges_by_is_on_it(self):
        self.assertEqual([path for path in resolver()["RULE_FILES"] if not all(map(covers, files_of(path)))], [])


class SurfaceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        git(self.root, "init", "--quiet")

    def commit(self, files):
        write(self.root, files)
        git(self.root, "add", "--all")
        git(self.root, "commit", "--quiet", "--allow-empty", "--message", "a commit")
        return git(self.root, "rev-parse", "HEAD").strip()

    def git(self, *arguments):
        return git(self.root, *arguments).encode()

    def test_it_is_the_mode_the_path_and_the_digest_of_each_path_that_is_there(self):
        parts = {"proves": [SURFACE["LIST"]], "proved": ["programs"], "asks": ["asks.py", "a\tb\nc", "gone.py"]}
        commit = self.commit(
            {
                SURFACE["LIST"]: json.dumps(parts),
                "programs/a/b": "b",
                "programs/c": "c",
                "asks.py": "",
                "a\tb\nc": "",
                "other.py": "",
            }
        )

        def digest(path):
            return git(self.root, "rev-parse", f"{commit}:{path}").strip()

        self.assertEqual(
            SURFACE["surface"](self.git, commit),
            [
                [mode, path, digest(path)]
                for mode, path in (
                    ("100644", "a\tb\nc"),
                    ("100644", "asks.py"),
                    ("040000", "programs"),
                    ("100644", SURFACE["LIST"]),
                )
            ],
        )
        self.assertEqual(SURFACE["paths"](self.git, commit, SURFACE["PROOF"]), ["programs", SURFACE["LIST"]])

    def test_it_is_the_same_from_any_folder(self):
        parts = {"proves": [SURFACE["LIST"]], "proved": ["rattle"], "asks": []}
        commit = self.commit({SURFACE["LIST"]: json.dumps(parts), "rattle/a": ""})
        below = SURFACE["rows"](lambda *asked: git(self.root / "rattle", *asked).encode(), commit, ["rattle"])
        self.assertEqual([path for _, path, _ in below], ["rattle"])

    def test_a_folder_opened_by_a_path_below_it_still_says_all_of_it(self):
        parts = {"proves": [SURFACE["LIST"]], "proved": ["rattle"], "asks": []}
        before = self.commit({SURFACE["LIST"]: json.dumps(parts), "rattle/a/b/c": "c", "rattle/d": "d"})
        names = [path for _, path, _ in SURFACE["surface"](self.git, before)]
        self.assertEqual(names, ["rattle/a", "rattle/d", SURFACE["LIST"]])
        for change in ({"rattle/a/b/c": "other"}, {"rattle/new": ""}, {"rattle/d": None}):
            with self.subTest(change):
                self.assertNotEqual(
                    SURFACE["surface"](self.git, self.commit(change)), SURFACE["surface"](self.git, before)
                )


if __name__ == "__main__":
    unittest.main()
