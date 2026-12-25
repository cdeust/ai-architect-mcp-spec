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


def pull_requests_of(woken, attempt, repository):
    """The pull requests that a run which completed can let in: its own, then each other one that is open on the same
    commit. Of one that is started again, that which it merged before it stopped, and no other; none, and an error, when
    nothing says whether it merged one while another is still open.

    GitHub keeps a check with the commit, whatever pull request it ran for, so one that was pending can have held them
    all. One that is merged is there for its own run alone, which may have to test the commit of the merge.
    source: https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit: until the
    commit is in main, those that are open and those that were merged; pull request 521 of this repository, whose branch
    is deleted, is given for its head."""
    ours = {
        pr["number"]: pr
        for head in woken.heads
        for pr in woken.api.records(f"/repos/{repository}/commits/{head}/pulls")
        if pr["head"]["sha"] == head
        and (pr["head"].get("repo") or {}).get("full_name") == repository
        and pr["base"]["ref"] == "main"
    }
    turns = _turns(woken, ours, merged_before(attempt, repository, woken.api))
    if turns["unsure"]:
        raise PostMergeError(_which_one(turns["unsure"], [pr for pr in ours.values() if pr["state"] == "open"]))
    looked_at = turns["alone"] or turns["first"] + turns["later"]
    require(all(type(pr["number"]) is int and pr["number"] > 0 for pr in looked_at), "invalid PR number")
    if not looked_at:
        # A new head has a gate and a review of its own, and one that is opened again has a new gate.
        raise Held(
            "merge held: no pull request of this repository into main has this head now. It is that of a fork, it goes "
            "into another branch, its branch moved on, or it was closed"
        )
    return looked_at


def _turns(woken, ours, before):
    """The pull requests of the run, by their number, and those that main got by its earlier attempts, by the turn that
    the table gives to each. When none was named, one that is known by its time is this run's own if the run came for
    it: for its head, or, of a review, for its branch, which can have moved on since. The review then has a second head,
    and while one is open at the other of the two, the run was as likely merging that one."""
    # A branch can have one that was merged and one that is open now. sorted() keeps the order of equals.
    own = [pr["number"] for pr in sorted(filter(woken.is_own, ours.values()), key=lambda pr: pr["state"] != "open")][:1]
    open_at = {pr["head"]["sha"] for pr in ours.values() if pr["state"] == "open"}
    came_for = {
        number
        for number, pr in before.meanwhile.items()
        if (woken.by_review and woken.is_own(pr))
        or (pr["head"]["sha"] in woken.heads and open_at <= {pr["head"]["sha"]})
    }
    merged_here = before.named.keys() or came_for
    turns = {"alone": [], "unsure": [], "first": [], "later": [], "left_out": []}
    for number, pr in {**ours, **before.meanwhile, **before.named}.items():
        turn = PROVED.answer(
            "turn",
            number in merged_here,
            number in before.meanwhile,
            bool(merged_here),
            bool(open_at),
            number in own,
            pr["state"] == "open",
        )
        turns[turn].append(pr)
    return turns


def _which_one(merged, still_open):
    """What a person reads when nothing says which of these the run merged, and does then. A merge that a job
    made is tested by the run of a gate alone, for any other leaves it to the run that asked for it."""
    made, left = (", ".join(f"#{pr['number']}" for pr in some) for some in (merged, still_open))
    return (
        f"nothing says what an attempt of this run merged, for it was cut or wrote more than GitHub keeps: a job "
        f"merged {made} meanwhile, for this run or, late, for another one. Still open: {left}. Start the last Pipeline "
        f"of {left} again: its end judges it anew. The merge commit of {made} is tested by the run that asked for that "
        f"merge; where there is none, start the last gate of {made} again too"
    )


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
            if any(None in thread["comments"]["nodes"] for thread in nodes):
                raise LookupError("a review thread is left out")
        except (LookupError, TypeError) as exc:
            # GraphQL answers an error with HTTP 200, `errors` and no data.
            raise PostMergeError("GitHub returned no review threads") from exc
        yield from nodes
        if not page["hasNextPage"]:
            return
        after = page["endCursor"]
