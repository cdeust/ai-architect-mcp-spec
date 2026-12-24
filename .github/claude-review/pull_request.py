"""The pull requests that the resolver judges, as GitHub gives them: which they are, and the threads of one."""

from earlier_attempts import merged_before
from gate_run import PROVED
from github_rest import Held, PostMergeError, require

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
        for head in woken.heads
        for pr in api.records(f"/repos/{repository}/commits/{head}/pulls")
        if pr["head"]["sha"] == head
        and (pr["head"].get("repo") or {}).get("full_name") == repository
        and pr["base"]["ref"] == "main"
    ]
    # A branch can have one that was merged and one that is open now. sorted() keeps the order of equals.
    own = [pr["number"] for pr in sorted(filter(woken.is_own, ours), key=lambda pr: pr["state"] != "open")][:1]
    made = merged_before(attempt, repository, api)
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
            # GraphQL can leave one out of a list, without an error.
            if any(thread is None or None in thread["comments"]["nodes"] for thread in nodes):
                raise LookupError("a review thread is left out")
        except (LookupError, TypeError) as exc:
            # GraphQL answers an error with HTTP 200, `errors` and no data.
            raise PostMergeError("GitHub returned no review threads") from exc
        yield from nodes
        if not page["hasNextPage"]:
            return
        after = page["endCursor"]
