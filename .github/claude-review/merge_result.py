"""What a merge would give main, and what the resolver knows of it.

git makes the merge, with main as it is just before the request, in a repository of its own, which one resolution keeps
as long as it asks. What is read from it is
for the proved table that merge_hold.py asks: whether main still has the rules by which the job that asks judges,
whether the gate that judged the head is one that main had, which files the merge changes in main, which ones the
commit that the gate judged had otherwise than that main, whether what decides in the result (rattle/surface.json) is
what that gate judged, and whether it is what main has already. Nothing is decided here
(docs/design/proved-ci-decisions.md).

Each list of files is that of git, which has no last page: GitHub gives 3,000 files of a pull request and no more.

The merge is not read from GitHub: the test merge that it keeps of a pull request can be with an older main. Nor is it
asked what moved since the gate: main can take a change and take it back, or move a file into a folder that decides,
and only the result says what comes of it.

A name of a file is a text of the pull request, so what is said of one here has it as JSON (`listed`).

The repository has the commits and the trees. git fetches the bytes of a file when both sides changed it.
Sources: https://git-scm.com/docs/git-merge-tree, https://git-scm.com/docs/git-diff-tree,
https://git-scm.com/docs/partial-clone, https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files
"""

from collections.abc import Iterable, Iterator
from contextlib import contextmanager
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
from typing import NamedTuple

from merge_hold import LOW_RISK, LOW_RISK_KEY

LIB = Path(__file__).resolve().parents[2] / "scripts/lib"
SURFACE = runpy.run_path(str(LIB / "surface.py"))
SILENCES = runpy.run_path(str(LIB / "github_silence.py"))
MAIN = "refs/heads/main"
# source: https://git-scm.com/docs/git-merge-tree, "EXIT STATUS": the merge has conflicts.
CONFLICT = 1


class GitError(Exception):
    """git did not do what it was asked. That is a fault of the run and says nothing of the pull request: no new head
    changes it, so a merge must not wait for one."""


class Unserved(GitError):
    """git did not get from GitHub what it asked for, and was not refused it."""


class Conflict(ValueError):
    """main and the head can't be merged as they are."""


class Merge(NamedTuple):
    """The commits of a merge, each by its digest."""

    head: str
    # The commit that the gate of the head judged: GitHub made it of the head and the main of that moment.
    judged: str
    # The commit of main that the job that asks took its rules from, and the files that they are.
    rules: str
    rule_files: tuple[str, ...]


class Given(NamedTuple):
    is_judged: bool
    is_mains: bool
    # What the merge changes in main, LOW_RISK among it when it changes that part of ci.json, and what the judged commit
    # had otherwise than the main that it was made with. The first is empty when the two conflict, and the second when
    # that commit was not made with a main: the table then has another reason to hold the merge.
    files: list[str]
    judged_files: list[str]
    # The files by which the job judges, where main has others now.
    old_rules: list[str]
    # Why the gate that judged the head is not known to be one that main had, and nothing when it is.
    other_base: str
    # What nobody proved together, or why nothing can be said of it.
    why: str


def succeeded(done: "subprocess.CompletedProcess[bytes]", command: str) -> "subprocess.CompletedProcess[bytes]":
    if done.returncode:
        told = done.stderr.decode(errors="replace").strip()
        said = told.splitlines() or [f"exit {done.returncode}"]
        kind = Unserved if SILENCES["service_was_silent"](told) else GitError
        raise kind(f"git {command}: {said[-1]}")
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

    def take(self, head: str) -> None:
        """main as it is now, and `head`."""
        self.fetch(f"+{MAIN}:{MAIN}", head)

    def merged(self, head: str) -> str:
        """The tree of main with `head` merged into it."""
        # The names of the files alone, after the tree, and none when nothing conflicts.
        done = self.run("merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", MAIN, head)
        tree, *files = os.fsdecode(done.stdout).rstrip("\0").split("\0")
        if done.returncode == CONFLICT:
            raise Conflict(f"main and this head conflict in {listed(files)}")
        succeeded(done, "merge-tree")
        return tree

    def parents(self, commit: str) -> list[str]:
        return self.git("rev-parse", f"{commit}^@").decode().split()

    def main_had(self, commit: str) -> bool:
        """Whether `commit` is on the line of main: its last commit, the first parent of that one, and so on.

        The first parent of a merge is the main that it was made with. What the merge brought is behind the others: it
        is in the history of main, which was never at it.
        source: https://git-scm.com/docs/git-rev-list, "--first-parent"."""
        return commit in self.git("rev-list", "--first-parent", MAIN).decode().split()

    def changes(self, one: str, other: str) -> list[str]:
        """The files that are not the same at two commits or trees, one that moved under both of its names."""
        listed = self.git("diff-tree", "-r", "-z", "--name-only", "--no-renames", one, other)
        return [os.fsdecode(name) for name in listed.split(b"\0") if name]

    def low_risk_files(self, tree: str) -> object:
        """What ci.json says at a commit or tree of the files that an update may change without a review. Nothing, when
        it is not there or can't be read: that is not what main says either."""
        if not SURFACE["rows"](self.git, tree, ["ci.json"]):
            return None
        try:
            told = json.loads(self.git("cat-file", "blob", f"{tree}:ci.json"))
        except ValueError:
            return None
        return told.get(LOW_RISK_KEY) if isinstance(told, dict) else None

    def surface(self, tree: str) -> set[tuple[str, ...]]:
        return {tuple(row) for row in SURFACE["surface"](self.git, tree)}

    def changed(self, one: str, other: str, files: tuple[str, ...]) -> list[str]:
        """Which of `files` are not the same at two commits."""
        at_one, at_other = ({tuple(row) for row in SURFACE["rows"](self.git, at, files)} for at in (one, other))
        return names(at_one ^ at_other)


def names(rows: set[tuple[str, ...]]) -> list[str]:
    return sorted({path for _, path, _ in rows})


def listed(files: Iterable[str]) -> str:
    """The names of these files, each as JSON: no byte of one ends the line or is one that the log can't hold."""
    return ", ".join(map(json.dumps, files))


@contextmanager
def repository_of(url: str) -> Iterator[Repository]:
    with tempfile.TemporaryDirectory() as folder:
        yield Repository(folder, url)


def other_base(repository: Repository, merge: Merge) -> str:
    """Why the gate that judged the head is not known to be one that main had, and nothing when it is.

    The gate that runs is that of the base (.github/gate/judge.sh), and the commit that it judged says which: GitHub
    makes it of the base, its first parent, and of the head. A pull request that was opened on another branch and then
    turned to main keeps the gate of that branch. One of an older main is one of main."""
    try:
        repository.fetch(merge.judged)
    except GitError as cause:
        # No branch has that commit, so the server can have dropped it.
        raise type(cause)(
            f"{cause}. That is the commit that the gate judged: if this job ends the same way again, a push to the "
            "branch gives it a new one"
        ) from cause
    parents = repository.parents(merge.judged)
    if parents[1:] != [merge.head]:
        return f"the gate of this head judged {merge.judged}, which is no merge of it into a base"
    if not repository.main_had(parents[0]):
        return f"the gate that judged this head is that of {parents[0]}, and main was never at that commit"
    return ""


def result_of(repository: Repository, merge: Merge) -> tuple[bool, bool, list[str], str]:
    """Whether what decides in the result is what was judged, whether it is what main has, the files that the merge
    changes in main, and why neither holds.

    A commit can lack the list of what decides, or have one that says nothing. That of main can't: it is an error."""
    mains, files = repository.surface(MAIN), []
    try:
        tree = repository.merged(merge.head)
        files = changed_by(repository, tree)
        result = repository.surface(tree)
    except ValueError as cause:
        return False, False, files, f"nothing says what the merge would give main: {cause}"
    is_mains = result == mains
    try:
        judged = repository.surface(merge.judged)
    except ValueError as cause:
        return False, is_mains, files, f"nothing says what the gate of this head judged: {cause}"
    changed = listed(names(result ^ judged))
    return result == judged, is_mains, files, f"nobody proved together what this head and main decide: {changed}"


def changed_by(repository: Repository, tree: str) -> list[str]:
    """What main as it is now would have otherwise with this tree, by name."""
    files = repository.changes(MAIN, tree)
    if "ci.json" not in files:
        return files
    # The rest of ci.json is what the tests run, which a pull request may change for itself.
    before, after = map(repository.low_risk_files, (MAIN, tree))
    return files if before == after else [*files, LOW_RISK]


def given(repository: Repository, merge: Merge) -> Given:
    """What git says of the merge of `merge.head` into main, as both are now.

    It raises GitError when git can't read one of the commits, for whatever reason: only an answer is one."""
    repository.take(merge.head)
    base = other_base(repository, merge)
    judged_files = [] if base else repository.changes(f"{merge.judged}^1", merge.judged)
    is_judged, is_mains, files, why = result_of(repository, merge)
    old_rules = repository.changed(MAIN, merge.rules, merge.rule_files)
    return Given(is_judged, is_mains, files, judged_files, old_rules, base, why)


def start_of(repository: Repository, head: str) -> str:
    """Where the change of `head` starts: the commit where it left main."""
    repository.take(head)
    return repository.git("merge-base", MAIN, head).decode().strip()


def files_of(repository: Repository, head: str) -> list[str]:
    """The files that `head` changes since it left main, whatever main made of them meanwhile."""
    return repository.changes(start_of(repository, head), head)
