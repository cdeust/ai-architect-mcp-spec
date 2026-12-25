"""A server with main and a pull request, and the resolver that its gate wakes, for what git says of a merge in real
repositories (test_ci_merge_result.py, test_ci_review_judges.py)."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import unittest.mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from rattle_played import surroundings
from resolver_played import PR, REPO, FakeGitHub, attempt, event, gate_run, resolver

RESULT = vars(next(module for module in resolver(None).modules if module.__name__ == "merge_result"))
LIST = "rattle/surface.json"
SURFACE = {"proves": [LIST, "prove.sh"], "proved": ["rattle"], "asks": ["asks.py", "reads.py"]}
TEXT = "".join(f"{number}\n" for number in range(20))
FILES = {
    "rattle/rule": TEXT,
    **dict.fromkeys(("prove.sh", "asks.py", "reads.py", "docs/a.md", "tools/helper.py"), TEXT),
    "scripts/ci-rattle.sh": "proves all\n",
    **dict.fromkeys((".github/claude-review/merge_hold.py", "scripts/lib/surface.py"), "a rule of the merge\n"),
    LIST: json.dumps(SURFACE),
}
FIRST, LAST = TEXT.replace("0\n1\n", "zero\n1\n", 1), TEXT + "20\n"
NEW_HEAD = resolver()["NEW_HEAD"]
# What the resolver says of a merge that the owner makes, before the names of the files.
BY_HAND = "merge held: the PR changes what judges pull requests, and the owner merges it by hand: "


class Server:
    """The repository of GitHub, and one to write commits in."""

    def __init__(self, folder):
        self.folder = Path(folder)
        self.url = f"file://{folder}/"
        self.bare, self.work = self.folder / f"{REPO}.git", self.folder / "work"
        self.made = 0
        self.git("init", "--quiet", "--bare", str(self.bare))
        for allowed in ("uploadpack.allowFilter", "uploadpack.allowAnySHA1InWant"):
            self.git("--git-dir", str(self.bare), "config", allowed, "true")
        self.git("init", "--quiet", "--initial-branch=main", str(self.work))
        self.rules = self.main(FILES)
        self.head = self.rules

    def git(self, *arguments):
        command = ["git", "-c", "user.name=a", "-c", "user.email=a@example.test", *arguments]
        return subprocess.run(command, env=surroundings(), check=True, capture_output=True, text=True).stdout.strip()

    def at(self, *arguments):
        return self.git("-C", str(self.work), *arguments)

    def push(self, commit, ref):
        self.at("push", "--quiet", "--force", str(self.bare), f"{commit}:{ref}")
        return commit

    def commit(self, files):
        for name, body in files.items():
            path = self.work / name
            if body is None:
                path.unlink()
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(body)
        self.at("add", "--all")
        # Two commits of one second, with the same files on the same parent, would else be one.
        self.made += 1
        self.at("commit", "--quiet", "--allow-empty", "--message", f"commit {self.made}")
        return self.at("rev-parse", "HEAD")

    def main(self, files):
        if hasattr(self, "rules"):
            self.at("checkout", "--quiet", "main")
        return self.push(self.commit(files), "refs/heads/main")

    def pull(self, files):
        self.at("checkout", "--quiet", "--detach", self.head)
        self.head = self.push(self.commit(files), "refs/pull/7/head")
        return self.head

    def takes_main(self):
        self.at("checkout", "--quiet", "--detach", self.head)
        self.at("merge", "--quiet", "--no-edit", "main")
        self.head = self.push(self.at("rev-parse", "HEAD"), "refs/pull/7/head")

    def branch(self, files):
        """Another branch of the server, from the main of now, and the pull request begins there."""
        self.at("checkout", "--quiet", "-B", "other", "main")
        self.head = self.push(self.commit(files), "refs/heads/other")

    def gate(self, base="main"):
        """The commit that the gate judges: GitHub's merge of the head into the base. No ref keeps it."""
        self.at("checkout", "--quiet", "--detach", base)
        self.at("merge", "--quiet", "--no-ff", "--no-edit", self.head)
        return self.without_a_ref(self.at("rev-parse", "HEAD"))

    def merge_of(self, *parents):
        """A commit with these parents and what the head has."""
        named = (it for parent in parents for it in ("-p", parent))
        return self.without_a_ref(self.at("commit-tree", f"{self.head}^{{tree}}", *named, "-m", "a merge"))

    def without_a_ref(self, commit):
        self.push(commit, "refs/pull/7/merge")
        self.git("--git-dir", str(self.bare), "update-ref", "-d", "refs/pull/7/merge")
        return commit


class WokenTests(unittest.TestCase):
    """The resolver, woken by the gate of the pull request of that server. It has no test of its own."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.server = Server(folder.name)

    def github(self, judged, **given):
        """GitHub, where a review approves what the head changes since it left main."""
        start = self.server.at("merge-base", "main", self.server.head)
        return FakeGitHub(**{"head": self.server.head, "judged": judged, "start": start, **given})

    def woken(self, judged, rules=None, api=None, low_risk=None, waits=True, readings=1):
        """The writes of the resolver and what it says, in a job that took its rules from the main of `rules`. What
        does not merge `waits` for something else to happen, or is a red run. `readings` is how often it asked git of
        the merge that it did not make: a second time is right before the merge."""
        head = self.server.head
        api = api or self.github(judged)
        ns = resolver(None)
        ns["SERVER"] = self.server.url
        ns["given"] = unittest.mock.Mock(wraps=ns["given"])
        if low_risk is not None:
            ns["is_low_risk"] = lambda *_: low_risk
        with unittest.mock.patch.dict(os.environ, {"RULES_COMMIT": rules or self.server.at("rev-parse", "main")}):
            try:
                ns["resolve"](event(gate_run(head_sha=head)), REPO, api, attempt())
            except ns["PostMergeError"] as held:
                self.assertEqual(isinstance(held, ns["Held"]), waits, held)
                said = str(held)
            else:
                said, readings = None, 2
        # The answers of one reading are of one main, and git is asked for it once.
        self.assertEqual(ns["given"].call_count, readings)
        return api.writes, said

    def merges(self, judged, **how):
        head = self.server.head
        put = ("PUT", f"/repos/{REPO}/pulls/{PR}/merge", {"sha": head, "merge_method": "squash"})
        self.assertEqual(self.woken(judged, **how), ([put], None))
