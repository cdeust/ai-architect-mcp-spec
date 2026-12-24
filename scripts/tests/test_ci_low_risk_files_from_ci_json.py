"""The resolver takes the low-risk file names from ci.json, so the workflow files
are the same in every repository (Cortex ADR-1131, amends Cortex ADR-1126)."""

import json
from pathlib import Path
import sys
import tempfile
import textwrap
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import ROOT, WORKFLOWS, resolver

REPO = "owner/any-repository"
# source: the heredoc opener of the ci.json validator in .github/workflows/pipeline.yml.
VALIDATOR = "          python3 -I - \"$GITHUB_WORKSPACE\" --github-output <<'PY'\n"
# source: .github/dependabot.yml of the fleet's repositories (uv, npm, cargo): the
# names Cortex's resolver held before ADR-1131 must no longer be in its source.
ECOSYSTEM_FILES = ("uv.lock", "pyproject.toml", "package.json", "Cargo.lock")


def embedded(workflow, opener):
    text = (WORKFLOWS / workflow).read_text()
    source = text.split(opener, 1)[1].split("\n          PY", 1)[0]
    return textwrap.dedent(source)


def load(workflow, opener):
    namespace = {"__name__": "embedded_test"}
    exec(compile(embedded(workflow, opener), workflow, "exec"), namespace)
    return namespace


def commit():
    update = "- dependency-name: x\n  update-type: version-update:semver-patch\n"
    message = "deps: bump x\n\n" + update
    return {
        "author": {"login": "dependabot[bot]"},
        "committer": {"login": "web-flow"},
        "commit": {"message": message, "verification": {"verified": True}},
    }


class FakeApi:
    """One commit of Dependabot, and nothing else to ask for."""

    def records(self, path, key=None):
        assert path.endswith("/commits"), path
        return [commit()]


class ResolverReadsCiJsonTests(unittest.TestCase):
    def setUp(self):
        self.ns = resolver()
        self.pr = {"number": 7, "user": {"login": "dependabot[bot]", "type": "Bot"}}
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.ns["CI_JSON"] = Path(folder.name, "ci.json")

    def low(self, listed, files):
        return self.of({"low_risk_files": listed}, files)

    def of(self, document, files=("uv.lock",)):
        self.ns["CI_JSON"].write_text(json.dumps(document))
        return self.ns["is_low_risk"](self.pr, lambda: files, REPO, FakeApi())

    def test_the_names_come_from_ci_json_beside_the_resolver(self):
        """The commit of main that the job took, which main is compared with right before the merge."""
        self.assertEqual(resolver()["CI_JSON"], ROOT / "ci.json")
        self.assertIn("ci.json", self.ns["RULE_FILES"])
        self.assertTrue(self.low(["Cargo.lock"], ("Cargo.lock",)))

    def test_the_list_of_another_repository_decides(self):
        self.assertTrue(self.low(["Cargo.lock", "Cargo.toml"], ("Cargo.lock",)))
        self.assertFalse(self.low(["Cargo.lock", "Cargo.toml"], ("uv.lock",)))
        self.assertFalse(self.low([], ("uv.lock",)))

    def test_the_resolver_source_names_no_dependency_file(self):
        source = self.ns.source()
        for name in ECOSYSTEM_FILES:
            self.assertNotIn(name, source)

    def test_a_missing_key_fails_the_resolver(self):
        for document in ({}, {"unit": "true"}, ["uv.lock"], None):
            with self.subTest(document=document):
                with self.assertRaises(self.ns["PostMergeError"]) as caught:
                    self.of(document)
                self.assertIn("low_risk_files: missing", str(caught.exception))

    def test_a_missing_key_is_not_a_merge_that_waits(self):
        # ADR-1128: only a WAITING message ends green; this one must end red.
        self.assertFalse(
            "ci.json: low_risk_files: missing".startswith(self.ns["WAITING"])
        )

    def test_a_malformed_list_fails_the_resolver(self):
        for listed in ("uv.lock", [""], [7], ["a/uv.lock"], {"uv.lock": True}, None):
            with self.subTest(listed=listed):
                with self.assertRaises(self.ns["PostMergeError"]) as caught:
                    self.low(listed, ("uv.lock",))
                self.assertIn("must be a list of file names", str(caught.exception))

    def test_an_unreadable_ci_json_fails_the_resolver(self):
        with self.assertRaisesRegex(self.ns["PostMergeError"], "^ci.json: not a file of main$"):
            self.ns["low_risk_files"]()
        for text in (b"not json", b"", b"\xff"):
            with self.subTest(text):
                self.ns["CI_JSON"].write_bytes(text)
                with self.assertRaisesRegex(self.ns["PostMergeError"], "^ci.json: not valid JSON$"):
                    self.ns["low_risk_files"]()

    def test_a_file_is_matched_by_its_whole_path_from_the_root(self):
        # As architect-os (LOW_RISK_FILES): the root's manifest, never a package's.
        listed = ["package.json", "pnpm-lock.yaml"]
        self.assertTrue(self.low(listed, ("package.json",)))
        self.assertTrue(self.low(listed, ("pnpm-lock.yaml", "package.json")))
        self.assertFalse(self.low(listed, ("packages/core/package.json",)))
        self.assertFalse(self.low(listed, ("pnpm-lock.yaml", "packages/x/package.json")))
        self.assertFalse(self.low(listed, ("a/b/package.json",)))
        self.assertFalse(self.low(listed, ("package.json.bak",)))
        self.assertFalse(self.low(listed, ("package.json/index.js",)))

    def test_a_path_under_dot_github_is_never_low_risk(self):
        listed = ["package.json", "package-lock.json"]
        self.assertFalse(self.low(listed, (".github/claude-cli/package.json",)))
        self.assertFalse(
            self.low(listed, ("package.json", ".github/x/package-lock.json"))
        )

    def test_a_person_s_pull_request_does_not_read_ci_json(self):
        person = {"number": 7, "user": {"login": "someone", "type": "User"}}
        # There is none, and neither git nor GitHub is asked for anything.
        self.assertFalse(self.ns["is_low_risk"](person, None, REPO, None))


class ContractValidatesTheKeyTests(unittest.TestCase):
    def faults(self, *listed):
        """Faults of a valid ci.json whose low_risk_files is listed[0], or absent."""
        document = {key: "true" for key in self.ns["KEYS"]}
        document["version_file"] = "v.json"
        if listed:
            document["low_risk_files"] = listed[0]
        with tempfile.TemporaryDirectory() as root:
            Path(root, "v.json").write_text('{"version": "1.0.0"}')
            Path(root, "ci.json").write_text(json.dumps(document))
            return self.ns["faults"](Path(root))

    def setUp(self):
        self.ns = load("pipeline.yml", VALIDATOR)

    def test_a_list_of_file_names_is_valid_and_so_is_an_empty_one(self):
        self.assertEqual(self.faults(["uv.lock"]), [])
        self.assertEqual(self.faults([]), [])

    def test_a_missing_key_fails_the_contract(self):
        self.assertEqual(self.faults(), ["low_risk_files: missing"])

    def test_a_path_or_a_non_list_fails_the_contract(self):
        for value in ("uv.lock", ["sub/uv.lock"], [""], [1], None):
            with self.subTest(value=value):
                self.assertEqual(
                    self.faults(value),
                    ["low_risk_files: must be a list of file names"],
                )

    def test_both_workflows_embed_the_same_validator(self):
        self.assertEqual(
            embedded("pipeline.yml", VALIDATOR),
            embedded("pipeline-post-merge.yml", VALIDATOR),
        )

    def test_this_repository_s_ci_json_honours_the_contract(self):
        self.assertEqual(self.ns["faults"](ROOT), [])
        listed = json.loads((ROOT / "ci.json").read_text())["low_risk_files"]
        self.assertEqual(listed, ["pnpm-lock.yaml", "package.json"])


if __name__ == "__main__":
    unittest.main()
