"""The merge rule of architect-os, here (owner decision 2026-11-30).

The resolver of pipeline-post-merge.yml merges a pull request when the two jobs of
gate.yml, gate-linux and gate-macos, and the one that proves the decisions of the head,
gate-linux-proofs, succeeded on its head and the Claude review of that same head approves
(`_review_refusal`). Everything else holds or refuses: a block, a
verdict of another head, a run that is no review of the default branch's file, a red gate, a
missing review, a veto label, a finding left open. The rule itself is a table that a proved
program prints (rattle/merge_hold): these tests hold the facts that the resolver reads and what
it says of each outcome. No comment is read, and the advisory security review
(claude-security-review.yml) is not either. How a run is bound to a head is in
test_ci_review_dictates_merge.py. The two first names are the required checks of
docs/design/ruleset-main.json.

Each scenario drives resolve() from the workflow_run event to the PUT of the merge, with
a fake GitHub that answers the reads the resolver makes and records the writes, and a fake git
that says what the merge changes (test_ci_review_judges.py asks the real one).
"""

import json
import os
from pathlib import Path
import re
import tempfile
import textwrap
from types import SimpleNamespace
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
REPO = "cdeust/ai-architect-mcp-spec"
HEAD = "a" * 40
OLD_HEAD = "b" * 40
MERGED = "c" * 40
START = "e" * 40  # where the head leaves main
PR = 7
GATE_RUN = 500
REVIEW_RUN = 600
OLD_REVIEW_RUN = 590
SECURITY_RUN = 700


def resolver():
    text = (WORKFLOWS / "pipeline-post-merge.yml").read_text()
    source = text.split("          python3 -I - <<'PY'\n", 1)[1].split("\n          PY", 1)[0]
    namespace = {"__name__": "resolver_test"}
    exec(compile(textwrap.dedent(source), "trusted_resolver", "exec"), namespace)
    return namespace


def gate_run(**changes):
    run = {
        "id": GATE_RUN,
        "run_attempt": 1,
        "name": "gate",
        "path": ".github/workflows/gate.yml",
        "event": "pull_request",
        "status": "completed",
        "conclusion": "success",
        "head_branch": "ci/change",
        "head_sha": HEAD,
        "head_repository": {"full_name": REPO},
        "pull_requests": [{"number": PR}],
    }
    return {**run, **changes}


def review_run(head=HEAD, branch="ci/change", **changes):
    """A review as GitHub lists it: a run of main, whose title names what it reviewed."""
    title = f"PR Review {branch} {head}"
    run = {
        "id": REVIEW_RUN,
        "run_attempt": 1,
        "name": title,
        "display_title": title,
        "path": ".github/workflows/claude-review.yml",
        "event": "workflow_run",
        "status": "completed",
        "conclusion": "success",
        "head_branch": "main",
        "head_sha": "d" * 40,
        "head_repository": {"full_name": REPO},
        "run_started_at": "2026-11-30T10:00:00Z",
    }
    return {**run, **changes}


def gate_jobs(linux="success", macos="success", proofs="success"):
    return [
        {"id": 1, "run_id": GATE_RUN, "run_attempt": 1, "head_sha": HEAD,
         "name": "gate-linux", "status": "completed", "conclusion": linux},
        {"id": 2, "run_id": GATE_RUN, "run_attempt": 1, "head_sha": HEAD,
         "name": "gate-macos", "status": "completed", "conclusion": macos},
        {"id": 3, "run_id": GATE_RUN, "run_attempt": 1, "head_sha": HEAD,
         "name": "gate-linux-proofs", "status": "completed", "conclusion": proofs},
    ]


class FakeGitHub:
    """The GitHub the resolver reads: one pull request, its gate run, its review runs.

    `said` is the verdict of each review run, by its id; a run without one was passed over by its
    budget. `files` is what the merge changes in main, which git says.
    """

    token = "a token"

    def __init__(self, *, jobs=None, reviews=None, said=None, labels=(), gate_runs=None,
                 files=("packages/core/src/a.ts",), threads=((),)):
        self.jobs = gate_jobs() if jobs is None else jobs
        self.reviews = [review_run()] if reviews is None else reviews
        self.said = {REVIEW_RUN: "approve"} if said is None else said
        self.gate_runs = [gate_run()] if gate_runs is None else gate_runs
        self.pr = {
            "number": PR, "state": "open", "draft": False, "merged": False,
            "title": "ci: a change", "labels": [{"name": name} for name in labels],
            "user": {"login": "cdeust", "type": "User"},
            "head": {"sha": HEAD, "ref": "ci/change", "repo": {"full_name": REPO}},
            "base": {"ref": "main", "repo": {"full_name": REPO}},
        }
        self.git = SimpleNamespace(
            start=lambda head: START, merged=lambda head: "a tree", changed=lambda tree: list(files))
        self.threads = threads  # one tuple of review threads per page
        self.writes = []

    def request(self, method, path, body=None):
        prefix = f"/repos/{REPO}"
        if method == "PUT" and path == f"{prefix}/pulls/{PR}/merge":
            self.writes.append((method, path, body))
            self.pr.update(merged=True, merge_commit_sha=MERGED)
            return {"merged": True, "sha": MERGED}
        if method == "GET" and path == f"{prefix}/pulls/{PR}":
            return dict(self.pr)
        if (method, path) == ("POST", "/graphql"):
            return self.page_of_threads(body["variables"])
        match = re.fullmatch(re.escape(prefix) + r"/actions/runs/(\d+)", path)
        if method == "GET" and match:
            return next(run for run in [*self.gate_runs, *self.reviews] if run["id"] == int(match[1]))
        raise AssertionError(f"unexpected request {method} {path}")

    def page_of_threads(self, variables):
        owner, name = REPO.split("/")
        assert variables == {**variables, "owner": owner, "name": name, "number": PR}
        page = int(variables["after"] or 0)
        more = page + 1 < len(self.threads)
        return {"data": {"repository": {"pullRequest": {"reviewThreads": {
            "pageInfo": {"hasNextPage": more, "endCursor": str(page + 1) if more else None},
            "nodes": list(self.threads[page])}}}}}

    def records(self, path, key=None):
        prefix = f"/repos/{REPO}"
        if path.startswith(f"{prefix}/actions/workflows/gate.yml/runs?"):
            return [run for run in self.gate_runs if run["conclusion"] == "success"]
        if path.startswith(f"{prefix}/actions/workflows/claude-review.yml/runs?"):
            return [run for run in self.reviews if path.endswith(f"&status={run['status']}")]
        if path == f"{prefix}/actions/artifacts?name=claude-review-of-{PR}":
            return [{"workflow_run": {"id": run["id"]}} for run in self.reviews]
        if path == f"{prefix}/pulls?state=open&base=main&head={REPO.split('/')[0]}:ci%2Fchange":
            return [self.pr]
        if path == f"{prefix}/actions/runs/{GATE_RUN}/jobs?filter=all":
            return self.jobs
        match = re.fullmatch(re.escape(prefix) + r"/actions/runs/(\d+)/jobs\?filter=all", path)
        if match:
            verdict = self.said.get(int(match[1]))
            made = [("Claude review budget", "success"), ("Claude review input", "success" if verdict else "skipped")]
            jobs = [{"name": name, "conclusion": ended, "run_attempt": 1, "steps": []} for name, ended in made]
            return jobs + ([{"name": f"Claude review verdict of the diff from {START}", "run_attempt": 1, "steps": [
                {"name": f"Verdict {word}", "conclusion": "success" if word == verdict else "skipped"}
                for word in ("approve", "block")]}] if verdict else [])
        raise AssertionError(f"unexpected records {path}")


def thread(association="OWNER", resolved=False, path="scripts/a.py", line=12):
    """A review thread as GraphQL answers it; `line` is None once its code has moved."""
    return {"isResolved": resolved, "path": path, "line": line,
            "comments": {"nodes": [{"authorAssociation": association}]}}


def event(source):
    return {"repository": {"full_name": REPO}, "workflow_run": source}


class MergeRuleTests(unittest.TestCase):
    """Scenario -> outcome. A merge is the one PUT; a hold or a refusal writes nothing."""

    def resolver(self, api):
        ns = resolver()
        ns["Git"] = lambda folder, repository, token: api.git
        return ns

    def resolve(self, api, source=None):
        ns = self.resolver(api)
        return ns, ns["resolve"](event(source or gate_run()), REPO, api)

    def held(self, api, fragment, source=None):
        ns = self.resolver(api)
        with self.assertRaises(ns["PostMergeError"]) as caught:
            ns["resolve"](event(source or gate_run()), REPO, api)
        self.assertIn(fragment, str(caught.exception))
        self.assertEqual(api.writes, [])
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
            ((".github/gate/judge.sh",), ".github/gate/judge.sh"),
            ((".github/gate/linux-host/action.yml",), ".github/gate/linux-host/action.yml"),
            (("pnpm-workspace.yaml", "packages/core/src/a.ts"), "pnpm-workspace.yaml"),
            # What every later verdict comes from. test_ci_review_judges.py finds that no file is missing.
            ((".github/workflows/claude-review.yml",), ".github/workflows/claude-review.yml"),
            (("scripts/ci_review_new.py", "scripts/ci_job_retry.py"), "scripts/ci_review_new.py"),
            ((".github/claude/answer.py", "REVIEW.md"), ".github/claude/answer.py, REVIEW.md"),
            ((".claude/commands/review-pr.md", "docs/REVIEW.md"), ".claude/commands/review-pr.md"),
            # What Claude Code reads by itself in any folder.
            (("docs/CLAUDE.md", "packages/core/.claude/settings.json"), "docs/CLAUDE.md, packages/core/.claude/settings.json"),
            (("AGENTS.md", "packages/CLAUDE.local.md"), "AGENTS.md, packages/CLAUDE.local.md"),
            ((".github/workflows/pipeline-post-merge.yml",), ".github/workflows/pipeline-post-merge.yml"),
            # What runs the proofs of the head, with the versions it runs them with.
            (("scripts/ci-rattle.sh",), "scripts/ci-rattle.sh"),
            (("scripts/lib/pinned-fetch.sh",), "scripts/lib/pinned-fetch.sh"),
            (("rattle/job_retry/src/main.rt", "scripts/rattle-tools.json"), "scripts/rattle-tools.json"),
            (("rattle/.bazelrc", "rattle/.bazelversion", "rattle/MODULE.bazel", "rattle/MODULE.bazel.lock"),
             "rattle/.bazelrc, rattle/.bazelversion, rattle/MODULE.bazel, rattle/MODULE.bazel.lock"),
        ):
            with self.subTest(files=files):
                message, _ = self.held(FakeGitHub(files=files),
                                       "merge held: the PR changes what judges pull requests, and the owner merges it by hand: ")
                self.assertTrue(message.endswith(": " + ", ".join(map(json.dumps, named.split(", ")))), message)

    def test_an_npmrc_anywhere_is_held_for_the_owner_s_hand(self):
        # Review L2 of #419: the install reads the PR's .npmrc (modules-dir, virtual-store-dir).
        for files in ((".npmrc",), ("packages/core/.npmrc",)):
            with self.subTest(files=files):
                message, _ = self.held(FakeGitHub(files=files),
                                       "merge held: the PR changes what judges pull requests")
                self.assertTrue(message.endswith(json.dumps(files[0])), message)

    def test_a_gate_file_is_found_among_any_number_of_files(self):
        # Review L1 of #419: GitHub lists 3000 files at most, and a gate workflow beyond them went unseen.
        many = [f"docs/f{i}.md" for i in range(3001)]
        api = FakeGitHub(files=many)
        self.resolve(api)
        self.assertEqual(len(api.writes), 1)
        message, _ = self.held(FakeGitHub(files=[*many, ".github/workflows/gate-z.yml"]), "merge held: ")
        self.assertTrue(message.endswith(': ".github/workflows/gate-z.yml"'), message)

    def test_a_head_that_conflicts_with_main_is_held(self):
        api = FakeGitHub()
        api.git.merged = lambda head: None
        self.held(api, "merge held: this head and main conflict, merge main into the branch")

    def test_a_pr_that_does_not_touch_what_judges_it_merges_on_its_review(self):
        for files in ((".github/workflows/pipeline.yml",), (".github/workflows/agate.yml",),
                      ("docs/gate.yml",), ("scripts/gate/gate-lib.mjs",), ("packages/x/pnpm-workspace.yaml",),
                      ("docs/npmrc.md",), ("x.npmrc",), ("rattle/tables.tsv",), ("rattle/weakened/rules-1.patch",)):
            with self.subTest(files=files):
                api = FakeGitHub(files=files)
                self.resolve(api)
                self.assertEqual(len(api.writes), 1)

    def test_the_review_finishing_last_merges_on_the_gate_of_the_same_head(self):
        api = FakeGitHub()
        _, result = self.resolve(api, source=review_run())
        self.assertEqual(len(api.writes), 1)
        self.assertEqual(result["tested_sha"], MERGED)

    def test_a_review_of_an_older_head_that_ends_last_merges_the_present_one(self):
        # Its session was started again, and the merge of the present head waited for what it says.
        older = review_run(head=OLD_HEAD, id=OLD_REVIEW_RUN)
        api = FakeGitHub(reviews=[review_run(), older], said={REVIEW_RUN: "approve", OLD_REVIEW_RUN: "approve"})
        self.resolve(api, source=older)
        self.assertEqual([body["sha"] for _, _, body in api.writes], [HEAD])
        blocks = FakeGitHub(reviews=api.reviews, said={REVIEW_RUN: "approve", OLD_REVIEW_RUN: "block"})
        self.held(blocks, "a Claude review of another head", source=older)

    def test_a_block_verdict_holds(self):
        message, ns = self.held(FakeGitHub(said={REVIEW_RUN: "block"}), "verdict is block")
        self.assertTrue(message.startswith(ns["WAITING"]))

    def test_an_approve_of_an_older_head_holds(self):
        older = review_run(head=OLD_HEAD, id=OLD_REVIEW_RUN)
        self.held(FakeGitHub(reviews=[older], said={OLD_REVIEW_RUN: "approve"}),
                  "no Claude review ran on this head")

    def test_an_approve_with_a_failed_gate_job_does_not_merge(self):
        for results in (("failure", "success", "success"), ("success", "failure", "success"),
                        ("cancelled", "success", "success"), ("success", "skipped", "success"),
                        ("success", "success", "failure"), ("success", "success", "skipped")):
            with self.subTest(results=results):
                api = FakeGitHub(jobs=gate_jobs(*results))
                message, ns = self.held(api, "source merge gate requires completed")
                # A red gate is a refusal, not a wait: the run ends red.
                self.assertFalse(message.startswith(ns["WAITING"]))

    def test_a_gate_that_does_not_prove_the_decisions_of_the_head_does_not_merge(self):
        # A pull request runs its own gate.yml: one without the job, or an older one, merges nothing.
        api = FakeGitHub(jobs=gate_jobs()[:2])
        self.held(api, "source merge gate requires exactly one gate-linux-proofs job")

    def test_an_approve_without_a_green_gate_of_this_head_holds(self):
        # Woken by the review, the resolver finds no successful gate run of the head.
        api = FakeGitHub(gate_runs=[gate_run(conclusion="failure")])
        self.held(api, "gate has not succeeded on this head", source=review_run())

    def test_a_missing_or_skipped_review_holds(self):
        self.held(FakeGitHub(reviews=[]), "no Claude review ran on this head")
        self.held(FakeGitHub(said={}), "no Claude review ran on this head")

    def test_a_review_that_gave_no_verdict_holds_and_an_older_approve_does_not_stand_in(self):
        later = review_run(id=REVIEW_RUN + 1, conclusion="failure")
        self.held(FakeGitHub(reviews=[later, review_run()], said={REVIEW_RUN: "approve", REVIEW_RUN + 1: "none"}),
                  "the last Claude review of this head gave no verdict, run it again")
        # One that its budget passed over takes nothing back.
        api = FakeGitHub(reviews=[later, review_run()])
        self.resolve(api)
        self.assertEqual(len(api.writes), 1)

    def test_an_approve_of_another_diff_holds(self):
        api = FakeGitHub()
        api.git.start = lambda head: OLD_HEAD
        self.held(api, "the last Claude review of this head read it from another base, run it again")

    def test_a_review_that_has_not_ended_holds(self):
        running = review_run(id=REVIEW_RUN + 1, status="in_progress", conclusion=None)
        self.held(FakeGitHub(reviews=[running, review_run()]), "a Claude review of this head has not ended")

    def test_a_block_of_the_security_review_does_not_hold(self):
        # It has a title and a file of its own; its run is not a run of claude-review.yml.
        security = review_run(id=SECURITY_RUN, path=".github/workflows/claude-security-review.yml")
        api = FakeGitHub(reviews=[security, review_run()], said={SECURITY_RUN: "block", REVIEW_RUN: "approve"})
        self.resolve(api)
        self.assertEqual(len(api.writes), 1)

    def test_no_comment_is_read(self):
        # The fake GitHub has none to give, so a read of the comments would fail each scenario above.
        steps = yaml.safe_load((WORKFLOWS / "pipeline-post-merge.yml").read_text())["jobs"]["resolve"]["steps"]
        program = next(step["run"] for step in steps if step.get("id") == "resolve")
        self.assertFalse(re.search(r"/comments\b", program), "the resolver reads comments")

    def test_the_pipeline_finishing_last_merges_on_the_gate_of_the_same_head(self):
        pipeline = gate_run(id=800, name="Pipeline", path=".github/workflows/pipeline.yml")
        api = FakeGitHub()
        self.resolve(api, source=pipeline)
        self.assertEqual(len(api.writes), 1)
        fork = {**pipeline, "head_repository": {"full_name": "someone/fork"}}
        self.held(FakeGitHub(), "source head repository differs", source=fork)

    def test_a_run_that_is_no_review_of_main_s_file_wakes_nothing(self):
        for changes in ({"event": "pull_request"}, {"head_branch": "ci/change"},
                        {"path": ".github/workflows/other.yml"}, {"display_title": "PR Review"}):
            with self.subTest(**changes):
                self.held(FakeGitHub(), "", source=review_run(**changes))

    def test_a_veto_holds_a_green_approved_pull_request(self):
        for labels in (("hold",), ("do-not-merge",), ("HOLD",)):
            with self.subTest(labels=labels):
                self.held(FakeGitHub(labels=labels),
                          "PR label holds merge")
        api = FakeGitHub()
        api.pr["title"] = "ci: x (do not merge)"
        self.held(api, "PR title holds merge")

    def test_a_finding_a_reviewer_left_open_holds_a_green_approved_pull_request(self):
        """Pull request 513 merged with four of them open."""
        for association in ("OWNER", "MEMBER", "COLLABORATOR"):
            with self.subTest(association=association):
                self.held(FakeGitHub(threads=[[thread(association)]]),
                          'merge held: 1 open review thread(s): "scripts/a.py":12')
        moved = [[thread(), thread(path="scripts/b.py", line=None)]]
        self.held(FakeGitHub(threads=moved),
                  '2 open review thread(s): "scripts/a.py":12, "scripts/b.py":outdated')
        # The path is a name the pull request chose: it ends no line of the log.
        self.held(FakeGitHub(threads=[[thread(path="a\n::add-mask::b")]]), json.dumps("a\n::add-mask::b") + ":12")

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
            ("a closed one", {"state": "closed"}, []),
            ("a title", {"title": "Do not merge"}, []),
            ("a label", {"labels": [{"name": "Hold"}]}, []),
            ("a gate file", {"files": (".github/workflows/gate.yml",)}, ["files"]),
            ("no review", {}, ["files", "review"]),
        ):
            with self.subTest(name):
                api = FakeGitHub(files=change.get("files", ("a.ts",)), said={})
                api.pr.update({key: value for key, value in change.items() if key != "files"})
                calls, records, changed = [], api.records, api.git.changed
                api.git.changed = lambda tree: (calls.append("files"), changed(tree))[1]
                kinds = {"/actions/artifacts": "review", "/commits": "commits"}
                api.records = lambda path, key=None: (
                    calls.extend(kind for end, kind in kinds.items() if path.partition("?")[0].endswith(end)),
                    records(path, key))[1]
                api.page_of_threads = lambda _: self.fail("the threads were read")
                self.held(api, "")
                self.assertEqual(calls, asked)

    def test_what_decides_is_read_at_the_commit_of_the_workflow(self):
        step = yaml.safe_load((WORKFLOWS / "pipeline-post-merge.yml").read_text())["jobs"]["resolve"]["steps"][0]
        self.assertEqual(step["with"], {
            "ref": "${{ github.workflow_sha }}", "persist-credentials": False, "sparse-checkout-cone-mode": False,
            "sparse-checkout": "".join(f"{path}\n" for path in (
                ".github/claude-review/merge_hold.py",
                ".github/claude-review/merge-hold.table.tsv", "scripts/lib/proved_table.py"))})
        # Those files are all that it reads: the resolver runs beside them and nothing else.
        with tempfile.TemporaryDirectory() as directory:
            for path in step["with"]["sparse-checkout"].split():
                target = Path(directory) / path
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes((ROOT / path).read_bytes())
            here = os.getcwd()
            os.chdir(directory)
            try:
                api = FakeGitHub()
                self.resolve(api)
            finally:
                os.chdir(here)
            self.assertEqual(len(api.writes), 1)

    def test_an_answer_without_threads_does_not_merge(self):
        for answer in ({"errors": [{"message": "no"}]}, {"data": None}, {"data": {"repository": None}}):
            with self.subTest(answer=answer):
                api = FakeGitHub()
                api.page_of_threads = lambda _, answer=answer: answer
                self.held(api, "GitHub returned no review threads")

    def test_a_head_that_advanced_after_its_gate_holds(self):
        api = FakeGitHub()
        api.pr["head"]["sha"] = OLD_HEAD
        self.held(api, "PR head advanced after testing")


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
        required = list(resolver()["REQUIRED_JOBS"])
        self.assertEqual(checks, ["gate-linux", "gate-macos"])
        self.assertEqual(names, checks)
        self.assertEqual(keys, checks)
        self.assertEqual(required, [*checks, "gate-linux-proofs"])
        jobs = yaml.safe_load((WORKFLOWS / "gate.yml").read_text())["jobs"]
        self.assertIn("gate-linux-proofs", [job["name"] for job in jobs.values()])
        self.assertIn("gate-linux-proofs", jobs["gate-linux"]["needs"])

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
        # requires its `merge` check; it never decides the merge (REQUIRED_JOBS above).
        caller = (WORKFLOWS / "pipeline-after-merge.yml").read_text()
        self.assertIn("workflows: [gate, PR Review, Pipeline]\n", caller)
        self.assertNotIn("security", caller.lower())


if __name__ == "__main__":
    unittest.main()
