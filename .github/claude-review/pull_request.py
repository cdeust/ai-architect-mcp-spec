"""The pull request that the resolver judges, as GitHub gives it: its identity and its threads."""

from urllib.parse import quote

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


def pull_request_of(run, repository, api):
    """The pull request that a run of the gate is of: that of its branch and its commit, the open one before one that
    was merged or closed, and the last of those. All that can hold it is asked of this one afterwards.

    GitHub gives a run the open pull requests of its branch and those of its commit alike. Another branch can be put on
    the same commit, so the list says nothing, and the branch is asked for: it has one open pull request into main at
    most. sources: https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run, `pull_requests`;
    https://docs.github.com/en/rest/pulls/pulls#list-pull-requests, `head`"""
    prefix = f"/repos/{repository}"
    branch = quote(run["head_branch"], safe="")
    asked = f"{prefix}/pulls?state=all&base=main&head={repository.split('/')[0]}:{branch}"
    pulls = list(api.records(asked))
    of_commit = [pr for pr in pulls if pr.get("head", {}).get("sha") == run["head_sha"]]
    # GitHub gives the last one that was opened first, and sorted() keeps the order of equals.
    found = sorted(of_commit or pulls, key=lambda pr: pr.get("state") != "open")
    require(found, "source run is of no PR into main")
    number = found[0].get("number")
    require(type(number) is int and number > 0, "invalid PR number")
    pr = api.request("GET", f"{prefix}/pulls/{number}")
    pr_identity(pr, repository, run["head_sha"])
    return number, pr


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
