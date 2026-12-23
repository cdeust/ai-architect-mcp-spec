"""What the commit gives scripts/ci-rattle.sh to be proved.

  rattle_export.py <folder>   writes there each file that rattle/surface.json says a proof rests on, as git
                              holds it at HEAD, or refuses the commit and names every file at fault

The proof is that of a commit: what it is made from is written from the blobs that git names, so that no attribute,
filter or file beside the commit comes between the two. Each check goes over every file and gives what it finds at
fault. Whether the commit is proved then is in rattle-record.table.tsv, which a proved program printed
(rattle/proof_record, docs/design/proved-ci-decisions.md): it is, exactly when no check found anything.

Only the standard library, and always `python3 -I`: without it, Python imports a file of the working directory first.
"""

from __future__ import annotations

import hashlib
import json
import re
import runpy
import subprocess
import sys
from collections import Counter
from collections.abc import Iterable, Iterator
from functools import partial
from pathlib import Path
from typing import NamedTuple

HERE = Path(__file__).resolve().parent
PROVED = runpy.run_path(str(HERE / "lib/proved_table.py"))["ProvedTable"](HERE / "rattle-record.table.tsv")
SURFACE = runpy.run_path(str(HERE / "lib/surface.py"))

PROGRAMS = "rattle/"
WEAKENED = "rattle/weakened/"
TABLES = "rattle/tables.tsv"
TOOLS = "scripts/rattle-tools.json"
SOURCES = (".rt", ".antt")

# All that rattle/ may hold. Bazel reads a file of another name for itself, `.bazelrc` or a rule in a `.bzl`.
KNOWN = re.compile(
    r"rattle/(\.bazelversion|MODULE\.bazel|MODULE\.bazel\.lock|surface\.json|tables\.tsv|weakened/[\w-]+\.patch"
    r"|[a-z][a-z0-9_]*/(BUILD\.bazel|src/[\w/]+\.rt|(specs|proofs)/[\w/]+\.antt))"
)
# Where the rules come from: the sources of Rattle that ci-rattle.sh fetches.
MODULE = """\
bazel_dep(name = "rattle")
local_path_override(
    module_name = "rattle",
    path = "../build/rattle-upstream/rattle",
)
"""

# What TOOLS pins: each part of the toolchain with its source and its digest, and what each program is proved to claim.
ADDRESS, COMMIT, DIGEST = (re.compile(it) for it in (r"https://\S+", "[0-9a-f]{40}", "[0-9a-f]{64}"))
PINS = {
    "bazel url": ADDRESS,
    "bazel sha256": DIGEST,
    "rattle source": ADDRESS,
    "rattle commit": COMMIT,
    "rattle url": ADDRESS,
    "rattle sha256": DIGEST,
    "claim program": DIGEST,
    "claim printing": DIGEST,
}

# A program is proved to keep the claim of its own proofs, so that text is held: it writes its table on the
# standard output, and makes no other call to the system. TOOLS has the SHA-256 of the claim, with `<program>`
# for the name, which no source can hold, and of the text that defines printing.
# The proofs of a program begin with these lines, without which nothing would check its claim.
CLAIM = "rattle/{}/proofs/Guarantee.antt"
PRINTING = "rattle/decision_table/specs/Lib.antt"
PROOFS = """\
from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where

mod Guarantee
"""


class Fault(NamedTuple):
    path: str
    why: str


def git(*arguments: str) -> bytes:
    return subprocess.run(["git", "--literal-pathspecs", *arguments], capture_output=True, check=True).stdout


def named() -> list[str]:
    """The paths that the list of the commit says a proof rests on."""
    try:
        return SURFACE["paths"](git, "HEAD", SURFACE["PROOF"])
    except (subprocess.CalledProcessError, ValueError) as error:
        sys.exit(f"rattle: nothing says what the proof of the commit rests on. {error}")


class Commit:
    """What HEAD has of the paths that its list says a proof rests on, each file under those that are folders."""

    def __init__(self) -> None:
        self.named = named()
        self.entries: list[list[str]] = SURFACE["rows"](git, "HEAD", self.named, "-r")
        # A link and a commit of another repository are no file. `only_files` refuses them.
        self.files = {
            path: git("cat-file", "blob", blob) for mode, path, blob in self.entries if mode.startswith("100")
        }
        self.programs = {path.split("/")[1] for path in self.files if re.fullmatch(r"rattle/\w+/src/main\.rt", path)}

    def text(self, path: str) -> str:
        return self.files.get(path, b"").decode(errors="replace")

    def under(self, folder: str) -> list[str]:
        return sorted(path for path in self.files if path.startswith(folder))


def only_files(commit: Commit) -> Iterator[Fault]:
    for mode, path, _ in commit.entries:
        if PROVED.answer("entry", mode == "100644", mode == "100755") != "counted":
            yield Fault(path, f"has the mode {mode}: an input of the proof is a file")


def none_missing(commit: Commit) -> Iterator[Fault]:
    here = [f"{path}/" for _, path, _ in commit.entries]
    for path in commit.named:
        if not any(it.startswith(f"{path}/") for it in here):
            yield Fault(path, f"is in {SURFACE['LIST']}, and the commit has none")


def is_committed(commit: Commit) -> Iterator[Fault]:
    status = ("status", "--porcelain", "--no-renames", "--untracked-files=all", "-z", "--", *commit.named)
    for row in git(*status).decode().split("\0")[:-1]:
        yield Fault(row[3:], "is not here what it is in the commit: the proof is that of the commit")


def only_known(commit: Commit) -> Iterator[Fault]:
    for path in commit.under(PROGRAMS):
        if not KNOWN.fullmatch(path):
            yield Fault(path, f"is no part of a program, a proof or a weakened set, which {PROGRAMS} is for")


def tables_match(commit: Commit) -> Iterator[Fault]:
    """Each program has its table and each table its program, on one row. Every file named *.table.* is a table."""
    listed = [row.partition("\t")[::2] for row in commit.text(TABLES).split("\n") if row]
    programs, tables = Counter(name for name, _ in listed), Counter(table for _, table in listed)
    committed = {path for _, path, _ in SURFACE["rows"](git, "HEAD", [], "-r") if ".table." in path}
    for name in sorted({*programs, *commit.programs}):
        if programs[name] != 1 or name not in commit.programs:
            is_there = "a" if name in commit.programs else "no"
            yield Fault(f"{PROGRAMS}{name}", f"is {is_there} program, and has {programs[name]} rows in {TABLES}")
    for path in sorted({*tables, *committed}):
        if tables[path] != 1 or path not in committed:
            is_there = "a" if path in committed else "no"
            yield Fault(path, f"is {is_there} table of the commit, and has {tables[path]} rows in {TABLES}")
        elif path not in commit.files:
            yield Fault(path, f"is a table that {SURFACE['LIST']} does not name")


def build_file(name: str, is_program: bool, crates: Iterable[str]) -> str:
    """The BUILD.bazel of a crate with nothing but its name and what it depends on. The rules of Rattle take more:
    `proved = False`, `unproved` or `axioms` leave a part of the proof out."""
    rule = "rattle_binary" if is_program else "rattle_library"
    visibility = [] if is_program else ['    visibility = ["//visibility:public"],']
    deps = [*(f'"//{it}"' for it in sorted(crates)), '"@rattle//library/std"']
    listed = [f"    deps = [{deps[0]}],"]
    if len(deps) > 1:
        listed = ["    deps = [", *(f"        {it}," for it in deps), "    ],"]
    head = [f'load("@rattle//bazel:rules.bzl", "{rule}")', "", f"{rule}(", f'    name = "{name}",']
    return "\n".join([*head, *visibility, *listed, ")", ""])


def builds_prove(commit: Commit) -> Iterator[Fault]:
    crates = {path.split("/")[1] for path in commit.under(PROGRAMS) if path.endswith((*SOURCES, "/BUILD.bazel"))}
    expected = {f"{PROGRAMS}MODULE.bazel": MODULE}
    for name in crates:
        path = f"{PROGRAMS}{name}/BUILD.bazel"
        needs = (it for it in crates - commit.programs if f'"//{it}"' in commit.text(path))
        expected[path] = build_file(name, name in commit.programs, needs)
    for path, text in sorted(expected.items()):
        if commit.files.get(path) != text.encode():
            yield Fault(path, f"is not what proves the programs. This is:\n{text}")


def pins_of(commit: Commit) -> dict[str, str]:
    """What TOOLS says, by the two names that lead to it."""
    try:
        said = json.loads(commit.text(TOOLS))
    except ValueError:
        return {}
    parts = said.items() if isinstance(said, dict) else ()
    return {f"{part} {it}": str(held[it]) for part, held in parts if isinstance(held, dict) for it in held}


def tools_pinned(commit: Commit) -> Iterator[Fault]:
    pins = pins_of(commit)
    for name, form in PINS.items():
        if not form.fullmatch(pins.get(name, "")):
            yield Fault(TOOLS, f"has no {name} that is one")


def claims_print(commit: Commit) -> Iterator[Fault]:
    """A program runs once it is proved. Proved to keep a weaker claim, it could do anything here."""
    pins = pins_of(commit)
    texts = {PRINTING: (commit.text(PRINTING), "claim printing")}
    for name in sorted(commit.programs):
        path, proofs = CLAIM.format(name), f"{PROGRAMS}{name}/proofs/Lib.antt"
        texts[path] = (commit.text(path).replace(f" Rattle.{name}.", " Rattle.<program>."), "claim program")
        if not commit.text(proofs).startswith(PROOFS):
            yield Fault(proofs, f"doesn't check the claim of its program. It begins with:\n{PROOFS}")
    for path, (text, pin) in texts.items():
        if hashlib.sha256(text.encode()).hexdigest() != pins.get(pin):
            yield Fault(path, f"is not the claim of {TOOLS}: a program prints its table, and no more")


def weaken_sources(commit: Commit, folder: Path) -> Iterator[Fault]:
    """A weakened set changes sources that the commit has, and nothing that decides how they are built, and says which
    of them the checker must refuse. `git apply` says here what it would do, and does nothing."""
    sources = {path.removeprefix(PROGRAMS) for path in commit.under(PROGRAMS) if path.endswith(SOURCES)}
    sets = commit.under(WEAKENED)
    if not sets:
        yield Fault(WEAKENED, "has no weakened set: nothing would show that the checker refuses one")
    for path in sets:
        apply = ("-C", str(folder / PROGRAMS), "apply")
        try:
            rows = git(*apply, "--numstat", "-z", str(folder / path)).decode().split("\0")
            # A file that is made, removed or renamed, or that gets another mode.
            made = git(*apply, "--summary", str(folder / path)).decode()
        except subprocess.CalledProcessError as error:
            yield Fault(path, f"is no change that git reads: {error.stderr.decode(errors='replace').strip()}")
            continue
        changed = {row.rpartition("\t")[2] for row in rows if row}
        if made or not changed <= sources:
            yield Fault(path, f"changes more than sources: {', '.join(sorted(changed))}\n{made}")
        refused = set(re.findall(r"^Refused: (.+)$", commit.text(path), re.M))
        if not refused or not refused <= sources:
            yield Fault(path, f"doesn't say which sources are to be refused: {', '.join(sorted(refused))}")


def export(folder: Path) -> None:
    commit = Commit()
    for path, body in commit.files.items():
        file = folder / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(body)
    # The stages of the decision, each with its checks in the order of its columns. Every check is made, whichever
    # stage decides, so that every file at fault is named.
    stages = {
        "listed": (only_files, none_missing, is_committed, only_known),
        "built": (tables_match, builds_prove, tools_pinned),
        "claimed": (claims_print, partial(weaken_sources, folder=folder.resolve())),
    }
    found = {stage: [list(check(commit)) for check in checks] for stage, checks in stages.items()}
    if PROVED.decide(*((stage, *(not faults for faults in of)) for stage, of in found.items())) != "exported":
        named = "\n".join(f"  {path} {why}" for of in found.values() for faults in of for path, why in faults)
        sys.exit(f"rattle: these files of the commit are at fault, and it is not proved:\n{named}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    export(Path(sys.argv[1]))
