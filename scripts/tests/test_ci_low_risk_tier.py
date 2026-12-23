"""A Dependabot minor or patch update of the dependency files merges without a
review; every other change keeps the reviewed path (ADR-1126)."""

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import HEAD, PROVED, REPO, given, resolver

RUN = {"head_sha": HEAD, "proved_commit": PROVED}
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
    }


class FakeApi:
    def __init__(self, commits):
        self.commits, self.puts, self.asked = commits, [], []

    def records(self, path, key=None):
        self.asked.append(path)
        if path.endswith("/commits"):
            return self.commits
        return []  # no review run, no comment: the reviewed path holds

    def request(self, method, path, body=None):
        if (method, path) == ("POST", "/graphql"):
            threads = {"pageInfo": {"hasNextPage": False}, "nodes": []}
            return {"data": {"repository": {"pullRequest": {"reviewThreads": threads}}}}
        self.puts.append((method, path, body))
        return {"merged": True, "sha": "c" * 40}


class LowRiskTierTests(unittest.TestCase):
    def low(self, commits=None, files=("pnpm-lock.yaml",), pr=None):
        api = FakeApi([commit()] if commits is None else commits)
        return resolver()["is_low_risk"](pr or pull(), lambda: files, REPO, api)

    def merged(self, ns, pr, api):
        return ns["merge_open_pr"](ns["Judged"](pr, RUN, api, REPO))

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
        self.assertEqual(self.merged(resolver(given(files=["pnpm-lock.yaml"])), pull(), api), "c" * 40)
        self.assertEqual(
            api.puts, [("PUT", f"/repos/{REPO}/pulls/7/merge", {"sha": HEAD, "merge_method": "squash"})]
        )
        # Nor is it held by an error of what lists the runs of the review or the comments: neither is asked for.
        self.assertEqual({path.rpartition("/")[2] for path in api.asked}, {"commits"})

    def test_any_other_pr_still_needs_the_review(self):
        for of, files in ((commit((MAJOR,)), "pnpm-lock.yaml"), (commit(), ".github/workflows/pipeline.yml")):
            ns, api = resolver(given(files=[files])), FakeApi([of])
            with self.assertRaises(ns["PostMergeError"]) as caught:
                self.merged(ns, pull(), api)
            self.assertIn("no Claude review ran on this head", str(caught.exception))
            self.assertEqual(api.puts, [])

    def test_a_hold_label_still_holds_a_low_risk_pr(self):
        ns = resolver(given(files=["pnpm-lock.yaml"]))
        pr = {**pull(), "labels": [{"name": "hold"}]}
        api = FakeApi([commit()])
        with self.assertRaises(ns["PostMergeError"]):
            self.merged(ns, pr, api)
        self.assertEqual(api.puts, [])


if __name__ == "__main__":
    unittest.main()
