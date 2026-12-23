"""The resolver of pipeline-post-merge.yml, taken from its workflow, and a GitHub for it to read and to merge on."""

from pathlib import Path
import re
import textwrap
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
REPO = "cdeust/ai-architect-mcp-spec"
HEAD = "a" * 40
OLD_HEAD = "b" * 40
MERGED = "c" * 40
# What the gate proved: the merge of the head and of the main of that moment.
PROVED = "e" * 40
PR = 7
GATE_RUN = 500
REVIEW_RUN = 600
OLD_REVIEW_RUN = 590
SECURITY_RUN = 700


# What decides in the merge is what was judged, and what main has.
GIVEN = SimpleNamespace(is_judged=True, is_mains=True, old_rules=[], other_base="", why="")


def resolver(given=GIVEN):
    """The resolver, for which git says `given` of the merge; with None, it asks git."""
    text = (WORKFLOWS / "pipeline-post-merge.yml").read_text()
    source = text.split("          python3 -I - <<'PY'\n", 1)[1].split("\n          PY", 1)[0]
    namespace = {"__name__": "resolver_test"}
    exec(compile(textwrap.dedent(source), "trusted_resolver", "exec"), namespace)
    if given is not None:
        namespace["_merge_given"] = lambda *_: given
    return namespace


def gate_run(**changes):
    run = {
        "id": GATE_RUN,
        "run_attempt": 1,
        "name": "gate",
        "path": ".github/workflows/gate.yml",
        "event": "pull_request",
        "status": "completed",
        "conclusion": "success",
        "head_branch": "ci/change",
        "head_sha": HEAD,
        "head_repository": {"full_name": REPO},
        "pull_requests": [{"number": PR}],
    }
    return {**run, **changes}


def review_run(**changes):
    run = {
        "id": REVIEW_RUN,
        "run_attempt": 1,
        "name": "PR Review",
        "path": ".github/workflows/claude-review.yml",
        "event": "pull_request",
        "status": "completed",
        "conclusion": "success",
        "head_sha": HEAD,
        "head_repository": {"full_name": REPO},
    }
    return {**run, **changes}


def gate_jobs(linux="success", macos="success", proofs="success", head=HEAD, proved=PROVED):
    names = {"gate-linux": linux, "gate-macos": macos, f"gate-linux-proofs of {proved} / proof": proofs}
    return [
        {
            "id": number,
            "run_id": GATE_RUN,
            "run_attempt": 1,
            "head_sha": head,
            "name": name,
            "status": "completed",
            "conclusion": conclusion,
        }
        for number, (name, conclusion) in enumerate(names.items(), 1)
    ]


def comment(verdict, run_id=REVIEW_RUN, login="claude[bot]", kind="Bot", updated="2026-11-30T10:00:00Z", link=True):
    lines = ["Review done.", ""]
    if link:
        lines.append(f"[View job run](https://github.com/{REPO}/actions/runs/{run_id})")
    lines.append(f"Verdict: {verdict}")
    return {"user": {"login": login, "type": kind}, "body": "\n".join(lines), "updated_at": updated}


class FakeGitHub:
    """The GitHub the resolver reads: one pull request, its gate run, its review runs."""

    def __init__(
        self,
        *,
        jobs=None,
        reviews=None,
        reviewed=(REVIEW_RUN,),
        comments=(),
        labels=(),
        gate_runs=None,
        files=("packages/core/src/a.ts",),
        threads=((),),
        head=HEAD,
    ):
        self.jobs = gate_jobs(head=head) if jobs is None else jobs
        self.reviews = [review_run(head_sha=head)] if reviews is None else reviews
        self.reviewed = set(reviewed)
        self.comments = list(comments)
        self.gate_runs = [gate_run(head_sha=head)] if gate_runs is None else gate_runs
        self.pr = {
            "number": PR,
            "state": "open",
            "draft": False,
            "merged": False,
            "title": "ci: a change",
            "labels": [{"name": name} for name in labels],
            "user": {"login": "cdeust", "type": "User"},
            "head": {"sha": head, "repo": {"full_name": REPO}},
            "base": {"ref": "main", "repo": {"full_name": REPO}},
            "changed_files": len(files),
        }
        self.files = list(files)
        self.threads = threads  # one tuple of review threads per page
        self.writes = []

    def request(self, method, path, body=None):
        prefix = f"/repos/{REPO}"
        if method == "PUT" and path == f"{prefix}/pulls/{PR}/merge":
            self.writes.append((method, path, body))
            self.pr.update(merged=True, merge_commit_sha=MERGED)
            return {"merged": True, "sha": MERGED}
        if method == "GET" and path == f"{prefix}/pulls/{PR}":
            return dict(self.pr)
        if (method, path) == ("POST", "/graphql"):
            return self.page_of_threads(body["variables"])
        match = re.fullmatch(re.escape(prefix) + r"/actions/runs/(\d+)", path)
        if method == "GET" and match:
            return next(run for run in self.gate_runs if run["id"] == int(match[1]))
        raise AssertionError(f"unexpected request {method} {path}")

    def page_of_threads(self, variables):
        owner, name = REPO.split("/")
        assert variables == {**variables, "owner": owner, "name": name, "number": PR}
        page = int(variables["after"] or 0)
        more = page + 1 < len(self.threads)
        return {
            "data": {
                "repository": {
                    "pullRequest": {
                        "reviewThreads": {
                            "pageInfo": {"hasNextPage": more, "endCursor": str(page + 1) if more else None},
                            "nodes": list(self.threads[page]),
                        }
                    }
                }
            }
        }

    def records(self, path, key=None):
        prefix = f"/repos/{REPO}"
        if path.startswith(f"{prefix}/actions/workflows/gate.yml/runs?"):
            return [run for run in self.gate_runs if run["conclusion"] == "success"]
        if path.startswith(f"{prefix}/actions/workflows/claude-review.yml/runs?"):
            return self.reviews
        if path == f"{prefix}/actions/runs/{GATE_RUN}/jobs?filter=all":
            return self.jobs
        match = re.fullmatch(re.escape(prefix) + r"/actions/runs/(\d+)/jobs", path)
        if match:
            outcome = "success" if int(match[1]) in self.reviewed else "skipped"
            return [{"name": "Claude review", "steps": [{"name": "PR Review", "conclusion": outcome}]}]
        if path == f"{prefix}/issues/{PR}/comments":
            return self.comments
        if path == f"{prefix}/pulls/{PR}/files":
            return [{"filename": name} for name in self.files]
        raise AssertionError(f"unexpected records {path}")


def thread(association="OWNER", resolved=False, path="scripts/a.py", line=12):
    """A review thread as GraphQL answers it; `line` is None once its code has moved."""
    return {
        "isResolved": resolved,
        "path": path,
        "line": line,
        "comments": {"nodes": [{"authorAssociation": association}]},
    }


def event(source):
    return {"repository": {"full_name": REPO}, "workflow_run": source}
