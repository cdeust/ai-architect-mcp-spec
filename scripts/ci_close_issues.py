#!/usr/bin/env python3
"""Close the open issues GitHub links to a PR the resolver merged.

The job `close-issues` of .github/workflows/pipeline-post-merge.yml runs it from a commit of main. When GitHub does not
answer the job says so and starts again (scripts/ci_job_retry.py): it does the rest then, and nothing twice. An issue
that somebody opened again since stays open.

Sources:
https://docs.github.com/en/graphql/reference/objects#pullrequest (closingIssuesReferences; `mergedBy` may be null)
https://docs.github.com/en/graphql/reference/objects#issueconnection (`nodes`, and each of them, may be null)
https://docs.github.com/en/rest/issues/issues#update-an-issue (state_reason)
https://docs.github.com/en/rest/issues/issues#get-an-issue (closed_at, closed_by)
https://docs.github.com/en/rest/issues/comments#create-an-issue-comment
https://docs.github.com/en/rest/issues/comments#list-issue-comments (since)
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
BOT = f"{RESOLVER}[bot]"
SAYS = "Closed by #"
QUERY = """
query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      merged
      mergedAt
      mergedBy { login }
      closingIssuesReferences(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { number state repository { nameWithOwner } }
      }
    }
  }
}
"""


def is_whole(value):
    """Whether nothing that was asked for is null: GraphQL may leave out a part so, without an error."""
    if isinstance(value, dict):
        # An empty page has no last entry, so no cursor.
        return all(name == "endCursor" or is_whole(held) for name, held in value.items())
    return all(map(is_whole, value)) if isinstance(value, list) else value is not None


def pages(api, repository, number):
    """The pull request once per page of the issues that it closes. An answer that is not whole is none."""
    owner, name = repository.split("/")
    after = None
    while True:
        variables = {"owner": owner, "name": name, "number": number, "after": after}
        answer = api.request("POST", "/graphql", {"query": QUERY, "variables": variables})
        errors = answer.get("errors")
        if errors or not is_whole(answer.get("data")):
            silent = not errors or SILENCES["gh_was_silent"](SILENCES["GRAPHQL"] + str(errors))
            raise REST["Unanswered" if silent else "PostMergeError"](f"GitHub gave no whole answer, errors: {errors}")
        pull = answer["data"]["repository"]["pullRequest"]
        yield pull
        page = pull["closingIssuesReferences"]["pageInfo"]
        if not page["hasNextPage"]:
            return
        after = page["endCursor"]


def said(api, path, start, since):
    """Whether a comment of this job that starts so was written since that time."""
    # The account of an author can be gone.
    comments = api.records(f"{path}/comments?since={since}")
    return any((one["user"] or {}).get("login") == BOT and one["body"].startswith(start) for one in comments)


def unsaid(api, path):
    """Whether this job closed the issue in an attempt that was cut before its comment."""
    issue = api.request("GET", path)
    return (issue["closed_by"] or {}).get("login") == BOT and not said(api, path, SAYS, issue["closed_at"])


def close(api, repository, issue, pull):
    """Closes an issue that the pull request names, and says in it which one it was. `pull`: its number and its time."""
    number, merged_at = pull
    of, name = issue["repository"]["nameWithOwner"], f"#{issue['number']}"
    if of != repository:
        print(f"{of}{name}: another repository, left alone")
        return
    path = f"/repos/{repository}/issues/{issue['number']}"
    if issue["state"] == "OPEN":
        if said(api, path, f"{SAYS}{number},", merged_at):
            # This job runs again after it did its work, and somebody has opened the issue since.
            print(f"{name} was closed by #{number} and opened again: left open")
            return
        # Close first: a failed close must not leave a "Closed by" comment.
        api.request("PATCH", path, {"state": "closed", "state_reason": "completed"})
    elif not unsaid(api, path):
        print(f"{name} already {issue['state'].lower()}")
        return
    why = "its GITHUB_TOKEN merge does not trigger GitHub's closing keywords"
    api.request("POST", f"{path}/comments", {"body": f"{SAYS}{number}, merged by the resolver ({why})."})
    print(f"{name} closed by #{number}")


def close_all(api, repository, number):
    issues = []
    for pull in pages(api, repository, number):
        if pull["merged"] is not True:
            raise REST["PostMergeError"](f"PR #{number} is not merged")
        merger = pull["mergedBy"]["login"]
        if merger != RESOLVER:
            # GitHub closes the issues itself when a person merges.
            print(f"PR #{number} merged by {merger}: GitHub closes its issues")
            return
        issues += pull["closingIssuesReferences"]["nodes"]
    # Read whole before the first close: a closed issue would move the pages.
    for issue in issues:
        close(api, repository, issue, (number, pull["mergedAt"]))
    if not issues:
        print(f"PR #{number} names no issue to close")


def main():
    try:
        api = REST["GitHub"](os.environ["GH_TOKEN"])
        close_all(api, os.environ["GITHUB_REPOSITORY"], int(os.environ["PR_NUMBER"]))
    except REST["PostMergeError"] as cause:
        print(f"close-issues: {REST['one_line'](cause)}", file=sys.stderr)
        if isinstance(cause, REST["Unanswered"]):
            print(SILENCES["SILENCE"])
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
