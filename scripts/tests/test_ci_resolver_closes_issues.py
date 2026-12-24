"""The post-merge engine closes the issues a resolver-merged PR names.

GitHub ignores closing keywords when the merge is made with the workflow's
GITHUB_TOKEN: the 8 resolver merges with `Closes #N` before 2026-11-06 left every
issue open (#801 after #908), while merges by a person closed theirs within minutes.
The `close-issues` job closes what GitHub links to the PR (scripts/ci_close_issues.py).
It is run here against a fake API that records each call.
"""

import contextlib
import io
import os
from pathlib import Path
import runpy
import subprocess
import sys
import unittest
import unittest.mock

import yaml

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / ".github/workflows/pipeline-post-merge.yml"
CLOSER = ROOT / "scripts/ci_close_issues.py"
REPO = "cdeust/ai-architect-mcp-spec"
ISSUE = f"/repos/{REPO}/issues/801"
SILENCE = "::notice title=No answer::GITHUB"
ENV = {"GITHUB_REPOSITORY": REPO, "PR_NUMBER": "908", "GH_TOKEN": "t", "GITHUB_RUN_ATTEMPT": "1"}
BODY = "Closed by #908, merged by the resolver (its GITHUB_TOKEN merge does not trigger GitHub's closing keywords)."


def run_closer(responses, attempt="1"):
    """The exit code, the calls of the API and what is printed. `responses` gives the answer to a call, or the error."""
    ns, calls = runpy.run_path(str(CLOSER)), []

    def request(self, method, path, body=None):
        calls.append((method, path, body))
        answer = responses.get((method, path.partition("?")[0].rsplit("/", 1)[-1]), {})
        if isinstance(answer, tuple):
            kind, said = answer
            raise ns["REST"][kind](said)
        return answer

    ns["REST"]["GitHub"].request = request
    env = {**ENV, "GITHUB_RUN_ATTEMPT": attempt}
    out, err = io.StringIO(), io.StringIO()
    with unittest.mock.patch.dict(os.environ, env), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = ns["main"]()
    return code, calls, out.getvalue(), err.getvalue()


def graphql(merged, issues, merger="github-actions", more=False):
    nodes = [
        {"number": n, "state": state, "repository": {"nameWithOwner": repo}}
        for n, state, repo in ((*i, REPO) if len(i) == 2 else i for i in issues)
    ]
    links = {"pageInfo": {"hasNextPage": more}, "nodes": nodes}
    pull = {"merged": merged, "mergedAt": "2026-12-24T10:00:00Z", "mergedBy": merger and {"login": merger}}
    pull["closingIssuesReferences"] = links
    return {("POST", "graphql"): {"data": {"repository": {"pullRequest": pull}}}}


class CloseIssuesTests(unittest.TestCase):
    def calls(self, responses, attempt="1"):
        code, calls, said, _ = run_closer(responses, attempt)
        self.assertEqual((code, SILENCE in said), (0, False))
        return calls

    def refused(self, responses, cause):
        """It fails, says why, and writes nothing on GitHub. True when it says that it got no answer."""
        code, calls, said, why = run_closer(responses)
        self.assertEqual((code, [method for method, _, _ in calls]), (1, ["POST"]))  # the query only
        self.assertIn(cause, why)
        return said == f"{SILENCE}\n"

    def test_each_open_linked_issue_is_closed_then_commented(self):
        query, *writes = self.calls(graphql(True, [(801, "OPEN"), (802, "OPEN")]))
        self.assertEqual(query[2]["variables"], {"owner": "cdeust", "name": "ai-architect-mcp-spec", "number": 908})
        # What it reads of the answer is what it asks for.
        fields = """merged mergedAt mergedBy { login } closingIssuesReferences(first: 50) {
            pageInfo { hasNextPage } nodes { number state repository { nameWithOwner } } }"""
        asked = " ".join(query[2]["query"].split())
        self.assertIn(f"pullRequest(number: $number) {{ {' '.join(fields.split())} }}", asked)
        closed = {"state": "closed", "state_reason": "completed"}
        other = ISSUE.replace("801", "802")
        self.assertEqual(
            writes,
            [
                ("PATCH", ISSUE, closed),
                ("POST", f"{ISSUE}/comments", {"body": BODY}),
                ("PATCH", other, closed),
                ("POST", f"{other}/comments", {"body": BODY}),
            ],
        )

    def test_what_is_not_its_to_close_is_left_alone(self):
        for responses, said in (
            (graphql(True, [(12, "OPEN", "someone/other")]), "someone/other#12: another repository, left alone\n"),
            # GitHub closes the issues itself when a person merges.
            (graphql(True, [(801, "OPEN")], merger="cdeust"), "PR #908 merged by cdeust: GitHub closes its issues\n"),
            # An account that is gone.
            (graphql(True, [(801, "OPEN")], merger=None), "PR #908 merged by None: GitHub closes its issues\n"),
            (graphql(True, [(801, "CLOSED")]), "#801 already closed\n"),
            (graphql(True, []), "PR #908 names no issue to close\n"),
        ):
            with self.subTest(said):
                code, calls, printed, _ = run_closer(responses)
                self.assertEqual((code, [method for method, _, _ in calls], printed), (0, ["POST"], said))

    def test_it_says_what_it_closed(self):
        _, _, said, _ = run_closer(graphql(True, [(801, "OPEN"), (802, "CLOSED")]))
        self.assertEqual(said, "#801 closed by #908\n#802 already closed\n")

    def test_the_program_that_the_job_runs_ends_with_its_code(self):
        # GitHub is a proxy that nobody holds: port 1, https://www.iana.org/assignments/service-names-port-numbers.
        env = {**ENV, "PATH": os.environ["PATH"], "HTTPS_PROXY": "http://127.0.0.1:1"}
        done = subprocess.run([sys.executable, "-I", "-B", str(CLOSER)], env=env, capture_output=True, text=True)
        self.assertEqual((done.returncode, done.stdout), (1, f"{SILENCE}\n"))
        self.assertRegex(done.stderr, r"^close-issues: GitHub POST /graphql: .*\n$")

    def test_more_than_fifty_linked_issues_stop_the_job(self):
        self.assertFalse(self.refused(graphql(True, [(801, "OPEN")], more=True), "links over 50 issues"))

    def test_a_pr_that_is_not_merged_stops_the_job(self):
        self.assertFalse(self.refused(graphql(False, [(801, "OPEN")]), "PR #908 is not merged"))

    def test_graphql_errors_stop_the_job_and_only_those_of_github_start_it_again(self):
        for message, silent in (
            ("Could not resolve to a PullRequest with the number of 908.", False),
            ("Something went wrong while executing your query on 2026-12-24T10:00:00Z.", True),
            ("API rate limit already exceeded for user ID 7.", True),
        ):
            with self.subTest(message):
                answer = {("POST", "graphql"): {"errors": [{"message": message}]}}
                self.assertIs(self.refused(answer, message), silent)

    def test_a_call_without_an_answer_starts_the_job_again_and_a_refusal_does_not(self):
        for kind, silent in (("Unanswered", True), ("PostMergeError", False)):
            with self.subTest(kind):
                answer = {("POST", "graphql"): (kind, "GitHub POST /graphql: HTTP x")}
                self.assertIs(self.refused(answer, "HTTP x"), silent)

    def test_the_next_attempt_writes_the_comment_whose_answer_was_lost(self):
        """The issue is closed by then. It has no comment when it was that one that GitHub did not take."""
        linked = graphql(True, [(801, "CLOSED")])
        mine = {"closed_by": {"login": "github-actions[bot]"}, "closed_at": "2026-12-24T10:00:09Z"}
        for name, issue, comments, attempt, writes in (
            ("closed here, without its comment", mine, [{"body": "another"}], "2", True),
            ("closed here, with it", mine, [{"body": "another"}, {"body": BODY}], "2", False),
            ("closed in the second of the merge", {**mine, "closed_at": "2026-12-24T10:00:00Z"}, [], "2", True),
            ("closed before the merge", {**mine, "closed_at": "2026-12-24T09:59:59Z"}, [], "2", False),
            ("closed by a person", {**mine, "closed_by": {"login": "cdeust"}}, [], "2", False),
            ("closed by an account that is gone", {**mine, "closed_by": None}, [], "2", False),
            ("at the first attempt", mine, [], "1", False),
        ):
            with self.subTest(name):
                calls = self.calls({**linked, ("GET", "801"): issue, ("GET", "comments"): comments}, attempt)
                wrote = [call for call in calls[1:] if call[0] != "GET"]
                self.assertEqual(wrote, [("POST", f"{ISSUE}/comments", {"body": BODY})] if writes else [])


class JobContractTests(unittest.TestCase):
    def setUp(self):
        self.jobs = yaml.safe_load(ENGINE.read_text(encoding="utf-8"))["jobs"]
        self.job = self.jobs["close-issues"]

    def test_the_job_runs_after_a_successful_resolve_only(self):
        self.assertEqual(self.job["needs"], "resolve")
        self.assertIn("needs.resolve.result == 'success'", self.job["if"])

    def test_the_job_can_write_issues_and_nothing_else(self):
        self.assertEqual(self.job["permissions"], {"contents": "read", "issues": "write", "pull-requests": "read"})

    def test_it_runs_the_program_of_main_with_the_merged_pr(self):
        """The run is one of the default branch, so its checkout has a commit of it."""
        checkout, close = self.job["steps"]
        self.assertRegex(checkout["uses"], "^actions/checkout@[0-9a-f]{40}$")
        self.assertEqual(checkout["with"], {"persist-credentials": False})
        self.assertEqual(close["run"], "python3 -I scripts/ci_close_issues.py")
        self.assertEqual(
            close["env"],
            {"GH_TOKEN": "${{ github.token }}", "PR_NUMBER": "${{ needs.resolve.outputs.pr_number }}"},
        )

    def test_the_resolver_exposes_the_merged_pr_number(self):
        self.assertEqual(self.jobs["resolve"]["outputs"]["pr_number"], "${{ steps.resolve.outputs.pr_number }}")


if __name__ == "__main__":
    unittest.main()
