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
import re
import runpy
import subprocess
import sys
import unittest
from unittest import mock
from urllib.parse import parse_qs

import yaml

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / ".github/workflows/pipeline-post-merge.yml"
CLOSER = ROOT / "scripts/ci_close_issues.py"
REPO = "cdeust/ai-architect-mcp-spec"
SILENCE = "::notice title=No answer::GITHUB"
ENV = {"GITHUB_REPOSITORY": REPO, "PR_NUMBER": "908", "GH_TOKEN": "t"}
BODY = "Closed by #908, merged by the resolver (its GITHUB_TOKEN merge does not trigger GitHub's closing keywords)."


BOT = {"login": "github-actions[bot]"}
MERGED, CLOSED = "2026-12-24T10:00:00Z", "2026-12-24T10:01:00Z"


QUERY = (
    "query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { "
    "pullRequest(number: $number) { merged mergedAt mergedBy { login } closingIssuesReferences(first: 100, after: $after) { "
    "pageInfo { hasNextPage endCursor } nodes { number state repository { nameWithOwner } } } } } }"
)
def comment(body="Closed by #908, merged by the resolver.", user=BOT, at=CLOSED):
    return {"user": user, "body": body, "updated_at": at}


def event(what="closed", by=BOT, at=CLOSED):
    return {"event": what, "actor": by, "created_at": at}


class Github:
    """The issues, their comments and the pull request #908, as GitHub answers for them. `issues`: number, state, and
    what is not usual. `cut`: the number of the write whose answer does not come."""

    def __init__(self, *issues, merger="github-actions", merged=True, size=100, cut=None):
        self.issues = {
            number: {"state": state, "repository": REPO, "closed_by": None, "closed_at": None, "comments": [],
                     "events": [], **more}  # fmt: skip
            for number, state, more in issues
        }
        self.merger, self.merged, self.size, self.cut = merger, merged, size, cut
        self.calls, self.writes, self.change = [], [], lambda data: data

    def page(self, after):
        start = int(after or 0)
        numbers = sorted(self.issues)
        rows = [
            {"number": n, "state": self.issues[n]["state"], "repository": {"nameWithOwner": self.issues[n]["repository"]}}
            for n in numbers[start : start + self.size]
        ]
        end = start + self.size
        info = {"hasNextPage": end < len(numbers), "endCursor": str(end) if rows else None}
        pull = {
            "merged": self.merged,
            "mergedAt": MERGED if self.merged else None,
            "mergedBy": {"login": self.merger} if self.merged else None,
            "closingIssuesReferences": {"pageInfo": info, "nodes": rows},
        }
        return self.change({"data": {"repository": {"pullRequest": pull}}})

    def answer(self, method, path, payload):
        self.calls.append((method, path, payload))
        if path == "/graphql":
            owner, name = REPO.split("/")
            asked = payload["variables"]
            assert (method, asked) == ("POST", {"owner": owner, "name": name, "number": 908, "after": asked["after"]})
            # GitHub gives what the query names, and nothing else.
            assert " ".join(payload["query"].split()) == QUERY, payload["query"]
            return self.page(asked["after"])
        found = re.fullmatch(rf"/repos/{REPO}/issues/([0-9]+)(/comments|/events)?(?:\?(.*))?", path)
        issue = self.issues[int(found[1])]
        if method == "GET" and found[2]:
            asked = {name: values[0] for name, values in parse_qs(found[3], strict_parsing=True).items()}
            of_time = {"since"} if found[2] == "/comments" else set()
            assert asked.keys() == {"per_page", "page"} | of_time and asked["per_page"] == "100", asked
            rows = [one for one in issue[found[2][1:]] if not of_time or one["updated_at"] >= asked["since"]]
            start = 100 * (int(asked["page"]) - 1)
            return rows[start : start + 100]
        if method == "GET":
            return {name: issue[name] for name in ("closed_by", "closed_at")}
        if found[2]:
            issue["comments"].append(comment(payload["body"]))
        else:
            assert (method, payload) == ("PATCH", {"state": "closed", "state_reason": "completed"})
            issue.update(state="CLOSED", closed_by=BOT, closed_at=CLOSED)
            issue["events"].append(event())
        self.writes.append((method, int(found[1])))
        if len(self.writes) == self.cut:
            raise self.program["REST"]["Unanswered"]("the answer was lost")
        return {}

    def ends(self):
        """The exit code of the program, what it writes and why it fails, with this answer in the place of GitHub's."""
        self.program = runpy.run_path(str(CLOSER))
        self.program["REST"]["GitHub"].request = lambda _, method, path, body=None: self.answer(method, path, body)
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, ENV), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = self.program["main"]()
        return code, out.getvalue(), err.getvalue()

    def run(self):
        code, out, err = self.ends()
        assert (code, err, SILENCE in out) == (0, "", False), (code, out, err)
        return out


class CloseIssuesTests(unittest.TestCase):
    def test_each_open_linked_issue_is_closed_then_commented(self):
        github = Github((801, "OPEN", {}), (802, "OPEN", {}))
        self.assertEqual(github.run(), "#801 closed by #908\n#802 closed by #908\n")
        self.assertEqual(github.writes, [("PATCH", 801), ("POST", 801), ("PATCH", 802), ("POST", 802)])
        self.assertEqual([one["body"] for one in github.issues[801]["comments"]], [BODY])

    def test_an_issue_of_another_repository_is_left_alone(self):
        github = Github((12, "OPEN", {"repository": "someone/other"}))
        self.assertEqual(github.run(), "someone/other#12: another repository, left alone\n")
        self.assertEqual([method for method, _, _ in github.calls], ["POST"])  # the query only

    def test_the_issues_of_every_page_are_closed(self):
        github = Github(*[(number, "OPEN", {}) for number in range(1, 102)])
        github.run()
        asked = [sent["variables"]["after"] for _, url, sent in github.calls if url.endswith("/graphql")]
        self.assertEqual(asked, [None, "100"])
        self.assertEqual([number for method, number in github.writes if method == "PATCH"], list(range(1, 102)))

    def test_a_pull_request_that_names_no_issue_closes_none(self):
        github = Github()
        self.assertEqual((github.run(), github.writes), ("PR #908 names no issue to close\n", []))

    def test_a_merge_by_a_person_is_left_to_github(self):
        github = Github((801, "OPEN", {}), merger="cdeust")
        self.assertEqual(github.run(), "PR #908 merged by cdeust: GitHub closes its issues\n")
        self.assertEqual([method for method, _, _ in github.calls], ["POST"])  # the query only

    def test_an_issue_that_another_closed_is_left_alone(self):
        for who in ({"login": "cdeust"}, None):
            with self.subTest(who):
                github = Github((801, "CLOSED", {"closed_by": who, "closed_at": CLOSED}))
                self.assertEqual((github.run(), github.writes), ("#801 already closed\n", []))

    def test_a_job_that_was_cut_does_the_rest_and_nothing_twice(self):
        for cut in (1, 2, 3, 4):
            with self.subTest(cut):
                github = Github((801, "OPEN", {}), (802, "OPEN", {}), cut=cut)
                code, out, _ = github.ends()
                self.assertEqual((code, out.splitlines()[-1]), (1, SILENCE))
                github.run()
                self.assertEqual(sorted(github.writes), [("PATCH", 801), ("PATCH", 802), ("POST", 801), ("POST", 802)])
                self.assertEqual([len(github.issues[number]["comments"]) for number in (801, 802)], [1, 1])

    def test_an_issue_that_somebody_opened_again_since_stays_open(self):
        many = [event("labeled") for _ in range(250)]
        for before in ([], many):
            for comments in ([], [comment()]):
                for at in (MERGED, CLOSED):
                    with self.subTest(before=len(before), comments=len(comments), at=at):
                        events = [*before, event(at=at), event("reopened", {"login": "someone"})]
                        github = Github((801, "OPEN", {"events": events, "comments": comments}))
                        said = "#801 was closed since the merge of #908 and opened again: left open\n"
                        self.assertEqual((github.run(), github.writes), (said, []))

    def test_one_that_was_cut_before_its_comment_leaves_an_issue_opened_again_since(self):
        github = Github((801, "OPEN", {}), cut=1)
        self.assertEqual(github.ends()[:2], (1, f"{SILENCE}\n"))
        github.issues[801].update(state="OPEN", closed_by=None, closed_at=None)
        self.assertEqual(github.run(), "#801 was closed since the merge of #908 and opened again: left open\n")
        self.assertEqual(github.writes, [("PATCH", 801)])

    def test_what_others_wrote_or_was_said_of_another_merge_closes_as_usual(self):
        """An issue that is open, and that this job did not close since the merge, was opened before it."""
        for there in (
            event(by={"login": "someone"}), event(by=None), event("reopened"), event("labeled"), event(at="2026-12-24T09:59:59Z"),
        ):  # fmt: skip
            with self.subTest(there):
                github = Github((801, "OPEN", {"events": [there], "comments": [comment(at="2026-12-24T09:59:59Z")]}))
                self.assertEqual(github.run(), "#801 closed by #908\n")

    def test_the_comment_that_a_cut_attempt_did_not_write_is_written(self):
        """And none on an issue that an earlier merge closed: this one did not."""
        body = comment()["body"]
        for at, written in ((MERGED, True), (CLOSED, True), ("2026-12-24T09:59:59Z", False)):
            for there in ([], [comment(user={"login": "someone"})], [comment(user=None)], [comment("See: " + body)]):
                with self.subTest(at=at, there=there):
                    github = Github((801, "CLOSED", {"closed_by": BOT, "closed_at": at, "comments": there}))
                    self.assertEqual(github.run(), "#801 closed by #908\n" if written else "#801 already closed\n")
                    self.assertEqual(github.writes, [("POST", 801)] if written else [])

    def test_the_comment_of_another_merge_that_closed_it_is_enough(self):
        closed = {"closed_by": BOT, "closed_at": CLOSED, "comments": [comment("Closed by #910, merged by the resolver.")]}
        github = Github((801, "CLOSED", closed))
        self.assertEqual((github.run(), github.writes), ("#801 already closed\n", []))

    def test_a_pr_that_is_not_merged_stops_the_job(self):
        # It was merged when the resolver looked: the job asks again.
        github = Github((801, "OPEN", {}), merged=False)
        self.assertEqual(github.ends(), (1, f"{SILENCE}\n", "close-issues: PR #908 is not merged\n"))
        self.assertEqual(github.writes, [])

    def test_an_answer_with_an_error_or_without_a_part_stops_the_job_before_it_closes_anything(self):
        def lacks(*path):
            def change(answer):
                at = answer["data"]
                for name in path[:-1]:
                    at = at[name]
                at[path[-1]] = None
                return answer

            return change

        pull = ("repository", "pullRequest")
        nodes = (*pull, "closingIssuesReferences", "nodes")
        no_right = "Resource not accessible by integration"
        refused = [("errors", [{"message": no_right}])]
        silent = [("errors", [{"message": "Something went wrong while executing your query"}]), ("data", None)]
        for name, change in {
            **{
                f"{part} {value}": lambda answer, part=part, value=value: {**answer, part: value}
                for part, value in refused + silent
            },
            **{" ".join(map(str, path)): lacks(*path) for path in (
                ("repository",), pull, (*pull, "mergedBy"), (*pull, "mergedAt"), nodes, (*nodes, 1), (*nodes, 1, "state"),
            )},
        }.items():  # fmt: skip
            with self.subTest(name):
                github = Github((801, "OPEN", {}), (802, "OPEN", {}))
                github.change = change
                code, out, why = github.ends()
                self.assertEqual((code, out, github.writes), (1, "" if no_right in name else f"{SILENCE}\n", []))
                self.assertRegex(why, r"^close-issues: GitHub gave no whole answer(, errors: \[\{'message': .*\}\])?\n$")
                self.assertEqual("errors:" in why, "errors" in name)
                self.assertEqual(no_right in why, no_right in name)

    def test_the_program_that_the_job_runs_ends_with_its_code(self):
        # GitHub is a proxy that nobody holds: port 1, https://www.iana.org/assignments/service-names-port-numbers.
        env = {**ENV, "PATH": os.environ["PATH"], "HTTPS_PROXY": "http://127.0.0.1:1"}
        done = subprocess.run([sys.executable, "-I", "-B", str(CLOSER)], env=env, capture_output=True, text=True)
        self.assertEqual((done.returncode, done.stdout), (1, f"{SILENCE}\n"))
        self.assertRegex(done.stderr, r"^close-issues: GitHub POST /graphql: .*\n$")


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
