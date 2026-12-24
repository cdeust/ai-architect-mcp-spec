"""A program that GitHub leaves without an answer says so in one fixed line (scripts/lib/github_silence.py).

scripts/ci_job_retry.py reads that line and runs the job again (docs/design/work-follows-its-input.md). A refusal, which
a wait does not change, says nothing. What git and the steps of the workflows say is in test_ci_no_answer_of_git.py.
"""

from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from urllib.error import HTTPError, URLError

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import resolver  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
SILENCES = runpy.run_path(str(ROOT / "scripts/lib/github_silence.py"))
RETRY = runpy.run_path(str(ROOT / "scripts/ci_job_retry.py"))
SILENCE = SILENCES["SILENCE"]
SAID, NOTHING = f"{SILENCE}\n", ""

# What `gh` writes when GitHub refuses, or when it has nothing to ask with, and when no answer about the thing comes
# back.
REFUSED = (
    "gh: Not Found (HTTP 404)",
    "gh: Reference exists (HTTP 422)",
    "gh: Conflict (HTTP 409)",
    "gh: Problems parsing JSON (HTTP 400)",
    "gh: Bad credentials (HTTP 401)",
    "gh: Resource not accessible by integration (HTTP 403)",
    "gh: Pull Request is not mergeable (HTTP 405)",
    "HTTP 499: no name (https://api.github.com/x)",
    "GraphQL: Could not resolve to a PullRequest with the number of 7. (repository.pullRequest)",
    "GraphQL: Resource not accessible by integration (addComment)",
    "gh: To use GitHub CLI in a GitHub Actions workflow, set the GH_TOKEN environment variable. Example:\n  env:",
    "To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment "
    "variable with a GitHub API authentication token.",
)
SILENT = (
    "gh: HTTP 502",
    "gh: Server Error (HTTP 500)",
    "gh: API rate limit exceeded for installation ID 7. (HTTP 403)",
    "gh: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (HTTP 403)",
    "gh: Base branch was modified. Review and try the merge again. (HTTP 405)",
    "gh: HTTP 408",
    "gh: Too Many Requests (HTTP 429)",
    "gh: Moved (HTTP 399)",
    "GraphQL: API rate limit already exceeded for user ID 7.",
    "GraphQL: Something went wrong while executing your query on 2026-12-24T10:00:00Z.",
    "HTTP 429: too many requests, asked for HTTP 404 (https://api.github.com/graphql)\nHTTP 504",
    "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com",
    'Get "https://api.github.com/x": dial tcp 127.0.0.1:1: connect: connection refused',
    "",
)


def printed(call):
    """What a call returns or raises, and what it printed."""
    out = io.StringIO()
    with redirect_stdout(out), redirect_stderr(io.StringIO()):
        try:
            ended = call()
        except Exception as raised:  # whatever it is, the test compares it
            ended = raised
    return ended, out.getvalue()


class WhatGhSays(unittest.TestCase):
    def test_a_status_of_a_thing_that_is_not_there_is_an_answer(self):
        silent = SILENCES["gh_was_silent"]
        self.assertEqual([message for message in REFUSED if silent(message)], [])
        self.assertEqual([message for message in SILENT if not silent(message)], [])

    def test_the_line_is_the_one_that_starts_the_job_again(self):
        title, word = RETRY["UNREACHED"][-1]
        self.assertEqual(SILENCE, f"::notice title={title}::{word}")


class WhatTheApiSays(unittest.TestCase):
    """The same, for the programs that ask it without `gh`: the resolver, the close of issues, the owner's mention."""

    REFUSED = (
        (401, b"Bad credentials"),
        (403, b"Resource not accessible by integration"),
        (404, b"Not Found"),
        (405, b"Pull Request is not mergeable"),
    )
    SILENT = (
        (403, b"API rate limit exceeded for installation ID 7."),
        (405, b"Base branch was modified. Review and try the merge again."),
        (409, b"Head branch was modified. Review and try the merge again."),
        (405, b"Merge already in progress"),
        (408, b""),
        (429, b""),
        (502, b"Server Error"),
    )

    def answer(self, status, body):
        return HTTPError("https://api.github.com/x", status, "x", None, io.BytesIO(body))

    def silent(self, answer):
        return SILENCES["rest_was_silent"](answer.code, SILENCES["rest_message"](answer))

    def test_a_refusal_is_an_answer_and_a_limit_is_none(self):
        for rows, silent in ((self.REFUSED, False), (self.SILENT, True)):
            for status, message in rows:
                answer = self.answer(status, b'{"message": "%s"}' % message)
                with self.subTest(status, message=message):
                    self.assertIs(self.silent(answer), silent)

    def test_a_body_that_is_not_read_says_nothing(self):
        for body in (b"", b"<html>rate limit</html>", b'["rate limit"]', b"{}", b'"rate limit"', b"\xff"):
            for status, silent in ((403, False), (502, True)):
                with self.subTest(body, status=status):
                    self.assertIs(self.silent(self.answer(status, body)), silent)

    def test_a_body_that_does_not_come_leaves_the_status(self):
        for cause in (TimeoutError(), ConnectionResetError()):
            for status, silent in ((403, False), (502, True)):
                answer = self.answer(status, b"")
                with self.subTest(cause, status=status), mock.patch.object(answer, "read", side_effect=cause):
                    self.assertIs(self.silent(answer), silent)

    def test_the_client_of_the_resolver_tells_the_two_apart(self):
        for raised, kind, cause in (
            (self.answer(404, b"{}"), "Refused", "HTTP 404"),
            (self.answer(502, b"{}"), "Unanswered", "HTTP 502"),
            (self.answer(403, b'{"message": "API rate limit exceeded"}'), "Unanswered", "HTTP 403"),
            (self.answer(405, b'{"message": "Merge already in progress"}'), "Unanswered", "HTTP 405"),
            (self.answer(405, b'{"message": "Pull Request is not mergeable"}'), "Refused", "HTTP 405"),
            (URLError("no route"), "Unanswered", "unreadable response"),
            (TimeoutError(), "Unanswered", "unreadable response"),
        ):
            ns = resolver()
            ns["urlopen"] = mock.Mock(side_effect=raised)
            with self.subTest(cause, raised=raised), self.assertRaises(ns["PostMergeError"]) as caught:
                ns["GitHub"]("t").request("GET", "/x")
            self.assertEqual(type(caught.exception).__name__, kind)
            self.assertEqual(str(caught.exception), f"GitHub GET /x: {cause}")
            # A merge that GitHub still works on has no answer yet, whatever the status of this one.
            is_in_progress = "in progress" in caught.exception.why
            self.assertEqual(caught.exception.status, None if is_in_progress else getattr(raised, "code", None))

    def test_the_threads_of_a_pull_request_are_all_there_or_there_is_no_answer(self):
        whole = {"repository": {"pullRequest": {"reviewThreads": {"pageInfo": {"hasNextPage": False}, "nodes": []}}}}
        broke = [{"message": "Something went wrong while executing your query. Please try again."}]
        no_right = [{"type": "FORBIDDEN", "message": "Resource not accessible by integration"}]
        limit = [{"type": "RATE_LIMITED", "message": "API rate limit exceeded for installation ID 7."}]
        for answer, kind in (
            ({"errors": broke}, "Unanswered"),
            ({"errors": limit}, "Unanswered"),
            ({"data": None}, "Unanswered"),
            ({"data": whole, "errors": broke}, "Unanswered"),
            ({"errors": no_right}, "Refused"),
            ({"data": whole, "errors": no_right}, "Refused"),
            ({"data": whole, "errors": [*broke, *no_right]}, "Unanswered"),
        ):
            ns, api = resolver(), mock.Mock()
            api.request.return_value = answer
            with self.subTest(answer), self.assertRaises(ns["PostMergeError"]) as caught:
                list(ns["review_threads"](7, "o/r", api))
            self.assertEqual(type(caught.exception).__name__, kind)
            if errors := answer.get("errors"):
                self.assertEqual(str(caught.exception), f"GitHub gave no whole answer, errors: {errors}")
        api.request.return_value = {"data": whole}
        self.assertEqual(list(ns["review_threads"](7, "o/r", api)), [])


class AProgramOfTheReviews(unittest.TestCase):
    """The programs as the workflows start them, with a `gh` that fails each call with one message."""

    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def gh_that_says(self, message):
        """The PATH of a `gh` that fails with this message."""
        gh = self.folder / "gh"
        # What it writes may hold a byte that is no text.
        lines = ["import sys", f"sys.stderr.buffer.write(b'\\xff ' + {message!r}.encode())", "sys.exit(1)"]
        gh.write_text("\n".join([f"#!{sys.executable}", *lines, ""]))
        gh.chmod(0o755)
        return f"{self.folder}:{os.environ['PATH']}"

    def start(self, program, message, **env):
        (self.folder / "output").write_text("")
        given = {"PATH": self.gh_that_says(message), "RUNNER_TEMP": str(self.folder), "GH_TOKEN": "t"}
        given |= {"GITHUB_OUTPUT": str(self.folder / "output"), "GITHUB_REPOSITORY": "o/r", "GH_REPO": "o/r"}
        given |= {"HEAD_BRANCH": "feat/x", "HEAD_SHA": "a" * 40, "GITHUB_SERVER_URL": "https://github.com", "PR": "7"} | env
        command = [sys.executable, "-I", "-B", str(ROOT / "scripts" / program)]
        done = subprocess.run(command, cwd=self.folder, env=given, capture_output=True, text=True)
        return done.returncode, [line for line in done.stdout.splitlines() if line == SILENCE]

    def test_the_budget_and_the_writer_of_the_input_say_it(self):
        budget = {"REVIEW_FILE": "claude-review.yml", "RUN_ID": "1", "RUN_ATTEMPT": "1"}
        budget |= {"REQUEST_ID": "2", "REQUEST_ATTEMPT": "1"}
        for program, env in (("ci_review_budget.py", budget), ("ci_review_input.py", {"REVIEWS": "[]"})):
            for message, said in ((SILENT[0], [SILENCE]), (REFUSED[0], [])):
                with self.subTest(program, message=message):
                    self.assertEqual(self.start(program, message, **env), (1, said))

    def test_so_does_a_call_past_its_time(self):
        late = subprocess.TimeoutExpired("gh", 60)
        budget = runpy.run_path(str(ROOT / "scripts/ci_review_budget.py"))
        written = runpy.run_path(str(ROOT / "scripts/ci_review_input.py"))
        for raised, says in (
            (late, SAID),
            (subprocess.CalledProcessError(1, "gh", stderr=SILENT[0]), SAID),
            (subprocess.CalledProcessError(1, "gh", stderr=REFUSED[0]), NOTHING),
        ):
            with mock.patch("subprocess.run", side_effect=raised):
                self.assertEqual(printed(lambda: budget["asked"](["repos/o/r"])), (raised, says))
        with mock.patch("subprocess.run", side_effect=late):
            ended, _ = printed(lambda: written["gh_api"](["repos/o/r"]))
        self.assertEqual((type(ended).__name__, ended.program, ended.silent), ("Failed", "gh", True))
        # A `gh` that is not there is no silence of GitHub.
        with mock.patch("subprocess.run", side_effect=FileNotFoundError):
            ended, _ = printed(lambda: written["gh_api"](["repos/o/r"]))
        self.assertIs(ended.silent, False)


class ACommentPostedOnce(unittest.TestCase):
    """The job starts again when an answer was lost: what GitHub took before stays, and is not posted twice."""

    GH = """import json, subprocess, sys
place = {place!r}
kept = json.loads(open(place).read())
def keep():
    open(place, "w").write(json.dumps(kept))
if sys.argv[1] == "api":
    kept["asked"].append(sys.argv[2:])
    keep()
    answer = [{{"user": {{"login": who}}, "body": body}} for who, body in kept["there"]]
    filter = sys.argv[sys.argv.index("--jq") + 1]
    sys.exit(subprocess.run(["{jq}", "-r", filter], input=json.dumps(answer), text=True).returncode)
kept["there"].append(["github-actions[bot]", open(sys.argv[-1]).read()])
keep()
if len(kept["there"]) == kept["lost"]:
    sys.stderr.write("gh: HTTP 502")
    sys.exit(1)
"""

    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.place, gh = self.folder / "kept.json", self.folder / "gh"
        text = self.GH.format(place=str(self.place), jq=shutil.which("jq"))
        gh.write_text(f"#!{sys.executable}\n{text}", encoding="utf-8")
        gh.chmod(0o755)
        self.publisher = runpy.run_path(str(ROOT / ".github/claude-security-review/publish.py"))
        self.post = self.publisher["post"]

    def left(self, lost=0, *there):
        self.place.write_text(json.dumps({"there": there, "asked": [], "lost": lost}))

    def attempt(self, number, *bodies, run="9", path=None):
        """The exit code, what the job says, what GitHub has, and what it was asked for."""
        env = {"GH_TOKEN": "t", "PR": "7", "GITHUB_REPOSITORY": "o/r", "GITHUB_STEP_SUMMARY": f"{self.folder}/summary"}
        env |= {"PATH": path or str(self.folder), "GITHUB_RUN_ID": run, "GITHUB_RUN_ATTEMPT": number}
        with mock.patch.dict(os.environ, env):
            code, said = printed(lambda: self.post(*bodies))
        kept = json.loads(self.place.read_text())
        return code, said, [body.partition("\n<!--")[0] for _, body in kept["there"]], kept["asked"]

    def test_the_comment_whose_answer_was_lost_is_not_posted_again(self):
        self.left(2)
        bodies = ("Part 1 of 3.\n\none é\n", "Part 2 of 3.\n\ntwo\n", "Part 3 of 3.\n\nthree\n")
        self.assertEqual(self.attempt("1", *bodies), (3, SAID, list(bodies[:2]), []))
        code, said, there, asked = self.attempt("2", *bodies)
        self.assertEqual((code, said, there), (0, NOTHING, list(bodies)))
        self.assertEqual(asked[0][0], "repos/o/r/issues/7/comments?per_page=100")
        self.assertIn("--paginate", asked[0])

    def test_the_same_text_counts_for_its_run_and_for_its_author_alone(self):
        self.left()
        self.attempt("1", "text\n", run="8")
        self.assertEqual(self.attempt("2", "text\n")[2], ["text\n"] * 2)
        [_, [_, body]] = json.loads(self.place.read_text())["there"]
        self.assertRegex(body, r"^text\n\n<!-- run 9, sha256 [0-9a-f]{64} -->\n$")
        # The room that the comments leave for it is that of the longest one.
        longest = self.publisher["MARK"].format("9" * 19, "0" * 64)
        self.assertEqual(len(longest), self.publisher["MARK_LENGTH"])
        self.left(0, ["someone", body])
        self.assertEqual(self.attempt("2", "text\n")[2], ["text\n"] * 2)

    def test_what_posts_a_comment_says_that_it_got_no_answer(self):
        self.left()
        (self.folder / "gh").unlink()
        reviews = AProgramOfTheReviews()
        reviews.folder = self.folder
        for message, said in ((SILENT[0], SAID), (REFUSED[0], NOTHING)):
            path = reviews.gh_that_says(message)
            for number in ("1", "2"):
                with self.subTest(message, attempt=number):
                    self.assertEqual(self.attempt(number, "text", path=path), (3, said, [], []))
        with mock.patch("subprocess.run", side_effect=subprocess.TimeoutExpired("gh", 60)):
            self.assertEqual(self.attempt("1", "text")[:2], (3, SAID))
        self.assertIn("(gh was silent)", (self.folder / "summary").read_text())


class TheResolver(unittest.TestCase):
    def test_what_git_says_counts_whatever_its_bytes(self):
        ns = resolver()
        for said, kind in ((b"fatal: caf\xe9: Connection timed out", "Unserved"), (b"fatal: no caf\xe9", "GitError")):
            with self.subTest(said), self.assertRaisesRegex(ns["GitError"], "caf\ufffd") as caught:
                ns["succeeded"](subprocess.CompletedProcess([], 128, b"", said), "fetch")
            self.assertEqual(type(caught.exception).__name__, kind)

    def test_it_says_it_for_github_and_for_git_and_for_nothing_else(self):
        for kind, message, said in (
            ("Unanswered", "GitHub GET /x: HTTP 502", SAID),
            ("Unserved", "git fetch: early EOF", SAID),
            ("GitError", "git merge-tree: fatal", NOTHING),
            ("PostMergeError", "source run must identify exactly one PR", NOTHING),
        ):
            ns, event = resolver(), Path(self.enterContext(tempfile.TemporaryDirectory()), "event.json")
            event.write_text("{}")
            env = {"GITHUB_EVENT_NAME": "workflow_run", "GITHUB_EVENT_PATH": str(event), "GITHUB_REPOSITORY": "o/r"}
            env |= {"GITHUB_RUN_ID": "9", "GITHUB_RUN_ATTEMPT": "1", "GH_TOKEN": "t", "GITHUB_OUTPUT": os.devnull}
            ns["resolve"] = mock.Mock(side_effect=ns[kind](message))
            with self.subTest(kind), mock.patch.dict(os.environ, env):
                self.assertEqual(printed(ns["_decide"]), (1, said))

    def test_a_merge_whose_answer_is_lost_is_asked_again_and_nothing_is_read_after_it(self):
        ns = resolver()
        for status in (None, 502):
            api, lost = mock.Mock(), ns["Unanswered"]("GitHub PUT /x: no answer", status)
            api.request.side_effect = lost
            with self.subTest(status), self.assertRaises(ns["Unanswered"]) as caught:
                ns["merge"]({"number": 7, "head": {"sha": "a" * 40}}, "o/r", api)
            self.assertIs(caught.exception, lost)
            self.assertEqual(api.request.call_count, 1)

    def test_one_silence_among_what_was_said_of_each_pull_request_starts_the_job_again(self):
        ns = resolver()
        for kinds, one in (
            (("Held", "Held"), "Held"),
            (("Held", "Refused"), "Refused"),
            (("PostMergeError", "GitError"), "Refused"),
            (("Held", "PostMergeError"), "PostMergeError"),
            (("GitError",), "GitError"),
            (("Held", "Unanswered"), "Unanswered"),
            (("Refused", "Unserved"), "Unanswered"),
            (("Unserved",), "Unserved"),
        ):
            with self.subTest(kinds):
                said = ns["together"]([({"number": number}, ns[kind]("why")) for number, kind in enumerate(kinds, 7)])
                self.assertEqual(type(said).__name__, one)


class TheMention(unittest.TestCase):
    """scripts/ci-mention/request.py, which asks GitHub and, for the token of the app, the service of the model."""

    def setUp(self):
        self.ns = runpy.run_path(str(ROOT / "scripts/ci-mention/request.py"))

    def asked(self, url, answer):
        with mock.patch.dict(self.ns["answer_of"].__globals__, urlopen=mock.Mock(side_effect=answer)):
            return printed(lambda: self.ns["request"](url, "t"))

    def test_each_service_that_does_not_answer_is_named(self):
        def refused(status):
            return HTTPError("x", status, "x", None, io.BytesIO(b"{}"))

        models = "::notice title={}::{}\n".format(*RETRY["UNREACHED"][1])
        for url, silent in (
            ("https://api.github.com/repos/o/r/issues/7", SAID),
            ("https://pipelines.actions.githubusercontent.com/token", SAID),
            ("https://api.anthropic.com/api/github/github-app-token-exchange", models),
        ):
            for answer, said in (
                *((refused(status), silent) for status in (429, 500, 503)),
                *((refused(status), NOTHING) for status in (401, 403, 404, 422)),
                (URLError("no route"), silent),
                (TimeoutError(), silent),
                ([io.BytesIO(b'{"a"')], silent),
            ):
                with self.subTest(url, answer=answer):
                    ended, out = self.asked(url, answer)
                    self.assertIsInstance(ended, Exception)
                    self.assertEqual(out, said)
            self.assertEqual(self.asked(url, [io.BytesIO(b'{"a": 1}')]), ({"a": 1}, NOTHING))
            self.assertEqual(self.asked(url, [io.BytesIO(b"")]), (None, NOTHING))


if __name__ == "__main__":
    unittest.main()
