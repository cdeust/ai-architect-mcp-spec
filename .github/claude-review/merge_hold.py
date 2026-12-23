"""What a pull request is merged on: the facts that the proved table of its merge asks for.

The resolver of pipeline-post-merge.yml checks this file out at the commit of the workflow, with
its table and its reader, so no pull request can change what decides its own merge. The rule is in
rattle/merge_hold, a proved program that prints the table: a pull request is merged exactly when
nothing holds it, whatever the number of its files and of its review threads
(docs/design/proved-ci-decisions.md). Nothing is decided here.
"""

from collections.abc import Callable, Iterable
import json
from pathlib import Path
import re
import runpy
from typing import Any, NamedTuple

HERE = Path(__file__).resolve().parent
Record = dict[str, Any]
PROVED = runpy.run_path(str(HERE.parents[1] / "scripts/lib/proved_table.py"))["ProvedTable"](
    HERE / "merge-hold.table.tsv"
)

# What says which proofs run on the head that is judged, with what, and whether they run at all.
PROVES = frozenset(json.loads((HERE.parents[1] / "rattle/surface.json").read_text(encoding="utf-8"))["proves"])
# Every file that Bazel reads for itself, wherever it is in rattle/, says it too.
# sources: https://bazel.build/concepts/build-files, https://bazel.build/external/overview,
# https://bazel.build/run/bazelrc
BUILDS = re.compile(r"rattle/(.*/)?(BUILD|WORKSPACE[^/]*|\.bazel[^/]*|[^/]*\.(bazel|bazel\.lock|bzl))", re.DOTALL)


def check_outcome(name: "re.Pattern[str]", jobs: list[Record]) -> str:
    """What the job that a merge requires, of this whole name, came to: "passed", "not_passed" or "missing"."""
    matching = [job for job in jobs if name.fullmatch(job["name"])]

    def every(field: str, value: str) -> bool:
        return all(job.get(field) == value for job in matching)

    return PROVED.answer(
        "check", len(matching) == 1, every("status", "completed"), every("conclusion", "success")
    )


def judges_the_pull_request(name: str) -> bool:
    """Whether the file at `name` changes what judges the pull request that touches it.

    A pull request runs its own gate workflows (.github/workflows/gate*.yml), its own .github/gate/
    and the proofs of its head; pnpm-workspace.yaml says which dependencies build, and an .npmrc (at
    the root or below) sets how the install lays them out: a green gate of such a pull request is the
    gate it wrote. Its own claude-review.yml runs its review, with the review's secret. The owner
    merges it by hand (CONTRIBUTING.md, "Continuous integration").
    """
    return PROVED.holds(
        "file",
        re.fullmatch(r"\.github/workflows/gate[^/]*\.ya?ml", name) is not None,
        name.startswith(".github/gate/"),
        name == ".github/workflows/claude-review.yml",
        name == "pnpm-workspace.yaml",
        name.rpartition("/")[2] == ".npmrc",
        name in PROVES or BUILDS.fullmatch(name) is not None,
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
    # Whether the run that asks judges by rules that main has no more.
    has_old_rules: Callable[[], bool]
    # Whether the gate that judged the head is not known to be one that main had.
    has_other_base: Callable[[], bool]
    # Whether what the merge gives main to decide by is what was judged, and whether it is what main has.
    result: Callable[[], tuple[bool, bool]]


def merge_outcome(pr: Record, asked: Asked) -> str:
    """What becomes of the pull request: "merged", or the first thing that holds it.

    It is asked in the stages of the program: what the pull request says of itself, what its files, its review and
    its threads say, and what main says just before the merge."""
    labels = [label.get("name", "").lower() for label in pr.get("labels", [])]
    return PROVED.decide(
        (
            "request",
            pr.get("state") == "open",
            pr.get("draft") is not False,
            "do not merge" in pr.get("title", "").lower(),
            any(label in ("hold", "do-not-merge") for label in labels),
        ),
        (
            "review",
            lambda: PROVED.some(asked.files(), judges_the_pull_request),
            asked.is_low_risk,
            asked.is_approved,
            lambda: PROVED.some(asked.threads(), thread_holds),
        ),
        (
            "landing",
            asked.has_old_rules,
            asked.has_other_base,
            lambda: PROVED.answer("result", *asked.result()) == "stale",
        ),
    )
