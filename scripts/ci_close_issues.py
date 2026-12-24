#!/usr/bin/env python3
"""Close the open issues GitHub links to a PR the resolver merged.

The job `close-issues` of .github/workflows/pipeline-post-merge.yml runs it from a commit of main. When GitHub does not
answer the job says so and starts again (scripts/ci_job_retry.py): an issue that an attempt before closed stays as it
is, and gets the comment that it lacks.

Sources:
https://docs.github.com/en/graphql/reference/objects#pullrequest (closingIssuesReferences, mergedAt)
https://docs.github.com/en/rest/issues/issues#update-an-issue (state_reason, closed_by)
https://docs.github.com/en/rest/issues/comments#create-an-issue-comment
"""

import os
from pathlib import Path
import runpy
import sys

# The client of the resolver, which tells a refusal of GitHub from a silence.
REST = runpy.run_path(str(Path(__file__).resolve().parents[1] / ".github/claude-review/github_rest.py"))
SILENCES = REST["SILENCES"]
# source: the GITHUB_TOKEN actor that the resolver merges as, and that this job closes as: its GraphQL and REST logins.
RESOLVER = "github-actions"
CLOSER = "github-actions[bot]"
QUERY = """
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      merged
      mergedAt
      mergedBy { login }
      closingIssuesReferences(first: 50) {
        pageInfo { hasNextPage }
        nodes { number state repository { nameWithOwner } }
      }
    }
  }
}
"""


def linked(api, repository, number):
    """The pull request with the issues that GitHub links to it."""
    owner, name = repository.split("/")
    variables = {"owner": owner, "name": name, "number": number}
    data = api.request("POST", "/graphql", {"query": QUERY, "variables": variables})
    if data.get("errors"):
        said = SILENCES["GRAPHQL"] + str(data["errors"])
        kind = REST["Unanswered"] if SILENCES["gh_was_silent"](said) else REST["PostMergeError"]
        raise kind(f"GraphQL errors: {data['errors']}")
    return data["data"]["repository"]["pullRequest"]


def lacks_its_comment(api, path, body, merged_at):
    """True for an issue that this job closed since the merge, when the answer to its comment was lost with it."""
    issue = api.request("GET", path)
    # GitHub writes each time in one form, "2026-12-24T02:05:52Z", so the later one is the greater text.
    closed_here = (issue.get("closed_by") or {}).get("login") == CLOSER and issue["closed_at"] >= merged_at
    return closed_here and all(comment["body"] != body for comment in api.records(f"{path}/comments"))


def close(api, repository, number):
    pull = linked(api, repository, number)
    if pull["merged"] is not True:
        raise REST["PostMergeError"](f"PR #{number} is not merged")
    merger = (pull.get("mergedBy") or {}).get("login")
    if merger != RESOLVER:
        # GitHub closes the issues itself when a person merges.
        print(f"PR #{number} merged by {merger}: GitHub closes its issues")
        return
    links = pull["closingIssuesReferences"]
    if links["pageInfo"]["hasNextPage"]:
        raise REST["PostMergeError"](f"PR #{number} links over 50 issues")
    why = "its GITHUB_TOKEN merge does not trigger GitHub's closing keywords"
    body = f"Closed by #{number}, merged by the resolver ({why})."
    for issue in links["nodes"]:
        name = f"#{issue['number']}"
        if issue["repository"]["nameWithOwner"] != repository:
            print(f"{issue['repository']['nameWithOwner']}{name}: another repository, left alone")
            continue
        path = f"/repos/{repository}/issues/{issue['number']}"
        if issue["state"] == "OPEN":
            # Close first: a failed close must not leave a "Closed by" comment.
            api.request("PATCH", path, {"state": "closed", "state_reason": "completed"})
        elif os.environ["GITHUB_RUN_ATTEMPT"] == "1" or not lacks_its_comment(api, path, body, pull["mergedAt"]):
            print(f"{name} already {issue['state'].lower()}")
            continue
        api.request("POST", f"{path}/comments", {"body": body})
        print(f"{name} closed by #{number}")
    if not links["nodes"]:
        print(f"PR #{number} names no issue to close")


def main():
    try:
        api = REST["GitHub"](os.environ["GH_TOKEN"])
        close(api, os.environ["GITHUB_REPOSITORY"], int(os.environ["PR_NUMBER"]))
    except REST["PostMergeError"] as cause:
        print(f"close-issues: {REST['one_line'](cause)}", file=sys.stderr)
        if isinstance(cause, REST["Unanswered"]):
            print(SILENCES["SILENCE"])
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
