"""Where scripts/ci-rattle.sh runs, with what, what is done with what it gives, and who signs it.

docs/design/proved-ci-decisions.md says why. A program of the commit that is judged runs on the machine of the job, and
Bazel keeps nothing from it there but files: so what the job believes, and the token, are out of its reach.
"""

import copy
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import tempfile
import unittest

import yaml

from rattle_played import SCRIPTS, WORKFLOW, git

ROOT = SCRIPTS.parent
WORKFLOWS = ROOT / ".github/workflows"
RECORD = runpy.run_path(str(SCRIPTS / "rattle_record.py"))
TOKEN = "${{ github.token }}"
TESTED = "${{ needs.contract.outputs.tested_sha }}"
CHECKOUT = r"^actions/checkout@[0-9a-f]{40}$"
READS = {"contents": "read", "attestations": "read"}
SIGNS = {"id-token": "write", "attestations": "write"}
# The two steps, but for what they are called.
STEPS = {
    "name": {
        "id": "name",
        "env": {"GH_TOKEN": TOKEN},
        "run": 'bash scripts/ci-rattle.sh name "$RUNNER_TEMP/rattle" "$GITHUB_WORKSPACE/workflow"',
    },
    "proof": {
        "id": "proof",
        "if": "steps.name.outputs.run == ''",
        "run": 'bash scripts/ci-rattle.sh prove "$RUNNER_TEMP/rattle"',
    },
}
# What the job gives. Each is said by GitHub, or by the first step.
GIVES = {
    "commit": "${{ steps.name.outputs.commit }}",
    "judge": "${{ steps.name.outputs.judge }}",
    "manifest": "${{ steps.name.outputs.manifest }}",
    "proved": "${{ steps.proof.outcome == 'success' && steps.name.outputs.manifest != '' }}",
    "attempt": "${{ github.run_attempt }}",
    "job": "${{ job.check_run_id }}",
}


def workflow(name):
    return yaml.safe_load((WORKFLOWS / f"{name}.yml").read_text())


def on(workflow):
    """What starts it. Unquoted, the key `on` is read as true."""
    return workflow[True]


def callers():
    """The jobs that have the decisions proved, each in its workflow."""
    named = {"gate": "gate-linux-proofs", "pipeline": "proofs", "pipeline-post-merge": "proofs"}
    return {name: workflow(name)["jobs"][job] for name, job in named.items()}


def faults(it):
    """What would let a program of the judged commit have the token of the job, or a say in what it gives."""
    job = it["jobs"]["proof"]
    steps = {step["id"]: {key: step[key] for key in step if key != "name"} for step in job["steps"] if "id" in step}
    beside = json.dumps({**job, "steps": [step for step in job["steps"] if step.get("id") != "name"]})
    checkouts = [step for step in job["steps"] if re.match(CHECKOUT, step.get("uses", ""))]
    held = {
        "the steps are not those two": steps == STEPS,
        "another step can have the token": not re.search(r"github\.token|github\[|\(github\)|secrets", beside)
        and all(step["with"]["persist-credentials"] is False for step in checkouts),
        "it can do more than read": it["permissions"] == READS and "permissions" not in job,
        "the second step has a say": job["outputs"] == GIVES,
        "something else runs": [step.get("id") for step in job["steps"]] == [None, None, "name", "proof"]
        and job["steps"][:2] == checkouts,
    }
    return [fault for fault, is_held in held.items() if not is_held]


def step(it, name):
    [found] = [step for step in it["jobs"]["proof"]["steps"] if step.get("id") == name]
    return found


class TokenTests(unittest.TestCase):
    def test_no_program_that_is_judged_has_the_token_or_a_say(self):
        self.assertEqual(faults(workflow("gate-proof")), [])

    def test_each_broken_copy_is_seen(self):
        def job(change):
            return lambda it: change(it["jobs"]["proof"])

        steps, token = "the steps are not those two", "another step can have the token"
        say, more, runs = "the second step has a say", "it can do more than read", "something else runs"
        one = {"id": "proof", "env": {"GH_TOKEN": TOKEN}, "run": "bash scripts/ci-rattle.sh"}
        copies = {
            "the step that proves has it": (
                lambda it: step(it, "proof").update(env={"GH_TOKEN": TOKEN}),
                [steps, token],
            ),
            "the whole job has it": (job(lambda it: it.update(env={"GH_TOKEN": TOKEN})), [token]),
            "the whole context is there": (job(lambda it: it.update(env={"ALL": "${{ toJSON(github) }}"})), [token]),
            "a secret is there": (job(lambda it: it.update(env={"KEY": "${{ secrets.KEY }}"})), [token]),
            "a checkout keeps it": (job(lambda it: it["steps"][1]["with"].pop("persist-credentials")), KeyError),
            "a checkout is told to": (
                job(lambda it: it["steps"][0]["with"].update({"persist-credentials": True})),
                [token],
            ),
            "one step does both": (job(lambda it: it.update(steps=[*it["steps"][:2], one])), [steps, token, runs]),
            "a failed proof passes": (lambda it: step(it, "proof").update({"continue-on-error": True}), [steps]),
            "the proof is left out for another reason": (
                lambda it: step(it, "proof").update({"if": "steps.name.outputs.run != 'x'"}),
                [steps],
            ),
            **{
                f"the step that proves says its {name}": (
                    job(lambda it, name=name: it["outputs"].update({name: f"${{{{ steps.proof.outputs.{name} }}}}"})),
                    [say],
                )
                for name in GIVES
            },
            "it may write": (lambda it: it["permissions"].update(contents="write"), [more]),
            "it may sign": (lambda it: it["permissions"].update(SIGNS), [more]),
            "its job says that it may": (job(lambda it: it.update(permissions=SIGNS)), [more]),
            "a command of the commit runs first": (job(lambda it: it["steps"].insert(2, {"run": "npm ci"})), [runs]),
            "one runs after": (job(lambda it: it["steps"].append({"run": "npm ci"})), [runs]),
        }
        for name, (breaks, found) in copies.items():
            with self.subTest(name):
                broken = copy.deepcopy(workflow("gate-proof"))
                breaks(broken)
                if found is KeyError:
                    self.assertRaises(KeyError, faults, broken)
                else:
                    self.assertEqual(faults(broken), found)

    def test_nothing_else_runs_the_script_but_the_receipt_which_has_no_token(self):
        text = {path.name: path.read_text() for path in WORKFLOWS.glob("*.yml")}
        runs = {name: len(re.findall(r"run: .*ci-rattle\.sh", body)) for name, body in text.items()}
        self.assertEqual(
            {name: count for name, count in runs.items() if count}, {"gate-proof.yml": 2, "tested-receipt.yml": 1}
        )
        self.assertNotIn("ci-rattle.sh", (ROOT / "ci.json").read_text())
        job = workflow("tested-receipt")["jobs"]["proofs"]
        self.assertEqual(job["permissions"], {"contents": "read"})
        self.assertNotRegex(json.dumps(job), r"github\.token|secrets|GH_TOKEN")
        checkout, prove = job["steps"]
        self.assertEqual(
            checkout["with"], {"ref": "${{ needs.recipes.outputs.tested_sha }}", "persist-credentials": False}
        )
        # Without an argument it asks nobody: this run proves for itself.
        self.assertEqual(prove, {"name": "Prove the decisions", "run": "bash scripts/ci-rattle.sh"})


class PlaceTests(unittest.TestCase):
    def test_the_decisions_are_proved_on_the_commit_that_is_judged(self):
        # No condition and no producer before it: nothing leaves it out. It gives no commit: that of the event is taken.
        gate = callers()["gate"]
        self.assertEqual(
            gate, {"name": "gate-linux-proofs of ${{ github.sha }}", "permissions": READS, "uses": f"./{WORKFLOW}"}
        )
        # source: docs.github.com, "Events that trigger workflows", pull_request: GITHUB_SHA is the merge commit.
        self.assertEqual(sorted(on(workflow("gate"))), ["pull_request"])
        called = workflow("gate-proof")
        self.assertEqual(on(called)["workflow_call"]["inputs"]["commit"]["default"], "")
        commit, itself = called["jobs"]["proof"]["steps"][:2]
        # The whole commit, no part of the tree. With its parents: main, the first of them, says whether the proof was
        # made before.
        self.assertEqual(
            commit["with"], {"ref": "${{ inputs.commit }}", "fetch-depth": 2, "persist-credentials": False}
        )
        # And how the proof is started, as this run has it.
        self.assertEqual(
            itself["with"],
            {
                "ref": "${{ job.workflow_sha }}",
                "path": "workflow",
                "persist-credentials": False,
                "sparse-checkout": WORKFLOW,
                "sparse-checkout-cone-mode": False,
            },
        )

    def test_a_workflow_gives_what_its_job_gives(self):
        outputs = on(workflow("gate-proof"))["workflow_call"]["outputs"]
        self.assertEqual(
            {name: it["value"] for name, it in outputs.items()},
            {name: f"${{{{ jobs.proof.outputs.{name} }}}}" for name in GIVES},
        )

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

    def test_main_proves_after_each_merge_and_tags_nothing_without(self):
        """A pull request is proved in the gate, and its Pipeline leaves the job out."""
        for name in ("pipeline", "pipeline-post-merge"):
            with self.subTest(name):
                job = callers()[name]
                self.assertEqual(job.pop("if", None), "github.event_name == 'push'" if name == "pipeline" else None)
                self.assertEqual(
                    job,
                    {
                        "name": "proofs",
                        "needs": "contract",
                        "permissions": READS,
                        "uses": f"./{WORKFLOW}",
                        "with": {"commit": TESTED},
                    },
                )
                tag = workflow(name)["jobs"]["tag"]
                self.assertIn("proofs", tag["needs"])
                self.assertIn("&& needs.proofs.result == 'success'", tag["if"])


class SignerTests(unittest.TestCase):
    """Who has the right to sign that main proved, and what it signs."""

    def test_only_a_job_of_main_that_proved_calls_the_one_that_signs(self):
        calls = {}
        for path in WORKFLOWS.glob("*.yml"):
            for name, job in yaml.safe_load(path.read_text())["jobs"].items():
                if job.get("uses", "").partition("@")[0].endswith("proof-record.yml"):
                    calls[path.stem] = (name, job)
        self.assertEqual(sorted(calls), ["pipeline", "pipeline-post-merge"])
        for name, job in calls.values():
            self.assertEqual(name, "proof-record")
            self.assertEqual(
                job,
                {
                    "name": "proof record",
                    "needs": "proofs",
                    # Of a pull request that job is left out, and gives nothing.
                    "if": "needs.proofs.outputs.proved == 'true'",
                    "permissions": SIGNS,
                    "uses": f"./{RECORD['SIGNER']}",
                    "with": {
                        name: f"${{{{ needs.proofs.outputs.{name} }}}}"
                        for name in ("commit", "judge", "manifest", "attempt", "job")
                    },
                },
            )
        self.assertEqual(on(workflow("pipeline"))["push"], {"branches": ["main"]})
        # The one that is called after a merge has the rights of its caller, and no more.
        after = workflow("pipeline-after-merge")
        self.assertIn("workflow_run", on(after))
        self.assertEqual(after["jobs"]["pipeline"]["uses"], "./.github/workflows/pipeline-post-merge.yml")
        self.assertLessEqual(SIGNS.items(), after["jobs"]["pipeline"]["permissions"].items())
        for name, job in workflow("pipeline-post-merge")["jobs"].items():
            with self.subTest(name):
                self.assertEqual("id-token" in job.get("permissions", {}), name == "proof-record")

    def test_the_job_that_signs_runs_nothing_and_reads_nothing_of_what_was_proved(self):
        called = workflow("proof-record")
        self.assertEqual(list(on(called)), ["workflow_call"])
        self.assertEqual((called["permissions"], list(called["jobs"])), ({}, ["sign"]))
        job = called["jobs"]["sign"]
        self.assertEqual(job["permissions"], SIGNS)
        write, attest = job["steps"]
        self.assertRegex(attest["uses"], r"^actions/attest@[0-9a-f]{40}$")
        # What it is given is data: no word of it is in a command.
        self.assertNotIn("${{", write["run"])
        self.assertNotRegex(json.dumps(called), r"secrets|github\.token|checkout|artifact@")

    def test_what_it_signs_is_what_a_later_run_believes(self):
        write, attest = workflow("proof-record")["jobs"]["sign"]["steps"]
        manifest = RECORD["canonical"]({"judged": [["100644", "\u00e9", "a" * 40]], "judging": []})
        given = {"commit": "b" * 40, "judge": "c" * 40, "manifest": manifest, "attempt": "2", "job": "5"}
        self.assertEqual(
            write["env"],
            {name.upper(): f"${{{{ inputs.{name} }}}}" for name in ("commit", "judge", "manifest")}
            | {"ATTEMPT": "${{ inputs.attempt }}", "JOB": "${{ inputs.job }}"},
        )
        with tempfile.TemporaryDirectory() as folder:
            env = {name.upper(): value for name, value in given.items()}
            env |= {"PATH": os.environ["PATH"], "RUNNER_TEMP": folder, "GITHUB_RUN_ID": "7"}
            subprocess.run(["bash", "-eo", "pipefail", "-c", write["run"]], env=env, cwd=folder, check=True)
            subject = Path(attest["with"]["subject-path"].replace("${{ runner.temp }}", folder))
            predicate = json.loads(
                Path(attest["with"]["predicate-path"].replace("${{ runner.temp }}", folder)).read_text()
            )
            self.assertEqual(subject.read_text(), manifest)
            asked = RECORD["Asked"](subject, "owner/server")
            kind = attest["with"]["predicate-type"].replace("${{ github.server_url }}", "https://github.com")
            self.assertEqual(kind.replace("${{ github.repository }}", "owner/server"), asked.kind)
            self.assertEqual(sorted(predicate), sorted(RECORD["SAYS"]))
            certificate = {
                "subjectAlternativeName": asked.signer,
                "sourceRepositoryRef": "refs/heads/main",
                "runInvocationURI": "https://github.com/owner/server/actions/runs/7/attempts/2",
            }
            digest = RECORD["hashlib"].sha256(subject.read_bytes()).hexdigest()
            statement = {
                "predicateType": asked.kind,
                "predicate": predicate,
                "subject": [{"digest": {"sha256": digest}}],
            }
            self.assertTrue(asked.is_kept({"signature": {"certificate": certificate}, "statement": statement}))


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
