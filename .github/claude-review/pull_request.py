"""The pull requests that the resolver judges, as GitHub gives them: which they are, and the threads of one."""

from typing import NamedTuple

from gate_run import PROVED
from github_rest import Held, PostMergeError, require

# The job that merges, as GitHub names it: that of pipeline-after-merge.yml which calls, and that of
# pipeline-post-merge.yml. No other one merges beside it.
# source: run 51476833622 of this repository, which merged pull request 520 while this job ran.
JOB = "pipeline / resolve"

# source: REST has no state of a review thread; GraphQL has `isResolved`,
# https://docs.github.com/en/graphql/reference/objects#pullrequestreviewthread
REVIEW_THREADS = """
query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { isResolved path line comments(first: 1) { nodes { authorAssociation } } }
      }
    }
  }
}
"""


def pr_identity(pr, repository, head):
    require(pr.get("head", {}).get("repo", {}).get("full_name") == repository, "PR head repository differs")
    require(
        pr.get("base", {}).get("repo", {}).get("full_name") == repository and pr.get("base", {}).get("ref") == "main",
        "PR base is not this main",
    )
    if pr.get("head", {}).get("sha") != head:
        # The new head has a gate and a review of its own.
        raise Held("PR head advanced after testing")


class Attempt(NamedTuple):
    """This run, and how many times it was started: 1, then one more each time that it is started again.

    source: docs.github.com, "Variables reference", `GITHUB_RUN_ATTEMPT`."""

    run: str
    number: int


def _spans(attempt, repository, api):
    """When the job that merges ran, in each attempt of this run before this one. Its group lets no other one merge
    meanwhile, so a merge of that time is the one that it made."""
    if attempt.number == 1:
        return []
    jobs = api.records(f"/repos/{repository}/actions/runs/{attempt.run}/jobs?filter=all", "jobs")
    earlier = [job for job in jobs if job["name"] == JOB and job["run_attempt"] < attempt.number]
    return [(job["started_at"], job["completed_at"]) for job in earlier]


def pull_requests_of(woken, attempt, repository, api):
    """The pull requests that a run which completed can let in: its own, then each other one that is open on the same
    commit. Of one that is started again, that which it merged before it stopped, and no other.

    GitHub keeps a check with the commit, whatever pull request it ran for, so one that was pending can have held them
    all. One that is merged is there for its own run alone, which may have to test the commit of the merge.
    source: https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit: until the
    commit is in main, those that are open and those that were merged; pull request 521 of this repository, whose branch
    is deleted, is given for its head."""
    ours = [
        pr
        for pr in api.records(f"/repos/{repository}/commits/{woken.head}/pulls")
        if pr["head"]["sha"] == woken.head
        and (pr["head"].get("repo") or {}).get("full_name") == repository
        and pr["base"]["ref"] == "main"
    ]
    # A branch can have one that was merged and one that is open now. sorted() keeps the order of equals.
    own = sorted(filter(woken.is_own, ours), key=lambda pr: pr["state"] != "open")[:1]
    spans, turns = _spans(attempt, repository, api), {"alone": [], "first": [], "later": [], "left_out": []}
    for pr in ours:
        merged = pr["merged_at"]
        merged_here = merged is not None and any(start <= merged <= end for start, end in spans)
        turns[PROVED.answer("turn", merged_here, pr in own, pr["state"] == "open")].append(pr)
    looked_at = turns["alone"] or turns["first"] + turns["later"]
    require(all(type(pr["number"]) is int and pr["number"] > 0 for pr in looked_at), "invalid PR number")
    if not looked_at:
        # A new head has a gate and a review of its own, and one that is opened again has a new gate.
        raise Held(
            "merge held: no pull request of this repository into main has this head now. It is that of a fork, it goes "
            "into another branch, its branch moved on, or it was closed"
        )
    return looked_at


def review_threads(number, repository, api):
    """The review threads of the pull request, page by page."""
    owner, name = repository.split("/")
    after = None
    while True:
        answer = api.request(
            "POST",
            "/graphql",
            {"query": REVIEW_THREADS, "variables": {"owner": owner, "name": name, "number": number, "after": after}},
        )
        try:
            threads = answer["data"]["repository"]["pullRequest"]["reviewThreads"]
            page, nodes = threads["pageInfo"], threads["nodes"]
        except (KeyError, TypeError) as exc:
            # GraphQL answers an error with HTTP 200, `errors` and no data.
            raise PostMergeError("GitHub returned no review threads") from exc
        yield from nodes
        if not page["hasNextPage"]:
            return
        after = page["endCursor"]
