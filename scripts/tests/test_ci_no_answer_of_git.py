"""What git says when its server is silent, and what the steps that ask GitHub without a program of ours then write.

The words are those of git itself, against a server on this machine that refuses, closes, resets or cuts what it is
asked (scripts/lib/github_silence.py, docs/design/work-follows-its-input.md).
"""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import socket
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import resolver  # noqa: E402
from test_ci_no_answer import SILENCE, SILENCES, SILENT  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
PROGRAM = ROOT / "scripts/lib/github_silence.py"
WORKFLOWS = ROOT / ".github/workflows"
MAIN = "refs/heads/main"
# Nobody listens on it: https://www.iana.org/assignments/service-names-port-numbers, port 1 is tcpmux.
NOBODY = "127.0.0.1:1"


def quiet():
    """The environment, with git as it is on a machine without settings, and without a proxy to the server here."""
    kept = {key: it for key, it in os.environ.items() if not key.startswith(("GIT_", "GITHUB_"))}
    kept |= {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
    kept |= {"NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"}
    return kept | {f"GIT_{who}_{what}": "a" for who in ("AUTHOR", "COMMITTER") for what in ("NAME", "EMAIL")}


def git(*arguments):
    done = subprocess.run(["git", *arguments], env=quiet(), capture_output=True, text=True, check=True)
    return done.stdout.strip()


class Failing(BaseHTTPRequestHandler):
    """git over HTTP, but for the GET that lists the refs, or the POST that takes the objects, whichever `at` names:
    there the server does what `how` says, a status or an end."""

    protocol_version = "HTTP/1.1"
    folder, at, how = "", "", ""

    def log_message(self, *_):
        pass

    def end(self):
        """No answer, or no more of it."""
        if self.how == "reset":
            # A socket closed so sends RST. source: socket(7), SO_LINGER, with a time of 0
            self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            self.connection.close()
        else:
            self.connection.shutdown(socket.SHUT_RDWR)
        self.close_connection = True

    def handle_one_request(self):
        try:
            super().handle_one_request()
        except OSError:
            self.close_connection = True

    def serve(self):
        sent = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        fails = self.command == self.at
        if fails and self.how == "silent":
            # Nothing comes until git gives up, and closes its side.
            self.rfile.read(1)
        if fails and self.how in ("empty", "reset", "silent"):
            return self.end()
        if fails and self.how.isdigit():
            self.send_response(int(self.how))
            self.send_header("Content-Length", "0")
            return self.end_headers()
        path, _, query = self.path.partition("?")
        env = {**quiet(), "GIT_PROJECT_ROOT": self.folder, "GIT_HTTP_EXPORT_ALL": "1", "REMOTE_USER": "x"}
        env |= {"PATH_INFO": path, "QUERY_STRING": query, "REQUEST_METHOD": self.command}
        env |= {"CONTENT_TYPE": self.headers.get("Content-Type", ""), "CONTENT_LENGTH": str(len(sent))}
        env |= {"GIT_PROTOCOL": self.headers.get("Git-Protocol", "")}
        env |= {"HTTP_CONTENT_ENCODING": self.headers.get("Content-Encoding", "")}
        answer = subprocess.run(["git", "http-backend"], input=sent, env=env, capture_output=True).stdout
        head, _, body = answer.partition(b"\r\n\r\n")
        rows = dict(line.split(": ", 1) for line in head.decode().split("\r\n"))
        self.send_response(int(rows.pop("Status", "200").split()[0]))
        for name, value in {**rows, "Content-Length": len(body)}.items():
            self.send_header(name, str(value))
        self.end_headers()
        self.wfile.write(body[: len(body) // 2] if fails else body)
        if fails:
            self.wfile.flush()
            self.end()

    do_GET = do_POST = serve


class WithAServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = Path(cls.enterClassContext(tempfile.TemporaryDirectory()))
        cls.work = cls.folder / "work"
        git("init", "--quiet", "--initial-branch=main", str(cls.work))
        # Enough of what no compression makes small, for an answer that is cut in the middle of its objects.
        (cls.work / "file").write_bytes(os.urandom(200_000))
        git("-C", str(cls.work), "add", "file")
        git("-C", str(cls.work), "commit", "--quiet", "--message", "a commit")
        cls.commit = git("-C", str(cls.work), "rev-parse", "HEAD")
        git("clone", "--quiet", "--bare", str(cls.work), str(cls.folder / "o/r.git"))
        git("-C", str(cls.folder / "o/r.git"), "config", "http.receivepack", "true")
        cls.handler = type("Here", (Failing,), {"folder": str(cls.folder)})
        server = ThreadingHTTPServer(("127.0.0.1", 0), cls.handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.addClassCleanup(server.server_close)
        cls.addClassCleanup(server.shutdown)
        cls.server = f"http://127.0.0.1:{server.server_port}"

    def fails(self, at="", how=""):
        self.handler.at, self.handler.how = at, how

    def bare(self):
        folder = tempfile.mkdtemp(dir=self.folder)
        git("init", "--quiet", "--bare", folder)
        return folder


class WhatGitSays(WithAServer):
    # The part of the answer that fails, and how.
    SILENT = [(at, how) for at in ("GET", "POST") for how in ("empty", "reset", "429", "502")]
    SILENT += [("POST", "cut"), ("GET", "silent"), ("POST", "silent")]
    REFUSED = [(at, how) for at in ("GET", "POST") for how in ("400", "403", "404")]

    def started(self, *command):
        """The command as a script starts it: its exit code, its output, and what it said of its errors."""
        # git gives up on a server that sends less than a byte a second for a second.
        # source: https://git-scm.com/docs/git-config, http.lowSpeedLimit and http.lowSpeedTime
        slow = ["-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=1"]
        command = [sys.executable, "-I", "-B", str(PROGRAM), "git", *slow, *command]
        done = subprocess.run(command, env=quiet(), capture_output=True, text=True, timeout=60)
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

    def test_nobody_there_is_a_silence(self):
        repository = self.bare()
        for url in (f"http://{NOBODY}/o/r.git", "http://nowhere.invalid/o/r.git"):
            with self.subTest(url):
                _, out, why = self.started("--git-dir", repository, "fetch", url, MAIN)
                self.assertEqual(out, f"{SILENCE}\n", why)

    def test_a_command_that_is_answered_is_as_if_it_ran_alone(self):
        self.fails()
        refs = ["ls-remote", f"{self.server}/o/r.git", MAIN]
        self.assertEqual(self.started(*refs), (0, f"{self.commit}\t{MAIN}\n", ""))
        # What fails without GitHub fails with its own code, and says nothing of it.
        code, out, why = self.started("-C", str(self.work), "rev-parse", "--verify", "--quiet", "gone")
        self.assertEqual((code, out, why), (1, "", ""))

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

    def test_the_resolver_knows_it_too(self):
        ns = resolver(None)
        for at, how, kind in (
            ("POST", "502", "Unserved"),
            ("GET", "empty", "Unserved"),
            ("GET", "403", "GitError"),
            ("GET", "404", "GitError"),
        ):
            self.fails(at, how)
            with self.subTest(at, how=how), mock.patch.dict(os.environ, quiet(), clear=True):
                with ns["repository_of"](f"{self.server}/o/r.git") as merges:
                    with self.assertRaises(ns["GitError"]) as caught:
                        merges.fetch(MAIN)
                    self.assertEqual(type(caught.exception).__name__, kind)
                    # The base that the gate judged is asked for by its name, and that failure keeps its kind.
                    merge = ns["Merge"](self.commit, self.commit, self.commit, ())
                    with self.assertRaises(ns["GitError"]) as caught:
                        ns["other_base"](merges, merge)
                    self.assertEqual(type(caught.exception).__name__, kind)

    def test_so_does_what_fetches_a_tool_by_its_digest(self):
        script = 'set -e; source "$1"; pinned_fetch "$2" "$3" "$4"; echo fetched'
        # curl asks over HTTPS alone, so it is an address of the second kind that it refuses by itself.
        for url, said in ((f"https://{NOBODY}/tool", f"{SILENCE}\n"), (f"{self.server}/tool", "")):
            with self.subTest(url):
                arguments = [str(ROOT / "scripts/lib/pinned-fetch.sh"), url, "0" * 64, str(self.folder / "tool")]
                command = ["bash", "-c", script, "bash", *arguments]
                done = subprocess.run(command, env=quiet(), capture_output=True, text=True)
                self.assertEqual((done.returncode != 0, done.stdout), (True, said), done.stderr)

    def test_so_does_the_writer_of_the_input_of_a_review(self):
        ns = runpy.run_path(str(ROOT / "scripts/ci_review_git.py"))
        kept = ns["Git"](Path(tempfile.mkdtemp(dir=self.folder)))
        kept.env |= {"NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"}
        for at, how, silent in (("POST", "502", True), ("POST", "cut", True), ("GET", "403", False)):
            self.fails(at, how)
            with self.subTest(at, how=how), self.assertRaises(ns["Failed"]) as caught:
                kept.fetch(self.server, "o/r.git", "t", [self.commit])
            self.assertEqual((caught.exception.program, caught.exception.silent), ("git", silent))
        # No other command asks GitHub, whatever it says: here, the name of a file.
        with self.assertRaises(ns["Failed"]) as caught:
            kept.run("diff", "--no-index", "HTTP 502", "timed out")
        self.assertIs(caught.exception.silent, False)


class EveryProgramThatAsks(unittest.TestCase):
    """One that asks GitHub and does not say that it got no answer leaves its job to a person."""

    # A call of `gh`, of git with a server, of curl, or of the REST API.
    ASKS = re.compile(
        r"""\bgh (?:api|pr|run|release|attestation) |"gh",|\burlopen\(|\bcurl -|(?<!== )"(?:fetch|push|ls-remote)","""
        r"""|\bgit (?:-\S+ \S+ )*(?:fetch|push|clone|ls-remote) """
    )
    # It says it itself, or has the one that does start its command.
    SAYS = re.compile(rf"""SILENCES\["(?:SILENCE|run)"\]|github_silence\.py"? (?:git|curl) |{re.escape(SILENCE)}""")
    APART = {
        ".github/claude-review/github_rest.py": "resolver.py and ci_close_issues.py say it for it",
        ".github/claude-review/merge_result.py": "resolver.py says it for it",
        ".github/claude-review/tested_receipt.py": "it reports a receipt, and no failure of it ends its job",
        ".github/workflows/release.yml": "it runs on a tag, where what a job writes starts nothing (ci_job_retry.py)",
        "scripts/ci_job_retry.py": "the next sweep reads from the last one that succeeded",
        "scripts/ci_review_git.py": "ci_review_input.py says it for it",
        "scripts/ci_review_runs.py": "it imports nothing: ci_review_budget.py says it for it",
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


class StepsWithoutACheckout(WithAServer):
    """A job without a checkout has no program of this repository, so its step tells the two apart by itself."""

    HOW = "failed() {"
    TAGGED = "Fetch the tested commit into a bare repository"

    def steps(self):
        """Each step that does so, by its workflow and its name."""
        return {
            (path.stem, step["name"]): step["run"]
            for path in sorted(WORKFLOWS.glob("*.yml"))
            for job in yaml.safe_load(path.read_text())["jobs"].values()
            for step in job.get("steps", [])
            if self.HOW in step.get("run", "")
        }

    def test_each_does_it_in_the_same_words(self):
        steps = self.steps()
        self.assertEqual(
            sorted(steps),
            [
                ("pipeline", self.TAGGED),
                ("pipeline-post-merge", self.TAGGED),
                ("tested-receipt", "Identify the tested commit"),
                ("tested-receipt", "Read the recipes of the default branch"),
            ],
        )
        [body] = {run[run.index('said="') : run.index("\n}\n") + 3] for run in steps.values()}
        self.assertIn(SILENCE, body)
        self.assertEqual(steps["pipeline", self.TAGGED], steps["pipeline-post-merge", self.TAGGED])

    def played(self, run, gh, **env):
        """The step, with a `gh` that is this text for the shell. What GitHub serves by git, the server here serves."""
        place = Path(tempfile.mkdtemp(dir=self.folder))
        (place / "gh").write_text(f"#!/bin/sh\n{gh}\n")
        (place / "gh").chmod(0o755)
        given = quiet() | {"PATH": f"{place}:{os.environ['PATH']}", "RUNNER_TEMP": str(place), "GH_TOKEN": "t"}
        given |= {"GITHUB_REPOSITORY": "o/r", "GITHUB_OUTPUT": str(place / "output"), **env}
        given |= {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": f"url.{self.server}/.insteadOf"}
        given["GIT_CONFIG_VALUE_0"] = "https://github.com/"
        command = ["bash", "-eo", "pipefail", "-c", run]
        done = subprocess.run(command, cwd=place, env=given, capture_output=True, text=True)
        return done.returncode, done.stdout.splitlines(), done.stderr

    def test_a_call_of_gh_is_judged(self):
        merged = {"EVENT": "workflow_run", "MERGED": "a" * 40}
        merged["CALLER"] = "o/r/.github/workflows/pipeline-after-merge.yml@refs/heads/main"
        for step, run in self.steps().items():
            for said, silent in (
                *((message.partition("\n")[0], True) for message in SILENT[:5]),
                ("gh: HTTP 408", True),
                ("error connecting to api.github.com", True),
                ("gh: Not Found (HTTP 404)", False),
                ("gh: Bad credentials (HTTP 401)", False),
                ("gh: Resource not accessible by integration (HTTP 403)", False),
                ("gh: no name (HTTP 420)", False),
                ("gh: To use GitHub CLI in a GitHub Actions workflow, set the GH_TOKEN environment variable.", False),
            ):
                if "HTTP 405" in said:
                    continue  # the answer to a merge, which none of them asks for
                with self.subTest(step, said=said):
                    gh = f"echo '{said}' >&2; exit 1"
                    code, out, why = self.played(run, gh, TESTED_SHA="a" * 40, **merged)
                    self.assertEqual((code, out), (1, [SILENCE] if silent else []))
                    self.assertIn(said, why)

    def test_a_fetch_is_judged_and_the_commit_of_an_answer_is_there(self):
        run = self.steps()["pipeline", self.TAGGED]
        gh = "[ $1 = auth ] || echo 'github.com ssh-ed25519 AAAA'"
        for at, how, commit, ends in (
            ("", "", self.commit, (0, [])),
            ("", "", "f" * 40, (1, [])),
            ("GET", "403", self.commit, (1, [])),
            ("GET", "502", self.commit, (1, [SILENCE])),
            ("GET", "429", self.commit, (1, [SILENCE])),
            ("GET", "empty", self.commit, (1, [SILENCE])),
            ("POST", "reset", self.commit, (1, [SILENCE])),
        ):
            with self.subTest(at, how=how, commit=commit[:4]):
                self.fails(at, how)
                code, out, why = self.played(run, gh, TESTED_SHA=commit)
                self.assertEqual((code, out), ends, why)

    def test_the_answer_of_a_step_is_what_it_was(self):
        ci = {key: f"run {key}" for key in ("unit", "regression", "e2e")}
        gh = f"echo '{json.dumps(ci)}' | base64"
        run = self.steps()["tested-receipt", "Read the recipes of the default branch"]
        self.assertEqual(self.played(run, gh)[:2], (0, []))
        merged = {"EVENT": "workflow_run", "MERGED": "a" * 40, "PR_HEAD": ""}
        merged["CALLER"] = "o/r/.github/workflows/pipeline-after-merge.yml@refs/heads/main"
        run = self.steps()["tested-receipt", "Identify the tested commit"]
        for status, ends in (("ahead", (0, [])), ("behind", (1, [f"::error::{'a' * 40} is not on main"]))):
            self.assertEqual(self.played(run, f"echo {status}", **merged)[:2], ends)


class ThePublisherOfTags(unittest.TestCase):
    """The program that both Pipelines have in their job with the deploy key, where ssh asks GitHub."""

    @classmethod
    def setUpClass(cls):
        cls.programs = {}
        for name in ("pipeline", "pipeline-post-merge"):
            steps = yaml.safe_load((WORKFLOWS / f"{name}.yml").read_text())["jobs"]["tag"]["steps"]
            [run] = [step["run"] for step in steps if step.get("id") == "publish"]
            cls.programs[name] = run.split("<<'PY' &\n", 1)[1].split("\nPY\n", 1)[0]

    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        git("init", "--quiet", str(self.folder / "r"))
        git("-C", str(self.folder / "r"), "commit", "--quiet", "--allow-empty", "--message", "a commit")

    def publish(self, program, url, ssh="ssh"):
        git("-C", str(self.folder / "r"), "config", "remote.origin.url", url)
        env = quiet() | {"RELEASE_TAGS": '["v1.0.0"]', "AGENT_DIR": str(self.folder)}
        env["GITHUB_STEP_SUMMARY"] = os.devnull
        env["TESTED_SHA"] = git("-C", str(self.folder / "r"), "rev-parse", "HEAD")
        env["GIT_SSH_COMMAND"] = f"{ssh} -F /dev/null -o BatchMode=yes -o IdentityFile=none"
        command = [sys.executable, "-I", "-c", program]
        done = subprocess.run(command, cwd=self.folder / "r", env=env, capture_output=True, text=True, timeout=60)
        return done.returncode, done.stdout, done.stderr

    @unittest.skipUnless(shutil.which("ssh"), "ssh is not installed")
    def test_it_says_when_ssh_reached_nobody(self):
        # Its handler does nothing, so each connection is closed at once. shutdown() waits for the end of the thread: one
        # left in accept() takes the connections of the next server of these tests, whose socket has the same number.
        closing = socketserver.TCPServer(("127.0.0.1", 0), socketserver.BaseRequestHandler)
        threading.Thread(target=closing.serve_forever, daemon=True).start()
        self.addCleanup(closing.server_close)
        self.addCleanup(closing.shutdown)
        for name, program in self.programs.items():
            for place in (NOBODY, "nowhere.invalid:22", f"127.0.0.1:{closing.server_address[1]}"):
                with self.subTest(name, place=place):
                    code, out, why = self.publish(program, f"ssh://git@{place}/o/r.git")
                    self.assertEqual((code, out), (1, f"{SILENCE}\n"), why)
                    # The same words, for the ones who read them elsewhere.
                    self.assertTrue(SILENCES["service_was_silent"](why))

    def test_a_refusal_says_nothing(self):
        refuses = self.folder / "refuses"
        refuses.write_text("#!/bin/sh\necho 'git@github.com: Permission denied (publickey).' >&2\nexit 255\n")
        refuses.chmod(0o755)
        for name, program in self.programs.items():
            with self.subTest(name):
                code, out, why = self.publish(program, "ssh://git@github.com/o/r.git", ssh=str(refuses))
                self.assertEqual((code, out), (1, ""), why)
                self.assertIn("Permission denied", why)


if __name__ == "__main__":
    unittest.main()
