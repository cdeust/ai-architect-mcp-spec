"""Where scripts/ci-rattle.sh runs, with what, and what is done with what it gives.

docs/design/proved-ci-decisions.md says why. A program of the commit that is judged runs on the machine of the job, and
Bazel keeps nothing from it there but files: so what the job believes, and the token, are out of its reach.
"""

import copy
import json
import os
import re
import runpy
import subprocess
import tempfile
import unittest

import yaml

from rattle_played import SCRIPTS, git

ROOT = SCRIPTS.parent
WORKFLOWS = ROOT / ".github/workflows"
RECORD = runpy.run_path(str(SCRIPTS / "rattle_record.py"))
TOKEN = "${{ github.token }}"
TESTED = "${{ needs.contract.outputs.tested_sha }}"
# The two steps, but for what they are called.
STEPS = {
    "name": {"id": "name", "env": {"GH_TOKEN": TOKEN}, "run": 'bash scripts/ci-rattle.sh name "$RUNNER_TEMP/rattle"'},
    "proof": {
        "id": "proof",
        "if": "steps.name.outputs.run == ''",
        "run": 'bash scripts/ci-rattle.sh prove "$RUNNER_TEMP/rattle"',
    },
}
BELIEVED = {"name.outputs.commit", "name.outputs.record", "name.outputs.run", "proof.outcome"}


def workflow(name):
    return yaml.safe_load((WORKFLOWS / f"{name}.yml").read_text())


def jobs():
    """The jobs that prove and may leave a proof out."""
    named = {"gate": "gate-linux-proofs", "pipeline": "proofs", "pipeline-post-merge": "proofs"}
    return {name: workflow(name)["jobs"][job] for name, job in named.items()}


def faults(job):
    """What would let a program of the judged commit have the token of the job, or a say in what it gives."""
    steps = {step["id"]: {key: step[key] for key in step if key != "name"} for step in job["steps"] if "id" in step}
    beside = json.dumps({**job, "steps": [step for step in job["steps"] if step.get("id") != "name"]})
    [checkout] = [step for step in job["steps"] if step.get("uses", "").startswith("actions/checkout@")]
    held = {
        "the steps are not those two": steps == STEPS,
        "another step can have the token": not re.search(r"github\.token|github\[|\(github\)|secrets", beside)
        and checkout["with"]["persist-credentials"] is False,
        "it can do more than read": job["permissions"] == {"contents": "read", "actions": "read"},
        "the second step has a say": set(re.findall(r"steps\.([\w.]+)", beside)) <= BELIEVED,
        "something runs before them": job["steps"][0] is checkout and job["steps"][1].get("id") == "name",
    }
    return [fault for fault, is_held in held.items() if not is_held]


def step(job, name):
    [found] = [it for it in job["steps"] if it.get("id") == name]
    return found


class TokenTests(unittest.TestCase):
    def test_no_program_that_is_judged_has_the_token_or_a_say(self):
        for name, job in jobs().items():
            with self.subTest(name):
                self.assertEqual(faults(job), [])

    def test_each_broken_copy_is_seen(self):
        steps, token = "the steps are not those two", "another step can have the token"
        say = "the second step has a say"
        one = {"id": "proof", "env": {"GH_TOKEN": TOKEN}, "run": "bash scripts/ci-rattle.sh"}
        copies = {
            "the step that proves has it": (
                lambda it: step(it, "proof").update(env={"GH_TOKEN": TOKEN}),
                [steps, token],
            ),
            "the whole job has it": (lambda it: it.update(env={"GH_TOKEN": TOKEN}), [token]),
            "the whole context is there": (lambda it: it.update(env={"ALL": "${{ toJSON(github) }}"}), [token]),
            "a secret is there": (lambda it: it.update(env={"KEY": "${{ secrets.KEY }}"}), [token]),
            "the checkout keeps it": (lambda it: it["steps"][0]["with"].update({"persist-credentials": True}), [token]),
            "one step does both": (lambda it: it.update(steps=[it["steps"][0], one]), [steps, token]),
            "a failed proof passes": (lambda it: step(it, "proof").update({"continue-on-error": True}), [steps]),
            "the proof is left out for another reason": (
                lambda it: step(it, "proof").update({"if": "steps.name.outputs.run != 'x'"}),
                [steps],
            ),
            "it says its commit itself": (
                lambda it: it.update(outputs={"commit": "${{ steps.proof.outputs.commit }}"}),
                [say],
            ),
            "it names its record itself": (
                lambda it: it["steps"].append({"uses": "x", "with": {"name": "${{ steps.proof.outputs.record }}"}}),
                [say],
            ),
            "it may write": (lambda it: it["permissions"].update(actions="write"), ["it can do more than read"]),
            "a command of the commit runs first": (
                lambda it: it["steps"].insert(1, {"run": "npm ci"}),
                ["something runs before them"],
            ),
        }
        for place, job in jobs().items():
            for name, (breaks, found) in copies.items():
                with self.subTest(place, copy=name):
                    broken = copy.deepcopy(job)
                    breaks(broken)
                    seen = faults(broken)
                    # A copy with no first step has more to say.
                    self.assertLessEqual(set(found), set(seen))
                    self.assertTrue(seen)

    def test_nothing_else_runs_the_script_but_the_receipt_which_has_no_token(self):
        text = {path.name: path.read_text() for path in WORKFLOWS.glob("*.yml")}
        runs = {name: len(re.findall(r"run: .*ci-rattle\.sh", body)) for name, body in text.items()}
        self.assertEqual(
            {name: count for name, count in runs.items() if count},
            {"gate.yml": 2, "pipeline.yml": 2, "pipeline-post-merge.yml": 2, "tested-receipt.yml": 1},
        )
        self.assertNotIn("ci-rattle.sh", (ROOT / "ci.json").read_text())
        job = workflow("tested-receipt")["jobs"]["proofs"]
        self.assertEqual(job["permissions"], {"contents": "read"})
        self.assertNotRegex(json.dumps(job), r"github\.token|secrets|GH_TOKEN")
        checkout, prove = job["steps"]
        # Without its parent, no commit is said to be proved: this run proves for itself.
        self.assertEqual(
            checkout["with"], {"ref": "${{ needs.recipes.outputs.tested_sha }}", "persist-credentials": False}
        )
        self.assertEqual(prove, {"name": "Prove the decisions", "run": "bash scripts/ci-rattle.sh"})


class PlaceTests(unittest.TestCase):
    def test_the_decisions_are_proved_on_the_commit_that_is_judged(self):
        job = jobs()["gate"]
        # No condition and no producer before it: nothing leaves it out.
        self.assertEqual(sorted(job), ["name", "outputs", "permissions", "runs-on", "steps", "timeout-minutes"])
        self.assertEqual(job["outputs"], {"commit": "${{ steps.name.outputs.commit }}"})
        self.assertEqual(len(job["steps"]), 3)
        # The commit of the event, whole: no `ref`, no part of the tree. With its parents: main, the first of them,
        # says whether the proof was made before.
        self.assertEqual(job["steps"][0]["with"], {"fetch-depth": 2, "persist-credentials": False})
        self.assertRegex(job["steps"][0]["uses"], r"^actions/checkout@[0-9a-f]{40}$")

    def test_the_gate_refuses_the_proof_of_another_commit(self):
        producers, checkout, refuse = workflow("gate")["jobs"]["gate-linux"]["steps"][:3]
        self.assertEqual((producers["name"], checkout["name"]), ("Require all producers", "Checkout"))
        self.assertEqual(sorted(refuse), ["env", "name", "run"])
        self.assertEqual(refuse["env"], {"PROVED_COMMIT": "${{ needs.gate-linux-proofs.outputs.commit }}"})
        with tempfile.TemporaryDirectory() as folder:
            git(folder, "init", "--quiet")
            commits = []
            for message in ("before", "judged"):
                git(folder, "commit", "--quiet", "--allow-empty", "--message", message)
                commits.append(git(folder, "rev-parse", "HEAD").strip())
            before, judged = commits
            for proved, status in ((judged, 0), (before, 1), ("", 1)):
                with self.subTest(proved):
                    env = {"PATH": os.environ["PATH"], "PROVED_COMMIT": proved}
                    run = subprocess.run(["bash", "-eo", "pipefail", "-c", refuse["run"]], cwd=folder, env=env)
                    self.assertEqual(run.returncode, status)

    def test_only_a_run_on_main_that_proved_leaves_the_record(self):
        for name in ("pipeline", "pipeline-post-merge"):
            with self.subTest(name):
                [upload] = jobs()[name]["steps"][3:]
                self.assertEqual(upload["name"], RECORD["KEEPS"])
                self.assertEqual(
                    upload["if"],
                    "github.ref == 'refs/heads/main' && steps.proof.outcome == 'success'"
                    " && steps.name.outputs.record != ''",
                )
                self.assertEqual(
                    upload["with"],
                    {
                        "name": "${{ steps.name.outputs.record }}",
                        "path": "rattle/tables.tsv",
                        "if-no-files-found": "error",
                        "overwrite": True,
                    },
                )

    def test_the_name_of_the_job_says_the_commit_that_it_checks_out(self):
        """scripts/rattle_record.py believes that name, and the workflow that the event of a run starts."""
        named = RECORD["JOBS"]
        self.assertEqual(sorted(named), ["push", "workflow_run"])
        after = yaml.safe_load((ROOT / named["workflow_run"][0]).read_text())
        # Unquoted, the key `on` is read as true.
        self.assertIn("workflow_run", after[True])
        self.assertEqual(after["jobs"]["pipeline"]["uses"], "./.github/workflows/pipeline-post-merge.yml")
        self.assertNotIn("name", after["jobs"]["pipeline"])
        pushed = yaml.safe_load((ROOT / named["push"][0]).read_text())
        self.assertEqual(pushed[True]["push"], {"branches": ["main"]})
        self.assertEqual(pushed["jobs"]["proofs"], jobs()["pipeline"])
        for event, name, calls in (("push", "pipeline", ""), ("workflow_run", "pipeline-post-merge", "pipeline / ")):
            with self.subTest(event):
                job = jobs()[name]
                self.assertEqual(calls + job["name"], named[event][1] + TESTED)
                self.assertEqual(
                    job["steps"][0]["with"], {"ref": TESTED, "fetch-depth": 2, "persist-credentials": False}
                )

    def test_main_proves_after_each_merge_and_tags_nothing_without(self):
        """A pull request is proved in the gate, and its Pipeline leaves the job out."""
        self.assertEqual(jobs()["pipeline"]["if"], "github.event_name == 'push'")
        self.assertNotIn("if", jobs()["pipeline-post-merge"])
        for name in ("pipeline", "pipeline-post-merge"):
            with self.subTest(name):
                self.assertEqual(jobs()[name]["needs"], "contract")
                tag = workflow(name)["jobs"]["tag"]
                self.assertIn("proofs", tag["needs"])
                self.assertIn("&& needs.proofs.result == 'success'", tag["if"])


def merge_faults(job):
    """What would let two runs of that job merge at once, or lose the merge that waits."""
    group = job.get("concurrency", {})
    held = {
        # A name with an expression in it can differ from one run to the next.
        "two merges can run at once": re.fullmatch(r"[a-z-]+", group.get("group", "")),
        # source: docs.github.com, "Workflow syntax", jobs.<job_id>.concurrency.
        "another run cancels the merge that waits": group.get("queue") == "max",
        "another run cancels the merge that runs": not group.get("cancel-in-progress"),
    }
    return [fault for fault, is_held in held.items() if not is_held]


class MergeTests(unittest.TestCase):
    """Each run reads what main and its pull request are, then merges: the next one has to read what this one left."""

    @classmethod
    def setUpClass(cls):
        cls.merging = {
            f"{path.name}: {name}": job
            for path in WORKFLOWS.glob("*.yml")
            for name, job in yaml.safe_load(path.read_text())["jobs"].items()
            if re.search(r"merge_method|gh pr merge|enablePullRequestAutoMerge", json.dumps(job))
        }

    def test_two_merges_never_run_at_once(self):
        self.assertEqual(list(self.merging), ["pipeline-post-merge.yml: resolve"])
        for name, job in self.merging.items():
            with self.subTest(name):
                self.assertEqual(merge_faults(job), [])

    def test_each_broken_copy_is_seen(self):
        [job] = self.merging.values()
        held, run = job["concurrency"], "${{ github.run_id }}"
        at_once, waits = "two merges can run at once", "another run cancels the merge that waits"
        copies = {
            "nothing holds it": ({}, [at_once, waits]),
            "each run has its own name": ({**held, "group": f"merge-{run}"}, [at_once]),
            "one merge waits": ({"group": held["group"]}, [waits]),
            "the next one stops it": (
                {**held, "cancel-in-progress": True},
                ["another run cancels the merge that runs"],
            ),
        }
        for name, (concurrency, found) in copies.items():
            with self.subTest(name):
                self.assertEqual(merge_faults({**job, "concurrency": concurrency}), found)


if __name__ == "__main__":
    unittest.main()
