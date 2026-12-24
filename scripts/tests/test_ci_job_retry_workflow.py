"""job-retry.yml is read for its wiring: it listens to every other workflow that has runs of its own and to
no file that is only called, holds the permissions it needs and no more, and runs the default branch's own
file. What that file does is in test_ci_job_retry.py and test_ci_job_retry_causes.py.
"""

import copy
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
sys.path.insert(0, str(ROOT / "scripts"))
import ci_job_retry as retry  # noqa: E402


def documents():
    return {path.name: yaml.safe_load(path.read_text()) for path in sorted(WORKFLOWS.glob("*.yml"))}


def triggers(document):
    # PyYAML reads the key `on` as the boolean True (YAML 1.1).
    found = document.get("on", document.get(True))
    return found if isinstance(found, dict) else dict.fromkeys([found] if isinstance(found, str) else found)


def has_runs(document):
    """True for a workflow that starts runs of its own, and false for a file that is only called."""
    return set(triggers(document)) != {"workflow_call"}


def wakes(condition, event, conclusion):
    """The `if` of the job, a list of equalities joined by ||."""
    values = {"github.event_name": event, "github.event.workflow_run.conclusion": conclusion}
    parts = [re.fullmatch(r"([\w.]+) == '(\w+)'", part.strip()) for part in condition.split("||")]
    return any(values[part[1]] == part[2] for part in parts)


def runs_whatever_became_of_one(job):
    """True when the job runs whatever became of a job it needs: a condition with one of these functions takes
    the place of GitHub's own, which asks for the success of each, and this one does not ask for it.
    source: https://docs.github.com/en/actions/reference/workflows-and-actions/expressions#status-check-functions"""
    needs = [job["needs"]] if isinstance(job.get("needs"), str) else job.get("needs", [])
    condition = str(job.get("if", "")).removeprefix("${{").removesuffix("}}")
    asked = {part.strip() for part in condition.split("&&")}
    return re.search(r"\b(always|cancelled|failure)\(\)", condition) is not None and any(
        f"needs.{one}.result == 'success'" not in asked for one in needs
    )


def judges(name, all_documents, within=""):
    """The jobs of that file, and of those it calls, that run whatever became of the jobs they need, by the
    name GitHub gives them: the one of a called file comes after the name of the job that calls it."""
    for identity, one in all_documents[name]["jobs"].items():
        shown = within + one.get("name", identity)
        if runs_whatever_became_of_one(one):
            yield shown, one["steps"]
        called = re.search(r"\.github/workflows/([\w.-]+\.yml)", one.get("uses", ""))
        if called:
            yield from judges(called[1], all_documents, f"{shown} / ")


def aggregates(all_documents):
    """The jobs of that kind in every run, by workflow and by name, each with its steps."""
    return {(one["name"], shown): steps for name, one in all_documents.items() if has_runs(one)
            for shown, steps in judges(name, all_documents)}


def refuses_first(steps, name):
    """True when the step of that name, and no other, comes first and refuses to go on without the jobs it
    needs: it reads nothing else."""
    asks, *others = steps
    needed = re.compile(r"\$\{\{ needs\.[\w-]+\.result \}\}")
    return (asks.get("name") == name and "env" in asks
            and all(needed.fullmatch(value) for value in asks["env"].values())
            and not any(step.get("name") == name for step in others))


# The job that runs whatever became of the others and fails for none of them: it signs how each one ended
# (tested-receipt.yml), so a machine that one lacked does not make it red.
SIGNS = {("Pipeline after merge", "receipt / sign"), ("Tested receipt pilot", "receipt / sign")}
# The jobs that run though one they need did not succeed and go on with work of their own: a failure there is theirs.
OWN_WORK = {
    # Without the answers of the sessions it says which part has none, and ends well: only GitHub makes it fail.
    ("PR Review", "Claude review verdict of the diff from ${{ needs.input.outputs.base }}"),
    ("Claude security review", "Publish the security review"),
    # Started by a person it publishes the entry of a release that exists; the jobs that build one are skipped then.
    ("Release", "Publish server.json to the MCP Registry"),
}
STEPS = [
    {
        "name": "Checkout trusted default branch",
        "with": {"ref": "${{ github.sha }}", "fetch-depth": 1, "persist-credentials": False},
    },
    {
        "name": "Run again the jobs that got no machine or no answer",
        "env": {"GH_TOKEN": "${{ github.token }}", "GH_REPO": "${{ github.repository }}"},
        "run": "python3 -I scripts/ci_job_retry.py",
    },
]


def problems(document, all_documents):
    """What is wrong with this copy of job-retry.yml, by name."""
    found = []
    events = triggers(document)
    others = sorted(one["name"] for name, one in all_documents.items() if has_runs(one) and name != "job-retry.yml")
    if events.get("workflow_run") != {"workflows": others, "types": ["completed"]}:
        found.append("listens to other runs than those of every other workflow")
    cron = [entry["cron"].split() for entry in events.get("schedule", [])]
    if [fields[1:] for fields in cron] != [["*"] * 4] or not cron[0][0].isdigit():
        found.append("is not swept every hour")
    if not set(events) <= {"workflow_run", "schedule"}:
        found.append("starts on another event")
    if document["permissions"] != {} or list(document["jobs"]) != ["retry"]:
        found.append("gives a permission to more than its job")
    one = document["jobs"]["retry"]
    # Of the job, not of the file: a run that skips the job would push out a sweep that waits.
    if "concurrency" in document or one.get("concurrency") != {"group": "job-retry"}:
        found.append("is not one sweep at a time, each to its end")
    reads = dict.fromkeys(("contents", "checks", "pull-requests", "issues"), "read")
    if one["permissions"] != {**reads, "actions": "write"}:
        found.append("holds other permissions than it needs")
    checkout = re.fullmatch(r"actions/checkout@[0-9a-f]{40}", one["steps"][0].get("uses", ""))
    if not checkout or [{k: v for k, v in step.items() if k != "uses"} for step in one["steps"]] != STEPS:
        found.append("runs something else than the program of the default branch")
    if any(wakes(one["if"], "workflow_run", ended) for ended in ("success", "cancelled", "skipped")) or not all(
        wakes(one["if"], event, ended)
        for event, ended in (("workflow_run", "failure"), ("schedule", None))
    ):
        found.append("wakes for the wrong runs")
    return found


class Wiring(unittest.TestCase):
    def setUp(self):
        self.all = documents()
        self.document = self.all["job-retry.yml"]

    def test_the_workflow_is_the_one_described(self):
        self.assertEqual(problems(self.document, self.all), [])

    def test_a_file_that_is_only_called_has_no_run_of_its_own(self):
        called = {name for name, one in self.all.items() if not has_runs(one)}
        files = {"gate-lane.yml", "gate-proof.yml", "pipeline-post-merge.yml", "proof-record.yml", "tested-receipt.yml"}
        self.assertEqual(called, files)
        # Two workflows of one name would be one to GitHub: its list holds names.
        names = [one["name"] for one in self.all.values()]
        self.assertEqual(len(set(names)), len(names))

    def test_every_session_of_the_model_says_why_it_failed_and_writes_nothing_on_github(self):
        # A step is a session when it is given the token of the account. One that could write in the repository would do
        # its work twice when its job starts again.
        token, said = "${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}", "Say why the session failed"
        ends = {
            "claude.yml": '/usr/bin/base64 --decode <<< "$PROGRAM" | /usr/bin/python3 -I -',
            "claude-review.yml": "python3 -I scripts/ci_session_failure.py",
            "claude-security-review.yml": "python3 -I scripts/ci_session_failure.py",
        }
        found = {}
        for file, document in self.all.items():
            for job in document["jobs"].values():
                steps = job.get("steps", [])
                rights = job.get("permissions", document.get("permissions"))
                for step, after in zip(steps, [*steps[1:], {}]):
                    if token in {**step.get("with", {}), **step.get("env", {})}.values():
                        failed = f"failure() && steps.{step['id']}.outcome == 'failure'"
                        self.assertEqual((after.get("name"), after.get("if")), (said, failed))
                        self.assertNotIn("write", rights.values())
                        found[file] = after["run"]
        self.assertEqual(found, ends)

    def test_a_job_that_waits_for_others_whatever_became_of_them_asks_for_them_first(self):
        found = aggregates(self.all)
        self.assertEqual(set(found), {*retry.AGGREGATES, *SIGNS, *OWN_WORK})
        for where, name in retry.AGGREGATES.items():
            with self.subTest(where):
                steps = found[where]
                self.assertTrue(refuses_first(steps, name))
                first, *others = steps
                for copied in (
                    [{**first, "name": "Judge"}, *others],
                    [{"name": "Checkout"}, *steps],
                    [{**first, "env": {"HEAD": "${{ github.sha }}"}}, *others],
                    [first, {"name": name, "run": "npm test"}],
                ):
                    self.assertFalse(refuses_first(copied, name))
        # One more such job is found, and so is one with another name.
        named = {"gate-linux-lane": "success", "gate-linux": "success"}
        asks = [f"needs.{one}.result == '{ended}'" for one, ended in named.items()]
        for condition, is_found in (
            ("always()", True),
            ("${{ !cancelled() }}", True),
            ("failure()", True),
            (f"!cancelled() && {asks[0]}", True),
            (f"!cancelled() && {asks[0]} && ({asks[1]} || github.event_name == 'push')", True),
            (f"${{{{ !cancelled() && {' && '.join(asks)} }}}}", False),
            ("github.event_name == 'push'", False),
        ):
            with self.subTest(condition):
                changed = copy.deepcopy(self.all)
                changed["gate.yml"]["jobs"]["late"] = {"needs": list(named), "if": condition, "steps": []}
                self.assertEqual(set(aggregates(changed)) - set(found), {("gate", "late")} if is_found else set())
        changed = copy.deepcopy(self.all)
        changed["gate.yml"]["jobs"]["gate-linux"]["name"] = "the judge"
        self.assertEqual(set(aggregates(changed)) - set(found), {("gate", "the judge")})

    def test_the_job_that_signs_how_the_others_ended_fails_for_none_of_them(self):
        found = aggregates(self.all)
        write, = {json.dumps(found[one][0]) for one in SIGNS}
        write = json.loads(write)
        ends = [name for name, value in write["env"].items() if re.fullmatch(r"\$\{\{ needs\.\w+\.result \}\}", value)]
        self.assertEqual(ends, ["PROOFS", "UNIT", "REGRESSION", "E2E"])
        for ended in ("success", "failure", "cancelled", "skipped"):
            with self.subTest(ended), tempfile.TemporaryDirectory() as folder:
                env = dict.fromkeys(ends, ended) | {"TESTED_SHA": "a" * 40, "RUNNER_TEMP": folder}
                run = {"GITHUB_REPOSITORY": "o/r", "GITHUB_RUN_ID": "1", "GITHUB_RUN_ATTEMPT": "1"}
                done = subprocess.run(["bash", "-e", "-c", write["run"]], env={**os.environ, **env, **run})
                self.assertEqual(done.returncode, 0)

    def test_a_copy_that_differs_is_rejected(self):
        events = triggers(self.document)
        listens = "listens to other runs than those of every other workflow"
        runs_else = "runs something else than the program of the default branch"
        for name, change, expected in (
            ("one workflow less", lambda d: triggers(d)["workflow_run"]["workflows"].remove("gate"), listens),
            ("itself", lambda d: triggers(d)["workflow_run"]["workflows"].append("Job retry"), listens),
            ("a file only called", lambda d: triggers(d)["workflow_run"]["workflows"].append("gate proof"), listens),
            ("runs that begin", lambda d: triggers(d)["workflow_run"].update(types=["requested"]), listens),
            ("no schedule", lambda d: triggers(d).pop("schedule"), "is not swept every hour"),
            ("once a day", lambda d: triggers(d).update(schedule=[{"cron": "17 3 * * *"}]), "is not swept every hour"),
            ("a pull request", lambda d: triggers(d).update(pull_request_target=None), "starts on another event"),
            ("a sweep cut short", lambda d: d["jobs"]["retry"]["concurrency"].update({"cancel-in-progress": True}),
             "is not one sweep at a time, each to its end"),
            ("a group a skipped run takes too", lambda d: d.update(concurrency=d["jobs"]["retry"].pop("concurrency")),
             "is not one sweep at a time, each to its end"),
            ("a permission for all", lambda d: d.update(permissions={"contents": "read"}),
             "gives a permission to more than its job"),
            ("a write of the contents", lambda d: d["jobs"]["retry"]["permissions"].update(contents="write"),
             "holds other permissions than it needs"),
            ("no right to start", lambda d: d["jobs"]["retry"]["permissions"].update(actions="read"),
             "holds other permissions than it needs"),
            ("the head of the run", lambda d: d["jobs"]["retry"]["steps"][0]["with"].update(
                ref="${{ github.event.workflow_run.head_sha }}"), runs_else),
            ("a checkout by tag", lambda d: d["jobs"]["retry"]["steps"][0].update(uses="actions/checkout@v7"),
             runs_else),
            ("a text of the run", lambda d: d["jobs"]["retry"]["steps"][1].update(
                run="echo ${{ github.event.workflow_run.head_branch }}"), runs_else),
            ("not for its schedule", lambda d: d["jobs"]["retry"].update(
                {"if": "github.event.workflow_run.conclusion == 'failure'"}), "wakes for the wrong runs"),
            ("the succeeded too", lambda d: d["jobs"]["retry"].update(
                {"if": d["jobs"]["retry"]["if"] + " || github.event.workflow_run.conclusion == 'success'"}),
             "wakes for the wrong runs"),
        ):
            with self.subTest(name):
                changed = copy.deepcopy(self.document)
                change(changed)
                self.assertEqual(problems(changed, self.all), [expected])
        self.assertEqual(events, triggers(self.document))


if __name__ == "__main__":
    unittest.main()
