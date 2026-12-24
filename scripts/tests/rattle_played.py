"""scripts/ci-rattle.sh in a repository of its own, with Bazel, Rattle, curl and GitHub replaced.

The repository is a real one, and so is git, but for the three commands that fetch the sources of Rattle.
"""

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

SCRIPTS = Path(__file__).resolve().parents[1]
RATTLE = SCRIPTS.parent / "rattle"
RATTLE_COMMIT = "a" * 40
# What says which files a proof rests on, how it is made, and in which workflow.
SURFACE, WORKFLOW = "rattle/surface.json", ".github/workflows/gate-proof.yml"
PROVES = json.loads((SCRIPTS.parent / SURFACE).read_text())["proves"]
# The programs of the repository that the script plays in, and their tables. The first is the script's own.
RECORD_TABLE = "scripts/rattle-record.table.tsv"
PROGRAMS = {
    "proof_record": RECORD_TABLE,
    "alpha": "packages/alpha/alpha.table.ts",
    "beta_rule": "scripts/beta-rule.table.tsv",
}
TABLES = "rattle/tables.tsv"
# The library that says what printing is.
LIBRARY, PRINTING = "decision_table/BUILD.bazel", "decision_table/specs/Lib.antt"
# What asks a table, in the repositories played here.
ASKS = "packages/alpha/alpha.ts"
# A program that depends on the library of Rattle alone.
BUILD = """load("@rattle//bazel:rules.bzl", "rattle_binary")

rattle_binary(
    name = "{}",
    deps = ["@rattle//library/std"],
)
"""


def a_program(name):
    """The files of a program, but for its sources, whose text is `right`. What it is proved to claim is what each of
    this repository claims."""
    claim = (RATTLE / "proof_record/proofs/Guarantee.antt").read_text()
    proofs = (RATTLE / "proof_record/proofs/Lib.antt").read_text()
    return {
        f"rattle/{name}/src/main.rt": "right\n",
        f"rattle/{name}/BUILD.bazel": BUILD.format(name),
        f"rattle/{name}/proofs/Guarantee.antt": claim.replace(" Rattle.proof_record.", f" Rattle.{name}."),
        f"rattle/{name}/proofs/Lib.antt": f"{proofs.partition('mod Guarantee')[0]}mod Guarantee\n",
    }


def listed(programs):
    return "".join(f"{name}\t{table}\n" for name, table in programs.items())


def surface(*tables, proves=PROVES):
    """The list of what decides, with these tables beside the one of the script. No proof rests on what asks them."""
    return json.dumps({"proves": proves, "proved": ["rattle", *tables], "asks": [ASKS]})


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
  program="bazel-bin/$name/$name"
  mkdir -p "${program%/*}"
  printf '#!/bin/sh\\nenv >> "%s"\\nprintf "%s"\\n' "$BODIES/environment" "${PRINTS:-the table}" > "$program"
  chmod +x "$program"
done
mkdir -p bazel-bin/proof_record
printf '#!/bin/sh\\ncat ../scripts/rattle-record.table.tsv\\n' > bazel-bin/proof_record/proof_record
chmod +x bazel-bin/proof_record/proof_record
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

GIT = f"""#!/usr/bin/env bash
case " $* " in *rattle-upstream*)
  printf 'git %s\\n' "$*" >> "$TOOL_LOG"
  if [ "$1" = init ]; then mkdir -p "${{@: -1}}"; fi
  exit 0 ;;
esac
exec {shutil.which("git")} "$@"
"""

CURL = """#!/usr/bin/env bash
for last; do :; done
while [ "$#" -gt 0 ]; do [ "$1" = --output ] && out="$2"; shift; done
if [ -n "${BODY:-}" ]; then echo "$BODY" > "$out"; else cp "$BODIES/${last##*/}" "$out"; fi
"""

UNAME = """#!/usr/bin/env bash
case "$1" in -s) echo "${SYSTEM:-Linux}" ;; -m) echo "${MACHINE:-x86_64}" ;; esac
"""

# What GitHub has signed is in one file, a list of what `gh attestation verify --format json` gives; without the file,
# gh fails, as it does when there is nothing. A text in it that is `<manifest>` is what the file that was asked about
# says, `<digest>` its digest, and `<no text>` a byte that is none. Nothing is checked here: what gh lets through is
# what the program has to look at.
GH = f"""#!{sys.executable} -I
import hashlib, json, os, sys

with open(os.environ["TOOL_LOG"], "a") as log:
    print("gh", *sys.argv[1:], file=log)
try:
    with open(os.path.join(os.environ["BODIES"], "signed.json")) as held, open(sys.argv[3], "rb") as asked:
        body = asked.read()
        held = json.load(held)
except OSError:
    sys.exit("gh: HTTP 404: Not Found")
known = {{"<manifest>": json.loads(body), "<digest>": hashlib.sha256(body).hexdigest()}}


def told(it):
    if isinstance(it, dict):
        return {{key: told(value) for key, value in it.items()}}
    return [told(one) for one in it] if isinstance(it, list) else known.get(it, it) if isinstance(it, str) else it


sys.stdout.buffer.write(json.dumps(told(held)).encode().replace(b"<no text>", b"\\xff"))
"""

ZSTD = """#!/usr/bin/env bash
while [ "$#" -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done
echo compiler > "$out"
"""


def sha(body):
    return hashlib.sha256(body.encode()).hexdigest()


def the_files():
    """The files of the repository that the script reads."""
    pins = {
        "bazel": {"url": "https://example.test/bazel", "sha256": sha(BAZEL)},
        "rattle": {
            "source": "https://example.test/rattle.git",
            "commit": RATTLE_COMMIT,
            "url": "https://example.test/rattle.zst",
            "sha256": sha("packed"),
        },
        "claim": json.loads((SCRIPTS / "rattle-tools.json").read_text())["claim"],
    }
    own = {name: (SCRIPTS.parent / name).read_text() for name in PROVES}
    return {
        **dict.fromkeys(PROGRAMS.values(), "the table"),
        **own,
        SURFACE: surface(*(table for table in PROGRAMS.values() if table != RECORD_TABLE)),
        "scripts/rattle-tools.json": json.dumps(pins),
        "rattle/weakened/rule.patch": WEAKENING,
        TABLES: listed(PROGRAMS),
        **{f"rattle/{name}": (RATTLE / name).read_text() for name in ("MODULE.bazel", LIBRARY, PRINTING)},
        **{path: body for name in PROGRAMS for path, body in a_program(name).items()},
    }


def write(root, files):
    """A text is a file, a path what a link there points to, and None is nothing."""
    for name, body in files.items():
        (root / name).unlink(missing_ok=True)
        if body is not None:
            (root / name).parent.mkdir(parents=True, exist_ok=True)
        if isinstance(body, Path):
            (root / name).symlink_to(body)
        elif body is not None:
            (root / name).write_bytes(body.encode())


def surroundings():
    """The environment, without this machine's settings of git, a hook's repository, or the run that these tests are
    a stage of."""
    kept = {key: it for key, it in os.environ.items() if not key.startswith(("GITHUB_", "GIT_"))}
    return {**kept, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}


def git(root, *arguments):
    command = ["git", "-C", str(root), "-c", "user.name=a", "-c", "user.email=a@example.test", *arguments]
    return subprocess.run(command, env=surroundings(), check=True, capture_output=True, text=True).stdout


def every_file():
    """The files of this repository, but for what .gitignore names. The gate runs the tests on the files of a commit
    alone, with no repository of git around them: one that knows of none of them lists them all."""
    with tempfile.TemporaryDirectory() as folder:
        git(folder, "init", "--quiet", "--bare")
        at = ["--work-tree", str(RATTLE.parent), "-C", str(RATTLE.parent), "--git-dir", folder]
        listed = git(folder, *at, "ls-files", "-z", "--others", "--exclude-standard")
    return [path for path in listed.split("\0") if path and (RATTLE.parent / path).is_file()]


class Place:
    """A folder with the repository, the tools and what they answer."""

    def __init__(self, folder, files=None, beside=None, modules=None, parent=None, workflow=None):
        """`files` changes the commit and `parent` the one before it, `modules` gives the commit those of other
        repositories and `beside` changes the working tree after it. `workflow` is the text of the workflow that runs
        the proof, where the run has it from."""
        self.folder, self.root = Path(folder).resolve(), Path(folder).resolve() / "repository"
        write(self.root, {**the_files(), **(parent or {})})
        git(self.root, "init", "--quiet")
        git(self.root, "add", "--all")
        git(self.root, "commit", "--quiet", "--message", "main")
        write(self.root, {**dict.fromkeys(parent or {}), **the_files(), **(files or {})})
        # An input may have the mode of a program, 100755.
        (self.root / "scripts/ci-rattle.sh").chmod(0o755)
        git(self.root, "add", "--all")
        for name, commit in (modules or {}).items():
            git(self.root, "update-index", "--add", "--cacheinfo", f"160000,{commit},{name}")
        git(self.root, "commit", "--quiet", "--allow-empty", "--message", "a commit")
        self.commit = git(self.root, "rev-parse", "HEAD").strip()
        write(self.root, beside or {})
        self.workflow = self.folder / "workflow"
        write(self.workflow, {WORKFLOW: workflow or (SCRIPTS.parent / WORKFLOW).read_text()})
        git(self.workflow, "init", "--quiet")
        git(self.workflow, "add", "--all")
        git(self.workflow, "commit", "--quiet", "--message", "the workflow of the run")
        for name in ("bin", "bodies", "scratch", "runner"):
            (self.folder / name).mkdir()
        (self.folder / "bodies/bazel").write_text(BAZEL)
        (self.folder / "bodies/rattle.zst").write_text("packed")
        for name, body in {"git": GIT, "curl": CURL, "gh": GH, "zstd": ZSTD, "uname": UNAME}.items():
            (self.folder / "bin" / name).write_text(body)
            (self.folder / "bin" / name).chmod(0o755)

    def working_tree(self):
        paths = (path for path in self.root.rglob("*") if ".git" not in path.relative_to(self.root).parts)
        return {path: path.read_bytes() for path in paths if path.is_file()}

    def run(self, *command, held=None, **environment):
        """`held` is what GitHub has signed. Gives the process and the calls of the tools."""
        (self.folder / "bodies/signed.json").unlink(missing_ok=True)
        if held is not None:
            (self.folder / "bodies/signed.json").write_text(json.dumps(held))
        log = self.folder / "tools.log"
        log.write_text("")
        # GitHub gives each step a file of its own.
        (self.folder / "output").write_text("")
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            cwd=self.root,
            env={
                **surroundings(),
                "PATH": f"{self.folder / 'bin'}:{os.environ['PATH']}",
                "TMPDIR": str(self.folder / "scratch"),
                "BODIES": str(self.folder / "bodies"),
                "TOOL_LOG": str(log),
                "RUNNER_TEMP": str(self.folder / "runner"),
                "GITHUB_OUTPUT": str(self.folder / "output"),
                **environment,
            },
        )
        return result, log.read_text().splitlines()

    def outputs(self):
        """What the last command gave to the steps after it."""
        return dict(line.split("=", 1) for line in (self.folder / "output").read_text().splitlines())


class Played:
    """What the two steps of a job did, in a place of its own: `name`, then `prove` if no run of main has proved the
    same. `alone` is the script with no argument, which proves whoever has."""

    def __init__(
        self, held=None, alone=False, files=None, beside=None, modules=None, parent=None, workflow=None, **env
    ):
        with tempfile.TemporaryDirectory() as folder:
            place = Place(folder, files, beside, modules, parent, workflow)
            before, rattle = place.working_tree(), place.folder / "runner/rattle"

            def script(*arguments, held=None):
                return place.run("bash", "scripts/ci-rattle.sh", *arguments, held=held, **env)

            named = [] if alone else ["name", str(rattle), str(place.workflow)]
            self.result, self.calls = script(*named, held=held)
            self.commit, self.outputs, self.said = place.commit, place.outputs(), self.result.stderr
            # What the step that runs the programs gave.
            self.given = {}
            if not alone and self.result.returncode == 0 and not self.outputs["run"]:
                self.result, calls = script("prove", str(rattle))
                self.calls += calls
                self.given = place.outputs()
                # It removes what `name` wrote, whatever it says.
                assert not rattle.exists()
            seen = place.folder / "bodies/environment"
            # What the programs found around them.
            self.seen = seen.read_text().splitlines() if seen.exists() else []
            self.left = list((place.folder / "scratch").iterdir())
            self.is_unchanged = before == place.working_tree()


def refusal(**arguments):
    """What the script says when it stops before it fetches, asks, proves or leaves anything."""
    played = Played(**arguments, GITHUB_REPOSITORY="owner/server")
    did = (played.result.returncode, played.calls, played.outputs, played.left)
    assert did == (1, [], {}, []), (did, played.result.stderr)
    return played.result.stderr
