"""What the Claude review says of the exact head of a pull request, against the base that it has (ADR-1121)."""

from functools import cache, partial

from merge_hold import Review, review_counts
from pull_request import based_since
from receipt import comment_verdict


def _ran_the_review(run_id, prefix, api):
    """True when the `Claude review` job of this run executed the `PR Review` step."""
    jobs = api.records(f"{prefix}/actions/runs/{run_id}/jobs", "jobs")
    return any(
        job.get("name") == "Claude review"
        and any(
            step.get("name") == "PR Review" and step.get("conclusion") == "success" for step in job.get("steps") or []
        )
        for job in jobs
    )


def reviews_of(number, head, repository, api):
    """The runs of claude-review.yml for `head`, each with what the table asks of it.

    What a run reviewed is asked only if the rest lets it count. A run that is started again keeps the pull request that
    it began with, and the moment that it was created."""
    prefix = f"/repos/{repository}"
    since = based_since(number, repository, api)
    runs = api.records(f"{prefix}/actions/workflows/claude-review.yml/runs?head_sha={head}", "workflow_runs")
    return [
        Review(
            run["id"],
            run.get("head_sha") == head,
            run.get("conclusion") == "success",
            run["created_at"] > since,
            cache(partial(_ran_the_review, run["id"], prefix, api)),
        )
        for run in runs
    ]


def verdict_of(reviews, number, repository, api):
    """The last verdict that a comment gives with the link of one of `reviews`, "approve" or "block"; None without one.

    A review that does not count, of an older head or against an older base, links a run that is not among them."""
    ids = {str(review.run) for review in reviews if review_counts(review)}
    verdicts = [
        (comment["updated_at"], verdict)
        for comment in api.records(f"/repos/{repository}/issues/{number}/comments")
        if (verdict := comment_verdict(comment, repository, ids)) is not None
    ]
    return max(verdicts)[1] if verdicts else None
