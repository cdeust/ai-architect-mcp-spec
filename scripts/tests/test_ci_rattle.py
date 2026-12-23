"""scripts/ci-rattle.sh with Bazel, Rattle, git, curl and GitHub replaced (docs/design/proved-ci-decisions.md).

The real proof takes minutes and runs in `gate-linux-proofs` and in `regression`. Here a stand-in
for Bazel plays each answer the script must act on, so that a script which
ignores a failed proof, a table that differs, a checker that accepts a weakened
program or a record that a pull request left fails a test. Nothing is fetched.
"""

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
COMMIT = "a" * 40
# The programs of the repository that the script plays in, and their tables.
PROGRAMS = {"alpha": "packages/alpha/alpha.table.ts", "beta_rule": "scripts/beta-rule.table.tsv"}
TABLES = "rattle/tables.tsv"


def listed(programs):
    return "".join(f"{name}\t{table}\n" for name, table in programs.items())


# Bazel's three answers: the build of the workspace, the build of the weakened
# one, and the shutdown. PROOF and WEAKENED choose how each build ends.
BAZEL = """#!/usr/bin/env bash
printf 'bazel %s\\n' "$*" >> "$TOOL_LOG"
case " $* " in *" shutdown "*) exit 0 ;; esac
if [ ! -x ../build/rattle-upstream/rattle/build/rattle ]; then echo "no compiler" >&2; exit 7; fi
refuse() {
  for name; do
    echo "Checking the theorem of //$name:$name failed: (Exit 1)"
    echo "  --> $name/${AT:-src/main.rt}:1:1"
  done >&2
  exit 1
}
if grep -q wrong */src/main.rt; then
  case "${WEAKENED:-refused}" in
    refused) refuse alpha beta_rule ;;
    partly) refuse alpha ;;
    accepted) exit 0 ;;
    crashes) echo "error: no space left on device" >&2; exit 1 ;;
  esac
fi
if [ "${PROOF:-holds}" = fails ]; then refuse alpha; fi
for name in alpha beta_rule; do
  mkdir -p "bazel-bin/$name"
  printf '#!/bin/sh\\nprintf "%s"\\n' "${PRINTS:-the table}" > "bazel-bin/$name/$name"
  chmod +x "bazel-bin/$name/$name"
done
"""

WEAKENING = """Every program is wrong.

Refused: alpha/src/main.rt
Refused: beta_rule/src/main.rt

--- a/alpha/src/main.rt
+++ b/alpha/src/main.rt
@@ -1 +1 @@
-right
+wrong
--- a/beta_rule/src/main.rt
+++ b/beta_rule/src/main.rt
@@ -1 +1 @@
-right
+wrong
"""

GIT = """#!/usr/bin/env bash
printf 'git %s\\n' "$*" >> "$TOOL_LOG"
if [ "$1" = init ]; then mkdir -p "${@: -1}"; fi
if [ "$3" = ls-files ]; then cd "$2" && find . -name "${@: -1}" | cut -c 3-; fi
"""

CURL = """#!/usr/bin/env bash
for last; do :; done
while [ "$#" -gt 0 ]; do [ "$1" = --output ] && out="$2"; shift; done
if [ -n "${BODY:-}" ]; then echo "$BODY" > "$out"; else cp "$BODIES/${last##*/}" "$out"; fi
"""

UNAME = """#!/usr/bin/env bash
case "$1" in -s) echo "${SYSTEM:-Linux}" ;; -m) echo "${MACHINE:-x86_64}" ;; esac
"""

# GitHub's answers are files, so that the script's own filter reads them.
GH = """#!/usr/bin/env bash
printf 'gh %s %s\\n' "$1" "$2" >> "$TOOL_LOG"
[ "$1 $3" = "api --jq" ] || exit 9
case "$2" in
  repos/owner/server/actions/artifacts\\?name=*) body=artifacts ;;
  repos/owner/server/actions/runs/*) body="run-${2##*/}" ;;
esac
exec jq -r "$4" "$BODIES/$body.json"
"""

ZSTD = """#!/usr/bin/env bash
while [ "$#" -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done
echo compiler > "$out"
"""


def sha(body):
    return hashlib.sha256(body.encode()).hexdigest()


def write_repository(root):
    """The files of the repository that the script reads, with two programs."""
    for script in ("ci-rattle.sh", "lib/pinned-fetch.sh"):
        (root / "scripts" / script).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(SCRIPTS / script, root / "scripts" / script)
    pins = {
        "bazel": {"url": "https://example.test/bazel", "sha256": sha(BAZEL)},
        "rattle": {
            "source": "https://example.test/rattle.git",
            "commit": COMMIT,
            "url": "https://example.test/rattle.zst",
            "sha256": sha("packed"),
        },
    }
    files = {
        "scripts/rattle-tools.json": json.dumps(pins),
        "rattle/weakened/rule.patch": WEAKENING,
        TABLES: listed(PROGRAMS),
    }
    for name, table in PROGRAMS.items():
        files[f"rattle/{name}/src/main.rt"] = "right\n"
        files[table] = "the table"
    for name, body in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(body)


class Played:
    """What one run of the script did."""

    def __init__(self, files=None, artifacts=None, runs=None, **environment):
        """`files` changes the repository, a None there removes a file."""
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            root = folder / "repository"
            write_repository(root)
            for name, body in (files or {}).items():
                (root / name).unlink(missing_ok=True)
                if body is not None:
                    (root / name).parent.mkdir(parents=True, exist_ok=True)
                    (root / name).write_text(body)
            sources = {path: path.read_text() for path in root.rglob("*") if path.is_file()}
            for name in ("bin", "bodies", "scratch", "runner"):
                (folder / name).mkdir()
            self.write_answers(folder / "bodies", artifacts, runs or {})
            tools = {"git": GIT, "curl": CURL, "gh": GH, "zstd": ZSTD, "uname": UNAME}
            for name, body in tools.items():
                (folder / "bin" / name).write_text(body)
                (folder / "bin" / name).chmod(0o755)
            self.run(folder, environment)
            self.left = list((folder / "scratch").iterdir())
            self.is_unchanged = sources == {path: path.read_text() for path in sources}

    @staticmethod
    def write_answers(bodies, artifacts, runs):
        (bodies / "bazel").write_text(BAZEL)
        (bodies / "rattle.zst").write_text("packed")
        if artifacts is not None:
            (bodies / "artifacts.json").write_text(json.dumps({"artifacts": artifacts}))
        for number, event in runs.items():
            (bodies / f"run-{number}.json").write_text(json.dumps({"event": event}))

    def run(self, folder, environment):
        # This test runs in the stage that it is about: nothing of that run's reaches the script.
        inherited = {key: it for key, it in os.environ.items() if not key.startswith("GITHUB_")}
        log, output = folder / "tools.log", folder / "output"
        self.result = subprocess.run(
            ["bash", str(folder / "repository/scripts/ci-rattle.sh")],
            capture_output=True,
            text=True,
            env={
                **inherited,
                "PATH": f"{folder / 'bin'}:{os.environ['PATH']}",
                "TMPDIR": str(folder / "scratch"),
                "BODIES": str(folder / "bodies"),
                "TOOL_LOG": str(log),
                "RUNNER_TEMP": str(folder / "runner"),
                "GITHUB_OUTPUT": str(output),
                **environment,
            },
        )
        self.calls = log.read_text().splitlines() if log.exists() else []
        self.output = output.read_text() if output.exists() else ""
        self.kept = {path.name: path.read_text() for path in (folder / "runner").iterdir()}


class ProofScriptTests(unittest.TestCase):
    def test_proved_programs_that_print_their_tables_pass(self):
        played = Played()
        self.assertEqual(played.result.returncode, 0, played.result.stderr)
        self.assertIn("every table compared, every weakened set refused", played.result.stdout)
        self.assertTrue(any(COMMIT in call and "fetch" in call for call in played.calls))
        self.assertEqual(
            [call.split()[2] for call in played.calls if call.startswith("bazel")],
            ["build", "build", "shutdown"],
        )
        builds = [call for call in played.calls if " build " in call]
        self.assertTrue(all("--lockfile_mode=error" in call for call in builds))
        self.assertEqual(played.left, [])
        self.assertTrue(played.is_unchanged)

    def test_every_other_answer_stops_the_stage(self):
        patch, source = "rattle/weakened/rule.patch", "rattle/beta_rule/src/main.rt"
        unnamed = WEAKENING.replace("Refused", "Changed")
        cases = {
            "a proof fails": ({"PROOF": "fails"}, "Checking the theorem"),
            "a table differs": ({"PRINTS": "another table"}, "commit its output"),
            "a table has no program": ({"files": {"packages/gamma.table.ts": ""}}, "gamma.table.ts"),
            "a program has no table": ({"files": {PROGRAMS["beta_rule"]: None}}, "beta-rule"),
            "a program is not listed": ({"files": {"rattle/delta/src/main.rt": ""}}, "delta"),
            "a program listed is not there": ({"files": {TABLES: listed({**PROGRAMS, "epsilon": "a"})}}, "epsilon"),
            "a table is listed twice": ({"files": {TABLES: listed({**PROGRAMS, "beta_rule": PROGRAMS["alpha"]})}}, "says"),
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
                self.assertEqual((played.left, played.output, played.kept), ([], "", {}))


def artifact(run, branch="main", repository=1, expired=False):
    origin = {"id": run, "head_branch": branch, "repository_id": 1}
    origin["head_repository_id"] = repository
    return {"expired": expired, "workflow_run": origin}


class RecordTests(unittest.TestCase):
    """What lets a run take the proof of an earlier one."""

    ON_GITHUB = {"GITHUB_REPOSITORY": "owner/server", "GITHUB_SHA": COMMIT}

    def test_a_run_names_the_record_of_what_it_proved(self):
        played = Played(artifacts=[], **self.ON_GITHUB)
        self.assertEqual(played.result.returncode, 0, played.result.stderr)
        self.assertRegex(played.output, r"^record=rattle-proof-[0-9a-f]{64}\n$")
        record = played.output.strip().removeprefix("record=")
        self.assertEqual(played.kept, {"record.txt": f"{record}: proved at {COMMIT}\n"})
        asked = [call for call in played.calls if call.startswith("gh")]
        self.assertEqual(asked, [f"gh api repos/owner/server/actions/artifacts?name={record}"])

    def test_what_a_run_on_main_proved_is_not_proved_again(self):
        for event in ("push", "workflow_run"):
            with self.subTest(event):
                found = [artifact(6, branch="a-branch"), artifact(7)]
                played = Played(artifacts=found, runs={7: event}, **self.ON_GITHUB)
                self.assertEqual(played.result.returncode, 0, played.result.stderr)
                self.assertIn("a run on main has proved these very files", played.result.stdout)
                # GitHub is asked, and git for the tables of the repository: nothing is fetched, built or run.
                asked = [call for call in played.calls if not re.match(r"gh |git -C \S+ ls-files ", call)]
                self.assertEqual(asked, [])
                self.assertEqual(played.output, "")

    def test_no_other_record_counts(self):
        cases = {
            "there is none": {"artifacts": []},
            "a branch left it": {"artifacts": [artifact(7, branch="a-branch")]},
            "the main of a fork left it": {"artifacts": [artifact(7, repository=2)]},
            "a pull request from main left it": {
                "artifacts": [artifact(7)],
                "runs": {7: "pull_request"},
            },
            "it has expired": {"artifacts": [artifact(7, expired=True)], "runs": {7: "push"}},
            "GitHub doesn't know the run": {"artifacts": [artifact(7)]},
            "GitHub doesn't answer": {},
        }
        for name, answers in cases.items():
            with self.subTest(name):
                played = Played(**answers, **self.ON_GITHUB)
                self.assertEqual(played.result.returncode, 0, played.result.stderr)
                self.assertIn("every program proved", played.result.stdout)

    def test_each_file_that_can_change_the_answer_changes_the_record(self):
        script = (SCRIPTS / "ci-rattle.sh").read_text() + "# another\n"
        fetch = (SCRIPTS / "lib/pinned-fetch.sh").read_text() + "# another\n"
        changes = {
            "nothing": {},
            "another file": {"packages/alpha/alpha.ts": "export {};"},
            "a source": {"rattle/alpha/proofs/Lib.antt": "-- another"},
            "a name": {"rattle/alpha/proofs/Other.antt": "-- another"},
            "a weakened set": {"rattle/weakened/rule.patch": f"Also {WEAKENING}"},
            "a table": dict.fromkeys(PROGRAMS.values(), "another"),
            "the place of a table": {
                PROGRAMS["alpha"]: None,
                "packages/other.table.ts": "the table",
                TABLES: listed({**PROGRAMS, "alpha": "packages/other.table.ts"}),
            },
            "the script": {"scripts/ci-rattle.sh": script},
            "what it fetches with": {"scripts/lib/pinned-fetch.sh": fetch},
        }
        records = {}
        for name, files in changes.items():
            prints = {"PRINTS": "another"} if name == "a table" else {}
            played = Played(files=files, **prints)
            self.assertEqual(played.result.returncode, 0, played.result.stderr)
            records[name] = played.output
        self.assertEqual(records.pop("another file"), records["nothing"])
        self.assertEqual(len(set(records.values())), len(changes) - 1)

    def test_only_a_run_on_main_uploads_the_record(self):
        for name in ("pipeline", "pipeline-post-merge"):
            with self.subTest(name):
                text = (ROOT / f".github/workflows/{name}.yml").read_text()
                self.assertEqual(text.count("steps.regression.outputs.record }}"), 1)
                job = yaml.safe_load(text)["jobs"]["regression"]
                self.assertEqual(job["permissions"], {"contents": "read", "actions": "read"})
                command = next(it for it in job["steps"] if it.get("id") == "regression")
                upload = next(it for it in job["steps"] if it.get("name") == "Keep the record of a long check")
                self.assertEqual(command["env"]["GH_TOKEN"], "${{ github.token }}")
                self.assertEqual(
                    upload["if"],
                    "github.ref == 'refs/heads/main' && steps.regression.outputs.record != ''",
                )
                self.assertEqual(upload["with"]["path"], "${{ runner.temp }}/record.txt")

    def test_the_decisions_are_proved_on_the_commit_that_is_judged(self):
        job = yaml.safe_load((ROOT / ".github/workflows/gate.yml").read_text())["jobs"]["gate-linux-proofs"]
        # No condition and no producer before it: nothing leaves it out.
        self.assertEqual(sorted(job), ["name", "permissions", "runs-on", "steps", "timeout-minutes"])
        self.assertEqual(job["permissions"], {"contents": "read", "actions": "read"})
        checkout, prove = job["steps"]
        # The commit of the event, whole: no `ref`, no part of the tree.
        self.assertRegex(checkout["uses"], r"^actions/checkout@[0-9a-f]{40}$")
        self.assertEqual(checkout["with"], {"persist-credentials": False})
        self.assertEqual({key: prove[key] for key in prove if key != "name"},
                         {"env": {"GH_TOKEN": "${{ github.token }}"}, "run": "bash scripts/ci-rattle.sh"})

    def test_only_the_pipeline_of_a_pull_request_leaves_the_proof_to_the_gate(self):
        """The run after a merge and the tested receipt prove for themselves."""
        workflows = ROOT / ".github/workflows"
        named = {path.name: path.read_text().count("gate-linux-proofs' || ''") for path in workflows.glob("*.yml")}
        self.assertEqual({name: count for name, count in named.items() if count}, {"pipeline.yml": 1})
        self.assertIn("PROVED_BY: ${{ github.event_name == 'pull_request' && 'gate-linux-proofs' || '' }}\n",
                      (workflows / "pipeline.yml").read_text())
        [prove] = re.findall(r"\{ [^{}]*scripts/ci-rattle\.sh; \}", json.loads((ROOT / "ci.json").read_text())["regression"])
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / "scripts").mkdir()
            (Path(folder) / "scripts/ci-rattle.sh").write_text("echo proved\n")
            for by, said in (("gate-linux-proofs", ""), ("", "proved\n"), ("another", "proved\n"), (None, "proved\n")):
                with self.subTest(by):
                    env = {"PATH": os.environ["PATH"], **({} if by is None else {"PROVED_BY": by})}
                    run = subprocess.run(["bash", "-eo", "pipefail", "-c", prove], cwd=folder, env=env,
                                         capture_output=True, text=True, check=True)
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
