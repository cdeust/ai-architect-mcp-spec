"""A Dependabot minor or patch update of the dependency files merges without a
review; every other change keeps the reviewed path (ADR-1126)."""

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import BRANCH, HEAD, REPO, PlayedGit, given, resolver

MINOR = "version-update:semver-minor"
PATCH = "version-update:semver-patch"
MAJOR = "version-update:semver-major"


def commit(
    updates=(PATCH,), author="dependabot[bot]", verified=True, committer="web-flow"
):
    lines = "".join(f"- dependency-name: x\n  update-type: {u}\n" for u in updates)
    return {
        "author": {"login": author},
        "committer": {"login": committer},
        "commit": {
            "message": f"deps: bump x\n\n---\nupdated-dependencies:\n{lines}...\n",
            "verification": {"verified": verified},
        },
    }


def pull(login="dependabot[bot]", kind="Bot"):
    return {
        "number": 7,
        "state": "open",
        "draft": False,
        "title": "deps: bump x",
        "labels": [],
        "user": {"login": login, "type": kind},
        "head": {"ref": BRANCH, "sha": HEAD, "repo": {"full_name": REPO}},
        "base": {"ref": "main", "repo": {"full_name": REPO}},
    }


class FakeApi:
    """One pull request and no review of it: the path of a reviewed one holds."""

    def __init__(self, commits, pr=None):
        self.commits, self.pr, self.puts, self.asked = commits, pr or pull(), [], []

    def records(self, path, key=None):
        self.asked.append(path)
        if path.endswith("/commits"):
            return self.commits
        assert "/claude-review-request.yml/runs?" in path or path.endswith("/artifacts?name=claude-review-of-7"), path
        return []

    def request(self, method, path, body=None):
        if (method, path) == ("POST", "/graphql"):
            threads = {"pageInfo": {"hasNextPage": False}, "nodes": []}
            return {"data": {"repository": {"pullRequest": {"reviewThreads": threads}}}}
        if (method, path) == ("GET", f"/repos/{REPO}/pulls/7"):
            return self.pr
        self.puts.append((method, path, body))
        return {"merged": True, "sha": "c" * 40}


class LowRiskTierTests(unittest.TestCase):
    def low(self, commits=None, files=("pnpm-lock.yaml",), pr=None):
        api = FakeApi([commit()] if commits is None else commits)
        return resolver()["is_low_risk"](pr or pull(), lambda: files, REPO, api)

    def merged(self, api, *files):
        """The commit of the merge, for a head that changes these files, or the refusal."""
        ns = resolver()
        try:
            return ns["merge"](ns["ready"](ns["Judged"](api.pr, api, PlayedGit(given(files=files)))), REPO, api)[1]
        except ns["PostMergeError"] as refused:
            self.assertEqual(api.puts, [])
            return str(refused)

    def test_a_dependabot_patch_of_the_lock_is_low_risk(self):
        self.assertTrue(self.low())

    def test_a_grouped_minor_and_patch_update_is_low_risk(self):
        self.assertTrue(self.low([commit((MINOR, PATCH, PATCH))]))
        self.assertTrue(self.low(files=("pnpm-lock.yaml", "package.json")))

    def test_a_major_update_is_not(self):
        self.assertFalse(self.low([commit((MAJOR,))]))
        self.assertFalse(self.low([commit((PATCH, MAJOR))]))

    def test_an_update_type_it_does_not_know_is_not(self):
        self.assertFalse(self.low([commit(("version-update:semver-minorx",))]))
        self.assertFalse(self.low([commit(())]))
        self.assertFalse(self.low([]))

    def test_a_workflow_or_any_other_file_is_not(self):
        self.assertFalse(self.low(files=(".github/workflows/scorecard.yml",)))
        self.assertFalse(self.low(files=("pnpm-lock.yaml", "src/main.x")))
        self.assertFalse(self.low(files=()))

    def test_only_the_root_manifests_are_low_risk(self):
        # A workspace package's manifest is not merged without review (as architect-os).
        self.assertTrue(self.low(files=("pnpm-lock.yaml", "package.json")))
        self.assertFalse(self.low(files=("pnpm-lock.yaml", "packages/x/package.json")))
        self.assertFalse(self.low(files=("packages/x/package.json",)))
        self.assertFalse(self.low(files=(".github/actions/x/package.json",)))

    def test_another_author_or_an_unsigned_commit_is_not(self):
        self.assertFalse(self.low(pr=pull(login="cdeust", kind="User")))
        self.assertFalse(self.low(pr=pull(kind="User")))
        self.assertFalse(self.low(pr=pull(login="another[bot]")))
        self.assertFalse(self.low([commit(author="cdeust")]))
        self.assertFalse(self.low([commit(verified=False)]))

    def test_a_bot_attributed_commit_signed_by_a_person_is_not(self):
        # Dependabot's e-mail as author, a contributor's own verified key.
        self.assertFalse(self.low([commit(committer="cdeust")]))
        self.assertFalse(self.low([commit(committer=None)]))

    def test_a_second_commit_on_the_branch_is_not(self):
        self.assertFalse(self.low([commit(), commit()]))

    def test_a_dependency_without_its_update_type_is_not(self):
        untyped = commit()
        untyped["commit"]["message"] += "- dependency-name: y\n"
        self.assertFalse(self.low([untyped]))

    def test_a_file_renamed_to_a_dependency_file_is_not(self):
        # git gives both of its names (test_ci_merge_result.py).
        self.assertFalse(self.low(files=(".github/workflows/pipeline.yml", "pnpm-lock.yaml")))

    def test_git_is_asked_for_the_files_of_nothing_else(self):
        for commits, pr in (([commit((MAJOR,))], pull()), ([commit()] * 2, pull()), ([commit()], pull(kind="User"))):
            self.assertFalse(
                resolver()["is_low_risk"](pr, lambda: self.fail("git was asked"), REPO, FakeApi(commits))
            )

    def test_a_low_risk_pr_merges_without_a_review(self):
        api = FakeApi([commit()])
        self.assertEqual(self.merged(api, "pnpm-lock.yaml"), "c" * 40)
        self.assertEqual(
            api.puts, [("PUT", f"/repos/{REPO}/pulls/7/merge", {"sha": HEAD, "merge_method": "squash"})]
        )
        # Nor is it held by an error of what lists the runs of the review: they are not asked for, and its commits once.
        self.assertEqual(api.asked, [f"/repos/{REPO}/pulls/7/commits"])

    def test_any_other_pr_still_needs_the_review(self):
        for of, files in ((commit((MAJOR,)), "pnpm-lock.yaml"), (commit(), ".github/workflows/pipeline.yml")):
            self.assertIn("no Claude review ran on this head", self.merged(FakeApi([of]), files))

    def test_a_hold_label_still_holds_a_low_risk_pr(self):
        held = FakeApi([commit()], {**pull(), "labels": [{"name": "hold"}]})
        self.assertIn("merge held: a label of this pull request says so", self.merged(held, "pnpm-lock.yaml"))


if __name__ == "__main__":
    unittest.main()
