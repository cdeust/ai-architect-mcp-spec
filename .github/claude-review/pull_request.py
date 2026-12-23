"""The pull request that the resolver judges, as GitHub gives it: its identity, its base, its files and its threads."""

from github_rest import PostMergeError, require


# source: GitHub REST "List pull requests files": "Responses include a maximum of
# 3000 files."
PR_FILES_LISTED_AT_MOST = 3000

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
    require(pr.get("head", {}).get("sha") == head, "PR head advanced after testing")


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


def pr_files(pr, repository, api):
    """The paths a PR touches; a rename counts under both of its names.

    Held when the listing may be partial: GitHub lists 3000 files at most, and
    a file beyond them (a gate workflow) would go unseen. The listing must hold
    exactly the PR's `changed_files`, fewer than that bound.
    """
    files = set()
    rows = 0
    for row in api.records(f"/repos/{repository}/pulls/{pr['number']}/files"):
        rows += 1
        files |= {row.get("filename"), row.get("previous_filename")} - {None}
    require(
        rows < PR_FILES_LISTED_AT_MOST and rows == pr.get("changed_files"),
        "merge held: GitHub lists the PR's files only in part, and the owner merges it by hand",
    )
    return files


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


def based_since(number, repository, api):
    """When the pull request got the base that it has, and "" when that is the one that it was opened with.

    A base that changes makes another diff of the same head, and starts neither a gate nor a review. Each event of the
    base counts, one that failed too: it can only ask for a review more.
    source: https://docs.github.com/en/rest/using-the-rest-api/issue-event-types, `base_ref_changed`,
    `automatic_base_change_succeeded`, `automatic_base_change_failed`
    """
    events = api.records(f"/repos/{repository}/issues/{number}/events")
    return max((event["created_at"] for event in events if "base" in event["event"]), default="")
