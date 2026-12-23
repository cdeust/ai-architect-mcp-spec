"""What scripts/ci-rattle.sh proves, the name of its record, and whether main has proved it already.

  rattle_record.py export <folder>   refuses inputs that git holds as anything but files, that differ
                                     from the commit, or that could leave a proof out, let a program do
                                     more than print, or make a weakened set change more than sources;
                                     writes those of the commit there
  rattle_record.py name              prints the name of the record of the commit
  rattle_record.py ask <name>        prints the number of the run of main that proved what has that
                                     name, or nothing

Each is about the repository of the working directory, at HEAD. The inputs are all that can change
the answer of ci-rattle.sh: rattle/, the tables that rattle/tables.tsv lists, the script, what it
fetches with, the versions and the claims it pins, this program, its table and the reader of that
table. The name is a digest of what git says of each at the commit: its mode, its path and the digest of
its bytes. What is proved is written from those same bytes, so that no attribute, filter or file beside
the commit comes between the name and the proof.

A commit does not say of itself that it was proved. ci-rattle.sh runs `name` and `ask` with this program,
its table and their reader as the first parent of the commit has them: for a pull request, the commit of
main that it merges into. The name covers those three too, as that parent has them.

Any run can leave an artifact of any name: a record only says which run to look at, and nothing in
it is read. GitHub says where that run comes from, whether its job of the proof succeeded, made the
proof itself and on which commit, and the trees of that commit and of its first parent, which are named
here as this one is.

The commit is the one in the name of the job, never the `head_sha` of the run. A run that follows a
merge has the head that main had before it: run 51288264914 of this repository has the `head_sha`
22cad6d3, and its job of the proof checked out 71765c94, the merge. GitHub writes the name of a job
from the workflow of main when the job starts, with the same expression as its checkout has.

What each of these decides is in rattle-record.table.tsv, which a proved program printed
(rattle/proof_record, docs/design/proved-ci-decisions.md). Only the standard library, and always
`python3 -I`: without it, Python imports a file of the working directory first.
Sources: https://docs.github.com/en/rest/actions/artifacts#list-artifacts-for-a-repository
https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run
https://docs.github.com/en/rest/git/commits#get-a-commit-object
https://docs.github.com/en/rest/git/trees#get-a-tree
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import runpy
import subprocess
import sys
from collections.abc import Iterable, Iterator
from functools import cache
from pathlib import Path
from typing import Any, NamedTuple

Record = dict[str, Any]
READER = "scripts/lib/proved_table.py"
TABLE = "scripts/rattle-record.table.tsv"
# What says that a proof is not made again. It reads the table and the reader that lie beside it.
JUDGES = frozenset({"scripts/rattle_record.py", READER, TABLE})
OWN = Path(__file__).resolve().parents[1]
PROVED = runpy.run_path(str(OWN / READER))["ProvedTable"](OWN / TABLE)

PROGRAMS = "rattle/"
TABLES = "rattle/tables.tsv"
TOOLS = "scripts/rattle-tools.json"
# Beside the programs and their tables.
OTHERS = JUDGES | {"scripts/ci-rattle.sh", "scripts/lib/pinned-fetch.sh", TOOLS}

# All that rattle/ may hold. Bazel reads a file of another name for itself, `.bazelrc` or a rule in a `.bzl`.
KNOWN = re.compile(
    r"\.bazelversion|MODULE\.bazel|MODULE\.bazel\.lock|tables\.tsv|weakened/[\w-]+\.patch"
    r"|[a-z][a-z0-9_]*/(BUILD\.bazel|src/[\w/]+\.rt|(specs|proofs)/[\w/]+\.antt)"
)
# Where the rules come from: the sources of Rattle that ci-rattle.sh fetches.
MODULE = """\
bazel_dep(name = "rattle")
local_path_override(
    module_name = "rattle",
    path = "../build/rattle-upstream/rattle",
)
"""

# A program is proved to keep the claim of its own proofs, so that text is held: it writes its table on the
# standard output, and makes no other call to the system. scripts/rattle-tools.json has the SHA-256 of the
# claim, with `<program>` for the name, which no source can hold, and of the text that defines printing.
# The proofs of a program begin with these lines, without which nothing would check its claim.
CLAIM = "{}/proofs/Guarantee.antt"
PRINTING = "decision_table/specs/Lib.antt"
PROOFS = """\
from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where

mod Guarantee
"""

# The step of that job which leaves the record. A run that takes an earlier proof skips it.
KEEPS = "Keep the record of what main proved"
# The runs of main that prove: for each event, the workflow that it starts and what the name of its job
# of the proof begins with. A merge by hand is a push. One by the resolver starts no push, and the proof
# is in the run that made it, which GitHub names after the job that calls pipeline-post-merge.yml.
JOBS = {
    "push": (".github/workflows/pipeline.yml", "proofs of "),
    "workflow_run": (".github/workflows/pipeline-after-merge.yml", "pipeline / proofs of "),
}


class Entry(NamedTuple):
    """A path of a commit, as git lists it."""

    path: str
    mode: str
    blob: str


def git(*arguments: str) -> bytes:
    command = ["git", "--literal-pathspecs", *arguments]
    return subprocess.run(command, stdout=subprocess.PIPE, check=True).stdout


def committed(revision: str) -> list[Entry]:
    """Every path of a commit but the folders. Each line is `<mode> <type> <digest>`, a tab and the path."""
    rows = git("ls-tree", "-r", "-z", "--full-tree", revision).decode().split("\0")
    listed = (row.partition("\t") for row in rows if row)
    return [Entry(path, *said.split(" ")[::2]) for said, _, path in listed]


def refuse_all_but_files(entries: Iterable[Entry]) -> None:
    for path, mode, _ in entries:
        if PROVED.answer("entry", mode == "100644", mode == "100755") != "counted":
            sys.exit(f"rattle: {path} has the mode {mode}: an input of the proof is a file")


@cache
def tables() -> frozenset[str]:
    """The paths that the list of the commit gives to the programs."""
    rows = git("cat-file", "blob", f"HEAD:{TABLES}").decode().split("\n")
    return frozenset(row.partition("\t")[2] for row in rows if row)


def is_input(path: str) -> bool:
    return path.startswith(PROGRAMS) or path in OTHERS or path in tables()


def name_of(parent: Iterable[Entry], commit: Iterable[Entry]) -> str:
    """The name for what the first parent of a commit judges with, and what the commit gives to be proved."""
    judges = (it for it in parent if it.path in JUDGES)
    inputs = (it for it in commit if is_input(it.path))
    # The inputs begin with a path of rattle/ or one before it, never with one that judges: the end of the first
    # list is where the second begins.
    rows = [*sorted(judges), *sorted(inputs)]
    text = "".join(f"{mode} {blob} {path}\0" for path, mode, blob in rows)
    return f"rattle-proof-{hashlib.sha256(text.encode()).hexdigest()}"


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


def programs_of(files: Iterable[str]) -> set[str]:
    return {path.partition("/")[0] for path in files if path.endswith("/src/main.rt")}


def refuse_what_proves_less(files: dict[str, bytes]) -> None:
    """Of rattle/, what could leave a proof out: a file that nobody expects, or that asks Bazel for less."""
    if others := sorted(path for path in files if not KNOWN.fullmatch(path)):
        sys.exit(f"rattle: {PROGRAMS} is for programs, proofs and weakened sets, not {', '.join(others)}")
    crates = {path.partition("/")[0] for path in files if path.endswith((".rt", ".antt", "/BUILD.bazel"))}
    programs = programs_of(files)
    expected = {"MODULE.bazel": MODULE}
    for name in crates:
        path = f"{name}/BUILD.bazel"
        needs = (it for it in crates - programs if f'"//{it}"'.encode() in files.get(path, b""))
        expected[path] = build_file(name, name in programs, needs)
    for path, text in sorted(expected.items()):
        if files.get(path) != text.encode():
            sys.exit(f"rattle: {PROGRAMS}{path} is not what proves the programs. This is:\n{text}")


def refuse_other_claims(files: dict[str, bytes], claim: dict[str, str]) -> None:
    """A program runs once it is proved. Proved to keep a weaker claim, it could do anything here."""
    texts = {PRINTING: (files.get(PRINTING, b"").decode(), claim["printing"])}
    for name in programs_of(files):
        path, proofs = CLAIM.format(name), f"{name}/proofs/Lib.antt"
        text = files.get(path, b"").decode().replace(f" Rattle.{name}.", " Rattle.<program>.")
        texts[path] = (text, claim["program"])
        if not files.get(proofs, b"").decode().startswith(PROOFS):
            sys.exit(f"rattle: {PROGRAMS}{proofs} doesn't check the claim of its program. It begins with:\n{PROOFS}")
    for path, (text, expected) in sorted(texts.items()):
        if hashlib.sha256(text.encode()).hexdigest() != expected:
            sys.exit(f"rattle: {PROGRAMS}{path} is not the claim of {TOOLS}: a program prints its table, and no more")


def refuse_other_changes(folder: Path, sources: set[str]) -> None:
    """A weakened set changes sources that the commit has, and nothing that decides how they are built. `git apply` says
    here what it would do, and does nothing."""
    for patch in sorted((folder / PROGRAMS / "weakened").iterdir()):
        apply = ("-C", str(folder / PROGRAMS), "apply")
        rows = git(*apply, "--numstat", "-z", str(patch)).decode().split("\0")
        changed = {row.rpartition("\t")[2] for row in rows if row}
        # A file that is made, removed or renamed, or that gets another mode.
        made = git(*apply, "--summary", str(patch)).decode()
        if made or not changed <= sources:
            sys.exit(f"rattle: {patch.name} changes more than sources: {', '.join(sorted(changed))}\n{made}")


def export(folder: Path) -> None:
    inputs = [it for it in committed("HEAD") if is_input(it.path)]
    refuse_all_but_files(inputs)
    named = OTHERS | tables()
    if missing := sorted(named - {it.path for it in inputs}):
        sys.exit(f"rattle: the commit has no {', no '.join(missing)}")
    status = ("status", "--porcelain", "--untracked-files=all", "--", PROGRAMS, *sorted(named))
    if changed := git(*status).decode():
        sys.exit(f"rattle: the proof is that of a commit, and these are not in it:\n{changed}")
    files = {it.path: git("cat-file", "blob", it.blob) for it in inputs}
    programs = {path.removeprefix(PROGRAMS): body for path, body in files.items() if path.startswith(PROGRAMS)}
    refuse_what_proves_less(programs)
    refuse_other_claims(programs, json.loads(files[TOOLS])["claim"])
    for path, body in files.items():
        file = folder / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(body)
    refuse_other_changes(folder.resolve(), {path for path in programs if path.endswith((".rt", ".antt"))})


class Actions:
    """The runs of the repository, through `gh`."""

    def __init__(self, repository: str) -> None:
        self.repository = repository

    def get(self, path: str) -> Any:
        command = ["gh", "api", f"repos/{self.repository}/{path}"]
        return json.loads(subprocess.run(command, stdout=subprocess.PIPE, check=True).stdout)

    def pages(self, path: str, key: str) -> Iterator[Record]:
        page = 1
        while listed := self.get(f"actions/{path}&per_page=100&page={page}")[key]:
            yield from listed
            page += 1

    def files(self, commit: str) -> list[Entry]:
        """What `committed` says of a commit that is here."""
        tree = self.get(f"git/trees/{commit}?recursive=1")
        if tree["truncated"]:
            sys.exit(f"rattle: GitHub gives a part of the tree of {commit}")
        return [Entry(it["path"], it["mode"], it["sha"]) for it in tree["tree"] if it["type"] != "tree"]

    def has_name(self, commit: str, name: str) -> bool:
        """Whether what was judged at that commit, and what judged it, are what has this name."""
        parent = self.get(f"git/commits/{commit}")["parents"][0]["sha"]
        return name_of(self.files(parent), self.files(commit)) == name

    def proved_by(self, run: int, begins: str) -> set[str]:
        """The commits that a job of the proof of that run proved: in one attempt, it succeeded and left the record,
        which a job that takes an earlier proof does not."""
        named = re.compile(re.escape(begins) + "([0-9a-f]{40})")
        jobs = self.pages(f"runs/{run}/jobs?filter=all", "jobs")
        proofs = (
            named.fullmatch(it["name"])
            for it in jobs
            if it["conclusion"] == "success"
            and any(step["name"] == KEEPS and step["conclusion"] == "success" for step in it["steps"])
        )
        return {it[1] for it in proofs if it}

    def is_kept(self, origin: Record, name: str) -> bool:
        """Whether the run that left the record proved these files. What costs a request is a function."""

        @cache
        def run() -> Record:
            return self.get(f"actions/runs/{origin['id']}")

        @cache
        def commits() -> set[str]:
            return self.proved_by(origin["id"], JOBS[run()["event"]][1])

        answer = PROVED.answer(
            "receipt",
            origin["head_repository_id"] == origin["repository_id"],
            origin["head_branch"] == "main",
            lambda: run()["event"] in JOBS,
            lambda: run()["path"] == JOBS[run()["event"]][0],
            lambda: bool(commits()),
            lambda: PROVED.some(commits(), lambda commit: self.has_name(commit, name)),
        )
        return answer == "kept"


def ask(name: str, repository: str) -> int | None:
    """The run of main whose proof stands for this one. No table gives one: it is a run that was kept."""
    actions = Actions(repository)
    left = (it["workflow_run"] for it in actions.pages(f"artifacts?name={name}", "artifacts"))
    # GitHub keeps no run beside an artifact whose run was deleted.
    runs = {it["id"]: it for it in left if it}
    kept: list[int] = []

    def counts(origin: Record) -> bool:
        if actions.is_kept(origin, name):
            kept.append(origin["id"])
        return bool(kept)

    is_proved = PROVED.answer("proof", PROVED.some(runs.values(), counts)) == "done"
    return kept[0] if kept and is_proved else None


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["export", folder]:
            export(Path(folder))
        case ["name"]:
            print(name_of(committed("HEAD^1"), committed("HEAD")))
        case ["ask", name]:
            print(ask(name, os.environ["GITHUB_REPOSITORY"]) or "")
        case _:
            sys.exit(__doc__)
