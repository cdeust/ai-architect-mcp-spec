"""What a pull request is merged on: the facts that the proved table of its merge asks for.

The resolver (resolver.py) reads this file, its table and its reader on main, so no pull request can change what decides
its own merge. The rule is in rattle/merge_hold, a proved program that prints the table: a pull request is merged
exactly when nothing holds it, whatever the number of its files, of its reviews and of its review threads, and somebody
tests what it gives main (docs/design/proved-ci-decisions.md). Nothing is decided here.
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

# What Python runs in place of the source beside it: a file of this folder, which can say not to look at the source, or
# one with an ending of a library. The review reads no line of one.
# source: https://docs.python.org/3/reference/import.html#cached-bytecode-invalidation, "unchecked hash-based .pycs"
CACHE = "__pycache__"
COMPILED = (".pyc", ".pyd", ".so")

# A run that has not ended, and one that ended and says whether the commit passed.
# source: https://docs.github.com/en/rest/actions/workflow-runs, `status` and `conclusion`.
TO_COME = ("queued", "in_progress", "waiting", "pending", "requested")
SAID = (("completed", "success"), ("completed", "failure"))


def check_outcome(name: "re.Pattern[str]", jobs: list[Record]) -> str:
    """What the job that a merge requires, of this whole name, came to: "passed", "not_passed" or "missing"."""
    matching = [job for job in jobs if name.fullmatch(job["name"])]

    def every(field: str, value: str) -> bool:
        return all(job.get(field) == value for job in matching)

    return PROVED.answer("check", len(matching) == 1, every("status", "completed"), every("conclusion", "success"))


def judges_the_pull_request(name: str) -> bool:
    """Whether the file at `name` changes what judges the pull request that touches it.

    A pull request runs its own gate workflows (.github/workflows/gate*.yml), its own .github/gate/
    and its own launcher of the proofs (the part "proves" of rattle/surface.json); pnpm-workspace.yaml
    says which dependencies build, and an .npmrc (at the root or below) sets how the install lays them
    out: a green gate of such a pull request is the gate it wrote. Its own claude-review.yml runs its
    review, with the review's secret. A compiled file can be what runs in place of one that was
    reviewed. The owner merges it by hand (CONTRIBUTING.md, "Continuous
    integration").
    """
    return PROVED.holds(
        "file",
        re.fullmatch(r"\.github/workflows/gate[^/]*\.ya?ml", name) is not None,
        name.startswith(".github/gate/"),
        name == ".github/workflows/claude-review.yml",
        name == "pnpm-workspace.yaml",
        name.rpartition("/")[2] == ".npmrc",
        name in PROVES or BUILDS.fullmatch(name) is not None,
        CACHE in name.split("/") or name.endswith(COMPILED),
    )


def thread_holds(thread: Record) -> bool:
    """Whether a review thread holds the merge: a person that the repository's owner lets in opened it and it is not
    resolved. Anyone can comment on a public pull request, and a stranger's comment holds nothing.
    source: https://docs.github.com/en/graphql/reference/enums#commentauthorassociation
    """
    first = next(iter(thread["comments"]["nodes"]), {})
    by = first.get("authorAssociation")
    return PROVED.holds("thread", thread["isResolved"], by == "OWNER", by == "MEMBER", by == "COLLABORATOR")


class Review(NamedTuple):
    """A run of the workflow that reviews a pull request."""

    run: int
    # It is of the head that is judged.
    same_head: bool
    succeeded: bool
    # It began after the pull request had the base that it has.
    same_base: bool
    # Its step that reviews ran. It costs a request.
    reviewed: Callable[[], bool]


def review_counts(review: Review) -> bool:
    """Whether this run read what would be merged: this head, against this base, to its end."""
    return PROVED.holds("review_run", review.same_head, review.succeeded, review.same_base, review.reviewed)


class Asked(NamedTuple):
    """What GitHub and git say of the pull request. Each is asked in this order, and only while the answer
    depends on it."""

    is_low_risk: Callable[[], bool]
    reviews: Callable[[], Iterable[Review]]
    # Whether the last verdict of the reviews that count is to merge it.
    is_approved: Callable[[], bool]
    threads: Callable[[], Iterable[Record]]
    # Whether the run that asks judges by rules that main has no more.
    has_old_rules: Callable[[], bool]
    # Whether the gate that judged the head is not known to be one that main had.
    has_other_base: Callable[[], bool]
    # The files that the merge changes in main, and those that the judged commit had otherwise than the main that it was
    # made with.
    files: Callable[[], Iterable[str]]
    judged_files: Callable[[], Iterable[str]]
    # Whether what the merge gives main to decide by is what was judged, and whether it is what main has.
    result: Callable[[], tuple[bool, bool]]


def merge_outcome(pr: Record, asked: Asked) -> str:
    """What becomes of the pull request: "merged", or the first thing that holds it.

    It is asked in the stages of the program: what the pull request says of itself, what its reviews and its threads
    say, and what git says of it and main just before the merge."""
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
            asked.is_low_risk,
            lambda: PROVED.some(asked.reviews(), review_counts),
            asked.is_approved,
            lambda: PROVED.some(asked.threads(), thread_holds),
        ),
        (
            "landing",
            asked.has_old_rules,
            asked.has_other_base,
            lambda: PROVED.some(asked.files(), judges_the_pull_request),
            lambda: PROVED.some(asked.judged_files(), judges_the_pull_request),
            lambda: PROVED.answer("result", *asked.result()) == "stale",
        ),
    )


def push_tests(push: Record, commit: str) -> bool:
    """Whether this run of a push to main tests `commit`."""
    return PROVED.holds(
        "push_run",
        push.get("event") == "push",
        push.get("head_sha") == commit,
        push.get("path") == ".github/workflows/pipeline.yml",
        push.get("head_branch") == "main",
        push.get("status") in TO_COME,
        (push.get("status"), push.get("conclusion")) in SAID,
    )


class Wake(NamedTuple):
    """What a run of the resolver finds, once the pull request is merged."""

    # Another run merged it, or a person, or this run before it was started again.
    merged_before: bool
    # The runs that a push of the commit started. They cost a request.
    pushes: Callable[[], Iterable[Record]]
    # The end of a review or of a Pipeline of the pull request started it, and not the end of its gate.
    woken_by_review: bool
    started_again: bool


def tester_of(commit: str, wake: Wake) -> str:
    """Who tests the commit of the merge: "this_run", "the_push", or "the_merge" for the run that merged it."""
    return PROVED.answer(
        "after",
        wake.merged_before,
        lambda: PROVED.some(wake.pushes(), lambda push: push_tests(push, commit)),
        wake.woken_by_review,
        wake.started_again,
    )
