"""What a pull request is merged on: the facts that the proved table of its merge asks for.

The resolver of pipeline-post-merge.yml checks this file out at the commit of the workflow, with
its table and its reader, so no pull request can change what decides its own merge. The rule is in
rattle/merge_hold, a proved program that prints the table: a pull request is merged exactly when
nothing holds it, whatever the number of its files and of its review threads
(docs/design/proved-ci-decisions.md). Nothing is decided here.
"""

from collections.abc import Callable, Iterable
from pathlib import Path
import re
import runpy
from typing import Any, NamedTuple

HERE = Path(__file__).resolve().parent
Record = dict[str, Any]
PROVED = runpy.run_path(str(HERE.parents[1] / "scripts/lib/proved_table.py"))["ProvedTable"](
    HERE / "merge-hold.table.tsv"
)

# What runs the proofs on the head that is judged, with the versions it runs them with: scripts/ci-rattle.sh reads them.
PROOF = frozenset(
    {
        "scripts/ci-rattle.sh",
        "scripts/lib/pinned-fetch.sh",
        "scripts/rattle-tools.json",
        "rattle/.bazelrc",
        "rattle/.bazelversion",
        "rattle/MODULE.bazel",
        "rattle/MODULE.bazel.lock",
    }
)


def check_outcome(name: str, jobs: list[Record]) -> str:
    """What the job that a merge requires came to: "passed", "not_passed" or "missing"."""
    matching = [job for job in jobs if job.get("name") == name]

    def every(field: str, value: str) -> bool:
        return all(job.get(field) == value for job in matching)

    return PROVED.answer(
        "check", len(matching) == 1, every("status", "completed"), every("conclusion", "success")
    )


# What every later verdict and merge comes from: the reviews with all that they load, what they tell a session to read
# and the documents those name, and the merge. test_ci_review_judge_list.py finds these files in the workflows, in
# what their programs load and in those documents, and fails when one is not here.
JUDGES = (
    ".github/claude/",
    ".github/claude-review/",
    ".github/claude-security-review/",
    ".github/workflows/claude-",
    ".github/workflows/pipeline-after-merge.yml",
    ".github/workflows/pipeline-post-merge.yml",
    "CONTRIBUTING.md",
    "REVIEW.md",
    "SECURITY.md",
    "docs/ASSURANCE-CASE.md",
    "docs/agent-guidance.md",
    "docs/design/proved-ci-decisions.md",
    "docs/design/reviews-of-any-size.md",
    "scripts/ci_review_",
    "scripts/lib/proved_table.py",
)
# What Claude Code reads by itself, at the top of the repository and in each folder below it, whether main has the file
# or not. source: https://code.claude.com/docs/en/memory and .../settings, and its version 2.1.357, whose own text says
# "CLAUDE.md, CLAUDE.local.md and AGENTS.md in the project root and its ancestor and nested directories".
MEMORY = ("CLAUDE.md", "CLAUDE.local.md", "AGENTS.md")
SETTINGS = ".claude"
# A value and no file: the files a low-risk update may touch, which the resolver reads in ci.json and compares itself.
LOW_RISK = "ci.json, low_risk_files"


def _judges(name: str) -> bool:
    parts = name.split("/")
    return name.startswith(JUDGES) or parts[-1] in MEMORY or SETTINGS in parts or name == LOW_RISK


def judges_the_pull_request(name: str) -> bool:
    """Whether the file at `name` changes what judges the pull request that touches it, or the ones after it.

    A pull request runs its own gate workflows (.github/workflows/gate*.yml), its own .github/gate/
    and the proofs of its head; pnpm-workspace.yaml says which dependencies build, and an .npmrc (at
    the root or below) sets how the install lays them out: a green gate of such a pull request is the
    gate it wrote. The reviews and the merge run from the default branch, so a pull request that
    changes one of JUDGES, or what Claude Code reads by itself in any folder, changes the verdict
    of every later one, not its own. The owner merges it by hand (CONTRIBUTING.md, "Continuous
    integration").
    """
    return PROVED.holds(
        "file",
        re.fullmatch(r"\.github/workflows/gate[^/]*\.ya?ml", name) is not None,
        name.startswith(".github/gate/"),
        _judges(name),
        name == "pnpm-workspace.yaml",
        name.rpartition("/")[2] == ".npmrc",
        name in PROOF,
    )


def thread_holds(thread: Record) -> bool:
    """Whether a review thread holds the merge: a person that the repository's owner lets in opened it and it is not
    resolved. Anyone can comment on a public pull request, and a stranger's comment holds nothing.
    source: https://docs.github.com/en/graphql/reference/enums#commentauthorassociation
    """
    first = next(iter(thread["comments"]["nodes"]), {})
    by = first.get("authorAssociation")
    return PROVED.holds(
        "thread", thread["isResolved"], by == "OWNER", by == "MEMBER", by == "COLLABORATOR"
    )


class Asked(NamedTuple):
    """What a request to GitHub says of the pull request. Each is asked in this order, and only while the
    answer depends on it."""

    files: Callable[[], Iterable[str]]
    is_low_risk: Callable[[], bool]
    is_approved: Callable[[], bool]
    threads: Callable[[], Iterable[Record]]


def merge_outcome(pr: Record, asked: Asked) -> str:
    """What becomes of the pull request: "merged", or the first thing that holds it."""
    labels = [label.get("name", "").lower() for label in pr.get("labels", [])]
    return PROVED.answer(
        "merge",
        pr.get("state") == "open",
        pr.get("draft") is not False,
        "do not merge" in pr.get("title", "").lower(),
        any(label in ("hold", "do-not-merge") for label in labels),
        lambda: PROVED.some(asked.files(), judges_the_pull_request),
        asked.is_low_risk,
        asked.is_approved,
        lambda: PROVED.some(asked.threads(), thread_holds),
    )
