"""The pull request that the resolver judges, as GitHub gives it: its identity and its threads."""

from github_rest import Held, Unanswered, require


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
    prefix = f"/repos/{repository}"
    # PR association can be empty; accept only one exact same-repository head.
    associations = run.get("pull_requests") or []
    if not associations:
        associations = [
            pr
            for pr in api.records(f"{prefix}/commits/{run['head_sha']}/pulls")
            if pr.get("head", {}).get("sha") == run["head_sha"]
            and pr.get("head", {}).get("repo", {}).get("full_name") == repository
            and pr.get("base", {}).get("ref") == "main"
            and pr.get("base", {}).get("repo", {}).get("full_name") == repository
        ]
    require(len(associations) == 1, "source run must identify exactly one PR")
    number = associations[0].get("number")
    require(type(number) is int and number > 0, "invalid PR number")
    pr = api.request("GET", f"{prefix}/pulls/{number}")
    pr_identity(pr, repository, run["head_sha"])
    return number, pr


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
