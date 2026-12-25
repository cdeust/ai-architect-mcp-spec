"""What the resolver asks GitHub for, and what it accepts of an answer (.github/claude-review/github_rest.py)."""

from http.client import IncompleteRead
import io
import json
from pathlib import Path
import sys
import unittest
from unittest import mock
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import resolver

API = "https://api.github.com"


class GitHubAnswersTests(unittest.TestCase):
    def setUp(self):
        self.ns = resolver()
        self.asked = []

    def answers(self, *answers):
        """GitHub gives these one after another; one that is an error is raised."""
        left = iter(answers)

        def urlopen(request, timeout=None):
            self.asked.append(request)
            answer = next(left)
            if isinstance(answer, Exception):
                raise answer
            return io.BytesIO(answer if isinstance(answer, bytes) else json.dumps(answer).encode())

        self.ns["urlopen"] = urlopen
        return self.ns["GitHub"]("the-token")

    def refused(self, cause):
        return self.assertRaisesRegex(self.ns["PostMergeError"], cause)

    def test_a_request_has_the_token_and_the_body(self):
        api = self.answers({"merged": True}, {})
        self.assertEqual(api.request("PUT", "/x", {"sha": "a"}), {"merged": True})
        api.request("GET", "/y")
        put, get = self.asked
        self.assertEqual((put.method, put.full_url, put.data), ("PUT", f"{API}/x", b'{"sha": "a"}'))
        self.assertEqual((get.method, get.full_url, get.data), ("GET", f"{API}/y", None))
        self.assertEqual({one.get_header("Authorization") for one in self.asked}, {"Bearer the-token"})
        for token in ("", None):
            with self.refused("^GH_TOKEN is required$"):
                self.ns["GitHub"](token)

    def test_every_page_of_a_list_is_read_and_none_after_the_last(self):
        full = [{"id": number} for number in range(100)]
        for path, first in (("/x", "/x?"), ("/x?status=success", "/x?status=success&")):
            for last in ([], [{"id": 100}]):
                with self.subTest(path, last=last):
                    self.asked.clear()
                    self.assertEqual(list(self.answers(full, full, last).records(path)), [*full, *full, *last])
                    self.assertEqual(
                        [one.full_url for one in self.asked],
                        [f"{API}{first}per_page=100&page={page}" for page in (1, 2, 3)],
                    )

    def test_a_list_can_be_under_a_name(self):
        self.assertEqual(list(self.answers({"jobs": [1], "total_count": 1}).records("/x", "jobs")), [1])
        for answer in ({"message": "no"}, {"jobs": None}, {"jobs": {}}, None, "jobs"):
            with self.subTest(answer), self.refused("^GitHub returned an invalid record list$"):
                list(self.answers(answer).records("/x", "jobs"))

    def test_a_refusal_says_its_code_and_nothing_that_it_carries(self):
        refusal = HTTPError(f"{API}/x", 405, "the reason", {}, io.BytesIO(b"the body"))
        # The resolver knows a merge that GitHub does not let through by this end.
        with self.refused("^GitHub PUT /x: HTTP 405$"):
            self.answers(refusal).request("PUT", "/x", {})

    def test_a_refusal_carries_what_github_says_of_it(self):
        """For a caller that has to know which one it is. An answer that has no message says nothing."""
        for body, why in (
            (b'{"message": "Base branch was modified", "status": "405"}', "Base branch was modified"),
            (b"the body", ""), (b"[]", ""), (b"{}", ""), (b"3", ""), (b"\xff", ""), (None, ""),
        ):  # fmt: skip
            with self.subTest(body), self.assertRaises(self.ns["Refused"]) as caught:
                refusal = HTTPError(f"{API}/x", 405, "the reason", {}, io.BytesIO(body or b""))
                if body is None:
                    refusal.read = mock.Mock(side_effect=TimeoutError("silent"))
                self.answers(refusal).request("PUT", "/x", {})
            self.assertEqual((caught.exception.status, caught.exception.why), (405, why))

    def test_only_a_code_of_a_wrong_request_is_a_refusal(self):
        """A redirect that is not followed, and a fault of the server, say nothing of what was done."""
        for code, refuses in ((308, False), (399, False), (400, True), (499, True), (500, False), (502, False)):
            with self.subTest(code), self.refused(f"^GitHub PUT /x: HTTP {code}$") as caught:
                refusal = HTTPError(f"{API}/x", code, "", {}, io.BytesIO(b'{"message": "x"}'))
                self.answers(refusal).request("PUT", "/x", {})
            self.assertEqual(isinstance(caught.exception, self.ns["Refused"]), refuses)

    def test_a_merge_that_github_still_works_on_is_not_refused(self):
        """It can still make it: a refusal would let the resolver merge the next one."""
        for said in (b"Merge already in progress", b"Merge already in progress. Try again."):
            body = io.BytesIO(b'{"message": "%s"}' % said)
            with self.subTest(said), self.refused("^GitHub PUT /x: HTTP 405$") as caught:
                self.answers(HTTPError(f"{API}/x", 405, "the reason", {}, body)).request("PUT", "/x", {})
            self.assertIs(type(caught.exception), self.ns["PostMergeError"])

    def test_what_is_no_whole_answer_is_unreadable(self):
        for answer in (TimeoutError("silent"), ConnectionResetError(), IncompleteRead(b"{"), b"{", b"<html>", b"\xff"):
            with self.subTest(answer), self.refused("^GitHub GET /x: unreadable response$"):
                self.answers(answer).request("GET", "/x")

    def test_a_commit_is_named_whole(self):
        whole = "0123456789" * 3 + "abcdef0123"
        self.assertEqual(self.ns["full_sha"](whole), whole)
        for value in (whole[1:], whole + "0", whole.upper(), whole + "\n", None, 1, b"a" * 40):
            with self.subTest(value), self.refused("^GitHub did not return a full commit SHA$"):
                self.ns["full_sha"](value)


if __name__ == "__main__":
    unittest.main()
