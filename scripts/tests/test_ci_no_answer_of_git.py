"""What git says when its server is silent, and which programs of this repository say so.

The words are those of git itself, against a server on this machine that refuses, closes, resets or cuts what it is
asked (git_played.py, scripts/lib/github_silence.py, docs/design/work-follows-its-input.md). The steps of the workflows
that start git themselves have their own cases (test_ci_no_answer_of_a_step.py).
"""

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

sys.path.insert(0, str(Path(__file__).resolve().parent))
from git_played import OverTls, WithAServer, certificate, quiet  # noqa: E402
from resolver_played import resolver  # noqa: E402
from test_ci_no_answer import SILENCE  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
PROGRAM = ROOT / "scripts/lib/github_silence.py"
MAIN = "refs/heads/main"
# Nobody listens on it: https://www.iana.org/assignments/service-names-port-numbers, port 1 is tcpmux.
NOBODY = "127.0.0.1:1"


class WhatGitSays(WithAServer):
    """Over HTTP. Of TLS the cases below say it."""

    # The part of the answer that fails, and how.
    SILENT = [(at, how) for at in ("GET", "POST") for how in ("empty", "reset", "429", "502")]
    SILENT += [("POST", "cut"), ("GET", "silent"), ("POST", "silent")]
    REFUSED = [(at, how) for at in ("GET", "POST") for how in ("400", "403", "404")]

    # What makes git trust the server.
    TRUST = {}

    def environment(self):
        return quiet() | self.TRUST

    def started(self, *command):
        """The command as a script starts it: its exit code, its output, and what it said of its errors."""
        # git gives up on a server that sends less than a byte a second for a second.
        # source: https://git-scm.com/docs/git-config, http.lowSpeedLimit and http.lowSpeedTime
        slow = ["-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=1"]
        command = [sys.executable, "-I", "-B", str(PROGRAM), "git", *slow, *command]
        done = subprocess.run(command, env=self.environment(), capture_output=True, text=True, timeout=60)
        return done.returncode, done.stdout, done.stderr

    def commands(self):
        yield ["--git-dir", self.bare(), "fetch", "--no-tags", "--depth=1", f"{self.server}/o/r.git", MAIN]
        yield ["-C", str(self.work), "push", f"{self.server}/o/r.git", "HEAD:refs/heads/other"]

    def test_a_server_that_does_not_answer_is_told_from_one_that_refuses(self):
        for rows, said in ((self.SILENT, f"{SILENCE}\n"), (self.REFUSED, "")):
            for at, how in rows:
                self.fails(at, how)
                for command in self.commands():
                    with self.subTest(at, how=how, command=command[2]):
                        if (at, how, command[2]) == ("POST", "cut", "push"):
                            continue  # what the server says of a push is too short to be cut in its objects
                        code, out, why = self.started(*command)
                        self.assertNotEqual(code, 0)
                        self.assertEqual(out, said, why)
                        self.assertNotEqual(why, "")

    def test_what_is_not_there_is_an_answer(self):
        self.fails()
        repository = self.bare()
        for asked in (("o/r.git", "refs/heads/gone"), ("o/r.git", "f" * 40), ("o/gone.git", MAIN)):
            with self.subTest(asked):
                url = f"{self.server}/{asked[0]}"
                code, out, why = self.started("--git-dir", repository, "fetch", "--depth=1", url, asked[1])
                self.assertEqual((code != 0, out), (True, ""), why)

    def test_a_command_that_is_answered_is_as_if_it_ran_alone(self):
        self.fails()
        refs = ["ls-remote", f"{self.server}/o/r.git", MAIN]
        self.assertEqual(self.started(*refs), (0, f"{self.commit}\t{MAIN}\n", ""))
        # What fails without GitHub fails with its own code, and says nothing of it.
        code, out, why = self.started("-C", str(self.work), "rev-parse", "--verify", "--quiet", "gone")
        self.assertEqual((code, out, why), (1, "", ""))

    def test_the_resolver_knows_it_too(self):
        ns = resolver(None)
        for at, how, kind in (
            ("POST", "502", "Unserved"),
            ("GET", "empty", "Unserved"),
            ("GET", "403", "GitError"),
            ("GET", "404", "GitError"),
        ):
            self.fails(at, how)
            with self.subTest(at, how=how), mock.patch.dict(os.environ, self.environment(), clear=True):
                with ns["repository_of"](f"{self.server}/o/r.git") as merges:
                    with self.assertRaises(ns["GitError"]) as caught:
                        merges.fetch(MAIN)
                    self.assertEqual(type(caught.exception).__name__, kind)
                    # The base that the gate judged is asked for by its name, and that failure keeps its kind.
                    merge = ns["Merge"](self.commit, self.commit, self.commit, ())
                    with self.assertRaises(ns["GitError"]) as caught:
                        ns["other_base"](merges, merge)
                    self.assertEqual(type(caught.exception).__name__, kind)

    def test_so_does_the_writer_of_the_input_of_a_review(self):
        ns = runpy.run_path(str(ROOT / "scripts/ci_review_git.py"))
        kept = ns["Git"](Path(tempfile.mkdtemp(dir=self.folder)))
        kept.env |= {"NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"} | self.TRUST
        for at, how, silent in (("POST", "502", True), ("POST", "cut", True), ("GET", "403", False)):
            self.fails(at, how)
            with self.subTest(at, how=how), self.assertRaises(ns["Failed"]) as caught:
                kept.fetch(self.server, "o/r.git", "t", [self.commit])
            self.assertEqual((caught.exception.program, caught.exception.silent), ("git", silent))
        # No other command asks GitHub, whatever it says: here, the name of a file.
        with self.assertRaises(ns["Failed"]) as caught:
            kept.run("diff", "--no-index", "HTTP 502", "timed out")
        self.assertIs(caught.exception.silent, False)

    def test_nobody_there_is_a_silence(self):
        repository = self.bare()
        for url in (f"http://{NOBODY}/o/r.git", "http://nowhere.invalid/o/r.git"):
            with self.subTest(url):
                _, out, why = self.started("--git-dir", repository, "fetch", url, MAIN)
                self.assertEqual(out, f"{SILENCE}\n", why)


@unittest.skipUnless(shutil.which("openssl"), "openssl is not installed")
class WhatGitSaysOverTls(WhatGitSays):
    """Everything that is asked of GitHub is asked so. A server that closes the connection leaves other words then:
    those of the library that git has on this machine."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        trusted, key = certificate(cls.folder)
        cls.TRUST = {"GIT_SSL_CAINFO": str(trusted), "CURL_CA_BUNDLE": str(trusted)}
        cls.over_tls = OverTls(("127.0.0.1", 0), cls.handler, trusted, key)
        cls.server = cls.listen(cls.over_tls).replace("http:", "https:")

    def test_a_connection_that_ends_in_the_handshake_is_a_silence(self):
        self.fails()
        for hello in ("before", "after"):
            self.over_tls.hello = hello
            self.addCleanup(setattr, self.over_tls, "hello", "")
            for command in self.commands():
                with self.subTest(hello, command=command[2]):
                    code, out, why = self.started(*command)
                    self.assertNotEqual(code, 0)
                    self.assertEqual(out, f"{SILENCE}\n", why)

    def test_a_certificate_that_is_not_trusted_is_an_answer(self):
        self.fails()
        with mock.patch.object(type(self), "TRUST", {}):
            for command in self.commands():
                with self.subTest(command[2]):
                    code, out, why = self.started(*command)
                    self.assertEqual((code != 0, out), (True, ""), why)
                    self.assertIn("certificate", why)


class WhatTheProgramSays(WithAServer):
    def test_what_a_command_says_counts_when_it_failed_and_whatever_its_bytes(self):
        for code, said in ((0, ""), (3, f"{SILENCE}\n")):
            with self.subTest(code):
                text = f"printf 'caf\\351: Connection timed out' >&2; exit {code}"
                done = subprocess.run(
                    [sys.executable, "-I", "-B", str(PROGRAM), "sh", "-c", text],
                    env=quiet(), capture_output=True, encoding="utf-8",
                )
                told = (done.returncode, done.stdout, done.stderr)
                self.assertEqual(told, (code, said, "caf\ufffd: Connection timed out"))

    def test_what_another_command_said_is_judged_by_who_said_it(self):
        for speaker, said, silent in (
            ("gh", b"gh: HTTP 502", True),
            ("gh", b"gh: Bad credentials (HTTP 401)", False),
            ("git", b"caf\xe9: Connection timed out", True),
            ("git", b"fatal: Authentication failed for 'https://github.com/o/r.git/'", False),
            # gh gives the status of an answer when it had one. git has words for a server that is silent.
            ("gh", b"it is all that it says", True),
            ("git", b"it is all that it says", False),
            # A push that GitHub received whole: what it could not write, and what it does not take.
            ("git", b"remote: Internal Server Error\n ! [remote rejected] v1.2.3 -> v1.2.3 (Internal Server Error)", True),
            ("git", b"remote: fatal error in commit_refs\n ! [remote rejected] v1.2.3 -> v1.2.3 (failure)", True),
            ("git", b"remote: error: GH013: Repository rule violations found for refs/tags/v1.2.3.", False),
            ("git", b" ! [remote rejected] v1.2.3 -> v1.2.3 (push declined due to repository rule violations)", False),
            ("git", b" ! [rejected]        v1.2.3 -> v1.2.3 (already exists)", False),
        ):
            with self.subTest(speaker, said=said):
                command = [sys.executable, "-I", "-B", str(PROGRAM), "--said", speaker]
                done = subprocess.run(command, input=said, capture_output=True, check=True)
                self.assertEqual((done.stdout, done.stderr), (f"{SILENCE}\n".encode() if silent else b"", b""))

    def test_so_does_what_fetches_a_tool_by_its_digest(self):
        script = 'set -e; source "$1"; pinned_fetch "$2" "$3" "$4"; echo fetched'
        # curl asks over HTTPS alone, so it is an address of the second kind that it refuses by itself.
        for url, said in ((f"https://{NOBODY}/tool", f"{SILENCE}\n"), (f"{self.server}/tool", "")):
            with self.subTest(url):
                arguments = [str(ROOT / "scripts/lib/pinned-fetch.sh"), url, "0" * 64, str(self.folder / "tool")]
                command = ["bash", "-c", script, "bash", *arguments]
                done = subprocess.run(command, env=quiet(), capture_output=True, text=True)
                self.assertEqual((done.returncode != 0, done.stdout), (True, said), done.stderr)


class EveryProgramThatAsks(unittest.TestCase):
    """One that asks GitHub and does not say that it got no answer leaves its job to a person."""

    # A call of `gh`, of git with a server, of curl, or of the REST API.
    ASKS = re.compile(
        r"""\bgh (?:api|pr|run|release|attestation) |"gh",|\burlopen\(|\bcurl -|(?<!== )"(?:fetch|push|ls-remote)","""
        r"""|\bgit (?:-\S+ \S+ )*(?:fetch|push|clone|ls-remote) """
    )
    # It says it itself, or has the one that does start its command or judge what that said.
    SAYS = re.compile(r"""SILENCES\["(?:SILENCE|run)"\]|github_silence\.py"? (?:git|curl|--said) """)
    APART = {
        ".github/claude-review/github_rest.py": "resolver.py and ci_close_issues.py say it for it",
        ".github/claude-review/merge_result.py": "resolver.py says it for it",
        ".github/claude-review/tested_receipt.py": "it reports a receipt, and no failure of it ends its job",
        ".github/workflows/release.yml": "it runs on a tag, where what a job writes starts nothing (ci_job_retry.py)",
        "scripts/ci_review_git.py": "ci_review_input.py says it for it",
        "scripts/ci_review_runs.py": "ci_review_budget.py says it for it, and after a sweep of ci_job_retry.py that "
        "failed the next one reads the same runs again",
        "scripts/rattle_record.py": "without an answer everything is proved again",
        "scripts/release/prove-release-security.py": "no workflow runs it",
        "scripts/run-codex-validators.sh": "no workflow runs it",
    }

    def test_each_says_it_or_has_a_reason(self):
        paths = [path for kind in ("py", "sh", "yml", "mjs") for top in ("scripts", ".github")
                 for path in (ROOT / top).rglob(f"*.{kind}")]
        asks = {}
        for path in paths:
            name = str(path.relative_to(ROOT))
            if name.startswith("scripts/tests/") or "node_modules" in path.parts or ".test." in name:
                continue
            lines = [line for line in path.read_text().splitlines() if not line.lstrip().startswith("#")]
            # A command of the shell may go on in the next line.
            if self.ASKS.search(text := re.sub(r"\s*\\\n\s*", " ", "\n".join(lines))):
                asks[name] = self.SAYS.search(text) is not None
        self.assertGreater(len(asks), 15)
        self.assertEqual(sorted(name for name, says in asks.items() if not says), sorted(self.APART))
        # The word itself is in the program alone: a copy of it would come with a copy of the decision.
        has_it = [name for name in asks if SILENCE in (ROOT / name).read_text()]
        self.assertEqual(has_it, ["scripts/lib/github_silence.py"])


if __name__ == "__main__":
    unittest.main()
