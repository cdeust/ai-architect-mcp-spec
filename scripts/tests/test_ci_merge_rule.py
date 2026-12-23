"""The merge rule of architect-os, here (owner decision 2026-11-30).

The resolver of pipeline-post-merge.yml merges a pull request when the two jobs of
gate.yml, gate-linux and gate-macos, succeeded on its head and the Claude review of that
same head approves (`_review_approves`). Everything else holds or refuses: a block, a
verdict of another head, a verdict no review run of the head links, a red gate, a missing
review, a veto label. The advisory security review (claude-security-review.yml) is never
read. The two job names are the required checks of docs/design/ruleset-main.json.

Each scenario drives resolve() from the workflow_run event to the PUT of the merge, with
a fake GitHub that answers the reads the resolver makes and records the writes.
"""

import json
from pathlib import Path
import re
import textwrap
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
REPO = "cdeust/ai-architect-mcp-spec"
HEAD = "a" * 40
OLD_HEAD = "b" * 40
MERGED = "c" * 40
PR = 7
GATE_RUN = 500
REVIEW_RUN = 600
OLD_REVIEW_RUN = 590
SECURITY_RUN = 700


def resolver():
    text = (WORKFLOWS / "pipeline-post-merge.yml").read_text()
    source = text.split("          python3 - <<'PY'\n", 1)[1].split("\n          PY", 1)[0]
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


def review_run(**changes):
    run = {
        "id": REVIEW_RUN,
        "run_attempt": 1,
        "name": "PR Review",
        "path": ".github/workflows/claude-review.yml",
        "event": "pull_request",
        "status": "completed",
        "conclusion": "success",
        "head_sha": HEAD,
        "head_repository": {"full_name": REPO},
    }
    return {**run, **changes}


def gate_jobs(linux="success", macos="success"):
    return [
        {"id": 1, "run_id": GATE_RUN, "run_attempt": 1, "head_sha": HEAD,
         "name": "gate-linux", "status": "completed", "conclusion": linux},
        {"id": 2, "run_id": GATE_RUN, "run_attempt": 1, "head_sha": HEAD,
         "name": "gate-macos", "status": "completed", "conclusion": macos},
    ]


def comment(verdict, run_id=REVIEW_RUN, login="claude[bot]", kind="Bot",
            updated="2026-11-30T10:00:00Z", link=True):
    lines = ["Review done.", ""]
    if link:
        lines.append(f"[View job run](https://github.com/{REPO}/actions/runs/{run_id})")
    lines.append(f"Verdict: {verdict}")
    return {"user": {"login": login, "type": kind}, "body": "\n".join(lines), "updated_at": updated}


class FakeGitHub:
    """The GitHub the resolver reads: one pull request, its gate run, its review runs."""

    def __init__(self, *, jobs=None, reviews=None, reviewed=(REVIEW_RUN,), comments=(),
                 labels=(), gate_runs=None, files=("packages/core/src/a.ts",), threads=((),)):
        self.jobs = gate_jobs() if jobs is None else jobs
        self.reviews = [review_run()] if reviews is None else reviews
        self.reviewed = set(reviewed)
        self.comments = list(comments)
        self.gate_runs = [gate_run()] if gate_runs is None else gate_runs
        self.pr = {
            "number": PR, "state": "open", "draft": False, "merged": False,
            "title": "ci: a change", "labels": [{"name": name} for name in labels],
            "user": {"login": "cdeust", "type": "User"},
            "head": {"sha": HEAD, "repo": {"full_name": REPO}},
            "base": {"ref": "main", "repo": {"full_name": REPO}},
            "changed_files": len(files),
        }
        self.files = list(files)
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
            return next(run for run in self.gate_runs if run["id"] == int(match[1]))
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
            return self.reviews
        if path == f"{prefix}/actions/runs/{GATE_RUN}/jobs?filter=all":
            return self.jobs
        match = re.fullmatch(re.escape(prefix) + r"/actions/runs/(\d+)/jobs", path)
        if match:
            outcome = "success" if int(match[1]) in self.reviewed else "skipped"
            return [{"name": "Claude review",
                     "steps": [{"name": "PR Review", "conclusion": outcome}]}]
        if path == f"{prefix}/issues/{PR}/comments":
            return self.comments
        if path == f"{prefix}/pulls/{PR}/files":
            return [{"filename": name} for name in self.files]
        raise AssertionError(f"unexpected records {path}")


def thread(association="OWNER", resolved=False, path="scripts/a.py", line=12):
    """A review thread as GraphQL answers it; `line` is None once its code has moved."""
    return {"isResolved": resolved, "path": path, "line": line,
            "comments": {"nodes": [{"authorAssociation": association}]}}


def event(source):
    return {"repository": {"full_name": REPO}, "workflow_run": source}


class MergeRuleTests(unittest.TestCase):
    """Scenario -> outcome. A merge is the one PUT; a hold or a refusal writes nothing."""

    def resolve(self, api, source=None):
        ns = resolver()
        return ns, ns["resolve"](event(source or gate_run()), REPO, api)

    def held(self, api, fragment, source=None):
        ns = resolver()
        with self.assertRaises(ns["PostMergeError"]) as caught:
            ns["resolve"](event(source or gate_run()), REPO, api)
        self.assertIn(fragment, str(caught.exception))
        self.assertEqual(api.writes, [])
        return str(caught.exception), ns

    def test_green_gate_and_an_approve_of_this_head_merge(self):
        api = FakeGitHub(comments=[comment("approve")])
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
            ((".github/workflows/claude-review.yml",), ".github/workflows/claude-review.yml"),
        ):
            with self.subTest(files=files):
                message, _ = self.held(FakeGitHub(comments=[comment("approve")], files=files),
                                       "merge held: the PR changes what judges it, and the owner merges it by hand: ")
                self.assertTrue(message.endswith(named), message)

    def test_an_npmrc_anywhere_is_held_for_the_owner_s_hand(self):
        # Review L2 of #419: the install reads the PR's .npmrc (modules-dir, virtual-store-dir).
        for files in ((".npmrc",), ("packages/core/.npmrc",)):
            with self.subTest(files=files):
                message, _ = self.held(FakeGitHub(comments=[comment("approve")], files=files),
                                       "merge held: the PR changes what judges it")
                self.assertTrue(message.endswith(files[0]), message)

    def test_a_listing_that_may_be_partial_is_held(self):
        # Review L1 of #419: GitHub lists 3000 files at most; a gate workflow beyond them would go unseen.
        many = [f"docs/f{i}.md" for i in range(3000)]
        api = FakeGitHub(comments=[comment("approve")], files=many)
        self.held(api, "merge held: GitHub lists the PR's files only in part, and the owner merges it by hand")
        api = FakeGitHub(comments=[comment("approve")], files=many[:2999])
        self.resolve(api)
        self.assertEqual(len(api.writes), 1)
        for listed, declared in ((1, 2), (2, 1), (1, None)):
            with self.subTest(listed=listed, declared=declared):
                api = FakeGitHub(comments=[comment("approve")], files=many[:listed])
                api.pr["changed_files"] = declared
                self.held(api, "merge held: GitHub lists the PR's files only in part")

    def test_a_pr_that_does_not_touch_what_judges_it_merges_on_its_review(self):
        for files in ((".github/workflows/pipeline.yml",), (".github/workflows/agate.yml",),
                      ("docs/gate.yml",), ("scripts/gate/gate-lib.mjs",), ("packages/x/pnpm-workspace.yaml",),
                      ("docs/npmrc.md",), ("x.npmrc",)):
            with self.subTest(files=files):
                api = FakeGitHub(comments=[comment("approve")], files=files)
                self.resolve(api)
                self.assertEqual(len(api.writes), 1)

    def test_the_review_finishing_last_merges_on_the_gate_of_the_same_head(self):
        api = FakeGitHub(comments=[comment("approve")])
        _, result = self.resolve(api, source=review_run())
        self.assertEqual(len(api.writes), 1)
        self.assertEqual(result["tested_sha"], MERGED)

    def test_a_block_verdict_holds(self):
        message, ns = self.held(FakeGitHub(comments=[comment("block")]), "verdict is block")
        self.assertTrue(message.startswith(ns["WAITING"]))

    def test_an_approve_of_an_older_head_holds(self):
        # The older head's review run is not a run of this head: its link counts for nothing.
        older = comment("approve", run_id=OLD_REVIEW_RUN)
        self.held(FakeGitHub(comments=[older]), "has not posted a verdict on this head")

    def test_a_verdict_not_linked_to_the_review_run_is_ignored(self):
        for unlinked in (comment("approve", link=False),
                         comment("approve", run_id=REVIEW_RUN * 10 + 1)):
            with self.subTest(body=unlinked["body"]):
                self.held(FakeGitHub(comments=[unlinked]), "has not posted a verdict")

    def test_an_approve_with_a_failed_gate_job_does_not_merge(self):
        for linux, macos in (("failure", "success"), ("success", "failure"),
                             ("cancelled", "success"), ("success", "skipped")):
            with self.subTest(linux=linux, macos=macos):
                api = FakeGitHub(jobs=gate_jobs(linux, macos), comments=[comment("approve")])
                message, ns = self.held(api, "source merge gate requires completed")
                # A red gate is a refusal, not a wait: the run ends red.
                self.assertFalse(message.startswith(ns["WAITING"]))

    def test_an_approve_without_a_green_gate_of_this_head_holds(self):
        # Woken by the review, the resolver finds no successful gate run of the head.
        api = FakeGitHub(gate_runs=[gate_run(conclusion="failure")],
                         comments=[comment("approve")])
        self.held(api, "gate has not succeeded on this head", source=review_run())

    def test_a_missing_or_skipped_review_holds(self):
        self.held(FakeGitHub(reviews=[], comments=[comment("approve")]),
                  "no Claude review ran on this head")
        self.held(FakeGitHub(reviewed=(), comments=[comment("approve")]),
                  "no Claude review ran on this head")
        self.held(FakeGitHub(reviews=[review_run(conclusion="failure")],
                             comments=[comment("approve")]),
                  "no Claude review ran on this head")
        self.held(FakeGitHub(), "has not posted a verdict on this head")

    def test_a_block_of_the_security_review_does_not_hold(self):
        # The security review posts as github-actions[bot] and links its own run, never a
        # run of claude-review.yml; the resolver reads neither (claude-security-review.yml).
        security = [
            comment("block", run_id=SECURITY_RUN, login="github-actions[bot]"),
            comment("block", run_id=REVIEW_RUN, login="github-actions[bot]",
                    updated="2026-11-30T11:00:00Z"),
            comment("block", run_id=SECURITY_RUN, updated="2026-11-30T11:00:00Z"),
        ]
        api = FakeGitHub(comments=[comment("approve"), *security])
        self.resolve(api)
        self.assertEqual(len(api.writes), 1)

    def test_only_an_authenticated_claude_bot_comment_is_a_verdict(self):
        for login, kind in (("cdeust", "User"), ("claude[bot]", "User"),
                            ("claude", "Bot"), ("github-actions[bot]", "Bot")):
            with self.subTest(login=login, kind=kind):
                forged = comment("approve", login=login, kind=kind)
                self.held(FakeGitHub(comments=[forged]), "has not posted a verdict")

    def test_a_veto_holds_a_green_approved_pull_request(self):
        for labels in (("hold",), ("do-not-merge",), ("HOLD",)):
            with self.subTest(labels=labels):
                self.held(FakeGitHub(labels=labels, comments=[comment("approve")]),
                          "PR label holds merge")
        api = FakeGitHub(comments=[comment("approve")])
        api.pr["title"] = "ci: x (do not merge)"
        self.held(api, "PR title holds merge")

    def test_a_finding_a_reviewer_left_open_holds_a_green_approved_pull_request(self):
        """Pull request 513 merged with four of them open."""
        for association in ("OWNER", "MEMBER", "COLLABORATOR"):
            with self.subTest(association=association):
                self.held(FakeGitHub(threads=[[thread(association)]], comments=[comment("approve")]),
                          "merge held: 1 open review thread(s): scripts/a.py:12")
        moved = [[thread(), thread(path="scripts/b.py", line=None)]]
        self.held(FakeGitHub(threads=moved, comments=[comment("approve")]),
                  "2 open review thread(s): scripts/a.py:12, scripts/b.py:outdated")

    def test_a_finding_past_the_first_page_holds(self):
        pages = [[thread(resolved=True)] * 100, [thread("NONE")] * 100, [thread(path="scripts/c.py")]]
        self.held(FakeGitHub(threads=pages, comments=[comment("approve")]), "scripts/c.py:12")

    def test_a_settled_finding_and_a_stranger_s_comment_hold_nothing(self):
        threads = [[thread(resolved=True), thread("NONE"), thread("CONTRIBUTOR"),
                    {**thread(), "comments": {"nodes": []}}]]
        api = FakeGitHub(threads=threads, comments=[comment("approve")])
        self.resolve(api)
        self.assertEqual(len(api.writes), 1)

    def test_an_answer_without_threads_does_not_merge(self):
        for answer in ({"errors": [{"message": "no"}]}, {"data": None}, {"data": {"repository": None}}):
            with self.subTest(answer=answer):
                api = FakeGitHub(comments=[comment("approve")])
                api.page_of_threads = lambda _, answer=answer: answer
                self.held(api, "GitHub returned no review threads")

    def test_a_head_that_advanced_after_its_gate_holds(self):
        api = FakeGitHub(comments=[comment("approve")])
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
    def test_ruleset_gate_and_resolver_name_the_same_two_checks(self):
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
        self.assertEqual(required, checks)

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
