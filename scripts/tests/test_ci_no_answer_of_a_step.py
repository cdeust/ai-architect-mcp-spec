"""What a step writes when it asks GitHub with a command of its own, and gets no answer or a refusal.

It has the program judge what that command said: a job without a checkout takes it from another one, by value. The
steps are played with a git server on this machine (git_played.py) and with a `gh` or an ssh that says what it is told.
"""

import base64
import io
import json
import os
from pathlib import Path
import re
import shutil
import socketserver
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
from unittest import mock

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from git_played import WithAServer, git, quiet  # noqa: E402
from test_ci_no_answer import SILENCE, SILENT  # noqa: E402
from test_ci_no_answer_of_git import NOBODY, ROOT  # noqa: E402

WORKFLOWS = ROOT / ".github/workflows"


def step_of(file, job, **found):
    """The step of this job of a workflow that has this name, or this id."""
    [key] = found
    steps = yaml.safe_load((WORKFLOWS / f"{file}.yml").read_text())["jobs"][job]["steps"]
    [one] = [step for step in steps if step.get(key) == found[key]]
    return one


def handed_over(file, folder, checkout=ROOT):
    """What the job that says that the proof stands gives the one that tags, from this checkout."""
    output = Path(folder, "handed")
    output.write_text("another=output\n")
    step = step_of(file, "proof-stands", id="silence")
    env = quiet() | {"GITHUB_OUTPUT": str(output)}
    # source: https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idstepsshell,
    # the shell of a step that names none
    subprocess.run(["bash", "-e", "-c", step["run"]], cwd=checkout, env=env, check=True, stderr=subprocess.DEVNULL)
    # To the runner, one more line would be another output, or none at all.
    [_, line] = output.read_text().splitlines()
    key, _, value = line.partition("=")
    assert key == "silence", key
    return {"PROGRAM": value}


class StepsThatAsk(WithAServer):
    """A step that starts `gh` or git itself keeps what it says of its errors, and has the one program judge it."""

    HOW = "failed() {"
    TAGGED = "Fetch the tested commit into a bare repository"
    # What the job that tags is given: the program, and what it loads.
    GIVEN = {"lib/github_silence.py", "lib/proved_table.py", "ci_job_retry.table.tsv"}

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
        # Where the program is depends on the job, and the test of the modules knows both places.
        where = re.compile(r'(python3 -I) (?:"\$RUNNER_TEMP/silence|workflow/scripts)(/lib/github_silence\.py)"? ')
        [body] = {where.sub(r"\1 \2 ", run[run.index('said="') : run.index("\n}\n") + 3]) for run in steps.values()}
        self.assertIn('python3 -I /lib/github_silence.py --said "$1" < "$said"\n', body)
        self.assertEqual(steps["pipeline", self.TAGGED], steps["pipeline-post-merge", self.TAGGED])
        # Every command that asks is judged, by who said it.
        for step, run in steps.items():
            asked = [line for line in run.replace("\\\n", "").splitlines() if '2> "$said"' in line]
            self.assertGreater(len(asked), 0, step)
            for line in asked:
                self.assertRegex(line, r" \|\| failed (gh|git)$")
                self.assertEqual("fetch" in line, line.endswith(" git"), line)

    def test_the_job_that_tags_is_given_the_program_by_value(self):
        for name in ("pipeline", "pipeline-post-merge"):
            jobs = yaml.safe_load((WORKFLOWS / f"{name}.yml").read_text())["jobs"]
            self.assertEqual(jobs["proof-stands"]["outputs"], {"silence": "${{ steps.silence.outputs.silence }}"})
            env = step_of(name, "tag", name=self.TAGGED)["env"]
            self.assertEqual(env["PROGRAM"], "${{ needs.proof-stands.outputs.silence }}")
            with self.subTest(name), tempfile.TemporaryDirectory() as folder:
                [value] = handed_over(name, folder).values()
                # source: MAX_ARG_STRLEN of Linux, 32 pages: the longest variable that a program can be started with
                self.assertLess(len(value), 32 * os.sysconf("SC_PAGE_SIZE"))
                given = tarfile.open(fileobj=io.BytesIO(base64.b64decode(value, validate=True)))
                files = {one.name: given.extractfile(one).read() for one in given}
                self.assertEqual(set(files), self.GIVEN)
                for path, text in files.items():
                    self.assertEqual(text, (ROOT / "scripts" / path).read_bytes())
                # Less than that is not handed over: the step fails, and with it the job that the tags wait for.
                for missing in self.GIVEN:
                    checkout = Path(tempfile.mkdtemp(dir=folder))
                    for path in self.GIVEN - {missing}:
                        (checkout / "scripts" / path).parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy(ROOT / "scripts" / path, checkout / "scripts" / path)
                    with self.assertRaises(subprocess.CalledProcessError, msg=missing):
                        handed_over(name, folder, checkout)

    def played(self, run, gh, **env):
        """The step, with a `gh` that is this text for the shell. What GitHub serves by git, the server here serves."""
        place = Path(tempfile.mkdtemp(dir=self.folder))
        (place / "gh").write_text(f"#!/bin/sh\n{gh}\n")
        (place / "gh").chmod(0o755)
        given = quiet() | {"PATH": f"{place}:{os.environ['PATH']}", "RUNNER_TEMP": str(place), "GH_TOKEN": "t"}
        given |= {"GITHUB_REPOSITORY": "o/r", "GITHUB_OUTPUT": str(place / "output"), **env}
        # The program, as each job has it: from the one before it, or from the checkout of the workflow's own commit.
        given |= handed_over("pipeline", place)
        (place / "workflow").symlink_to(ROOT)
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
                ("GraphQL: Resource not accessible by integration (addComment)", False),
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

    def test_a_credential_that_is_refused_is_a_refusal(self):
        run = self.steps()["pipeline", self.TAGGED]
        self.fails("GET", "401")
        for helper, words in (
            ("exit 1", "could not read Username"),
            ("printf 'username=x\\npassword=y\\n'", "Authentication failed"),
        ):
            with self.subTest(words):
                gh = f"[ $1 = auth ] || {{ echo 'github.com ssh-ed25519 AAAA'; exit; }}\n{helper}"
                code, out, why = self.played(run, gh, TESTED_SHA=self.commit)
                self.assertEqual((code, out), (1, []), why)
                self.assertIn(words, why)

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
            run = step_of(name, "tag", id="publish")["run"]
            cls.programs[name] = run.split("<<'PY' &\n", 1)[1].split("\nPY\n", 1)[0]

    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        git("init", "--quiet", str(self.folder / "r"))
        git("-C", str(self.folder / "r"), "commit", "--quiet", "--allow-empty", "--message", "a commit")
        # What the step before it unpacked there.
        (self.folder / "silence").symlink_to(ROOT / "scripts")

    def publish(self, program, url, *tags, ssh="ssh"):
        git("-C", str(self.folder / "r"), "config", "remote.origin.url", url)
        env = quiet() | {"RELEASE_TAGS": json.dumps(tags or ["v1.0.0"]), "AGENT_DIR": str(self.folder)}
        env |= {"RUNNER_TEMP": str(self.folder), "GITHUB_STEP_SUMMARY": str(self.folder / "summary")}
        env["TESTED_SHA"] = git("-C", str(self.folder / "r"), "rev-parse", "HEAD")
        env["GIT_SSH_COMMAND"] = f"{ssh} -F /dev/null -o BatchMode=yes -o IdentityFile=none"
        command = [sys.executable, "-I", "-c", program]
        done = subprocess.run(command, cwd=self.folder / "r", env=env, capture_output=True, text=True, timeout=60)
        return done.returncode, done.stdout, done.stderr

    @unittest.skipUnless(shutil.which("ssh"), "ssh is not installed")
    def test_it_says_when_ssh_reached_nobody(self):
        # Its handler does nothing, so each connection is closed at once. shutdown() waits for the end of the thread.
        # One left in accept() takes the connections of the next server of these tests: its socket has the same number.
        closing = socketserver.TCPServer(("127.0.0.1", 0), socketserver.BaseRequestHandler)
        threading.Thread(target=closing.serve_forever, daemon=True).start()
        self.addCleanup(closing.server_close)
        self.addCleanup(closing.shutdown)
        for name, program in self.programs.items():
            for place in (NOBODY, "nowhere.invalid:22", f"127.0.0.1:{closing.server_address[1]}"):
                with self.subTest(name, place=place):
                    code, out, why = self.publish(program, f"ssh://git@{place}/o/r.git")
                    self.assertEqual((code, out), (1, f"{SILENCE}\n"), why)

    def test_what_ssh_says_is_judged(self):
        says = self.folder / "says"
        for words, silent in (
            ("ssh: connect to host github.com port 22: Connection timed out", True),
            ("ssh: connect to host github.com port 22: Network is unreachable", True),
            ("git@github.com: Permission denied (publickey).", False),
            ("Host key verification failed.", False),
            ("ERROR: Repository not found.", False),
        ):
            says.write_text(f"#!/bin/sh\necho '{words}' >&2\nexit 255\n")
            says.chmod(0o755)
            # A module where the environment has Python look for one.
            (self.folder / "json.py").write_text("raise SystemExit('planted')")
            for name, program in self.programs.items():
                with (self.subTest(name, words=words), mock.patch.dict(os.environ, PYTHONPATH=str(self.folder))):
                    code, out, why = self.publish(program, "ssh://git@github.com/o/r.git", ssh=str(says))
                    self.assertEqual((code, out), (1, f"{SILENCE}\n" if silent else ""), why)
                    self.assertIn(words, why)

    def test_what_the_program_refuses_itself_is_said(self):
        for name, program in self.programs.items():
            with self.subTest(name):
                ended = self.publish(program, "ssh://git@github.com/o/r.git", "v1.0.0", "v1.0.0")
                self.assertEqual(ended, (1, "", "duplicate release tags\n"))

    def test_a_tag_that_is_there_stays_whatever_its_name_holds(self):
        # git takes these in a name, and to Python the first two end a line and all of them are blanks.
        for name, program in self.programs.items():
            for held in ("", "\u0085", "\u2028", "\u00a0"):
                with self.subTest(name, held=ascii(held)):
                    tag, there = f"{name}{held}/v1", self.folder / "there"
                    git("init", "--quiet", "--bare", str(there))
                    for told in ("Published", "Existing"):
                        (self.folder / "summary").write_text("")
                        code, out, why = self.publish(program, str(there), tag)
                        self.assertEqual((code, out, why), (0, "", ""))
                        self.assertTrue((self.folder / "summary").read_text().startswith(f"{told} {tag}"))


if __name__ == "__main__":
    unittest.main()
