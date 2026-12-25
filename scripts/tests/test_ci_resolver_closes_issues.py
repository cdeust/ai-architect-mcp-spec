"""The post-merge engine closes the issues a resolver-merged PR names.

GitHub ignores closing keywords when the merge is made with the workflow's
GITHUB_TOKEN: the 8 resolver merges with `Closes #N` before 2026-11-06 left every
issue open (#801 after #908), while merges by a person closed theirs within minutes.
The `close-issues` job closes what GitHub links to the PR. Its program is run here
against a fake API that records each call, and may cut it after any of its writes.
"""

import contextlib
import io
import itertools
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from urllib.parse import parse_qs

import yaml

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / ".github/workflows/pipeline-post-merge.yml"
PROGRAM = ".github/claude-review/closer.py"
REPO = "cdeust/ai-architect-mcp-spec"
CLOSER = runpy.run_path(str(ROOT / PROGRAM))

BOT = {"login": "github-actions[bot]"}
SOMEONE = {"login": "someone"}
BEFORE, MERGED, CLOSED = "2026-12-24T09:59:59Z", "2026-12-24T10:00:00Z", "2026-12-24T10:01:00Z"
LEFT = "#801 was closed or opened again since the merge of #908: left as it is\n"
CLOSED_ALREADY = "#801 was closed already\n"
SAID = "#{}, merged by the resolver, resolves this issue. GitHub closes no issue for a merge made with GITHUB_TOKEN: that is left to the job close-issues."


QUERY = (
    "query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { "
    "pullRequest(number: $number) { merged mergedAt mergedBy { login } closingIssuesReferences(first: 100, after: $after) { "
    "pageInfo { hasNextPage endCursor } nodes { number state repository { nameWithOwner } } } } } }"
)


def comment(body=SAID.format(908), user=BOT, at=CLOSED):
    return {"user": user, "body": body, "updated_at": at}


def event(what="closed", by=BOT, at=CLOSED):
    return {"event": what, "actor": by, "created_at": at}


class Github(CLOSER["GitHub"]):
    """The issues, their comments and the pull requests that resolve them, as GitHub answers for them. `issues`: number,
    state, and what is not usual. `cut`: the number of the write after which the job is cut."""

    def __init__(self, *issues, merger="github-actions", merged=True, size=100, cut=None):
        super().__init__("a token")
        self.issues = {
            number: {"state": state, "repository": REPO, "comments": [], "events": [], **more}
            for number, state, more in issues
        }
        self.merger, self.merged, self.size, self.cut = merger, merged, size, cut
        self.calls, self.writes, self.change = [], [], lambda data: data
        # What happens once this many calls were answered: another job, or a person.
        self.meanwhile = {}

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

    def request(self, method, path, body=None):
        self.calls.append((method, path, body))
        answer = self.answer(method, path, body)
        self.meanwhile.pop(len(self.calls), lambda: None)()
        return answer

    def answer(self, method, path, body):
        if path == "/graphql":
            owner, name = REPO.split("/")
            asked = body["variables"]
            assert (method, asked) == ("POST", {"owner": owner, "name": name, "number": self.number, "after": asked["after"]})
            # GitHub gives what the query names, and nothing else.
            assert " ".join(body["query"].split()) == QUERY, body["query"]
            return self.page(asked["after"])
        found = re.fullmatch(rf"/repos/{REPO}/issues/([0-9]+)(/comments|/events)?(?:\?(.*))?", path)
        issue = self.issues[int(found[1])]
        if method == "GET":
            asked = {name: values[0] for name, values in parse_qs(found[3], strict_parsing=True).items()}
            of_time = {"since"} if found[2] == "/comments" else set()
            assert asked.keys() == {"per_page", "page"} | of_time and asked["per_page"] == "100", asked
            rows = [one for one in issue[found[2][1:]] if not of_time or one["updated_at"] >= asked["since"]]
            start = 100 * (int(asked["page"]) - 1)
            return rows[start : start + 100]
        if found[2]:
            assert method == "POST" and found[2] == "/comments"
            issue["comments"].append(comment(body["body"]))
        else:
            assert (method, body) == ("PATCH", {"state": "closed", "state_reason": "completed"})
            # GitHub tells no end of an issue that is closed.
            issue["events"] += [event()] if issue["state"] == "OPEN" else []
            issue["state"] = "CLOSED"
        self.writes.append((method, int(found[1])))
        if len(self.writes) == self.cut:
            raise ConnectionError("the machine is lost")
        return {}

    def run(self, number=908):
        self.number = number
        with contextlib.redirect_stdout(io.StringIO()) as out:
            CLOSER["main"](self, REPO, number)
        return out.getvalue()

    def said(self, number=801):
        return [one["body"] for one in self.issues[number]["comments"] if one["user"] == BOT]


class CloseIssuesTests(unittest.TestCase):
    def test_each_open_linked_issue_is_answered_then_closed(self):
        github = Github((801, "OPEN", {}), (802, "OPEN", {}))
        self.assertEqual(github.run(), "#801 closed by #908\n#802 closed by #908\n")
        self.assertEqual(github.writes, [("POST", 801), ("PATCH", 801), ("POST", 802), ("PATCH", 802)])
        self.assertEqual((github.said(), github.said(802)), ([SAID.format(908)], [SAID.format(908)]))

    def test_an_issue_of_another_repository_is_left_alone(self):
        github = Github((12, "OPEN", {"repository": "someone/other"}))
        self.assertEqual(github.run(), "someone/other#12: another repository, left alone\n")
        self.assertEqual([method for method, _, _ in github.calls], ["POST"])  # the query only

    def test_the_issues_of_every_page_are_closed(self):
        github = Github(*[(number, "OPEN", {}) for number in range(1, 102)])
        github.run()
        asked = [sent["variables"]["after"] for _, path, sent in github.calls if path == "/graphql"]
        self.assertEqual(asked, [None, "100"])
        self.assertEqual([number for method, number in github.writes if method == "PATCH"], list(range(1, 102)))

    def test_a_pull_request_that_names_no_issue_closes_none(self):
        github = Github()
        self.assertEqual((github.run(), github.writes), ("PR #908 names no issue to close\n", []))

    def test_a_merge_by_a_person_is_left_to_github(self):
        github = Github((801, "OPEN", {}), merger="cdeust")
        self.assertEqual(github.run(), "PR #908 merged by cdeust: GitHub closes its issues\n")
        self.assertEqual([method for method, _, _ in github.calls], ["POST"])  # the query only

    def test_an_issue_that_another_closed_gets_no_word_of_this_one(self):
        """A person, or this job for another pull request, which can have been cut before or after its own word."""
        for who in (SOMEONE, None, BOT):
            for at in (BEFORE, MERGED, CLOSED):
                for comments in ([], [comment(SAID.format(910))], [comment("Thanks!", SOMEONE)]):
                    with self.subTest(who=who, at=at, comments=len(comments)):
                        there = {"events": [event(by=who, at=at)], "comments": comments}
                        github = Github((801, "CLOSED", there))
                        self.assertEqual((github.run(), github.writes), (CLOSED_ALREADY, []))
                        self.assertEqual([method for method, _, _ in github.calls], ["POST"])  # the query only

    def test_two_that_resolve_one_issue_say_no_more_than_what_each_did(self):
        """Their jobs are of two pull requests, so they can run at once. Whatever the second one does between two calls
        of the first, and wherever it is cut, the word of each is there when it found the issue open, and once."""
        github = Github((801, "OPEN", {}))
        github.run()
        for call in range(1, len(github.calls) + 1):
            for cut in (None, 1, 2):
                with self.subTest(call, cut=cut):
                    github, others = Github((801, "OPEN", {})), []

                    def other(github=github, cut=cut, others=others):
                        github.cut = cut and len(github.writes) + cut
                        with contextlib.suppress(ConnectionError):
                            others.append(github.run(910))
                        github.cut, github.number = None, 908

                    github.meanwhile[call] = other
                    tells = github.run()
                    self.assertIn(tells, ("#801 closed by #908\n", LEFT))
                    said = [SAID.format(908)] * (tells != LEFT) + [SAID.format(910)] * (others != [CLOSED_ALREADY])
                    self.assertEqual((sorted(github.said()), github.issues[801]["state"]), (said, "CLOSED"))

    def test_a_job_that_was_cut_does_the_rest_and_nothing_twice(self):
        for cut in (1, 2, 3, 4):
            with self.subTest(cut):
                github = Github((801, "OPEN", {}), (802, "OPEN", {}), cut=cut)
                with self.assertRaises(ConnectionError):
                    github.run()
                github.run()
                self.assertEqual(github.writes, [("POST", 801), ("PATCH", 801), ("POST", 802), ("PATCH", 802)])

    def test_the_word_of_another_or_of_another_time_is_not_that_of_this_one(self):
        said = SAID.format(908)
        for name, there in {
            "of somebody who quotes it": comment(user=SOMEONE),
            "of an account that is gone": comment(user=None),
            "of this job, further in the text": comment("See: " + said),
            "of another pull request": comment(SAID.format(90)),
            "of one whose number begins so": comment(SAID.format(9081)),
            "of before the merge": comment(at=BEFORE),
        }.items():
            with self.subTest(name):
                github = Github((801, "OPEN", {"comments": [there]}))
                self.assertEqual(github.run(), "#801 closed by #908\n")
                self.assertEqual(github.writes, [("POST", 801), ("PATCH", 801)])
        # Its first sentence is the receipt. What comes after it can have changed between two attempts.
        first = said[: said.index(". ") + 1]
        self.assertTrue(first.endswith("resolves this issue."))
        for body, at in itertools.product((said, first, f"{first} In other words."), (MERGED, CLOSED)):
            with self.subTest("its own", body=body, at=at):
                github = Github((801, "OPEN", {"comments": [comment(body, at=at)]}))
                self.assertEqual((github.run(), github.writes), ("#801 closed by #908\n", [("PATCH", 801)]))

    def test_an_issue_that_was_opened_again_since_the_merge_stays_open_whoever_did_it(self):
        """And whoever had closed it, before the merge or since. Who opens it again wants it open."""
        many = [event("labeled") for _ in range(250)]
        for closed in (event(by=SOMEONE, at=BEFORE), event(at=BEFORE), event(by=SOMEONE), event(), event(by=None)):
            for by in (SOMEONE, BOT, None):
                for at in (MERGED, CLOSED):
                    for since in ([], many):
                        for comments in ([], [comment()]):
                            with self.subTest(closed=closed, by=by, at=at, since=len(since), said=len(comments)):
                                events = [closed, event("reopened", by, at), *since]
                                github = Github((801, "OPEN", {"events": events, "comments": comments}))
                                self.assertEqual((github.run(), github.writes), (LEFT, []))

    def test_one_that_was_closed_since_stays_open_though_its_opening_is_not_listed_yet(self):
        """It is open, and somebody closed it since the merge: it was opened again, whatever the list has."""
        for by in (BOT, SOMEONE, None):
            for at in (MERGED, CLOSED):
                with self.subTest(by=by, at=at):
                    github = Github((801, "OPEN", {"events": [event("labeled", at=BEFORE), event(by=by, at=at)]}))
                    self.assertEqual((github.run(), github.writes), (LEFT, []))

    def test_what_happened_to_it_is_asked_once_and_its_comments_only_when_it_is_to_be_closed(self):
        issue = f"/repos/{REPO}/issues/801"
        events, comments = f"{issue}/events?per_page=100&page=1", f"{issue}/comments?since={MERGED}&per_page=100&page=1"
        for there, read in (([], [events, comments]), ([event("reopened")], [events])):
            with self.subTest(there):
                github = Github((801, "OPEN", {"events": there}))
                github.run()
                self.assertEqual([path for method, path, _ in github.calls if method == "GET"], read)

    def test_an_issue_that_was_open_at_the_merge_and_is_since_is_closed(self):
        """What happened to it before the merge says nothing of the merge, and neither does a label since."""
        for name, there in {
            "never closed": [],
            "a label": [event("labeled")],
            "closed by an earlier merge and opened again": [event(at=BEFORE), event("reopened", SOMEONE, BEFORE)],
            "closed and opened again by an account that is gone": [
                event(by=None, at=BEFORE), event("reopened", None, BEFORE),
            ],  # fmt: skip
        }.items():
            with self.subTest(name):
                github = Github((801, "OPEN", {"events": there}))
                self.assertEqual(github.run(), "#801 closed by #908\n")

    def test_a_pr_that_is_not_merged_stops_the_job(self):
        github = Github((801, "OPEN", {}), merged=False)
        with self.assertRaisesRegex(CLOSER["PostMergeError"], "^PR #908 is not merged$"):
            github.run()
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
        whole = [("errors", [{"message": "nope"}]), ("data", None)]
        for name, change in {
            **{part: lambda answer, part=part, value=value: {**answer, part: value} for part, value in whole},
            **{" ".join(map(str, path)): lacks(*path) for path in (
                ("repository",), pull, (*pull, "mergedBy"), (*pull, "mergedAt"), nodes, (*nodes, 1), (*nodes, 1, "state"),
            )},
        }.items():  # fmt: skip
            with self.subTest(name):
                github = Github((801, "OPEN", {}), (802, "OPEN", {}))
                github.change = change
                with self.assertRaisesRegex(CLOSER["PostMergeError"], "^GitHub gave no whole answer, errors: "):
                    github.run()
                self.assertEqual(github.writes, [])


class JobContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.job = yaml.safe_load(ENGINE.read_text(encoding="utf-8"))["jobs"]["close-issues"]

    def test_the_job_runs_after_a_successful_resolve_only(self):
        self.assertEqual(self.job["needs"], "resolve")
        self.assertIn("needs.resolve.result == 'success'", self.job["if"])

    def test_the_job_can_write_issues_and_nothing_else(self):
        self.assertEqual(self.job["permissions"], {"contents": "read", "issues": "write", "pull-requests": "read"})

    def test_it_runs_the_program_that_main_has_and_none_of_a_pull_request(self):
        """It has no more of the repository than what the program reads."""
        checkout, runs = self.job["steps"]
        self.assertRegex(checkout["uses"], r"^actions/checkout@[0-9a-f]{40}$")
        taken = checkout["with"]["sparse-checkout"].split()
        self.assertEqual(checkout["with"].keys(), {"ref", "sparse-checkout", "persist-credentials"})
        self.assertEqual((checkout["with"]["ref"], checkout["with"]["persist-credentials"]), ("refs/heads/main", False))
        self.assertEqual(runs["run"], f"python3 -I {PROGRAM}")
        with tempfile.TemporaryDirectory() as folder:
            for path in taken:
                shutil.copytree(ROOT / path, Path(folder) / path)
            env = {"PATH": os.environ["PATH"], "GITHUB_REPOSITORY": REPO, "PR_NUMBER": "908"}
            asked = {"cwd": folder, "env": env, "capture_output": True, "text": True}
            done = subprocess.run([sys.executable, *runs["run"].split()[1:]], check=False, **asked)
        self.assertEqual((done.returncode, done.stderr), (1, "close-issues: GH_TOKEN is required\n"))
        self.assertEqual(runs["env"].keys(), {"GH_TOKEN", "PR_NUMBER"})

    def test_it_asks_for_the_pull_request_of_the_job_with_the_token_of_the_job(self):
        asked = []

        def urlopen(request, timeout):
            asked.append(request)
            return io.BytesIO(b'{"data": {"repository": {"pullRequest": {"merged": false}}}}')

        given = {"GITHUB_REPOSITORY": REPO, "PR_NUMBER": "908", "GH_TOKEN": "the token"}
        with mock.patch("urllib.request.urlopen", urlopen), mock.patch.dict(os.environ, given, clear=True):
            with self.assertRaisesRegex(SystemExit, "^close-issues: PR #908 is not merged$"):
                runpy.run_path(str(ROOT / PROGRAM), run_name="__main__")
        [request] = asked
        self.assertEqual(request.get_header("Authorization"), "Bearer the token")
        owner, name = REPO.split("/")
        self.assertEqual(
            json.loads(request.data)["variables"], {"owner": owner, "name": name, "number": 908, "after": None}
        )

    def test_one_job_at_a_time_closes_the_issues_of_a_pull_request_and_none_is_cancelled(self):
        """Two that read an issue before either wrote would both close it, or close one that was opened between."""
        group = "close-issues-${{ needs.resolve.outputs.pr_number }}"
        self.assertEqual(self.job["concurrency"], {"group": group, "queue": "max"})

    def test_the_resolver_exposes_the_merged_pr_number(self):
        text = ENGINE.read_text(encoding="utf-8")
        self.assertIn("pr_number: ${{ steps.resolve.outputs.pr_number }}", text)


if __name__ == "__main__":
    unittest.main()
