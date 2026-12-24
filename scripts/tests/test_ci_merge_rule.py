"""The merge rule of architect-os, here (owner decision 2026-11-30).

The resolver of pipeline-post-merge.yml merges a pull request when the two jobs of
gate.yml, gate-linux and gate-macos, and the one that proves the decisions of the head,
gate-linux-proofs, succeeded on its head and the Claude review of that same head approves
(`resolver.let_in`). Everything else holds or refuses: a block, a
verdict of another head, a verdict that a pull request wrote itself, a red gate, a missing
review, a veto label, a finding left open. The rule itself is a table that a proved program
prints (rattle/merge_hold): these tests hold the facts that the resolver reads and what it
says of each outcome. The advisory security review (claude-security-review.yml) is never
read. The two first names are the required checks of docs/design/ruleset-main.json.

Each scenario drives resolve() from the workflow_run event to the PUT of the merge, with
a fake GitHub that answers the reads the resolver makes and records the writes.
"""

import importlib.machinery
import json
import os
from pathlib import Path
import py_compile
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import (
    BRANCH, HEAD, MERGED, OLD_HEAD, PR, PROVED, REPO, REVIEW_RUN, FakeGitHub, attempt, event, gate_jobs, gate_run, given,
    resolver, review_job, review_run, thread, verdict_job,
)

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
# What says which proofs run on a head, and how: the owner merges a pull request that touches one.
PROOF_FILES = (
    ".github/workflows/proof-record.yml",
    *(f"scripts/{name}" for name in ("ci-rattle.sh", "lib/pinned-fetch.sh", "rattle-tools.json", "rattle_record.py",
                                     "rattle_export.py", "rattle-record.table.tsv", "lib/proved_table.py",
                                     "lib/surface.py", "lib/github_silence.py")),
    *(f"rattle/{name}" for name in ("tables.tsv", "surface.json", ".bazelrc", ".bazelignore", ".bazelversion",
                                    "MODULE.bazel", "MODULE.bazel.lock", "REPO.bazel", "WORKSPACE", "WORKSPACE.bazel",
                                    "WORKSPACE.bzlmod", "BUILD", "BUILD.bazel", "rules.bzl", "merge_hold/BUILD",
                                    "merge_hold/BUILD.bazel", "merge_hold/src/rules.bzl", "a/b/.bazelrc",
                                    "a\nb/BUILD.bazel")),
)
# What is proved, and what only looks like the files above.
PROVED_FILES = ("rattle/merge_hold/src/main.rt", "rattle/merge_hold/proofs/Lib.antt", "rattle/weakened/rules-1.patch",
                "rattle/BUILD.md", "rattle/bazelrc", "rattle/a-bazel", "rattle/a-bzl", "rattle/aBUILD",
                "rattle/x.bazel.lock.md", "docs/BUILD.bazel", "docs/rattle/tables.tsv",
                "scripts/ci-rattle.sh.md", "scripts/libs/rattle_record.py", "BUILD.bazel",
                "scripts/a.table.tsv")


class MergeRuleTests(unittest.TestCase):
    """Scenario -> outcome. A merge is the one PUT; a hold or a refusal writes nothing."""

    def resolve(self, api, source=None, says=given()):
        ns = resolver(says)
        return ns, ns["resolve"](event(source or gate_run()), REPO, api, attempt())

    def held(self, api, fragment, source=None, says=given()):
        ns = resolver(says)
        with self.assertRaises(ns["PostMergeError"]) as caught:
            ns["resolve"](event(source or gate_run()), REPO, api, attempt())
        self.assertIn(fragment, str(caught.exception))
        self.assertEqual(api.writes, [])
        self.kind = type(caught.exception)
        return str(caught.exception), ns

    def test_green_gate_and_an_approve_of_this_head_merge(self):
        api = FakeGitHub()
        _, result = self.resolve(api)
        self.assertEqual(api.writes, [("PUT", f"/repos/{REPO}/pulls/{PR}/merge",
                                       {"sha": HEAD, "merge_method": "squash"})])
        self.assertEqual((result["tested_sha"], result["run_tests"]), (MERGED, "true"))

    def test_a_pr_that_changes_what_judges_it_is_held_for_the_owner_s_hand(self):
        # Review N3 of #419: a pull request runs its own gate workflows and .github/gate/, and pnpm-workspace.yaml
        # says which dependencies build; its green gate is the gate it wrote.
        for files, named in (
            ((".github/workflows/gate.yml",), ".github/workflows/gate.yml"),
            ((".github/workflows/gate-lane.yml", "README.md"), ".github/workflows/gate-lane.yml"),
            ((".github/workflows/gate-proof.yml",), ".github/workflows/gate-proof.yml"),
            ((".github/gate/judge.sh",), ".github/gate/judge.sh"),
            ((".github/gate/linux-host/action.yml",), ".github/gate/linux-host/action.yml"),
            (("pnpm-workspace.yaml", "packages/core/src/a.ts"), "pnpm-workspace.yaml"),
            ((".github/workflows/claude-review.yml",), ".github/workflows/claude-review.yml"),
            # Beside others, those alone are named.
            (("rattle/merge_hold/src/main.rt", "scripts/rattle-tools.json", "rattle/tables.tsv"),
             "rattle/tables.tsv\", \"scripts/rattle-tools.json"),
            *(((name,), name) for name in PROOF_FILES),
        ):
            with self.subTest(files=files):
                named = '"' + named.replace("\n", "\\n") + '"'
                said = f"merge held: the PR changes what judges pull requests, and the owner merges it by hand: {named}"
                # Whether its own gate ran by them or not: a file can come back that main took and gave back.
                for judged_files in (files, ["README.md"], []):
                    message = self.held_by_git(files=files, judged_files=judged_files)
                    self.assertEqual(message, said)
                # Main has them by now, so the merge changes none.
                message = self.held_by_git(files=["README.md"], judged_files=files)
                self.assertEqual(message, (
                    "merge held: the gate of this head ran with what judges pull requests as the PR changed it, and "
                    f"not as main had it: {named}. Merge main into the branch: the gate then runs with that of main. "
                    f"{resolver()['NEW_HEAD']}"
                ))

    def held_by_git(self, **says):
        return self.held(FakeGitHub(), "merge held: ", says=given(**says))[0]

    def test_a_compiled_file_is_held_for_the_owner_s_hand(self):
        """Python runs one in place of the source, without a look at it, and the review reads no line of it."""
        with tempfile.TemporaryDirectory() as directory:
            planted = Path(directory, "judges/__pycache__", f"rule.{sys.implementation.cache_tag}.pyc")
            Path(directory, "other.py").write_text("says = 'the compiled file'\n")
            py_compile.compile(str(Path(directory, "other.py")), str(planted),
                               invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)
            Path(directory, "judges/rule.py").write_text("says = 'the file that was reviewed'\n")
            asked = "import sys; sys.path.append('judges'); import rule; print(rule.says)"
            said = subprocess.run([sys.executable, "-I", "-B", "-c", asked], cwd=directory, capture_output=True,
                                  text=True)
        self.assertEqual(said.stdout, "the compiled file\n")
        for path in (f".github/claude-review/__pycache__/{planted.name}", f"scripts/tests/__pycache__/{planted.name}",
                     "__pycache__/x", "scripts/lib/__pycache__", "a/b.pyc", "a/b.pyd",
                     "scripts/lib/surface.cpython-312-x86_64-linux-gnu.so"):
            with self.subTest(path):
                self.assertEqual(
                    self.held_by_git(files=(path,)),
                    f'merge held: the PR changes what judges pull requests, and the owner merges it by hand: "{path}"',
                )

    def test_an_npmrc_anywhere_is_held_for_the_owner_s_hand(self):
        # Review L2 of #419: the install reads the PR's .npmrc (modules-dir, virtual-store-dir).
        for files in ((".npmrc",), ("packages/core/.npmrc",)):
            with self.subTest(files=files):
                message = self.held_by_git(files=files)
                self.assertTrue(message.startswith("merge held: the PR changes what judges pull requests"), message)
                self.assertTrue(message.endswith(f': "{files[0]}"'), message)

    def test_no_file_beside_it_is_run_but_the_text_of_the_modules_that_it_names(self):
        """Not one with the name of a module of Python's, nor one that Python looks for and lacks (`subprocess` looks
        for `msvcrt` on each system), nor what Python would take in place of the text of a module."""
        folder = ".github/claude-review"
        cached = f"{folder}/__pycache__/github_rest.{sys.implementation.cache_tag}.pyc"
        for planted in (
            *(f"{folder}/{name}.py" for name in ("tempfile", "json", "runpy")),
            *(f"{folder}/{name}.py" for name in ("msvcrt", "_winapi", "winreg", "nt")),
            f"{folder}/msvcrt/__init__.py", f"{folder}/github_rest/__init__.py", cached,
            f"{folder}/github_rest{importlib.machinery.EXTENSION_SUFFIXES[0]}", "msvcrt.py", "github_rest.py",
        ):
            with self.subTest(planted), tempfile.TemporaryDirectory() as directory:
                shutil.copytree(ROOT / folder, Path(directory, folder), ignore=shutil.ignore_patterns("__pycache__"))
                for path in ("rattle/surface.json", "scripts/ci_job_retry.table.tsv", "scripts/ci_review_runs.py",
                             *(f"scripts/lib/{name}.py" for name in ("github_silence", "proved_table", "surface"))):
                    Path(directory, path).parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy(ROOT / path, Path(directory, path))
                source = Path(directory, "planted.txt")
                source.write_text("raise SystemExit('planted')\n")
                Path(directory, planted).parent.mkdir(exist_ok=True)
                if planted == cached:
                    py_compile.compile(str(source), str(Path(directory, planted)),
                                       invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)
                else:
                    shutil.copy(source, Path(directory, planted))
                done = subprocess.run([sys.executable, "-I", f"{folder}/resolver.py"], cwd=directory,
                                      env={"PATH": os.environ["PATH"]}, capture_output=True, text=True)
                self.assertEqual((done.returncode, done.stderr.strip()),
                                 (1, "post-merge: resolver requires workflow_run"))

    def test_the_modules_that_it_names_are_those_that_its_files_take_from_one_another(self):
        folder = ROOT / ".github/claude-review"
        # What says what a run of a review is stands in scripts/, for the review itself reads it too.
        files = {path.stem: str(path) for path in (*folder.glob("*.py"), ROOT / "scripts/ci_review_runs.py")}
        taken, left = {"resolver"}, ["resolver"]
        while left:
            text = Path(files[left.pop()]).read_text()
            found = {name for name in re.findall(r"^(?:from|import) (\w+)", text, re.M) if name in files} - taken
            taken |= found
            left += found
        named = resolver()["BESIDE"]
        self.assertEqual({name: files[name] for name in sorted(taken - {"resolver"})}, named)
        self.assertEqual(set(named) & sys.stdlib_module_names, set())
        # It is asked before any place where a package can be installed.
        asked = f"import runpy, sys; runpy.run_path({str(folder / 'resolver.py')!r}); print(sys.meta_path[0].__name__)"
        said = subprocess.run([sys.executable, "-I", "-B", "-c", asked], capture_output=True, text=True)
        self.assertEqual((said.stdout, said.stderr), ("Beside\n", ""))

    def test_a_pr_that_does_not_touch_what_judges_it_merges_on_its_review(self):
        for files in ((".github/workflows/pipeline.yml",), (".github/workflows/agate.yml",),
                      ("docs/gate.yml",), ("scripts/gate/gate-lib.mjs",), ("packages/x/pnpm-workspace.yaml",),
                      ("docs/npmrc.md",), ("x.npmrc",), ("docs/__pycache__.md",), *((name,) for name in PROVED_FILES)):
            with self.subTest(files=files):
                api = FakeGitHub()
                self.resolve(api, says=given(files=files, judged_files=files))
                self.assertEqual(len(api.writes), 1)

    def test_the_review_finishing_last_merges_on_the_gate_of_the_same_head(self):
        api = FakeGitHub()
        _, result = self.resolve(api, source=review_run())
        self.assertEqual(len(api.writes), 1)
        self.assertEqual(result["tested_sha"], MERGED)

    def test_a_block_verdict_holds(self):
        blocked = {REVIEW_RUN: [verdict_job("block")]}
        message, ns = self.held(FakeGitHub(jobs_of=blocked), "verdict is block")
        self.assertIs(self.kind, ns["Held"])
        self.assertEqual(message, "merge held: Claude review verdict is block")

    def test_an_approve_of_an_older_head_holds(self):
        self.held(FakeGitHub(reviews=[review_run(head=OLD_HEAD)]), "no Claude review ran on this head")

    def test_an_approve_that_a_pull_request_wrote_is_none(self):
        """It can run a workflow of its own, with that title and these jobs; GitHub files it under its own branch."""
        for change in ({"event": "pull_request"}, {"head_branch": BRANCH}, {"path": ".github/workflows/other.yml"}):
            with self.subTest(change):
                self.held(FakeGitHub(reviews=[review_run(**change)]), "no Claude review ran on this head")

    def test_an_approve_with_a_failed_gate_job_does_not_merge(self):
        for results in (("failure", "success", "success"), ("success", "failure", "success"),
                        ("cancelled", "success", "success"), ("success", "skipped", "success"),
                        ("success", "success", "failure"), ("success", "success", "skipped")):
            with self.subTest(results=results):
                api = FakeGitHub(jobs=gate_jobs(*results))
                _, ns = self.held(api, "source merge gate requires completed")
                # A red gate is a refusal, not a wait: the run ends red.
                self.assertIs(self.kind, ns["PostMergeError"])

    def test_a_gate_that_does_not_prove_the_decisions_of_the_head_does_not_merge(self):
        # A pull request runs its own gate.yml: one without the job, or an older one, merges nothing.
        # So does one that called the proof by another name of the job. Each is told what gets it a new gate.
        said = (f"source merge gate requires exactly one job gate-linux-proofs of {PROVED} / proof, as the gate.yml of "
                "main has it. Merge main into the branch, or push to it: a new gate then judges it")
        self.assertEqual(self.held(FakeGitHub(jobs=gate_jobs()[:2]), said)[0], said)
        for name in ("gate-linux-proofs", "gate-linux-proofs / proof", f"gate-linux-proofs of {PROVED[:39]} / proof",
                     f"gate-linux-proofs of {PROVED} / proof / proof", f"a gate-linux-proofs of {PROVED} / proof",
                     f"gate-linux-proofs of {PROVED}"):
            with self.subTest(name=name):
                jobs = [*gate_jobs()[:2], {**gate_jobs()[2], "name": name}]
                self.held(FakeGitHub(jobs=jobs), said)

    def test_a_gate_that_names_another_commit_than_the_one_it_judged_does_not_merge(self):
        self.held(FakeGitHub(jobs=gate_jobs(proved=OLD_HEAD)),
                  f"source merge gate requires exactly one job gate-linux-proofs of {PROVED} / proof")

    def test_an_approve_without_a_green_gate_of_this_head_holds(self):
        # Woken by the review, the resolver finds no successful gate run of the head.
        api = FakeGitHub(gate_runs=[gate_run(conclusion="failure")])
        self.held(api, "the last gate of this pull request did not succeed on this head", source=review_run())

    def test_a_missing_or_failed_review_holds(self):
        self.held(FakeGitHub(reviews=[]), "no Claude review ran on this head")
        failed = [review_job("Claude review budget"), review_job("Claude review input", "failure")]
        api = FakeGitHub(reviews=[review_run(conclusion="failure")], jobs_of={REVIEW_RUN: failed})
        self.held(api, "the last Claude review of this head gave no verdict")

    def test_a_block_of_the_security_review_does_not_hold(self):
        # It leaves no artifact of a review (claude-security-review.yml); the resolver never asks for its runs.
        api = FakeGitHub()
        self.resolve(api)
        self.assertEqual(len(api.writes), 1)
        self.assertFalse([path for path in api.asked if "security" in path or "comments" in path])

    def test_a_veto_holds_a_green_approved_pull_request(self):
        for labels in (("hold",), ("do-not-merge",), ("HOLD",)):
            with self.subTest(labels=labels):
                said, ns = self.held(FakeGitHub(labels=labels), "merge held: a label of this pull request says so. ")
                self.assertIn("Once it is taken off, run the Pipeline of its head again", said)
                self.assertIs(self.kind, ns["Held"])
        api = FakeGitHub()
        api.pr["title"] = "ci: x (do not merge)"
        _, ns = self.held(api, "merge held: the title of this pull request says so. ")
        self.assertIs(self.kind, ns["Held"])

    def test_a_pull_request_that_is_closed_or_a_draft_waits(self):
        """On `main` that is no failure: its author has not finished with it."""
        for change, waits, then in (
            ({"draft": True}, "this pull request is closed, or a draft. ", "once it is reopened or marked as ready"),
            ({"state": "closed"}, "no pull request of this repository into main has this head now. ", "it was closed"),
        ):
            with self.subTest(change):
                api = FakeGitHub()
                api.pr.update(change)
                said, ns = self.held(api, f"merge held: {waits}")
                self.assertIn(then, said)
                self.assertIs(self.kind, ns["Held"])

    def test_a_finding_a_reviewer_left_open_holds_a_green_approved_pull_request(self):
        """Pull request 513 merged with four of them open."""
        for association in ("OWNER", "MEMBER", "COLLABORATOR"):
            with self.subTest(association=association):
                self.held(FakeGitHub(threads=[[thread(association)]]),
                          'merge held: 1 open review thread(s): "scripts/a.py":12')
        moved = [[thread(), thread(path="scripts/b.py", line=None)]]
        self.held(FakeGitHub(threads=moved),
                  '2 open review thread(s): "scripts/a.py":12, "scripts/b.py":outdated')
        others = [[thread(), thread(resolved=True, path="scripts/b.py"), thread("NONE", path="scripts/c.py")]]
        self.held(FakeGitHub(threads=others),
                  'merge held: 1 open review thread(s): "scripts/a.py":12. Resolve each one that is settled, then run '
                  "the Pipeline of its head again: a thread that is resolved without a push wakes nothing")

    def test_a_finding_past_the_first_page_holds(self):
        pages = [[thread(resolved=True)] * 100, [thread("NONE")] * 100, [thread(path="scripts/c.py")]]
        self.held(FakeGitHub(threads=pages), '"scripts/c.py":12')

    def test_a_settled_finding_and_a_stranger_s_comment_hold_nothing(self):
        threads = [[thread(resolved=True), thread("NONE"), thread("CONTRIBUTOR"),
                    {**thread(), "comments": {"nodes": []}}]]
        api = FakeGitHub(threads=threads)
        self.resolve(api)
        self.assertEqual(len(api.writes), 1)

    def test_it_asks_nothing_of_github_once_the_answer_is_known(self):
        # The order is the table's: what costs a request is asked while nothing before it holds.
        for name, change, asked in (
            ("a draft", {"draft": True}, []),
            ("one that GitHub does not say is none", {"draft": None}, []),
            ("a closed one", {"state": "closed"}, []),
            ("a title", {"title": "Do not merge"}, []),
            ("a label", {"labels": [{"name": "Hold"}]}, []),
            ("no review", {}, ["review"]),
        ):
            with self.subTest(name):
                api = FakeGitHub(reviews=[])
                api.pr.update(change)
                calls, records = [], api.records
                kinds = {"/artifacts?name=": "review", f"/pulls/{PR}/commits": "commits"}
                api.records = lambda path, key=None: (
                    calls.extend(kind for part, kind in kinds.items() if part in path), records(path, key))[1]
                api.page_of_threads = lambda _: self.fail("the threads were read")
                self.held(api, "")
                self.assertEqual(calls, asked)

    def test_what_decides_is_what_main_has_at_the_turn_of_the_job(self):
        """Its run can have begun with an older main, and another merge can have changed what decides since. GitHub
        gives a run the workflow of the commit that it began with, so the workflow decides nothing."""
        job = yaml.safe_load((WORKFLOWS / "pipeline-post-merge.yml").read_text())["jobs"]["resolve"]
        # The turn is that of the job: what a step takes is taken once it has come.
        self.assertEqual(job["concurrency"], {"group": "merge-into-main", "queue": "max"})
        rules, resolve = job["steps"]
        self.assertEqual(rules["id"], "rules")
        self.assertEqual(rules["with"], {"ref": "refs/heads/main", "persist-credentials": False})
        self.assertEqual(resolve["run"], "python3 -I .github/claude-review/resolver.py")
        self.assertEqual(
            resolve["env"], {"GH_TOKEN": "${{ github.token }}", "RULES_COMMIT": "${{ steps.rules.outputs.commit }}"}
        )
        for path in (WORKFLOWS / "pipeline-post-merge.yml", WORKFLOWS / "pipeline-after-merge.yml"):
            self.assertNotRegex(path.read_text(), r"github\.(workflow_)?sha\b")

    def test_the_files_that_main_is_compared_by_are_all_that_it_reads(self):
        """What main has of them at the merge is what the job took (test_ci_merge_result.py), or it merges nothing."""
        with tempfile.TemporaryDirectory() as directory:
            for path in resolver()["RULE_FILES"]:
                target = Path(directory, path)
                target.parent.mkdir(parents=True, exist_ok=True)
                copy = shutil.copytree if (ROOT / path).is_dir() else shutil.copy
                copy(ROOT / path, target)
            event_of = Path(directory, "event.json")
            event_of.write_text(json.dumps(event(gate_run(conclusion="failure"))))
            env = {"PATH": os.environ["PATH"], "GITHUB_EVENT_NAME": "workflow_run", "GITHUB_EVENT_PATH": str(event_of),
                   "GITHUB_REPOSITORY": REPO, "GITHUB_RUN_ID": "900", "GITHUB_RUN_ATTEMPT": "1", "GH_TOKEN": "fixture"}
            done = subprocess.run([sys.executable, "-I", ".github/claude-review/resolver.py"], cwd=directory, env=env,
                                  capture_output=True, text=True)
        # It reads all of its own files as it starts, and says why it merges nothing before it asks GitHub.
        self.assertEqual((done.returncode, done.stderr.strip().splitlines()[-1]),
                         (1, "post-merge: source run did not complete successfully"))

    def test_a_thread_or_a_comment_that_github_left_out_does_not_merge(self):
        """GraphQL can give null for one of a list, without an error."""
        bare = {**thread(resolved=True), "comments": {"nodes": [None]}}
        for left_out in (None, bare, {**bare, "comments": {"nodes": None}}, {**bare, "comments": None}):
            for threads in ([left_out, thread(resolved=True)], [thread(resolved=True), left_out]):
                with self.subTest(left_out=left_out, first=threads[0]):
                    self.held(FakeGitHub(threads=[threads]), "GitHub returned no review threads")

    def test_an_answer_without_threads_does_not_merge(self):
        for answer in ({"data": None}, {"data": {"repository": None}}):
            with self.subTest(answer=answer):
                api = FakeGitHub()
                api.page_of_threads = lambda _, answer=answer: answer
                self.held(api, "GitHub returned no review threads")

    def test_an_answer_that_lacks_a_part_of_the_threads_does_not_merge(self):
        api = FakeGitHub()
        whole = api.page_of_threads
        api.page_of_threads = lambda *asked: {**whole(*asked), "errors": [{"message": "x"}]}
        self.held(api, "GitHub gave no whole answer, errors: [{'message': 'x'}]")

    def test_a_head_that_advanced_after_its_gate_holds(self):
        api = FakeGitHub()
        api.pr["head"]["sha"] = OLD_HEAD
        self.held(api, "merge held: no pull request of this repository into main has this head now")


def gate_job_names():
    """The required checks among the jobs of gate.yml: every job but the producers of gate-linux.

    The producers (its plan, one job per check, one lane per part of the mutation plan) are named
    `gate-linux-<…>`, never a required name, and are jobs of the same run; none is required
    (test_ci_gate_lanes.py checks that gate-linux requires each of them).
    """
    jobs = yaml.safe_load((WORKFLOWS / "gate.yml").read_text())["jobs"]
    required = {key: job for key, job in jobs.items() if not job["name"].startswith("gate-linux-")}
    return [job["name"] for job in required.values()], list(required)


class RequiredChecksTests(unittest.TestCase):
    def test_ruleset_gate_and_resolver_name_the_same_two_checks_and_the_resolver_the_proofs(self):
        ruleset = json.loads((ROOT / "docs/design/ruleset-main.json").read_text())
        checks = [
            check["context"]
            for rule in ruleset["rules"] if rule["type"] == "required_status_checks"
            for check in rule["parameters"]["required_status_checks"]
        ]
        names, keys = gate_job_names()
        required = list(resolver()["required_jobs"](PROVED))
        self.assertEqual(checks, ["gate-linux", "gate-macos"])
        self.assertEqual(names, checks)
        self.assertEqual(keys, checks)
        self.assertEqual(required, [*checks, f"gate-linux-proofs of {PROVED} / proof"])
        jobs = yaml.safe_load((WORKFLOWS / "gate.yml").read_text())["jobs"]
        self.assertIn("gate-linux-proofs", jobs["gate-linux"]["needs"])

    def test_the_name_of_the_job_that_proves_says_which_commit(self):
        # GitHub names a job of a called workflow `<the job that calls> / <the job>`, and writes github.sha itself.
        jobs = yaml.safe_load((WORKFLOWS / "gate.yml").read_text())["jobs"]
        called = yaml.safe_load((ROOT / jobs["gate-linux-proofs"]["uses"]).read_text())["jobs"]
        names = [f"{jobs['gate-linux-proofs']['name']} / {job['name']}" for job in called.values()]
        self.assertEqual(names, ["gate-linux-proofs of ${{ github.sha }} / proof"])
        self.assertNotIn("with", jobs["gate-linux-proofs"])
        self.assertIn(names[0].replace("${{ github.sha }}", PROVED), resolver()["required_jobs"](PROVED))

    def test_the_gate_calls_no_workflow_of_another_commit(self):
        # The resolver merges nothing after a gate that does: GitHub would not say what that gate judged.
        jobs = yaml.safe_load((WORKFLOWS / "gate.yml").read_text())["jobs"]
        calls = sorted({job["uses"] for job in jobs.values() if "uses" in job})
        self.assertEqual(calls, [f"./.github/workflows/gate-{name}.yml" for name in ("lane", "proof")])
        for path in calls:
            for job in yaml.safe_load((ROOT / path).read_text())["jobs"].values():
                self.assertNotIn("uses", job)

    def test_the_ruleset_is_architect_os_s(self):
        # source: gh api repos/cdeust/architect-os/rulesets/27467434, read 2026-11-30.
        ruleset = json.loads((ROOT / "docs/design/ruleset-main.json").read_text())
        self.assertEqual(ruleset["target"], "branch")
        self.assertEqual(ruleset["enforcement"], "active")
        self.assertEqual(ruleset["bypass_actors"], [])
        self.assertEqual(ruleset["conditions"]["ref_name"]["include"], ["refs/heads/main"])
        rules = {rule["type"]: rule.get("parameters") for rule in ruleset["rules"]}
        self.assertEqual(set(rules), {"deletion", "non_fast_forward",
                                      "required_status_checks", "pull_request"})
        self.assertIs(rules["required_status_checks"]["strict_required_status_checks_policy"], False)
        self.assertEqual(rules["pull_request"]["required_approving_review_count"], 0)

    def test_the_required_jobs_run_the_gate_of_the_base_and_are_no_matrix(self):
        jobs = yaml.safe_load((WORKFLOWS / "gate.yml").read_text())["jobs"]
        text = (WORKFLOWS / "gate.yml").read_text()
        self.assertIn("\non:\n  pull_request:\n", text)
        self.assertEqual(jobs["gate-linux"]["runs-on"], "ubuntu-24.04")
        self.assertEqual(jobs["gate-macos"]["runs-on"], "macos-26")
        for key in ("gate-linux", "gate-macos"):
            self.assertNotIn("strategy", jobs[key])
            runs = [step.get("run", "") for step in jobs[key]["steps"]]
            self.assertIn('git update-ref "$GATE_BASE" HEAD^1', runs)
            judge = next(run for run in runs if run.startswith(".github/gate/judge.sh "))
            self.assertRegex(judge, r'^\.github/gate/judge\.sh "\$GATE_JUDGE_DIR"( "\$GATE_RUNTIME_SRC")?\n')
            self.assertTrue(judge.endswith('sudo chown -R root "$GATE_JUDGE_DIR"\n'), judge)
            self.assertEqual(jobs[key]["env"]["GATE_JUDGE"], "1")
            self.assertNotIn("pnpm gate", "\n".join(runs))
        macos = [step.get("run", "") for step in jobs["gate-macos"]["steps"]]
        self.assertEqual(macos[-1], 'node "$GATE_JUDGE_DIR/scripts/gate/gate.mjs" checks')

    def test_the_resolver_is_woken_by_the_gate_the_review_and_the_pipeline_only(self):
        # The Pipeline wakes it until the ruleset replaces the branch protection that
        # requires its `merge` check; it never decides the merge (`required_jobs` above).
        caller = (WORKFLOWS / "pipeline-after-merge.yml").read_text()
        self.assertIn("workflows: [gate, PR Review, Pipeline]\n", caller)
        self.assertNotIn("security", caller.lower())


if __name__ == "__main__":
    unittest.main()
