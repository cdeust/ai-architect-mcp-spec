"""The files that turn a fact into a decision (rattle/surface.json), and what a commit has of them.

The list is data, in three parts:

  proves   what says which programs are proved, with what, and when not again
  proved   the programs, and the tables that they print
  asks     each reader of a table, each program that asks one, the workflows that start the
           proof or that merge, and what a merge is judged by beside the tables: the files that an
           update may change without a review, the review with its policy, and what runs the gate

A path is a file or a folder. git gives a folder the digest of its tree, which is that of every file below it, and
opens it only when the list names a path below it too: rattle/ is a line for each program and for each file beside
them, however many files the programs have. Each commit has its own list, and the list is on it, so two commits that
have the same of all this have the same list too.

scripts/tests/test_ci_surface.py holds the list to the repository: whatever names a table, a reader or rattle/ is on
it, and whatever the resolver or the review names.
Source: https://git-scm.com/docs/git-ls-tree
"""

import json
from collections.abc import Callable, Iterable

LIST = "rattle/surface.json"
# What a proof rests on: the first says how the second is proved.
PROOF = ("proves", "proved")
PARTS = (*PROOF, "asks")

# A command of git, in the repository that holds the commit.
Git = Callable[..., bytes]
# The mode, the path and the digest of a file, or of a folder.
Row = list[str]


def rows(git: Git, commit: str, paths: Iterable[str], *options: str) -> list[Row]:
    """What git lists of `paths` at `commit`: a path that the commit lacks gives no row."""
    listed = git("ls-tree", *options, "-z", "--full-tree", commit, "--", *paths).decode()
    said = (row.partition("\t") for row in listed.split("\0") if row)
    return [[about.split(" ")[0], path, about.split(" ")[2]] for about, _, path in said]


def paths(git: Git, commit: str, parts: Iterable[str] = PARTS) -> list[str]:
    """The paths of `parts` in the list of `commit`. A commit without a list, or with one that is none, is a ValueError;
    an error of git is one of git."""
    if not rows(git, commit, [LIST]):
        raise ValueError(f"{commit} has no {LIST}")
    listed = json.loads(git("cat-file", "blob", f"{commit}:{LIST}"))
    if not (isinstance(listed, dict) and sorted(listed) == sorted(PARTS) and all(map(_are_paths, listed.values()))):
        raise ValueError(f"{LIST} at {commit} is not {', '.join(PARTS)}, each a list of paths")
    if LIST not in listed[PARTS[0]]:
        raise ValueError(f"{LIST} at {commit} does not name itself")
    return sorted({path for part in parts for path in listed[part]})


def _are_paths(listed: object) -> bool:
    return isinstance(listed, list) and all(isinstance(path, str) and path for path in listed)


def surface(git: Git, commit: str) -> list[Row]:
    """All that `commit` has of what decides. Two commits decide alike when this is equal."""
    return rows(git, commit, paths(git, commit))
