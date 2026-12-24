"""A GitHub for scripts/ci_job_retry.py: runs, jobs, annotations, pull requests, issues, in the shape of the REST API.

It answers as `gh api` does: it applies the filters of the query, gives one page or, with --paginate, all of them, and
passes each through jq, the language of --jq. It keeps what it was asked, and what it was asked to start.
"""

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import sys
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import ci_job_retry as retry  # noqa: E402

REPO = "o/r"
NOW = datetime(2026, 12, 23, 12, 0, 0, tzinfo=timezone.utc)
HEAD, OLDER = "a" * 40, "b" * 40
FORK = {"head_repository": {"full_name": "someone/r"}}
NO_MACHINE = "The job was not acquired by Runner of type hosted even after multiple attempts"
LOST = "The hosted runner lost communication with the server. Anything in your workflow that terminates the runner"
# What GitHub wrote on the job 89662246301 of cdeust/ai-architect-mcp-codebase, 25 July 2026.
CUT = "GitHub Actions has encountered an internal error when running your job."
SESSION = "Claude session failure"
# What the steps of the jobs that GitHub lost from 24 November to 24 December 2026 wrote, in the three repositories.
SEEN = (
    "Docker pull failed with exit code 1",
    "could not fetch 889692fa0a302fd7b533c4a3da9d10af918aad9a from promisor remote\nunable to access "
    "'https://github.com/o/r/': Connection timed out after 300025 milliseconds",
    "Failed to CreateArtifact: Failed to make request after 5 attempts: Request timeout: /twirp/github.actions",
    "unable to access 'https://github.com/o/r/': Failed to connect to github.com port 443 after 19 ms: Couldn't "
    "connect to server",
    "unable to access 'https://github.com/o/r/': The requested URL returned error: 503",
)
DOWN = SEEN[-1]
# What GitHub answers to a search holds 1,000 results at most (retry.SEARCH).
RESULTS = 1000


def at(**ago):
    return (NOW - timedelta(**ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


def job(identity, name="gate-macos", conclusion="cancelled", runner=0, steps=0, note=NO_MACHINE, ended=6):
    return {"id": identity, "workflow_name": "gate", "name": name, "conclusion": conclusion, "runner_id": runner,
            "completed_at": at(minutes=ended), "note": note, "title": None,
            "steps": None if steps is None else [{"name": "Checkout", "conclusion": "success"}] * steps}


def ran(identity, name="gate-linux", conclusion="success", note=None, failed=None):
    """A job a machine ran, which failed at the steps of `failed` and skipped the one after them."""
    one = job(identity, name, conclusion, runner=7, steps=3, note=note)
    ends = [(step, "failure") for step in failed or ()] + [("Say what was judged", "skipped")]
    return {**one, "steps": one["steps"] + [{"name": step, "conclusion": end} for step, end in ends]}


def lost(identity, *failed, **changed):
    """A job whose machine GitHub lost, in the middle of a step: no step says that it failed."""
    return {**ran(identity, "unit", "failure", LOST, failed), **changed}


def failed_at(identity, *steps, **changed):
    """A job a machine ran, which failed at these steps and says nothing."""
    return {**ran(identity, "unit", "failure", failed=steps), **changed}


def unserved(identity, *steps, **changed):
    """A job that failed at these steps, the first because a service did not answer."""
    return failed_at(identity, *steps, **{"note": DOWN, **changed})


def silent(identity, word="RATE_LIMIT", title=SESSION, **changed):
    """A job whose session says why it failed, in one word."""
    one = ran(identity, "Claude review (1 of 1)", "failure", word, ["Claude review"])
    return {**one, "workflow_name": "PR Review", "title": title, **changed}


def judge(identity, name="gate-linux", failed=("Require all producers",), **changed):
    return {**ran(identity, name, "failure", failed=failed), **changed}


def run(identity, jobs, **changed):
    fields = {
        "id": identity, "event": "pull_request", "head_branch": "feat/x", "conclusion": "failure",
        "run_attempt": 1, "created_at": at(hours=1), "updated_at": at(minutes=5), "head_sha": HEAD,
        "head_repository": {"full_name": REPO}, "path": ".github/workflows/gate.yml", "display_title": "a change",
        "jobs": jobs,
    }
    return {**fields, **changed}


def on_main(identity, jobs, **changed):
    return run(identity, jobs, **{"event": "workflow_run", "head_branch": "main", **changed})


def review(identity, jobs, head=HEAD, **changed):
    """A run of the review of that head: GitHub files it under the default branch and its commit."""
    named = {"path": ".github/workflows/claude-review.yml", "display_title": f"PR Review feat/x {head}"}
    return on_main(identity, jobs, **{**named, "head_sha": OLDER, **changed})


def mention(identity, jobs, issue=9, **changed):
    """A run of a request to Claude, which its workflow names after the issue."""
    named = {"path": ".github/workflows/claude.yml", "display_title": f"Claude Code for #{issue}"}
    return on_main(identity, jobs, **{**named, "event": "issue_comment", **changed})


def pull(state="open", head=HEAD, **more):
    return {"number": 5, "state": state, "head": {"sha": head}, **more}


class GitHub:
    """The part of the REST API the program reads, and what it was asked to start."""

    def __init__(self, runs, pulls=(pull(),), swept=at(minutes=30), refused=(), filters=True, issues=()):
        self.runs, self.pulls, self.refused, self.filters = runs, pulls, refused, filters
        # The state of each issue, by its number.
        self.issues = dict(issues)
        self.sweeps = [{"created_at": at(minutes=1), "conclusion": "failure", "head_branch": "main"}]
        if swept:
            self.sweeps.append({"created_at": swept, "conclusion": "success", "head_branch": "main"})
        self.started, self.asked = [], []

    def __call__(self, args):
        self.asked.append(args[0].removeprefix(f"repos/{REPO}/"))
        url = urlsplit(self.asked[-1])
        path = url.path.split("/")
        if "--method" in args:
            return self.post("/".join(path), args)
        query = {name: values[-1] for name, values in parse_qs(url.query).items()}
        if path[0] == "issues" and path[2:] == []:
            return self.jq(args[args.index("--jq") + 1], self.issue(int(path[1])))
        key, rows = self.rows(path, query)
        size = int(query.get("per_page", 30))
        starts = range(0, max(len(rows[:RESULTS]), 1), size) if "--paginate" in args else [0]
        pages = [rows[start:start + size] for start in starts]
        answers = [{"total_count": len(rows), key: page} if key else page for page in pages]
        return "".join(self.jq(args[args.index("--jq") + 1], answer) for answer in answers)

    def issue(self, number):
        """An issue in its state, open in the repository that it was moved to, or the status of one that is gone."""
        state = self.issues[number]
        if isinstance(state, int):
            raise subprocess.CalledProcessError(1, "gh", stderr=f"gh: This issue was deleted (HTTP {state})\n")
        repo, state = (state, "open") if "/" in state else (REPO, state)
        return {"number": number, "state": state, "url": f"https://api.github.com/repos/{repo}/issues/{number}"}

    @staticmethod
    def jq(expression, answer):
        done = subprocess.run(["jq", "-c", expression], input=json.dumps(answer), text=True,
                              capture_output=True, check=True)
        return done.stdout

    def post(self, path, args):
        if args[1:] != ["--method", "POST"]:
            raise AssertionError(args)
        if path in self.refused:
            raise subprocess.CalledProcessError(1, "gh")
        self.started.append(path)
        return ""

    def rows(self, path, query):
        if path == ["actions", "workflows", "job-retry.yml", "runs"]:
            return "workflow_runs", self.search(self.sweeps, query, True)
        if path == ["actions", "runs"]:
            found = self.search(self.runs, query, self.filters)
            return "workflow_runs", [{k: v for k, v in one.items() if k not in ("jobs", "before")} for one in found]
        if path[:2] == ["actions", "runs"] and path[3:] == ["jobs"]:
            of = next(one for one in self.runs if one["id"] == int(path[2]))
            return "jobs", {"latest": [], "all": of.get("before", [])}[query["filter"]] + of["jobs"]
        if path[0] == "check-runs" and path[2:] == ["annotations"]:
            jobs = (one for held in self.runs for one in [*held.get("before", []), *held["jobs"]])
            of = next(one for one in jobs if one["id"] == int(path[1]))
            said = [(of["title"], of["note"])] if of["note"] else []
            return None, [{"path": ".github", "annotation_level": "notice", "title": title, "message": message}
                          for title, message in [*said, *of.get("more", ())]]
        if path[0] == "commits" and path[2:] == ["pulls"]:
            return None, list(self.pulls)
        raise AssertionError(path)

    @staticmethod
    def search(rows, query, filters):
        first, _, last = query.get("created", "..").partition("..")
        kept = [one for one in rows if first <= one["created_at"] and (not last or one["created_at"] <= last)]
        if not filters:
            return kept
        names = {"branch": "head_branch", "event": "event", "status": "conclusion"}
        asked = {names[name]: value for name, value in query.items() if name in names}
        return [one for one in kept if asked.items() <= one.items()]


class Machines(GitHub):
    """A GitHub that starts the job it is asked for: the next attempt holds that job as `later` says it
    ends, and a copy of each other one, with another id and without its annotations."""

    def __init__(self, one, later):
        super().__init__([one])
        self.later = later

    def post(self, path, args):
        super().post(path, args)
        one, identity = self.runs[0], int(path.split("/")[2])
        started = next(held for held in one["jobs"] if held["id"] == identity)
        one["before"] = [*one.get("before", []), *one["jobs"]]
        turn = 100 * one["run_attempt"]
        one["jobs"] = [self.later.pop(0) if held is started else {**held, "id": turn + held["id"], "note": None}
                       for held in one["jobs"]]
        one["run_attempt"] += 1
        one["conclusion"] = "failure" if any(held["conclusion"] != "success" for held in one["jobs"]) else "success"
        return ""


def swept(github, now=NOW):
    return [line for _, line in retry.sweep(github, REPO, now)]
