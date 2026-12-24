"""rattle/surface.json, the list of what turns a fact into a decision, against the repository, and what a commit has
of it (scripts/lib/surface.py, docs/design/proved-ci-decisions.md)."""

import ast
from functools import cache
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
from resolver_played import REPO, ROOT, resolver

SURFACE = runpy.run_path(str(ROOT / "scripts/lib/surface.py"))
LISTED = json.loads((ROOT / SURFACE["LIST"]).read_text())
EVERY = [path for part in LISTED.values() for path in part]
TABLES = [line.split("\t")[1] for line in (ROOT / "rattle/tables.tsv").read_text().splitlines()]
# A file that names one of these asks for a decision, reads a table, or says how the proof is made: the programs, a
# table by its name without its last ending, what reads one, what proves and what merges.
# The modules of the server that ask a table for the others: those of a folder `decisions`, and four beside their table.
ASKERS = (r"decisions/[\w-]+", r"(claim-evidence|stated-dependencies|table-findings|text-blocks)\.js")
READERS = (r"proved[-_]table", *ASKERS, "merge_hold", "merge_result", r"lib/surface\.py")
PROVERS = (r"ci-rattle\.sh", r"rattle_(record|export)\.py", r"rattle-tools\.json", r"(gate-proof|proof-record)\.yml")
NAMES = re.compile(
    "|".join(("rattle/", *(re.escape(Path(table).stem) + r"\b" for table in TABLES), *READERS, *PROVERS))
)
# What only tells of them, or tries them.
APART = re.compile(r"docs/.*|.*\.md|scripts/tests/.*|.*\.test\.\w+|.*/__tests__/.*")
# The bundle, and the compiled files of the server that are committed, have the TypeScript of the list in them. The gate
# builds them again from it and refuses others (scripts/check-dist-in-sync.mjs): they can decide nothing that it does
# not. On the list the bundle would hold most pull requests for their other code (docs/design/proved-ci-decisions.md has
# the count).
BUNDLE = "mcp-server/index.js"
BUILT = (BUNDLE, "packages/mcp-server/dist/")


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


def files_of(path):
    return [it for it in the_files() if it == path or it.startswith(f"{path}/")]


@cache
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


@cache
def strings_of(path, text):
    """What a program says to others, what a script runs, or what a workflow runs and says, none with what it tells of
    itself."""
    if path.endswith(".sh"):
        return [line for line in text.splitlines() if not line.lstrip().startswith("#")]
    if not path.endswith(".py"):
        document = yaml.safe_load(text)
        return strings_in(document.get("jobs", document))
    tree = ast.parse(text)
    alone = {id(it.value) for it in ast.walk(tree) if isinstance(it, ast.Expr)}
    strings = (it for it in ast.walk(tree) if isinstance(it, ast.Constant) and id(it) not in alone)
    return [it.value for it in strings if isinstance(it.value, str)]


def strings_in(value):
    if isinstance(value, dict | list):
        return [one for it in (value.values() if isinstance(value, dict) else value) for one in strings_in(it)]
    return [value] if isinstance(value, str) else []


@cache
def folders_of(files):
    return {str(one) for path in files for one in Path(path).parents} - {"."}


# The folder of all the workflows, which is a part of the name of each: alone, it names none.
WORKFLOWS_AT = ".github/workflows"


def named_in(strings, files):
    """The files and the folders that these name: whole, or after what stands before them, as in /contents/ci.json.
    A command that begins with a slash is the file that Claude Code runs for it.
    source: https://code.claude.com/docs/en/slash-commands, "Project commands".
    """
    there = folders_of(frozenset(files)) - {WORKFLOWS_AT} | {*files}
    named = set()
    for word in (word for one in strings for word in re.findall(r"[\w./-]+", one.replace("\\", ""))):
        parts = word.strip("/").rstrip(".").split("/")
        ends = ("/".join(parts[at:]) for at in range(len(parts)))
        named |= {next((end for end in ends if end in there), None), f".claude/commands{word}.md"} & there
    return named


# The review counts for a merge, and this is the bar that it holds a change to. The files that the second part of it
# names are those that it leaves out.
REVIEWED_BY, BAR, LEFT_OUT = ".github/workflows/claude-review.yml", "REVIEW.md", "\n## Do not report\n"
# What the sandbox of the gate is installed from, at the commit whose gate judges. It says no rule, and an update of a
# dependency changes it.
INSTALLED = {"package.json", "packages", "patches", "pnpm-lock.yaml"}
MODULE = re.compile(r"^(?:from|import) (\w+)", re.MULTILINE)
SIBLING = re.compile(r"""\bfrom ["']\./([\w.-]+)["']""")


def taken_by(path, text, files):
    """What a file that decides takes from others, by the names that it writes. A program: its modules, and each file
    that it reads or whose run it believes. A workflow: those that it calls, its actions, and the programs that it
    starts. The review: whatever it names, and the documents of its bar."""
    here = Path(path).parent
    if path.endswith((".py", ".sh")):
        modules = {str(here / f"{one}.py") for one in MODULE.findall(text)} if path.endswith(".py") else set()
        return modules & {*files} | named_in(strings_of(path, text), files) - INSTALLED
    if path.endswith((".mjs", ".mts")):
        return {str(here / one) for one in SIBLING.findall(text)}
    if path == BAR:
        return {one for one in named_in([text.partition(LEFT_OUT)[0]], files) if one.endswith(".md")}
    if not (path.startswith(".github/") and path.endswith((".yml", ".yaml"))):
        return set()
    named = named_in(strings_of(path, text), files)
    if path == REVIEWED_BY:
        return named
    actions = {it for one in named for it in (f"{one}/action.yml", f"{one}/action.yaml")}
    return calls_of(text) | actions & {*files} | {one for one in named if one.endswith((".py", ".sh", ".mjs"))}


def deciding(texts, judges):
    """The files that decide, of all these with their texts: each table, each file that names one, a reader or a
    program, or that judges the pull request that changes it; each workflow that calls one of them; and what each
    takes from others, however far."""
    apart = {path for path in texts if APART.fullmatch(path)}
    workflows = {path: text for path, text in texts.items() if path.startswith(".github/workflows/")}
    found = {path for path, text in texts.items() if judges(path) or path not in apart and NAMES.search(text)}
    found |= {*TABLES} & {*texts}
    told = {}
    while True:
        for path in found - {*told}:
            taken = taken_by(path, texts[path], texts)
            told[path] = {it for it in texts for one in taken if it == one or it.startswith(f"{one}/")}
        # A document is one of them when the review or its bar names it, and a test never is.
        documents = {it for path in (REVIEWED_BY, BAR) for it in told.get(path, ()) if it.endswith(".md")}
        more = callers_of(found, workflows) | set().union(*told.values()) - apart | documents
        if more <= found:
            return found
        found |= more


TEXTS = {path: (ROOT / path).read_text(encoding="utf-8", errors="replace") for path in the_files()}
JUDGES = resolver()["judges_the_pull_request"]


class ListTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.deciding = deciding(TEXTS, JUDGES)

    def test_every_file_that_decides_is_on_it_and_no_other(self):
        """A pull request can change one of them while main changes another, and nobody judged the two together."""
        self.assertEqual([path for path in self.deciding if not covers(path) and not path.startswith(BUILT)], [])
        idle = [one for one in EVERY if not {it for it in self.deciding if it == one or it.startswith(f"{one}/")}]
        self.assertEqual(idle, [])

    def test_what_a_merge_is_judged_by_decides(self):
        for path in (
            # Which files an update may change without a review, and what the gate of main reads.
            *("ci.json", "delivery-gate.json", "scripts/gate/gate.mjs", "scripts/gate/gate-lib.mjs"),
            *(".github/gate/judge.sh", ".github/gate/linux-host/action.yml", ".github/workflows/gate-lane.yml"),
            # The review, whose run the resolver believes, with its command, its bar and its budget.
            *(REVIEWED_BY, BAR, "CLAUDE.md", ".claude/commands/review-pr.md", "scripts/ci_review_budget.py"),
            *("CONTRIBUTING.md", "docs/agent-guidance.md", "docs/ASSURANCE-CASE.md"),
            # Who starts the proof of the tested receipt, and names no table.
            ".github/workflows/tested-receipt-pilot.yml",
        ):
            with self.subTest(path):
                self.assertIn(path, self.deciding)
        # The command starts these by a name that is no path.
        self.assertTrue(covers(".claude/agents"))

    def test_whatever_the_owner_merges_by_hand_decides(self):
        by_hand = {path for path in TEXTS if JUDGES(path)}
        self.assertIn(".github/workflows/gate-lane.yml", by_hand)
        self.assertLessEqual(by_hand, self.deciding)

    def test_a_new_file_that_decides_is_found(self):
        flows, judge = ".github/workflows", ".github/claude-review"

        def also(path, more):
            return {path: f"{TEXTS[path]}\n{more}\n"}

        def calls(used):
            return yaml.safe_dump({"jobs": {"a": {"uses": used}}})

        def runs(*steps):
            return yaml.safe_dump({"jobs": {"a": {"steps": list(steps)}}})

        cases = {
            "a workflow that calls one, through others": {
                f"{flows}/new.yml": calls(f"./{flows}/pipeline.yml"),
                f"{flows}/newer.yml": calls(f"{REPO}/{flows}/new.yml@main"),
            },
            "a policy that the resolver reads": also(f"{judge}/low_risk.py", 'MORE = "policy.json"')
            | {"policy.json": "{}"},
            "a module of the resolver, and what that loads": also(f"{judge}/low_risk.py", "import first")
            | {f"{judge}/first.py": "from second import it", f"{judge}/second.py": ""},
            "a workflow whose run it believes, and what that starts": also(
                f"{judge}/low_risk.py", f'MORE = "{flows}/new.yml"'
            )
            | {f"{flows}/new.yml": runs({"run": "bash scripts/new.sh"}), "scripts/new.sh": ". scripts/lib/new.sh"}
            | {"scripts/lib/new.sh": ""},
            "a workflow that one calls, with its action": {
                f"{flows}/gate-lane.yml": runs({"uses": "./.github/actions/new"}),
                ".github/actions/new/action.yml": "runs: {using: composite, steps: [{run: python3 scripts/new.py}]}",
                "scripts/new.py": "",
            },
            "a module of the gate": also("scripts/gate/gate-lib.mjs", 'import { it } from "./new.mjs";')
            | {"scripts/gate/new.mjs": ""},
            "a document that the bar of the review names": {
                BAR: "By `docs/new.md`.\n\n## Do not report\n\n`docs/newer.md`\n",
                "docs/new.md": "",
            },
        }
        for name, texts in cases.items():
            with self.subTest(name):
                self.assertEqual({*texts} - deciding(TEXTS | texts, JUDGES), set())

    def test_a_file_that_decides_nothing_is_not(self):
        texts = {
            ".github/workflows/new.yml": yaml.safe_dump({"jobs": {"a": {"steps": [{"run": "node scripts/new.mjs"}]}}}),
            "scripts/new.mjs": 'import { it } from "./newer.mjs";',
            "scripts/newer.mjs": "",
            "scripts/new.py": "# It is started beside scripts/ci_review_budget.py\n",
            "docs/newer.md": "What rattle/merge_hold decides, and .github/claude-review/resolver.py asks.",
            BAR: "By `CLAUDE.md`.\n\n## Do not report\n\n`docs/newer.md`\n",
            "scripts/tests/new.py": "import merge_result",
        }
        self.assertEqual({*texts} & deciding(TEXTS | texts, JUDGES), {BAR})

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
        said = strings_of(path := ".github/claude-review/low_risk.py", TEXTS[path])
        self.assertIn("low_risk_files", said)
        self.assertFalse([one for one in said if "Dependabot minor or patch" in one])
        self.assertEqual(strings_in({"a": ["x", {"b": "y", "c": 7}], "d": None}), ["x", "y"])
        # A change of these files starts it: that is no use of them.
        workflow = "on: {push: {paths: [ci.json]}}\njobs: {a: {steps: [{run: ls REVIEW.md}]}}"
        self.assertEqual(strings_of("a.yml", workflow), ["ls REVIEW.md"])
        self.assertEqual(strings_of("a.sh", "# ci.json\n  # REVIEW.md\nls\n"), ["ls"])

    def test_every_file_that_names_what_decides_is_on_it(self):
        self.assertLessEqual({SURFACE["LIST"], BUNDLE, *TABLES}, {*TEXTS})
        missed = [path for path, text in TEXTS.items() if is_missed(path, text)]
        self.assertIn(BUNDLE, missed)
        self.assertEqual([path for path in missed if not path.startswith(BUILT)], [])

    def test_the_bundle_is_held_to_the_files_that_it_is_built_from(self):
        checks = json.loads((ROOT / "delivery-gate.json").read_text())["checks"]
        self.assertIn(["node", "scripts/check-dist-in-sync.mjs", "--rebuild"], [check["command"] for check in checks])
        self.assertIn(BUNDLE, (ROOT / "scripts/check-dist-in-sync.mjs").read_text())

    def test_a_file_that_names_one_of_them_is_missed(self):
        for text in (
            "rattle/merge_hold",
            *(f"./{Path(table).stem}.js" for table in TABLES),
            "lib/proved_table.py",
            "./proved-table.mjs",
            "../decisions/verification-policy.js",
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

    def test_every_table_is_proved(self):
        self.assertEqual(sorted({"rattle", *TABLES} - {"scripts/rattle-record.table.tsv"}), LISTED["proved"])
        self.assertIn("scripts/rattle-record.table.tsv", LISTED["proves"])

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
