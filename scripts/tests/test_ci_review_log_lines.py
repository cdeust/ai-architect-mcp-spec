"""What a workflow quotes in its log starts no line of it: the runner takes one that starts with `::` for a command.

The resolver's own reasons are in test_ci_held_merge_is_not_a_failure.py, and the names of files in
test_ci_review_judges.py. Here, the other text nobody of this repository wrote: what the MCP registry answers.
source: https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands
"""

from pathlib import Path
import json
import subprocess
import unittest

import yaml

RELEASE = Path(__file__).resolve().parents[2] / ".github/workflows/release.yml"
NAME = "Verify the registry now serves the published version"


class LogLinesTests(unittest.TestCase):
    def test_the_answer_of_the_registry_is_no_command(self):
        jobs = yaml.safe_load(RELEASE.read_text())["jobs"].values()
        step = next(step["run"] for job in jobs for step in job["steps"] if step.get("name") == NAME)
        program = step.split("| jq -ej '\n", 1)[1].split("')\n", 1)[0]
        for version, code in (("0.9.1", 0), ("1.0.0-rc.1+b2", 0), ("0.9.1\n::add-mask::a", 5), ("0.9.1\n", 5), ("", 5)):
            server = {"name": "io.github.cdeust/ai-architect-mcp-spec", "version": version}
            latest = {"io.modelcontextprotocol.registry/official": {"isLatest": True}}
            answer = json.dumps({"servers": [{"server": server, "_meta": latest}]})
            done = subprocess.run(["jq", "-ej", program], input=answer, capture_output=True, text=True)
            with self.subTest(version=version):
                # source: jq's manual, "Exit Status": 5 for an error of the program.
                self.assertEqual((done.returncode, done.stdout), (code, version if code == 0 else ""))


if __name__ == "__main__":
    unittest.main()
