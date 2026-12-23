"""A pull request that only changes documentation runs environment and install on
Linux alone in the Pipeline of pull requests (Cortex ADR-1133). The resolver no longer
reads that Pipeline: it merges on the two jobs of gate.yml (owner decision 2026-11-30)."""

import http.client
import json
import os
from pathlib import Path
import tempfile
import textwrap
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
# source: the heredoc openers of the embedded scripts in pipeline.yml and
# pipeline-post-merge.yml.
RESOLVER = "          python3 -I - <<'PY'\n"
SELECTOR = "          python3 -I - \"$GITHUB_WORKSPACE\" --platforms <<'PY'\n"
# source: the matrix of the environment and install jobs before ADR-1133.
ALL = ["ubuntu-latest", "macos-latest", "windows-latest"]
LINUX = ALL[:1]
DOCS = ["docs/", "wiki/", "CHANGELOG.md"]
# source: GitHub REST, "List pull requests files": 100 a page, 3000 in all.
PAGE, LISTED_AT_MOST = 100, 3000
RENAMES = [
    {"filename": f"docs/b{index}.md", "previous_filename": f"docs/a{index}.md"}
    for index in range(LISTED_AT_MOST // 2)
]


def embedded(workflow, opener):
    text = (WORKFLOWS / workflow).read_text()
    source = text.split(opener, 1)[1].split("\n          PY", 1)[0]
    return textwrap.dedent(source)


def load(workflow, opener):
    namespace = {"__name__": "embedded_test"}
    exec(compile(embedded(workflow, opener), workflow, "exec"), namespace)
    return namespace


def rows(*names):
    return [name if isinstance(name, dict) else {"filename": name} for name in names]


def fetcher(listed):
    return lambda page: listed[(page - 1) * PAGE : page * PAGE]


class SelectionTests(unittest.TestCase):
    def setUp(self):
        self.ns = load("pipeline.yml", SELECTOR)

    def systems(self, *names, event="pull_request", docs=DOCS):
        return self.ns["select"](event, docs, fetcher(rows(*names)))[0]

    def test_a_documentation_only_pull_request_runs_linux_alone(self):
        self.assertEqual(
            self.systems("docs/a.md", "wiki/x/y.md", "CHANGELOG.md"), LINUX
        )

    def test_any_path_outside_the_list_keeps_the_three_systems(self):
        for names in (
            ("docs/a.md", "mcp_server/core/x.py"),
            ("docsx/a.md",),
            ("x/CHANGELOG.md",),
            ("CHANGELOG.md.bak",),
            ("ci.json",),
            (".github/workflows/pipeline.yml",),
            ("docs/what?.md",),
            ("docs/NUL.md",),
            ("docs/a.md ",),
            ("docs/a\nb.md",),
        ):
            with self.subTest(names=names):
                self.assertEqual(self.systems(*names), ALL)

    def test_a_rename_counts_under_both_of_its_names(self):
        moved = {"filename": "docs/a.md", "previous_filename": "mcp_server/a.py"}
        self.assertEqual(self.systems(moved), ALL)
        inside = {"filename": "docs/b.md", "previous_filename": "docs/a.md"}
        self.assertEqual(self.systems(inside), LINUX)

    def test_another_event_or_an_empty_list_keeps_the_three_systems(self):
        def never(page):
            raise AssertionError("the file list must not be read")

        self.assertEqual(self.ns["select"]("push", DOCS, never)[0], ALL)
        self.assertEqual(self.ns["select"]("pull_request", [], never)[0], ALL)
        self.assertEqual(self.systems(), ALL)

    def test_an_unreadable_file_list_keeps_the_three_systems(self):
        cut = http.client.IncompleteRead(b"")
        for error in (OSError("refused"), ValueError("not json"), cut):
            with self.subTest(error=error):

                def broken(page, error=error):
                    raise error

                self.assertEqual(
                    self.ns["select"]("pull_request", DOCS, broken)[0], ALL
                )
        for row in ({"status": "added"}, {"filename": 7}, {"filename": ""}):
            with self.subTest(row=row):
                listed = fetcher([row])
                self.assertEqual(
                    self.ns["select"]("pull_request", DOCS, listed)[0], ALL
                )

    def test_a_list_at_github_s_limit_keeps_the_three_systems(self):
        full = [f"docs/{index}.md" for index in range(LISTED_AT_MOST)]
        self.assertEqual(self.systems(*full), ALL)
        self.assertEqual(self.systems(*full[:-1]), LINUX)
        # Paths are counted, as the resolver counts them: a rename is two.
        self.assertEqual(self.systems(*RENAMES), ALL)

    def test_the_reason_never_quotes_a_path(self):
        # A file name can hold a line break followed by a workflow command.
        evil = "src/x\n::add-mask::y"
        reason = self.ns["select"]("pull_request", DOCS, fetcher(rows(evil)))[1]
        self.assertNotIn("add-mask", reason)

    def test_the_step_exports_the_matrix_as_json(self):
        with tempfile.TemporaryDirectory() as root:
            Path(root, "ci.json").write_text(json.dumps({"docs_paths": DOCS}))
            output = Path(root, "out")
            env = {"EVENT_NAME": "push", "GITHUB_OUTPUT": str(output)}
            with mock.patch.dict(os.environ, env):
                self.assertEqual(self.ns["main"]([root]), 0)
            self.assertEqual(output.read_text(), f"platforms={json.dumps(ALL)}\n")


class ResolverTests(unittest.TestCase):
    def test_the_resolver_no_longer_reads_the_platform_selection(self):
        # Owner decision 2026-11-30: the resolver reads the two jobs of gate.yml, which
        # run on every pull request whatever it changes. The selection of this file
        # shapes the Pipeline of pull requests only, which the resolver does not read.
        source = embedded("pipeline-post-merge.yml", RESOLVER)
        for name in ("documentation_only", "docs_paths", "reduced_matrix"):
            self.assertNotIn(name, source)


class WorkflowTests(unittest.TestCase):
    def test_the_two_jobs_take_their_matrix_from_the_selection(self):
        text = (WORKFLOWS / "pipeline.yml").read_text()
        matrix = "os: ${{ fromJSON(needs.contract.outputs.platforms) }}"
        self.assertEqual(text.count(matrix), 2)
        self.assertIn("platforms: ${{ steps.platforms.outputs.platforms }}", text)
        self.assertNotIn("os: [", text)

    def test_the_pipeline_after_merge_keeps_the_three_systems(self):
        text = (WORKFLOWS / "pipeline-post-merge.yml").read_text()
        self.assertEqual(text.count(f"os: [{', '.join(ALL)}]"), 2)
        self.assertNotIn("fromJSON(needs.contract.outputs.platforms)", text)


if __name__ == "__main__":
    unittest.main()
