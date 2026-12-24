"""The pull requests that the resolver judges, as GitHub gives them: which they are, and the threads of one."""

from typing import NamedTuple

from gate_run import PROVED
from github_rest import Held, PostMergeError, Unanswered, require

# The job that merges, as GitHub names it: that of pipeline-after-merge.yml which calls, and that of
# pipeline-post-merge.yml. No other one merges beside it.
# source: run 51288264914 of this repository, whose job of this name merged pull request 513 on 23 December 2026.
JOB = "pipeline / resolve"
# Who merges with the token of a job, as GitHub names it. source: `merged_by` of pull request 513 of this repository.
MERGER = "github-actions[bot]"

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


def _merged_before(attempt, repository, api):
    """The pull requests that this run merged in an attempt before this one, by what main got while its job that merges
    ran. The run that woke it does not say which: its branch moves on, and a new pull request is opened from it.

    That job is alone in its group from the moment when a machine takes it, so what a job merged since then it merged
    itself. One that no machine took merged nothing, and GitHub gives it the time of its wait, in which another run can
    have merged. What a person merged meanwhile has that person's name. The commit of a merge has the time of the merge,
    or the second before it.
    source: https://docs.github.com/en/rest/commits/commits#list-commits, `since`; the 87 last merges of this repository
    and the 92 last ones of ai-architect-mcp-codebase; the job `pipeline / tag` of its run 50129351749, attempt 2,
    cancelled in its queue (`runner_id` 0, `started_at` the time at which it was created), read on 24 December 2026"""
    if attempt.number == 1:
        return []
    jobs = api.records(f"/repos/{repository}/actions/runs/{attempt.run}/jobs?filter=all", "jobs")
    earlier = [job for job in jobs if job["name"] == JOB and job["runner_id"] and job["run_attempt"] < attempt.number]
    spans, found = sorted((job["started_at"], job["completed_at"]) for job in earlier), []

    def meanwhile(time):
        return any(start <= time <= end for start, end in spans)

    for commit in api.records(f"/repos/{repository}/commits?sha=main&since={spans[0][0]}") if spans else ():
        if meanwhile(commit["commit"]["committer"]["date"]):
            for listed in api.records(f"/repos/{repository}/commits/{commit['sha']}/pulls"):
                pr = api.request("GET", f"/repos/{repository}/pulls/{listed['number']}")
                by = (pr["merged_by"] or {}).get("login")
                if by == MERGER and pr["merge_commit_sha"] == commit["sha"] and meanwhile(pr["merged_at"]):
                    found.append(pr)
    return found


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
    own = [pr["number"] for pr in sorted(filter(woken.is_own, ours), key=lambda pr: pr["state"] != "open")][:1]
    made = {pr["number"]: pr for pr in _merged_before(attempt, repository, api)}
    turns = {"alone": [], "first": [], "later": [], "left_out": []}
    for number, pr in {**{pr["number"]: pr for pr in ours}, **made}.items():
        turns[PROVED.answer("turn", number in made, number in own, pr["state"] == "open")].append(pr)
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
    """The review threads of the pull request, page by page. An answer without all of them is none."""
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
            raise Unanswered("GitHub returned no review threads") from exc
        # With `errors` beside the data, a part of it is missing: an open thread could be in that part.
        # source: https://spec.graphql.org/October2021/#sec-Errors, "partial data"
        if answer.get("errors"):
            raise Unanswered("GitHub returned a part of the review threads")
        yield from nodes
        if not page["hasNextPage"]:
            return
        after = page["endCursor"]
