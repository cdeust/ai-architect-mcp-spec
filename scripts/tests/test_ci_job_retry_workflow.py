"""job-retry.yml is read for its wiring: it listens to every workflow that asks for a macOS machine and to
no other, holds the permissions it needs and no more, and runs the default branch's own file. What that
file does is in test_ci_job_retry.py.
"""

import copy
import json
from pathlib import Path
import re
import sys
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


def asks_for_macos(name, all_documents):
    """True when a job of that file runs on macOS, itself or in a workflow of this repository it calls."""
    for one in all_documents[name]["jobs"].values():
        if "macos" in json.dumps([one.get("runs-on"), one.get("strategy")]):
            return True
        called = re.search(r"\.github/workflows/([\w.-]+\.yml)", one.get("uses", ""))
        if called and asks_for_macos(called[1], all_documents):
            return True
    return False


def wakes(condition, event, conclusion):
    """The `if` of the job, a list of equalities joined by ||."""
    values = {"github.event_name": event, "github.event.workflow_run.conclusion": conclusion}
    parts = [re.fullmatch(r"([\w.]+) == '(\w+)'", part.strip()) for part in condition.split("||")]
    return any(values[part[1]] == part[2] for part in parts)


def judges(name, all_documents, within=""):
    """The jobs of that file, and of those it calls, that run whatever became of the jobs they need, by the
    name GitHub gives them: the one of a called file comes after the name of the job that calls it."""
    for identity, one in all_documents[name]["jobs"].items():
        shown = within + one.get("name", identity)
        if "always()" in str(one.get("if")) and "needs" in one:
            yield shown, one["steps"]
        called = re.search(r"\.github/workflows/([\w.-]+\.yml)", one.get("uses", ""))
        if called:
            yield from judges(called[1], all_documents, f"{shown} / ")


def aggregates(all_documents):
    """The jobs of that kind in the runs a sweep may start again, each with its steps."""
    return {(one["name"], shown): steps for name, one in all_documents.items()
            if set(triggers(one)) != {"workflow_call"} and asks_for_macos(name, all_documents)
            for shown, steps in judges(name, all_documents)}


def refuses_first(steps, name):
    """True when the step of that name, and no other, comes first and refuses to go on without the jobs it
    needs: it reads nothing else."""
    asks, *others = steps
    needed = re.compile(r"\$\{\{ needs\.[\w-]+\.result \}\}")
    return (asks.get("name") == name and "env" in asks
            and all(needed.fullmatch(value) for value in asks["env"].values())
            and not any(step.get("name") == name for step in others))


STEPS = [
    {
        "name": "Checkout trusted default branch",
        "with": {"ref": "${{ github.sha }}", "fetch-depth": 1, "persist-credentials": False},
    },
    {
        "name": "Start again the jobs that GitHub gave no machine",
        "env": {"GH_TOKEN": "${{ github.token }}", "GH_REPO": "${{ github.repository }}"},
        "run": "python3 -I scripts/ci_job_retry.py",
    },
]


def problems(document, all_documents):
    """What is wrong with this copy of job-retry.yml, by name."""
    found = []
    events = triggers(document)
    waits = sorted(one["name"] for name, one in all_documents.items()
                   if set(triggers(one)) != {"workflow_call"} and asks_for_macos(name, all_documents))
    if events.get("workflow_run") != {"workflows": waits, "types": ["completed"]}:
        found.append("listens to other runs than those that ask for a macOS machine")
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
    reads = dict.fromkeys(("contents", "checks", "pull-requests"), "read")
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

    def test_the_workflows_that_ask_for_macos_are_found_through_the_files_they_call(self):
        asks = {name for name in self.all if asks_for_macos(name, self.all)}
        self.assertEqual(asks, {"gate.yml", "pipeline.yml", "pipeline-after-merge.yml", "pipeline-post-merge.yml"})

    def test_a_job_that_waits_for_others_whatever_became_of_them_asks_for_them_first(self):
        found = aggregates(self.all)
        self.assertEqual(set(found), set(retry.AGGREGATES))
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
        # One more such job, or one with another name, is not in the table.
        for change in (
            lambda jobs: jobs.update(late={"needs": "gate-linux", "if": "always()", "steps": []}),
            lambda jobs: jobs["gate-linux"].update(name="the judge"),
        ):
            changed = copy.deepcopy(self.all)
            change(changed["gate.yml"]["jobs"])
            self.assertNotEqual(set(aggregates(changed)), set(retry.AGGREGATES))

    def test_a_copy_that_differs_is_rejected(self):
        events = triggers(self.document)
        listens = "listens to other runs than those that ask for a macOS machine"
        runs_else = "runs something else than the program of the default branch"
        for name, change, expected in (
            ("one workflow less", lambda d: triggers(d)["workflow_run"]["workflows"].remove("gate"), listens),
            ("one that asks for no macOS", lambda d: triggers(d)["workflow_run"]["workflows"].append("Release"), listens),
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
            ("a checkout by tag", lambda d: d["jobs"]["retry"]["steps"][0].update(uses="actions/checkout@v7"), runs_else),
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
