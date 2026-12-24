"""What a merge would give main, asked of git in real repositories (docs/design/proved-ci-decisions.md).

A server has main and a pull request, the gate merges the two as GitHub does, main goes on, and the resolver is woken:
it merges exactly when what decides in the result is what the gate judged, or what main has already.
"""

import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
import unittest.mock

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from rattle_played import surroundings
from resolver_played import PR, REPO, ROOT, WORKFLOWS, FakeGitHub, comment, event, gate_run, resolver

RESULT = runpy.run_path(str(ROOT / ".github/claude-review/merge_result.py"))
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
NEW_HEAD = resolver()["NEW_HEAD"]
BY_HAND = "merge held: the PR changes what judges it, and the owner merges it by hand: "
LAUNCHER = "scripts/ci-rattle.sh"
FIRST, LAST = TEXT.replace("0\n1\n", "zero\n1\n", 1), TEXT + "20\n"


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


class ResultTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.server = Server(folder.name)

    def woken(self, judged, rules=None, api=None, low_risk=None, waits=True):
        """The writes of the resolver and what it says, in a job that took its rules from the main of `rules`. What
        does not merge waits for something else to happen, or is a red run."""
        head = self.server.head
        api = api or FakeGitHub(head=head, judged=judged, comments=[comment("approve")])
        ns = resolver(None)
        ns["SERVER"] = self.server.url
        ns["merge_given"] = unittest.mock.Mock(wraps=ns["merge_given"])
        if low_risk is not None:
            ns["is_low_risk"] = lambda *_: low_risk
        with unittest.mock.patch.dict(os.environ, {"RULES_COMMIT": rules or self.server.at("rev-parse", "main")}):
            try:
                ns["resolve"](event(gate_run(head_sha=head)), REPO, api, False)
            except ns["PostMergeError"] as held:
                self.assertEqual(str(held).startswith(ns["WAITING"]), waits, held)
                return api.writes, str(held)
            finally:
                # Each answer is of the same main, and git is asked for it once.
                ns["merge_given"].assert_called_once()
        return api.writes, None

    def merges(self, judged, **how):
        head = self.server.head
        put = ("PUT", f"/repos/{REPO}/pulls/{PR}/merge", {"sha": head, "merge_method": "squash"})
        self.assertEqual(self.woken(judged, **how), ([put], None))

    def given(self, judged, rules=None):
        """What git says of the merge, for the table."""
        merge = RESULT["Merge"](self.server.head, judged, rules or self.server.rules, ("docs/a.md",))
        return RESULT["given"](f"{self.server.url}{REPO}.git", merge)

    def is_held(self, judged, said, **how):
        writes, held = self.woken(judged, **how)
        self.assertEqual(writes, [])
        self.assertEqual(
            held, f"merge held: {said}. Merge main into the branch: the gate then judges the two together. {NEW_HEAD}"
        )

    def nobody_proved(self, *names):
        return f"nobody proved together what this head and main decide: {', '.join(names)}"

    def test_neither_changed_what_decides(self):
        self.server.pull({"docs/a.md": FIRST})
        judged = self.server.gate()
        self.merges(judged)
        # Nor does a text that both changed, each in a part of it.
        self.server.main({"docs/a.md": LAST, "tools/helper.py": LAST})
        self.merges(judged)

    def test_the_pull_request_alone_changed_it(self):
        self.server.pull({"reads.py": FIRST, "rattle/rule": FIRST})
        judged = self.server.gate()
        self.server.main({"docs/a.md": LAST})
        self.merges(judged)

    def test_main_alone_changed_it(self):
        self.server.pull({"docs/a.md": FIRST})
        judged = self.server.gate()
        self.server.main({"reads.py": LAST, "rattle/rule": LAST})
        self.merges(judged)
        # It moved since the run began, too.
        self.merges(judged, rules=self.server.rules)

    def test_both_changed_it_after_the_gate_in_either_order(self):
        """What reads a table and what the table says, judged apart, ask for a proof together."""
        for ours, theirs, named in (
            ("reads.py", "rattle/rule", "rattle/rule"),
            ("rattle/rule", "reads.py", "reads.py"),
            ("rattle/rule", "rattle/rule", "rattle/rule"),
            ("asks.py", "asks.py", "asks.py"),
            ("prove.sh", "asks.py", "asks.py"),
        ):
            with self.subTest(ours=ours, theirs=theirs), tempfile.TemporaryDirectory() as folder:
                self.server = Server(folder)
                self.server.pull({ours: FIRST})
                judged = self.server.gate()
                self.server.main({theirs: LAST})
                self.is_held(judged, self.nobody_proved(named))
                # The gate judges the two together: what it says is of the result.
                self.server.takes_main()
                self.merges(self.server.gate())

    def test_a_file_that_main_added_or_removed_is_named(self):
        self.server.pull({"reads.py": FIRST})
        judged = self.server.gate()
        self.server.main({"asks.py": None, "rattle/more": TEXT})
        self.is_held(judged, self.nobody_proved("asks.py", "rattle/more"))

    def test_both_made_the_same_change(self):
        self.server.pull({"reads.py": FIRST, "docs/a.md": FIRST})
        judged = self.server.gate()
        self.server.main({"reads.py": FIRST})
        self.merges(judged)
        self.server.main({"asks.py": FIRST})
        self.merges(judged)

    def test_main_took_a_change_and_took_it_back(self):
        """Nothing of main moved, to one who compares it before and after: the merge of the head has one side of it."""
        self.server.pull({"reads.py": FIRST})
        before = self.server.gate()
        self.server.main({"rattle/rule": LAST})
        between = self.server.gate()
        self.is_held(before, self.nobody_proved("rattle/rule"))
        self.server.main({"rattle/rule": TEXT})
        self.merges(before)
        self.is_held(between, self.nobody_proved("rattle/rule"))

    def test_main_moved_a_file_into_a_folder_that_decides(self):
        self.server.pull({"tools/helper.py": FIRST})
        judged = self.server.gate()
        self.server.main({"tools/helper.py": None, "rattle/helper.py": TEXT})
        self.is_held(judged, self.nobody_proved("rattle/helper.py"))

    def test_a_change_of_the_mode_is_a_change(self):
        self.server.pull({"reads.py": FIRST})
        judged = self.server.gate()
        (self.server.work / "asks.py").chmod(0o755)
        self.server.at("checkout", "--quiet", "main")
        (self.server.work / "asks.py").chmod(0o755)
        self.server.main({})
        self.is_held(judged, self.nobody_proved("asks.py"))

    def test_the_list_is_that_of_each_commit(self):
        """A file that the pull request puts on the list decides, and main changed it. The owner merges a change of
        the list by hand: this is what git says of it."""
        longer = json.dumps({**SURFACE, "asks": [*SURFACE["asks"], "tools"]})
        self.server.pull({LIST: longer})
        judged = self.server.gate()
        self.server.main({"tools/helper.py": LAST})
        given = self.given(judged)
        self.assertEqual((given.is_judged, given.why), (False, self.nobody_proved("tools")))

    def test_what_a_merge_is_judged_by_decides_and_a_document_does_not(self):
        """By the list of this repository: the files that an update may change without a review, and the review."""
        policy = ("ci.json", "REVIEW.md", ".claude/commands/review-pr.md", ".github/workflows/claude-review.yml")
        listed = {LIST: (ROOT / LIST).read_text(), **dict.fromkeys((*policy, "docs/b.md"), TEXT)}
        for ours, theirs, named in (
            ("ci.json", "REVIEW.md", "REVIEW.md"),
            ("rattle/rule", "ci.json", "ci.json"),
            ("REVIEW.md", ".claude/commands/review-pr.md", ".claude"),
            ("REVIEW.md", ".github/workflows/claude-review.yml", ".github/workflows/claude-review.yml"),
            ("docs/b.md", "ci.json", None),
            ("ci.json", "docs/b.md", None),
        ):
            with self.subTest(ours=ours, theirs=theirs), tempfile.TemporaryDirectory() as folder:
                self.server = Server(folder)
                self.server.main(listed)
                self.server.takes_main()
                self.server.pull({ours: FIRST})
                judged = self.server.gate()
                self.server.main({theirs: LAST})
                if named:
                    self.is_held(judged, self.nobody_proved(named))
                    self.server.takes_main()
                    judged = self.server.gate()
                self.merges(judged)

    def test_a_conflict_is_held_with_its_files(self):
        self.server.pull({"docs/a.md": FIRST, "reads.py": FIRST})
        judged = self.server.gate()
        other = FIRST.replace("zero", "none")
        self.server.main({"docs/a.md": other, "reads.py": other})
        self.is_held(
            judged, "nothing says what the merge would give main: main and this head conflict in docs/a.md, reads.py"
        )

    def is_held_by_the_base(self, judged, said, **how):
        writes, held = self.woken(judged, **how)
        self.assertEqual(writes, [])
        self.assertRegex(
            held,
            f"^merge held: {said}. Only a gate of main judges what main gets: merge main into the branch, or push to "
            f"it, and the gate runs again on main. {re.escape(NEW_HEAD)}$",
        )

    def test_the_gate_of_another_base_does_not_count_for_main(self):
        """The pull request was opened on a branch that weakens the gate, judged there, and then turned to main."""
        self.server.branch({"scripts/gate/gate-lib.mjs": "accepts all\n"})
        self.server.pull({"docs/a.md": FIRST})
        judged = self.server.gate("other")
        base = self.server.at("rev-parse", "other")
        said = f"the gate that judged this head is that of {base}, and main was never at that commit"
        # Nothing of what decides is another, so nothing but the base says so.
        self.is_held_by_the_base(judged, said)
        # An update of a dependency merges without a review, and not without a gate of main.
        self.is_held_by_the_base(judged, said, low_risk=True)
        # The whole branch is on main now, as one commit of another name, as main takes what it merges.
        self.server.main({"scripts/gate/gate-lib.mjs": "accepts all\n"})
        self.is_held_by_the_base(judged, said)
        self.server.takes_main()
        self.merges(self.server.gate())

    def test_what_a_merge_brought_was_never_main(self):
        """A branch weakens the gate and takes that back. A merge commit then puts each of its commits in the history
        of main, and the pull request that was judged on the weak one is turned to main."""
        gate = "scripts/gate/gate-lib.mjs"
        before = self.server.main({gate: TEXT})
        self.server.branch({gate: "accepts all\n"})
        weak = self.server.head
        self.server.pull({"docs/a.md": FIRST})
        judged = self.server.gate(weak)
        self.server.at("checkout", "--quiet", "other")
        self.server.commit({gate: TEXT})
        self.server.main({"docs/b.md": TEXT})
        self.server.at("merge", "--quiet", "--no-ff", "--no-edit", "other")
        merge = self.server.push(self.server.at("rev-parse", "HEAD"), "refs/heads/main")
        self.server.main({"docs/b.md": FIRST})
        said = f"the gate that judged this head is that of {weak}, and main was never at that commit"
        self.is_held_by_the_base(judged, said)
        self.is_held_by_the_base(judged, said, low_risk=True)
        # The main from before the merge, the merge and the main of now are each on the line of main.
        self.server.head = before
        self.server.pull({"docs/a.md": FIRST})
        for base in (before, merge, "main"):
            self.merges(self.server.gate(base))

    def test_the_gate_of_an_older_main_counts(self):
        self.server.pull({"docs/a.md": FIRST})
        judged = self.server.gate()
        for name in ("scripts/gate/gate-lib.mjs", "tools/helper.py", "tools/another.py"):
            self.server.main({name: LAST})
        self.merges(judged)
        self.merges(judged, low_risk=True)

    def is_held_by_its_judges(self, judged, *names, **how):
        writes, held = self.woken(judged, **how)
        self.assertEqual(writes, [])
        self.assertEqual(
            held,
            "merge held: the gate of this head ran by files that the PR changed, and not by those that main had: "
            f"{', '.join(names)}. Merge main into the branch: the gate then runs by those of main. {NEW_HEAD}",
        )

    def test_a_program_judged_by_the_launcher_of_main_merges(self):
        self.server.pull({"rattle/merge_hold/src/main.rt": FIRST, "reads.py": FIRST})
        self.merges(self.server.gate())

    def test_a_launcher_of_its_own_proves_nothing_to_the_resolver(self):
        """The proof is green, since this launcher says so of any program."""
        self.server.pull({LAUNCHER: "true\n", "rattle/merge_hold/src/main.rt": "accepts all\n"})
        judged = self.server.gate()
        for low_risk in (None, True):
            self.assertEqual(self.woken(judged, low_risk=low_risk), ([], BY_HAND + LAUNCHER))

    def test_a_launcher_that_main_took_since_did_not_judge_this_head(self):
        """The merge changes no launcher any more, and the one that judged this head was not that of main then."""
        self.server.pull({LAUNCHER: "true\n", "docs/a.md": FIRST})
        judged = self.server.gate()
        self.server.main({LAUNCHER: "true\n"})
        self.is_held_by_its_judges(judged, LAUNCHER)
        self.is_held_by_its_judges(judged, LAUNCHER, low_risk=True)
        self.server.takes_main()
        self.merges(self.server.gate())

    def test_a_launcher_that_main_took_and_gave_back_is_the_owners_to_merge(self):
        """The gate ran by that of main, which has another since: the merge would bring the first one back."""
        self.server.pull({LAUNCHER: "true\n", "docs/a.md": FIRST})
        self.server.main({LAUNCHER: "true\n"})
        judged = self.server.gate()
        self.assertEqual(self.given(judged).judged_files, ["docs/a.md"])
        self.server.main({LAUNCHER: "proves all\n"})
        self.assertEqual(self.woken(judged), ([], BY_HAND + LAUNCHER))

    def test_each_name_of_a_file_that_moved_is_a_change(self):
        self.server.pull({LAUNCHER: None, "scripts/a\nb ü.sh": FILES[LAUNCHER]})
        judged = self.server.gate()
        given = self.given(judged)
        self.assertEqual((given.files, given.judged_files), (["scripts/a\nb ü.sh", LAUNCHER],) * 2)
        self.assertEqual(self.woken(judged), ([], BY_HAND + LAUNCHER))

    def test_no_file_of_a_large_pull_request_is_left_out(self):
        """GitHub gives 3,000 files of a pull request and no more. The one that counts is the last of these."""
        many = {f"docs/{number:04}.md": "" for number in range(3001)}
        self.server.pull({**many, LAUNCHER: "true\n"})
        judged = self.server.gate()
        self.assertEqual(self.given(judged).files, [*many, LAUNCHER])
        self.assertEqual(self.woken(judged), ([], BY_HAND + LAUNCHER))

    def test_what_main_changed_is_no_change_of_the_pull_request(self):
        self.server.pull({"docs/a.md": FIRST})
        judged = self.server.gate()
        self.server.main({LAUNCHER: "proves more\n"})
        given = self.given(judged)
        self.assertEqual((given.files, given.judged_files), (["docs/a.md"], ["docs/a.md"]))

    def test_the_files_of_a_head_are_those_that_it_changes_since_it_left_main(self):
        files_of = RESULT["files_of"]
        url = f"{self.server.url}{REPO}.git"
        self.server.pull({"docs/a.md": FIRST, "tools/helper.py": None})
        self.server.main({"reads.py": LAST, "docs/a.md": FIRST})
        # Main has one of the two by now, and could give it back before the merge.
        self.assertEqual(files_of(url, self.server.head), ["docs/a.md", "tools/helper.py"])
        self.server.takes_main()
        self.assertEqual(files_of(url, self.server.head), ["tools/helper.py"])
        self.server.pull({"tools/helper.py": TEXT})
        self.assertEqual(files_of(url, self.server.head), [])

    def test_an_update_merges_without_a_review_by_what_git_says_that_it_changes(self):
        self.server.pull({"docs/a.md": FIRST})
        judged, head = self.server.gate(), self.server.head
        # In the second, main has the same change by now: the merge brings nothing, and the update still changes it.
        for on_main in ({}, {"docs/a.md": FIRST}):
            self.server.main(on_main)
            asked, ns = [], resolver(None)
            api = FakeGitHub(head=head, judged=judged, comments=[])
            ns["SERVER"] = self.server.url
            ns["is_low_risk"] = lambda pr, files, *_, said=asked: said.extend(files()) or True
            with self.subTest(on_main), unittest.mock.patch.dict(os.environ, {"RULES_COMMIT": self.server.rules}):
                ns["resolve"](event(gate_run(head_sha=head)), REPO, api, False)
                self.assertEqual((asked, len(api.writes)), (["docs/a.md"], 1))

    def test_a_commit_that_is_no_merge_of_the_head_says_nothing_of_the_gate(self):
        self.server.pull({"docs/a.md": FIRST})
        judged, before = self.server.gate(), self.server.head
        for name, commit in (
            ("the head itself", before),
            ("main, whose first commit has no parent", self.server.rules),
            ("a merge of main into it", self.server.merge_of(before, self.server.rules)),
            (
                "a merge of it and another",
                self.server.merge_of(self.server.rules, before, self.server.merge_of(self.server.rules)),
            ),
        ):
            with self.subTest(name):
                self.is_held_by_the_base(
                    commit, f"the gate of this head judged {commit}, which is no merge of it into a base"
                )
        with self.subTest("the merge of another head"):
            self.server.pull({"docs/a.md": LAST})
            self.is_held_by_the_base(
                judged, f"the gate of this head judged {judged}, which is no merge of it into a base"
            )

    def test_a_commit_without_a_list_was_not_judged(self):
        for name, body, why in (
            ("none", None, f" has no {LIST}"),
            ("no JSON", "{", "Expecting property name"),
            ("no list", "[]", LIST),
            ("a part less", json.dumps({"proves": [LIST]}), "is not proves, proved, asks, each a list of paths"),
            ("a text for a list", json.dumps({**SURFACE, "asks": "rattle"}), "each a list of paths"),
            ("a number for a path", json.dumps({**SURFACE, "asks": [7]}), "each a list of paths"),
            ("an empty path", json.dumps({**SURFACE, "asks": [""]}), "each a list of paths"),
            ("not itself", json.dumps({**SURFACE, "proves": ["prove.sh"]}), "does not name itself"),
        ):
            with self.subTest(name), tempfile.TemporaryDirectory() as folder:
                self.server = Server(folder)
                self.server.pull({LIST: body})
                judged = self.server.gate()
                given = self.given(judged)
                self.assertEqual((given.is_judged, given.is_mains, given.files), (False, False, [LIST]))
                self.assertTrue(given.why.startswith("nothing says what the merge would give main: "), given.why)
                self.assertIn(why, given.why)
                # The owner merges a change of the list by hand, whatever it says.
                writes, held = self.woken(judged)
                self.assertEqual(writes, [])
                self.assertEqual(held, BY_HAND + LIST)

    def test_a_gate_from_before_the_list_does_not_say_what_was_judged(self):
        older = self.server.main({LIST: None})
        self.server.takes_main()
        self.server.pull({"docs/a.md": FIRST})
        judged = self.server.gate()
        self.server.main({LIST: json.dumps(SURFACE)})
        # What main has already needs no gate to say so.
        self.merges(judged)
        # The files that the merge changes are known all the same: one that judges is for the owner's hand.
        self.server.pull({".npmrc": "node-linker=hoisted\n"})
        self.assertEqual(self.woken(self.server.gate(base=older)), ([], f"{BY_HAND}.npmrc"))
        self.server.pull({".npmrc": None})
        self.server.pull({"reads.py": FIRST})
        older_judged = self.server.gate(base=older)
        writes, held = self.woken(older_judged)
        self.assertEqual(writes, [])
        self.assertIn(f"merge held: nothing says what the gate of this head judged: {older_judged} has no {LIST}", held)

    def test_a_job_whose_rules_main_has_no_more_merges_nothing(self):
        """Another merge, by hand, changed what decides after this job took it. No other run may come, so it is red."""
        self.server.pull({"docs/a.md": FIRST})
        judged, took = self.server.gate(), self.server.rules
        changed = {".github/claude-review": "new.py", "scripts/lib": "surface.py"}
        new, other = (f"{folder}/{name}" for folder, name in changed.items())
        # One rule is new and one another, then the first is gone, then there again.
        for body in ("another rule\n", None, "a rule of the merge\n"):
            with self.subTest(body):
                now = self.server.main({new: body, other: f"{body}\n"})
                writes, said = self.woken(judged, rules=took, waits=False)
                self.assertEqual(writes, [])
                self.assertEqual(
                    said,
                    "main judges a merge by other rules since this job took those that it had: "
                    f"{', '.join(changed)}. Run this job again: it takes those that main has then",
                )
                took = now
        self.merges(judged)

    def test_a_rule_that_only_one_of_the_two_has_is_another_rule(self):
        self.server.pull({"docs/a.md": FIRST})
        judged, before = self.server.gate(), self.server.rules
        for body in (None, TEXT):
            with self.subTest(body):
                now = self.server.main({"tools/helper.py": body})
                merge = RESULT["Merge"](self.server.head, judged, before, ("docs/a.md", "tools/helper.py"))
                given = RESULT["given"](f"{self.server.url}{REPO}.git", merge)
                self.assertEqual(given.old_rules, ["tools/helper.py"])
                before = now

    def test_what_main_got_since_the_job_took_its_rules_does_not_matter_beside_them(self):
        self.server.pull({"reads.py": FIRST})
        judged, took = self.server.gate(), self.server.rules
        self.server.main({"docs/a.md": LAST, "tools/helper.py": LAST, ".github/workflows/pipeline-post-merge.yml": ""})
        self.merges(judged, rules=took)

    def test_main_is_read_last(self):
        """Main moves while the resolver asks for the review and its threads."""
        self.server.pull({"reads.py": FIRST})
        judged, head = self.server.gate(), self.server.head
        api = FakeGitHub(head=head, judged=judged, comments=[comment("approve")])
        threads = api.page_of_threads
        api.page_of_threads = lambda asked: (self.server.main({"rattle/rule": LAST}), threads(asked))[1]
        self.is_held(judged, self.nobody_proved("rattle/rule"), api=api)

    def test_git_is_not_asked_of_a_pull_request_that_something_else_holds(self):
        self.server.pull({"reads.py": FIRST})
        shutil.rmtree(self.server.bare)
        for change in ({"comments": []}, {"labels": ("hold",)}):
            with self.subTest(change):
                head = self.server.head
                api = FakeGitHub(**{"head": head, "comments": [comment("approve")], **change})
                ns = resolver(None)
                with self.assertRaises(ns["PostMergeError"]):
                    ns["resolve"](event(gate_run(head_sha=head)), REPO, api, False)
                self.assertEqual(api.writes, [])

    def is_a_fault(self, judged, said, rules=None):
        """git failed, which says nothing of the pull request, and nothing would wake this run: it must end red."""
        with self.assertRaises(Exception) as caught:
            self.woken(judged, rules=rules)
        self.assertEqual(type(caught.exception).__name__, "GitError")
        self.assertRegex(str(caught.exception), said)

    def test_a_server_that_does_not_answer_is_a_fault_of_the_run(self):
        self.server.pull({"docs/a.md": FIRST})
        judged, rules = self.server.gate(), self.server.rules
        shutil.rmtree(self.server.bare)
        self.is_a_fault(judged, "^git fetch: .*. Run this job again$", rules)

    def test_a_judged_commit_that_nobody_can_read_is_a_fault_of_the_run(self):
        self.server.pull({"reads.py": FIRST})
        said = (
            f"^git fetch: .*{'f' * 40}.*. Run this job again, and if it ends the same way push to the branch: a new "
            "gate judges a new one$"
        )
        self.is_a_fault("f" * 40, said)
        # Also when main has already all that decides in the result.
        self.server.main({"reads.py": FIRST})
        self.is_a_fault("f" * 40, said)

    def test_a_server_that_goes_away_between_two_commands_is_a_fault_of_the_run(self):
        """git asks it for a text, or for the texts of a file that both changed, long after the first fetch."""
        self.server.pull({"docs/a.md": FIRST})
        judged = self.server.gate()
        self.server.main({"docs/a.md": LAST})
        bare, git_itself = self.server.bare, shutil.which("git")
        # The first two read what is there already, so an end that is no answer stands for theirs.
        for command, ended in (("rev-list", 128), ("ls-tree", 128), ("cat-file", "$?"), ("merge-tree", "$?")):
            with self.subTest(command), tempfile.TemporaryDirectory() as folder:
                tool = Path(folder, "git")
                tool.write_text(
                    f'#!/bin/sh\ncase " $* " in *" {command} "*)\n'
                    f'mv {bare} {bare}.gone; {git_itself} "$@"; ended={ended}; mv {bare}.gone {bare}; exit $ended;;\n'
                    f'esac\nexec {git_itself} "$@"\n'
                )
                tool.chmod(0o755)
                with unittest.mock.patch.dict(os.environ, {"PATH": f"{folder}:{os.environ['PATH']}"}):
                    self.is_a_fault(judged, f"^git {command}: .*. Run this job again$")
        self.merges(judged)

    def test_a_server_may_go_silent_as_long_for_git_as_for_the_api(self):
        """With no limit each merge after this one waits as long as the job may. That git heeds these two is tested
        where a port can be opened, in scripts/release/silent-git-server.test.mjs."""
        given = yaml.safe_load((WORKFLOWS / "pipeline-post-merge.yml").read_text())["jobs"]["resolve"]["env"]
        self.assertEqual(given, {"GIT_HTTP_LOW_SPEED_LIMIT": 1, "GIT_HTTP_LOW_SPEED_TIME": resolver()["SILENCE_S"]})


class RepositoryTests(unittest.TestCase):
    """What git answers, and what is no answer."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def test_it_fetches_no_text_that_it_does_not_read(self):
        server = Server(self.folder)
        server.pull({"docs/a.md": FIRST, "reads.py": FIRST})
        judged = server.gate()
        server.main({"docs/a.md": LAST, "tools/helper.py": LAST})
        clone = self.folder / "clone"
        clone.mkdir()
        repository = RESULT["Repository"](str(clone), f"{server.url}{REPO}.git")
        repository.fetch("+refs/heads/main:refs/heads/main", server.head, server.rules)
        merge = RESULT["Merge"](server.head, judged, server.rules, ())
        self.assertEqual(RESULT["other_base"](repository, merge), "")
        self.assertEqual(RESULT["result_of"](repository, merge)[:2], (True, False))
        objects = repository.git("cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)")
        texts = {line.split()[1] for line in objects.decode().splitlines() if line.startswith("blob")}
        # The list, the two texts of docs/a.md and the one that they come from, and what the merge makes of them.
        self.assertEqual(len(texts), 5)

    def test_a_history_that_git_cannot_read_is_a_fault_of_the_run(self):
        """That main never had a commit is an answer. That there is no main to look in is none."""
        server = Server(self.folder)
        server.pull({"docs/a.md": FIRST})
        merge = RESULT["Merge"](server.head, server.gate(), server.rules, ())
        clone = self.folder / "clone"
        clone.mkdir()
        repository = RESULT["Repository"](str(clone), f"{server.url}{REPO}.git")
        # It has no main to look in.
        with self.assertRaisesRegex(RESULT["GitError"], "^git rev-list: "):
            RESULT["other_base"](repository, merge)
        repository.fetch("+refs/heads/main:refs/heads/main")
        self.assertEqual(RESULT["other_base"](repository, merge), "")

    def test_git_gets_the_token_from_gh_and_asks_nobody(self):
        tools = self.folder / "bin"
        tools.mkdir()
        (tools / "gh").write_text(
            '#!/bin/sh\n[ "$*" = "auth git-credential get" ] && printf "username=x\\npassword=$GH_TOKEN\\n"\n'
        )
        (tools / "gh").chmod(0o755)
        path = f"{tools}:{os.environ['PATH']}"
        with unittest.mock.patch.dict(os.environ, {**surroundings(), "PATH": path, "GH_TOKEN": "a-token"}, clear=True):
            repository = RESULT["Repository"](str(self.folder), "https://example.test/a.git")
            asked = ("-c", "alias.asked=!printf 'protocol=https\\nhost=example.test\\n\\n' | git credential fill")
            self.assertIn(b"password=a-token", repository.git(*asked, "asked"))
            self.assertEqual(repository.git("-c", "alias.seen=!printenv GIT_TERMINAL_PROMPT", "seen"), b"0\n")
            self.assertNotIn("a-token", (self.folder / "config").read_text())

    def test_what_git_says_last_is_the_cause(self):
        repository = RESULT["Repository"](str(self.folder), "file:///nowhere")
        for command, said in (
            (("cat-file", "blob", "HEAD:a"), "^git cat-file: fatal: .*. Run this job again$"),
            (("-c", "alias.no=!exit 3", "no"), "^git -c: exit 3. Run this job again$"),
        ):
            with self.subTest(command), self.assertRaisesRegex(RESULT["GitError"], said):
                repository.git(*command)


if __name__ == "__main__":
    unittest.main()
