"""Where scripts/ci-rattle.sh runs, with what, and what is done with what it gives.

docs/design/proved-ci-decisions.md says why. A program of the commit that is judged runs on the machine of the job, and
Bazel keeps nothing from it there but files: so what the job believes, and the token, are out of its reach. Who signs it
has its own cases (test_ci_rattle_signer.py).
"""

import copy
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import tempfile
import unittest

import yaml

from rattle_played import SCRIPTS, WORKFLOW, git, surroundings

ROOT = SCRIPTS.parent
WORKFLOWS = ROOT / ".github/workflows"
RECORD = runpy.run_path(str(SCRIPTS / "rattle_record.py"))
TOKEN = "${{ github.token }}"
TESTED = "${{ needs.contract.outputs.tested_sha }}"
# What says whether the proof of a run is of the commit that it tested, and what the job that proves tells it.
STANDS = "python3 -I scripts/rattle_record.py stands"
PROOF = {"PROOF_RESULT": "result", "PROVED_COMMIT": "outputs.commit"}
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
# The one that a run after a merge has beside them. It is told a commit, and knows those of main alone. git has the token,
# when the server asks for one.
TAKES = {
    "name": "Take the merge to prove from the history of main",
    "if": "inputs.merge != ''",
    "env": {"MERGE": "${{ inputs.merge }}", "GH_TOKEN": TOKEN},
    "run": """\
# As scripts/ci_merged_commit.sh does, which says why: the limits, the token that gh gives git when the server
# asks for one, and the program that says when GitHub did not answer. It is that of main, as this checkout is.
python3 -I scripts/lib/github_silence.py git -c credential.helper= -c 'credential.helper=!gh auth git-credential' \\
  -c http.lowSpeedLimit=1 -c http.lowSpeedTime=60 \\
  fetch --quiet --no-tags --unshallow origin refs/heads/main
git checkout --quiet --detach "$MERGE"
""",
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
    beside = json.dumps({**job, "steps": [step for step in job["steps"] if step.get("id") != "name" and step != TAKES]})
    checkouts = [step for step in job["steps"] if re.match(CHECKOUT, step.get("uses", ""))]
    held = {
        "the steps are not those two": steps == STEPS,
        "another step can have the token": not re.search(r"github\.token|github\[|\(github\)|secrets", beside)
        and all(step["with"]["persist-credentials"] is False for step in checkouts),
        "it can do more than read": it["permissions"] == READS and "permissions" not in job,
        "the second step has a say": job["outputs"] == GIVES,
        "something else runs": [step.get("id") for step in job["steps"]] == [None, None, None, "name", "proof"]
        and [job["steps"][0], job["steps"][2]] == checkouts
        and job["steps"][1] == TAKES,
        # source: github/codeql, `actions/cache-poisoning/poisonable-step`: what a run in the context of main runs.
        "a caller chooses the commit": len(re.findall(r"inputs\.|inputs\[", json.dumps(it["jobs"]))) == 2
        and "ref" not in checkouts[0]["with"],
    }
    return [fault for fault, is_held in held.items() if not is_held]


def step(it, name):
    [found] = [step for step in it["jobs"]["proof"]["steps"] if step.get("id") == name]
    return found


def job(change):
    """A change of the job that proves, in a copy of its workflow."""
    return lambda it: change(it["jobs"]["proof"])


class TokenTests(unittest.TestCase):
    def test_no_program_that_is_judged_has_the_token_or_a_say(self):
        self.assertEqual(faults(workflow("gate-proof")), [])

    def seen(self, copies):
        for name, (breaks, found) in copies.items():
            with self.subTest(name):
                broken = copy.deepcopy(workflow("gate-proof"))
                breaks(broken)
                if found is KeyError:
                    self.assertRaises(KeyError, faults, broken)
                else:
                    self.assertEqual(faults(broken), found)

    def test_a_copy_that_gives_the_token_or_takes_another_commit_is_seen(self):
        steps, token = "the steps are not those two", "another step can have the token"
        runs, chosen = "something else runs", "a caller chooses the commit"
        one = {"id": "proof", "env": {"GH_TOKEN": TOKEN}, "run": "bash scripts/ci-rattle.sh"}
        copies = {
            "the step that proves has it": (
                lambda it: step(it, "proof").update(env={"GH_TOKEN": TOKEN}),
                [steps, token],
            ),
            "the whole job has it": (job(lambda it: it.update(env={"GH_TOKEN": TOKEN})), [token]),
            "the whole context is there": (job(lambda it: it.update(env={"ALL": "${{ toJSON(github) }}"})), [token]),
            "a secret is there": (job(lambda it: it.update(env={"KEY": "${{ secrets.KEY }}"})), [token]),
            "a checkout keeps it": (job(lambda it: it["steps"][2]["with"].pop("persist-credentials")), KeyError),
            "a checkout is told to": (
                job(lambda it: it["steps"][0]["with"].update({"persist-credentials": True})),
                [token],
            ),
            "one step does both": (job(lambda it: it.update(steps=[*it["steps"][:3], one])), [steps, token, runs]),
            "the checkout takes what the caller says": (
                job(lambda it: it["steps"][0]["with"].update(ref="${{ inputs.merge }}")),
                [chosen],
            ),
            "it takes another commit": (
                job(lambda it: it["steps"][0]["with"].update(ref="${{ github.event.pull_request.head.sha }}")),
                [chosen],
            ),
            "the merge is asked of the server by its name": (
                job(lambda it: it["steps"][1].update(run='git fetch origin "$MERGE"\ngit checkout "$MERGE"\n')),
                [token, runs],
            ),
        }
        self.seen(copies)

    def test_a_copy_that_says_does_or_may_do_more_is_seen(self):
        steps, runs = "the steps are not those two", "something else runs"
        say, more = "the second step has a say", "it can do more than read"
        copies = {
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
            "a command of the commit runs first": (job(lambda it: it["steps"].insert(3, {"run": "npm ci"})), [runs]),
            "one runs after": (job(lambda it: it["steps"].append({"run": "npm ci"})), [runs]),
        }
        self.seen(copies)

    def test_nothing_else_runs_the_script_but_the_receipt_whose_proof_has_no_token(self):
        text = {path.name: path.read_text() for path in WORKFLOWS.glob("*.yml")}
        runs = {name: len(re.findall(r"run: .*ci-rattle\.sh", body)) for name, body in text.items()}
        self.assertEqual(
            {name: count for name, count in runs.items() if count}, {"gate-proof.yml": 2, "tested-receipt.yml": 1}
        )
        self.assertNotIn("ci-rattle.sh", (ROOT / "ci.json").read_text())
        job = workflow("tested-receipt")["jobs"]["proofs"]
        self.assertEqual(job["permissions"], {"contents": "read"})
        self.assertNotIn("env", job)
        # Which commit it takes, and that no step but that one has the token: test_ci_merged_commit.py.
        _, _, prove = job["steps"]
        # Without an argument it asks nobody: this run proves for itself.
        self.assertEqual(prove, {"name": "Prove the decisions", "run": "bash scripts/ci-rattle.sh"})


class PlaceTests(unittest.TestCase):
    def test_the_decisions_are_proved_on_the_commit_that_is_judged(self):
        # No condition and no producer before it: nothing leaves it out. It names no merge: the commit of the event is
        # taken.
        gate = callers()["gate"]
        self.assertEqual(
            gate, {"name": "gate-linux-proofs of ${{ github.sha }}", "permissions": READS, "uses": f"./{WORKFLOW}"}
        )
        # source: docs.github.com, "Events that trigger workflows", pull_request: GITHUB_SHA is the merge commit.
        self.assertEqual(sorted(on(workflow("gate"))), ["pull_request"])
        called = workflow("gate-proof")
        [(name, asked)] = on(called)["workflow_call"]["inputs"].items()
        self.assertEqual(
            (name, asked["type"], "required" in asked, "default" in asked), ("merge", "string", False, False)
        )
        commit, _, itself = called["jobs"]["proof"]["steps"][:3]
        # The commit of the run, and the whole of it. With its parents: main, the first of them, says whether the proof
        # was made before.
        self.assertEqual(commit["with"], {"fetch-depth": 2, "persist-credentials": False})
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

    def test_the_run_after_a_merge_finds_it_in_main_and_no_other_commit(self):
        """GitHub gives any commit that is asked by its name, that of a fork's pull request too."""
        with tempfile.TemporaryDirectory() as folder:
            server = Path(folder, "server")
            git(folder, "init", "--quiet", "--initial-branch=main", str(server))
            git(server, "config", "uploadpack.allowAnySHA1InWant", "true")

            def commit():
                git(server, "commit", "--quiet", "--allow-empty", "--message", "a commit")
                return git(server, "rev-parse", "HEAD").strip()

            _, before, began, merge, after = (commit() for _ in range(5))
            git(server, "checkout", "--quiet", "-B", "refs-of-a-pull-request")
            head = commit()
            git(server, "update-ref", "refs/pull/7/head", head)
            git(server, "checkout", "--quiet", "main")
            for asked, found in (
                (merge, merge),
                (after, after),
                (before, before),
                (head, None),
                ("refs/pull/7/head", None),
                ("refs-of-a-pull-request", None),
                ("f" * 40, None),
            ):
                with self.subTest(asked), tempfile.TemporaryDirectory() as work:
                    git(work, "init", "--quiet")
                    git(work, "remote", "add", "origin", f"file://{server}")
                    # What the checkout before it leaves.
                    git(work, "fetch", "--quiet", "--no-tags", "--depth=2", "origin", began)
                    git(work, "checkout", "--quiet", "--detach", began)
                    # Which has the program that starts git.
                    shutil.copytree(ROOT / "scripts/lib", Path(work, "scripts/lib"))
                    env = {**surroundings(), "MERGE": asked}
                    run = subprocess.run(
                        ["bash", "-eo", "pipefail", "-c", TAKES["run"]], cwd=work, env=env, capture_output=True
                    )
                    self.assertEqual(run.returncode == 0, found is not None, run.stderr)
                    self.assertEqual(git(work, "rev-parse", "HEAD").strip(), found or began)
                    if found:
                        # With its parents, as the proof asks for the first of them.
                        parent = git(server, "rev-parse", f"{found}^").strip()
                        self.assertEqual(git(work, "rev-parse", "HEAD^").strip(), parent)

    def test_a_workflow_gives_what_its_job_gives(self):
        outputs = on(workflow("gate-proof"))["workflow_call"]["outputs"]
        self.assertEqual(
            {name: it["value"] for name, it in outputs.items()},
            {name: f"${{{{ jobs.proof.outputs.{name} }}}}" for name in GIVES},
        )

    def test_the_gate_refuses_the_proof_of_another_commit(self):
        producers, checkout, refuse = workflow("gate")["jobs"]["gate-linux"]["steps"][:3]
        self.assertEqual((producers["name"], checkout["name"]), ("Require all producers", "Checkout"))
        self.assertEqual(
            refuse,
            {
                "name": "Refuse the proof of another commit",
                "env": {name: f"${{{{ needs.gate-linux-proofs.{it} }}}}" for name, it in PROOF.items()},
                "run": f"TESTED_COMMIT=$(git rev-parse HEAD) {STANDS}",
            },
        )
        with tempfile.TemporaryDirectory() as folder:
            shutil.copytree(SCRIPTS, Path(folder, "scripts"))
            git(folder, "init", "--quiet")
            commits = []
            for message in ("before", "judged"):
                git(folder, "commit", "--quiet", "--allow-empty", "--message", message)
                commits.append(git(folder, "rev-parse", "HEAD").strip())
            before, judged = commits
            for proved, status in ((judged, 0), (before, 1), ("", 1)):
                with self.subTest(proved):
                    self.assertEqual(self.ends(folder, refuse, PROOF_RESULT="success", PROVED_COMMIT=proved), status)

    def ends(self, folder, step, **env):
        env = {"PATH": os.environ["PATH"], **env}
        done = subprocess.run(["bash", "-eo", "pipefail", "-c", step["run"]], cwd=folder, env=env, capture_output=True)
        return done.returncode

    def test_main_proves_after_each_merge_and_tags_nothing_without(self):
        """A pull request is proved in the gate, and its Pipeline leaves the job out."""
        for name in ("pipeline", "pipeline-post-merge"):
            with self.subTest(name):
                job = callers()[name]
                self.assertEqual(job.pop("if", None), "github.event_name == 'push'" if name == "pipeline" else None)
                # What a push gave main is the commit of the run. After a merge that is the one before it.
                self.assertEqual(job.pop("with", None), None if name == "pipeline" else {"merge": TESTED})
                self.assertEqual(
                    job, {"name": "proofs", "needs": "contract", "permissions": READS, "uses": f"./{WORKFLOW}"}
                )

    def test_the_job_before_the_tags_asks_for_the_two_and_hands_over_what_it_checked_out(self):
        for name, event in (
            ("pipeline", " && github.event_name == 'push'"),
            ("pipeline-post-merge", " && needs.contract.result == 'success'"),
        ):
            with self.subTest(name):
                jobs = workflow(name)["jobs"]
                stands = jobs["proof-stands"]
                require, checkout, _, hand = stands.pop("steps")
                self.assertEqual(
                    stands,
                    {
                        "name": "proof of the tested commit",
                        "needs": ["contract", "proofs"],
                        # It runs when the proof failed, too, and says so.
                        "if": f"${{{{ !cancelled(){event} }}}}",
                        "runs-on": "ubuntu-latest",
                        "permissions": {"contents": "read"},
                        "outputs": {"silence": "${{ steps.silence.outputs.silence }}"},
                    },
                )
                # What it hands over is of the same checkout, and nobody has it when the proof is refused.
                self.assertEqual({*hand}, {"name", "id", "run"})
                # It asks for the two by a step of its own, which scripts/ci_job_retry.py knows by its name.
                needed = {"CONTRACT_RESULT": "contract", "PROOFS_RESULT": "proofs"}
                self.assertEqual(require["env"], {it: f"${{{{ needs.{job}.result }}}}" for it, job in needed.items()})
                for contract, proofs, status in (
                    ("success", "success", 0),
                    ("success", "cancelled", 1),
                    ("failure", "success", 1),
                    ("skipped", "skipped", 1),
                ):
                    env = {"CONTRACT_RESULT": contract, "PROOFS_RESULT": proofs}
                    self.assertEqual(self.ends(ROOT, require, **env), status, env)
                # The script is that of the run's own commit, one of main, whichever commit was tested.
                self.assertRegex(checkout["uses"], CHECKOUT)
                self.assertEqual(checkout["with"], {"persist-credentials": False, "sparse-checkout": "scripts"})

    def test_the_proof_that_main_tags_by_is_of_the_tested_commit(self):
        same = "a" * 40
        for name in ("pipeline", "pipeline-post-merge"):
            with self.subTest(name):
                refuse = workflow(name)["jobs"]["proof-stands"]["steps"][2]
                self.assertEqual(
                    refuse,
                    {
                        "name": "Refuse the proof of another commit",
                        "env": {it: f"${{{{ needs.proofs.{PROOF[it]} }}}}" for it in PROOF} | {"TESTED_COMMIT": TESTED},
                        "run": STANDS,
                    },
                )
                for result, proved, tested, status in (
                    ("success", same, same, 0),
                    ("failure", same, same, 1),
                    ("success", "b" * 40, same, 1),
                    ("success", "", "", 1),
                ):
                    env = {"PROOF_RESULT": result, "PROVED_COMMIT": proved, "TESTED_COMMIT": tested}
                    self.assertEqual(self.ends(ROOT, refuse, **env), status, env)

    def test_the_key_that_writes_on_main_is_in_the_job_that_waits_for_that_proof_and_has_no_file(self):
        for name in ("pipeline", "pipeline-post-merge"):
            with self.subTest(name):
                jobs = workflow(name)["jobs"]
                tag = jobs["tag"]
                self.assertIn("proof-stands", tag["needs"])
                self.assertIn("&& needs.proof-stands.result == 'success'", tag["if"])
                # No file of any commit is, but the program that says
                # what a silence is, which the job above took from main: test_ci_no_answer_of_a_step.py has the cases.
                self.assertEqual([it for it, job in jobs.items() if "secrets.RELEASE_TAG_SSH_KEY" in str(job)], ["tag"])
                self.assertEqual([step["uses"] for step in tag["steps"] if "uses" in step], [])
                self.assertEqual([step for step in tag["steps"] if "scripts/" in step.get("run", "")], [])

    def test_the_same_script_says_so_wherever_a_proof_lets_something_through(self):
        """Another comparison of the two would be a decision that nobody proved."""
        body = {path.name: path.read_text() for path in WORKFLOWS.glob("*.yml")}
        self.assertEqual(
            {name: text.count(STANDS) for name, text in body.items() if STANDS in text},
            {"gate.yml": 1, "pipeline.yml": 1, "pipeline-post-merge.yml": 1},
        )
        for name, text in body.items():
            self.assertNotRegex(text, r"(test|\[+) .*PROVED_COMMIT", name)
        # Each workflow that has the decisions proved lets something through by it. The receipt has no commit of its own
        # to compare: its job takes the tested commit, and proves what it took.
        self.assertEqual(sorted(callers()), ["gate", "pipeline", "pipeline-post-merge"])
        proves = [name for name, text in body.items() if WORKFLOW in text and name != Path(WORKFLOW).name]
        self.assertEqual(sorted(proves), ["gate.yml", "pipeline-post-merge.yml", "pipeline.yml"])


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

    MERGES = re.compile(
        r"pulls/.*/merge\b|\bgh pr\b.*\bmerge\b|\bpulls\.merge\b|auto-?merge|(merge|enqueue)PullRequest|merge_method"
        r"|/merges\b",
        re.IGNORECASE,
    )

    @classmethod
    def setUpClass(cls):
        folders = (ROOT / ".github", SCRIPTS)
        cls.files = [
            path
            for folder in folders
            for path in folder.rglob("*")
            if path.suffix in {".py", ".sh", ".mjs", ".yml"}
            and path.parent.name != "tests"
            and ".test." not in path.name
            if any(cls.MERGES.search(line.split("#")[0]) for line in path.read_text().splitlines())
        ]
        cls.merging = {
            f"{path.name}: {name}": job
            for path in WORKFLOWS.glob("*.yml")
            for name, job in yaml.safe_load(path.read_text())["jobs"].items()
            if any(re.search(rf"\b{re.escape(file.name)}\b", json.dumps(job)) for file in cls.files)
        }

    def test_each_way_to_ask_for_a_merge_is_seen(self):
        for asks in (
            'gh api --method PUT "repos/$GITHUB_REPOSITORY/pulls/$PR/merge"',
            "gh api -X PUT repos/a/b/pulls/7/merge",
            'f"/repos/{repository}/pulls/{number}/merge"',
            "gh pr merge 7 --squash",
            "gh pr merge --auto",
            "gh pr -R a/b merge 7",
            "gh api -X POST repos/a/b/merges",
            "github.rest.pulls.merge({",
            "merge_method",
            "mutation { mergePullRequest(",
            "enablePullRequestAutoMerge",
            "enqueuePullRequest",
        ):
            self.assertRegex(asks, self.MERGES)

    def test_two_merges_never_run_at_once(self):
        # One file asks GitHub for a merge, and one job runs it.
        self.assertEqual(self.files, [ROOT / ".github/claude-review/resolver.py"])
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
