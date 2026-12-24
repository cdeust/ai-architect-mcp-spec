"""A merge that waits ends the resolver green, with a notice (ADR-1128)."""

import contextlib
import io
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from types import SimpleNamespace
import unittest
import unittest.mock

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import ROOT, given, resolver

ENGINE = ROOT / ".github/workflows/pipeline-post-merge.yml"


def run_main(outcome, attempt="1", woken_by="workflow_run"):
    """Exit code, stdout, stderr and outputs of main() when resolve() ends in outcome."""
    ns = resolver()
    if outcome == "git":
        outcome = ns["GitError"]("git fetch: a\n::set-output name=run_tests::true. Run this job again")

    def resolve(event, repository, api, started):
        assert started == ("900", int(attempt)), started
        if isinstance(outcome, tuple):
            kind, said = outcome
            raise ns[kind](said)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    ns["resolve"] = resolve
    with tempfile.TemporaryDirectory() as tmp:
        event, output = Path(tmp) / "event.json", Path(tmp) / "output"
        event.write_text(json.dumps({}))
        output.write_text("")
        env = {
            "GITHUB_EVENT_NAME": woken_by,
            "GITHUB_EVENT_PATH": str(event),
            "GITHUB_REPOSITORY": "o/r",
            "GH_TOKEN": "t",
            "GITHUB_OUTPUT": str(output),
            "GITHUB_RUN_ID": "900",
            "GITHUB_RUN_ATTEMPT": attempt,
        }
        out, err = io.StringIO(), io.StringIO()
        with (
            unittest.mock.patch.dict(os.environ, env),
            contextlib.redirect_stdout(out),
            contextlib.redirect_stderr(err),
        ):
            code = ns["main"]()
        return code, out.getvalue(), err.getvalue(), output.read_text()


# What GitHub has for a run that the gate of a pull request woke, once that gate passed. The one that its review woke
# has another event: the review is started by a run too (.github/workflows/claude-review.yml).
WOKEN = {
    "github.event_name": "workflow_run",
    "github.event.workflow_run.event": "pull_request",
    "github.event.workflow_run.conclusion": "success",
}
OPERATORS = {"&&": " and ", "||": " or ", "!cancelled()": " True "}
FUNCTIONS = {"contains": lambda row, one: one in row, "fromJSON": json.loads}


def holds(condition, known):
    """Whether the `if:` of a job holds, for what is `known`; it fails on what it does not know how to read."""

    def word(match):
        name = match[0]
        if name.startswith("'") or name in ("==", "!=", *FUNCTIONS):
            return name
        return OPERATORS[name] if name in OPERATORS else repr(known[name])

    condition = condition.strip().removeprefix("${{").removesuffix("}}")
    return eval(re.sub(r"'[^']*'|&&|\|\||[=!]=|!cancelled\(\)|[a-z][\w.-]*", word, condition), {"__builtins__": {}, **FUNCTIONS})


def jobs_that_run(outputs, failed=(), **woken):
    """The jobs of the workflow that GitHub runs when the resolver ends green with these outputs. One without a status
    check of its own runs only when all that it needs succeeded.
    source: docs.github.com, "Evaluate expressions in workflows and actions", "Status check functions"."""
    results, known = {}, {**WOKEN, **{f"github.event.workflow_run.{name}": said for name, said in woken.items()}}
    for name, job in yaml.safe_load(ENGINE.read_text())["jobs"].items():
        needs = job.get("needs", [])
        needs = [needs] if isinstance(needs, str) else needs
        condition = job.get("if", "")
        due = "!cancelled()" in condition or all(results[need] == "success" for need in needs)
        runs = due and (not condition or holds(condition, known))
        results[name] = ("failure" if name in failed else "success") if runs else "skipped"
        known[f"needs.{name}.result"] = results[name]
        # A job that wrote no output, and one that did not run, has the empty string for each.
        for output in job.get("outputs", {"proved": None}):
            known[f"needs.{name}.outputs.{output}"] = outputs.get(output, "")
    return [name for name, result in results.items() if result != "skipped"]


WAITS = (
    "merge held: this pull request is closed, or a draft. Its Pipeline runs again once it is reopened or marked as ready",
    "merge held: the title of this pull request says so. Once it no longer does, run the Pipeline of its head again",
    "merge held: a label of this pull request says so. Once it is taken off, run the Pipeline of its head again",
    "merge held: no gate of this pull request ran on this head",
    "merge held: the last gate of this pull request has not ended on this head",
    "merge held: the last gate of this pull request did not succeed on this head. An older one that did is no longer asked: ",
    "merge held: no pull request of this repository into main has this head now",
    "merge held: no Claude review ran on this head",
    "merge held: the last request for a Claude review of this head has no review yet. Run the request again",
    "merge held: a Claude review of this head has not ended",
    "merge held: Claude review verdict is block",
    "merge held: the last Claude review of this head gave no verdict. Run it again",
    "merge held: the last Claude review of this head read it from another base. Run it again",
    "merge held: a Claude review of another head of this pull request was made since the last one ",
    "merge held: the PR changes what judges pull requests, and the owner merges it by hand: ",
    "merge held: a newer gate of this pull request judged another merge meanwhile. Its end asks again",
    "PR head advanced after testing",
)


class HeldMergeTests(unittest.TestCase):
    def test_a_waiting_merge_is_green_and_writes_no_output(self):
        for reason in WAITS:
            with self.subTest(reason=reason):
                code, out, err, outputs = run_main(("Held", reason))
                self.assertEqual(code, 0)
                self.assertIn(f"::notice title=Merge not made::{reason}", out)
                self.assertEqual((err, outputs), ("", ""))

    def test_every_waiting_reason_of_the_resolver_is_covered(self):
        ns = resolver()
        says = given(why="why", other_base="another base", old_rules=["a.py", "b"])
        it = SimpleNamespace(given=says, settling=lambda: "1 open review thread(s): a:1")
        for it.reviews in (SimpleNamespace(hold=hold) for hold in ns["claude_verdict"].HOLDS):
            self.assertTrue(ns["HOLDS"]["hold_unapproved"](it).startswith("merge held: "))
        says = {outcome: say(it) for outcome, say in ns["HOLDS"].items()}
        # Every answer of the table has its words. The mark that the table gives a merge that waits is what the words say.
        table = (ROOT / ".github/claude-review/merge-hold.table.tsv").read_text()
        self.assertEqual(set(re.findall(r"\t((?:hold|refuse)_\w+)$", table, re.MULTILINE)), set(says))
        waiting = {outcome for outcome, said in says.items() if said.startswith("merge held: ")}
        self.assertEqual({outcome for outcome in says if outcome.startswith("hold_")}, waiting)
        self.assertEqual(set(says) - waiting, {"refuse_old_rules"})
        # So has every answer of the table about a gate, but the two that name one to judge.
        table = (ROOT / ".github/claude-review/gate-run.table.tsv").read_text()
        words = {line.split("\t")[-1] for line in table.splitlines() if re.match(r"judged\t[01]", line)}
        self.assertEqual(words - {"this", "unnamed"}, set(ns["GATE_WAITS"]))
        # Beside what the tables say, what GitHub says of the pull request, of its last gate and of the merge.
        source = ns.source()
        table = source[source.index("HOLDS = {") : source.index("\n}\n", source.index("HOLDS = {"))]
        self.assertEqual(
            set(re.findall(r'"(merge held: [^"{.]*)', source.replace(table, ""))),
            {
                "merge held: no pull request of this repository into main has this head now",
                "merge held: ",
                "merge held: a newer gate of this pull request judged another merge meanwhile",
            },
        )
        written = re.sub(r'"\n\s+"', "", source) + "\n".join(says.values())
        for reason in WAITS:
            self.assertIn(reason.removeprefix("merge held: ").rstrip(" "), written)

    def test_the_mark_of_the_table_says_how_the_run_ends(self):
        """`hold_` alone ends green: a mark that nobody knows is a failure."""
        ns = resolver()
        for outcome, waits in (("hold_label", True), ("refuse_old_rules", False), ("other_mark", False)):
            with self.subTest(outcome):
                ns["merge_outcome"] = lambda pr, asked, outcome=outcome: outcome
                ns["HOLDS"][outcome] = lambda judged: "why"
                with self.assertRaisesRegex(ns["PostMergeError"], "^why$") as raised:
                    ns["let_in"](SimpleNamespace(pr=None, asked=lambda: None))
                self.assertEqual(isinstance(raised.exception, ns["Held"]), waits)

    def test_what_is_said_to_wake_a_merge_that_waits_does(self):
        """The Pipeline runs when a pull request is reopened or marked as ready, and its end wakes the resolver."""
        on = yaml.safe_load((ROOT / ".github/workflows/pipeline.yml").read_text())
        self.assertLessEqual({"reopened", "ready_for_review"}, {*on[True]["pull_request"]["types"]})
        wakes = yaml.safe_load((ROOT / ".github/workflows/pipeline-after-merge.yml").read_text())
        self.assertIn(on["name"], wakes[True]["workflow_run"]["workflows"])

    def test_what_asks_for_a_new_head_says_all_that_it_needs(self):
        """One who pushes and waits for the gate alone would wait for ever: the approval was of the head before."""
        ns = resolver()
        it = SimpleNamespace(given=given(why="why", other_base="another base"))
        for outcome in ("hold_stale", "hold_other_base", "hold_other_judges"):
            with self.subTest(outcome):
                said = ns["HOLDS"][outcome](it)
                self.assertIn("erge main into the branch", said)
                self.assertIn("The new head then needs a gate and a Claude review of its own, with its approval", said)
                self.assertIn("a branch that has had its three reviews goes on as a new one", said)
        guidance = (ROOT / "docs/agent-guidance.md").read_text()
        self.assertIn("\n## CI contract for agents and routines\n", guidance)
        self.assertIn("\n2. **Three reviews per branch.**", guidance)
        self.assertIn("\n3. **Budget spent without an approve on the head: a new branch.**", guidance)

    def test_only_the_end_of_a_run_wakes_it(self):
        """The event of any other names no run of a gate or of a review."""
        merged = {"tested_sha": "d" * 40, "run_tests": "true", "pr_number": "7", "reason": "why"}
        for woken_by, code in (("workflow_run", 0), ("push", 1), ("workflow_dispatch", 1)):
            with self.subTest(woken_by):
                ended, _, err, outputs = run_main(merged, woken_by=woken_by)
                self.assertEqual((ended, bool(outputs)), (code, code == 0))
                self.assertEqual("resolver requires workflow_run" in err, code == 1)

    def test_a_name_with_a_line_break_is_no_command_of_the_runner(self):
        # A name of a file of the pull request: what follows a line break would be read as an output of the step.
        name = "a%b\r\n::set-output name=tested_sha::" + "d" * 40
        for kind, reason, stream in (("Held", "merge held: ", 1), ("PostMergeError", "source ", 2)):
            with self.subTest(reason=reason):
                printed = run_main((kind, reason + name))[stream]
                self.assertIn(reason + "a%25b%0D%0A::set-output name=tested_sha::", printed)
                self.assertFalse([line for line in printed.splitlines() if line.startswith("::set-output")])

    def test_what_is_observed_of_the_receipt_is_one_line_too(self):
        # It quotes what `gh attestation verify` printed.
        with (
            unittest.mock.patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": ""}),
            contextlib.redirect_stdout(io.StringIO()) as printed,
        ):
            tested_receipt = next(one for one in resolver().modules if one.__name__ == "tested_receipt")
            tested_receipt._report("SEC-009 receipt: invalid (a\n::add-mask::b)")
        self.assertEqual(printed.getvalue(), "SEC-009 receipt: invalid (a%0A::add-mask::b)\n")

    def test_an_error_of_git_fails_the_run_on_one_line(self):
        """A run that waits is green, and nothing would wake this one: git said nothing of the pull request."""
        command = "git fetch: a\n::set-output name=run_tests::true"
        for error in ("git", ValueError(command), OSError(command)):
            with self.subTest(error=repr(error)):
                code, out, err, outputs = run_main(error)
                self.assertEqual((code, outputs), (1, ""))
                self.assertIn("post-merge: git fetch: a%0A::set-output", err)

    def test_any_other_refusal_still_fails(self):
        for reason in (
            "main judges a merge by other rules since this job took those that it had",
            "source merge gate requires completed gate-linux",
            "GitHub did not confirm a completed merge",
            "PR base is not this main",
            "merge held: words that only look like a merge that waits",
        ):
            with self.subTest(reason=reason):
                code, out, err, outputs = run_main(("PostMergeError", reason))
                self.assertEqual(code, 1)
                self.assertIn(f"post-merge: {reason}", err)
                self.assertEqual(outputs, "")

    def test_a_merge_still_writes_its_outputs(self):
        result = {
            "tested_sha": "c" * 40,
            "run_tests": "true",
            "pr_number": "7",
            "reason": "x",
        }
        for attempt in ("1", "2", "10"):
            with self.subTest(attempt=attempt):
                code, _, _, outputs = run_main(result, attempt)
                self.assertEqual(code, 0)
                self.assertIn("pr_number=7\n", outputs)

    def test_no_job_runs_after_a_waiting_resolver(self):
        """Whatever its place in the file: one that ran would find nothing to test, and end the run red."""
        self.assertEqual(jobs_that_run({}), ["resolve"])
        self.assertEqual(jobs_that_run({}, event="workflow_run"), ["resolve"])
        for change in ({"event": "push"}, {"conclusion": "failure"}):
            self.assertEqual(jobs_that_run({}, **change), [])
        merged = {"pr_number": "7", "run_tests": "false"}
        self.assertEqual(jobs_that_run(merged), ["resolve", "close-issues"])
        every = list(yaml.safe_load(ENGINE.read_text())["jobs"])
        self.assertEqual(jobs_that_run({**merged, "run_tests": "true"}), [it for it in every if it != "proof-record"])

    def test_a_proof_that_failed_is_said_and_tags_nothing(self):
        ran = jobs_that_run({"pr_number": "7", "run_tests": "true"}, failed=("proofs",))
        self.assertIn("proof-stands", ran)
        # That job ends red: it is given the result of the proof (test_ci_rattle_workflows.py).
        ran = jobs_that_run({"pr_number": "7", "run_tests": "true"}, failed=("proofs", "proof-stands"))
        self.assertNotIn("tag", ran)


if __name__ == "__main__":
    unittest.main()
