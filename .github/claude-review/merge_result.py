"""What a merge would give main, and what the resolver knows of it.

git makes the merge, with main as it is just before the request, in a repository of its own. Three facts are read
from it, for the proved table that merge_hold.py asks: whether what decides in the result (rattle/surface.json) is
what the gate of the head judged, whether it is what main has already, and whether main still has the rules by which
the run that asks judges. Nothing is decided here (docs/design/proved-ci-decisions.md).

The merge is not read from GitHub: the test merge that it keeps of a pull request can be with an older main. Nor is it
asked what moved since the gate: main can take a change and take it back, or move a file into a folder that decides,
and only the result says what comes of it.

The repository has the commits and the trees. git fetches the bytes of a file when both sides changed it.
Sources: https://git-scm.com/docs/git-merge-tree, https://git-scm.com/docs/partial-clone
"""

import os
from pathlib import Path
import runpy
import subprocess
import tempfile
from typing import NamedTuple

SURFACE = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/lib/surface.py"))
MAIN = "refs/heads/main"
# source: https://git-scm.com/docs/git-merge-tree, "EXIT STATUS": the merge has conflicts.
CONFLICT = 1


class GitError(ValueError):
    """git did not do what it was asked."""


class Merge(NamedTuple):
    """The commits of a merge, each by its digest."""

    head: str
    # The commit that the gate of the head judged: GitHub made it of the head and the main of that moment.
    judged: str
    # The commit of main that the run that asks took its rules from, and the files that they are.
    rules: str
    rule_files: tuple[str, ...]


class Given(NamedTuple):
    is_judged: bool
    is_mains: bool
    # The files by which the run judges, where main has others now.
    old_rules: list[str]
    # What nobody proved together, or why nothing can be said of it.
    why: str


def succeeded(done: "subprocess.CompletedProcess[bytes]", command: str) -> "subprocess.CompletedProcess[bytes]":
    if done.returncode:
        said = done.stderr.decode(errors="replace").strip().splitlines() or [f"exit {done.returncode}"]
        raise GitError(f"git {command}: {said[-1]}")
    return done


class Repository:
    """A repository of its own, with nothing but what is fetched from `url`."""

    def __init__(self, folder: str, url: str) -> None:
        self.folder = folder
        self.git("init", "--quiet", "--bare")
        self.git("remote", "add", "origin", url)
        # gh gives git the token of the step: no argument and no file has it.
        # source: https://cli.github.com/manual/gh_auth_setup-git, what that command sets.
        self.git("config", "credential.helper", "!gh auth git-credential")

    def run(self, *arguments: str) -> "subprocess.CompletedProcess[bytes]":
        return subprocess.run(
            ["git", "-C", self.folder, *arguments], capture_output=True, env={**os.environ, "GIT_TERMINAL_PROMPT": "0"}
        )

    def git(self, *arguments: str) -> bytes:
        return succeeded(self.run(*arguments), arguments[0]).stdout

    def fetch(self, *refs: str) -> None:
        self.git("fetch", "--quiet", "--no-tags", "--filter=blob:none", "origin", *refs)

    def merged(self, head: str) -> str:
        """The tree of main with `head` merged into it."""
        # The names of the files alone, after the tree, and none when nothing conflicts.
        done = self.run("merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", MAIN, head)
        tree, *files = done.stdout.decode().rstrip("\0").split("\0")
        if done.returncode == CONFLICT:
            raise GitError(f"main and this head conflict in {', '.join(files)}")
        succeeded(done, "merge-tree")
        return tree

    def surface(self, tree: str) -> set[tuple[str, ...]]:
        return {tuple(row) for row in SURFACE["surface"](self.git, tree)}

    def changed(self, one: str, other: str, files: tuple[str, ...]) -> list[str]:
        """Which of `files` are not the same at two commits."""
        at_one, at_other = ({tuple(row) for row in SURFACE["rows"](self.git, at, files)} for at in (one, other))
        return names(at_one ^ at_other)


def names(rows: set[tuple[str, ...]]) -> list[str]:
    return sorted({path for _, path, _ in rows})


def result_of(repository: Repository, merge: Merge) -> tuple[bool, bool, str]:
    """Whether what decides in the result is what was judged, whether it is what main has, and why neither holds."""
    try:
        result = repository.surface(repository.merged(merge.head))
        is_mains = result == repository.surface(MAIN)
    except ValueError as cause:
        return False, False, f"nothing says what the merge would give main: {cause}"
    try:
        repository.fetch(merge.judged)
        judged = repository.surface(merge.judged)
    except ValueError as cause:
        return False, is_mains, f"nothing says what the gate of this head judged: {cause}"
    changed = ", ".join(names(result ^ judged))
    return result == judged, is_mains, f"nobody proved together what this head and main decide: {changed}"


def given(url: str, merge: Merge) -> Given:
    """What git says of the merge of `merge.head` into the main of `url`, as both are now.

    It raises GitError when git cannot read main, the head or the commit of the rules: that is a fault of the run, and
    no state of the pull request."""
    with tempfile.TemporaryDirectory() as folder:
        repository = Repository(folder, url)
        repository.fetch(f"+{MAIN}:{MAIN}", merge.head, merge.rules)
        is_judged, is_mains, why = result_of(repository, merge)
        return Given(is_judged, is_mains, repository.changed(MAIN, merge.rules, merge.rule_files), why)
