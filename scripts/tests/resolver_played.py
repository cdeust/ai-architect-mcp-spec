"""The resolver of pipeline-post-merge.yml (.github/claude-review/resolver.py), and a GitHub for it to read and to merge
on."""

from contextlib import nullcontext
import importlib.util
from pathlib import Path
import re
import sys
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
RESOLVER = ROOT / ".github/claude-review"
REPO = "cdeust/ai-architect-mcp-spec"
HEAD = "a" * 40
OLD_HEAD = "b" * 40
MERGED = "c" * 40
# What the gate proved: the merge of the head and of the main of that moment.
PROVED = "e" * 40
# Where the change of the head starts.
START = "d" * 40
BRANCH = "ci/change"
PR = 7
GATE_RUN = 500
REVIEW_RUN = 600
# That of the resolver itself.
RESOLVER_RUN = "900"
# What GitHub says of a pull request that a job merged.
MADE = {
    "state": "closed",
    "merged": True,
    "merged_at": "2026-12-24T02:05:50Z",
    "merged_by": {"login": "github-actions[bot]"},
    "merge_commit_sha": MERGED,
}


def given(**changes):
    """What git says of a merge. Unless `changes` say otherwise, it holds nothing: what decides is what was judged, and
    what main has."""
    files = ["packages/core/src/a.ts"]
    nothing = {"files": files, "judged_files": files, "old_rules": [], "other_base": "", "why": ""}
    return SimpleNamespace(**{"is_judged": True, "is_mains": True, **nothing, **changes})


class Played:
    """The names of the resolver, whatever the file that has them. One that is given another value has it in each file
    that uses it."""

    def __init__(self, modules):
        self.modules = modules

    def having(self, name):
        found = [module for module in self.modules if name in vars(module)]
        if not found:
            raise KeyError(name)
        return found

    def __getitem__(self, name):
        return vars(self.having(name)[0])[name]

    def __setitem__(self, name, value):
        for module in self.having(name):
            setattr(module, name, value)

    def update(self, **values):
        for name, value in values.items():
            self[name] = value

    def source(self):
        return "\n".join(Path(module.__file__).read_text() for module in self.modules)


class PlayedGit:
    """What git says, without a repository. `says` is of a merge, `starts` where the change of the head starts, and each
    can be a function that gives it."""

    def __init__(self, says=given(), start=START):
        self.says, self.starts = says, start

    def files(self):
        return self.merge().files

    def merge(self):
        return self.says() if callable(self.says) else self.says

    def start(self):
        return self.starts() if callable(self.starts) else self.starts


def resolver(says=given()):
    """The resolver, loaded anew, for which git says this of the merge; with None, it asks git."""
    # Its own first: another file can have a name of it too, such as `main`.
    names = ["resolver", *(path.stem for path in RESOLVER.glob("*_*.py")), "ci_review_runs"]
    before = {name: sys.modules.pop(name) for name in names if name in sys.modules}
    finders = list(sys.meta_path)
    try:
        spec = importlib.util.spec_from_file_location("resolver", RESOLVER / "resolver.py")
        sys.modules["resolver"] = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(sys.modules["resolver"])
        played = Played([sys.modules[name] for name in names])
    finally:
        # It gives Python the modules beside it as long as it is there.
        sys.meta_path[:] = finders
        for name in names:
            sys.modules.pop(name, None)
        sys.modules.update(before)
    if says is not None:
        played["repository_of"] = lambda url: nullcontext()
        played["Git"] = lambda *_: PlayedGit(says)
    return played


def attempt(number=1):
    """Which attempt of its run the resolver is in."""
    return SimpleNamespace(run=RESOLVER_RUN, number=number)


def called(commit, *files, ref=f"refs/pull/{PR}/merge"):
    """What GitHub keeps of the workflows that a run called with `./`: each file, at the commit of the run."""
    path = f"{REPO}/.github/workflows/"
    return [{"path": f"{path}{file}@{commit}", "sha": commit, "ref": ref} for file in files]


def gate_run(judged=PROVED, **changes):
    run = {
        "id": GATE_RUN,
        "run_attempt": 1,
        "name": "gate",
        "path": ".github/workflows/gate.yml",
        "event": "pull_request",
        "status": "completed",
        "conclusion": "success",
        "head_branch": BRANCH,
        "head_sha": HEAD,
        "head_repository": {"full_name": REPO},
        "referenced_workflows": called(judged, "gate-lane.yml", "gate-proof.yml"),
    }
    return {**run, **changes}


def review_run(run_id=REVIEW_RUN, head=HEAD, branch=BRANCH, **changes):
    """A run of the file of main. GitHub files it under main and its commit; its title says what it reviews."""
    title = f"PR Review {branch} {head}"
    run = {
        "id": run_id,
        "run_attempt": 1,
        "name": title,
        "display_title": title,
        "path": ".github/workflows/claude-review.yml",
        "event": "workflow_run",
        "status": "completed",
        "conclusion": "success",
        "head_branch": "main",
        "head_sha": "f" * 40,
        "head_repository": {"full_name": REPO},
        "run_started_at": f"2026-12-02T00:{run_id // 60 % 60:02d}:{run_id % 60:02d}Z",
    }
    return {**run, **changes}


def request_run(run_id, **changes):
    """A run of claude-review-request.yml. GitHub files it under the pull request."""
    run = {
        "id": run_id,
        "run_attempt": 1,
        "event": "pull_request",
        "status": "completed",
        "head_sha": HEAD,
        "head_branch": BRANCH,
        "head_repository": {"full_name": REPO},
        "run_started_at": f"2026-12-02T01:{run_id // 60 % 60:02d}:{run_id % 60:02d}Z",
    }
    return {**run, **changes}


# GitHub leaves the name of a job that it skips as it is written.
VERDICT_AS_WRITTEN = "Claude review verdict of the diff from ${{ needs.input.outputs.base }}"


def review_job(name, conclusion="success", attempt=1, **more):
    return {"name": name, "conclusion": conclusion, "run_attempt": attempt, "steps": [], **more}


def passed_over(attempt=1):
    """The jobs of a run whose budget admits no review: past the cap, or a head that has its review."""
    names = (
        "Claude review input",
        "Claude review (${{ matrix.part }} of ${{ strategy.job-total }})",
        VERDICT_AS_WRITTEN,
    )
    return [
        review_job("Claude review budget", attempt=attempt),
        *(review_job(name, "skipped", attempt) for name in names),
    ]


def verdict_job(*said, attempt=1, base=START, name=None):
    """The last job of a review whose steps ended in success for the verdicts said, and were skipped for others."""
    steps = [{"name": "Publish the review", "conclusion": "success"}]
    for word in ("approve", "block"):
        steps.append({"name": f"Verdict {word}", "conclusion": "success" if word in said else "skipped"})
    name = name or VERDICT_AS_WRITTEN.replace("${{ needs.input.outputs.base }}", base)
    return review_job(name, attempt=attempt, steps=steps)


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


# The machine of a job that none took, as GitHub gives it.
WAITED = 0
# How the step that merges can end, beside what GitHub writes of one that did: its machine was lost while it ran, or the
# job did not come to it.
LOST, NEVER = None, "never"


def steps_of(start, end, came_to):
    """The steps of a job that merges, as GitHub gives them."""
    ran = {"status": "completed", "conclusion": came_to, "started_at": start, "completed_at": end}
    lost = {"status": "in_progress", "conclusion": None, "started_at": start, "completed_at": None}
    to_come = {"status": "pending", "conclusion": None, "started_at": None, "completed_at": None}
    merging = {LOST: lost, NEVER: to_come}.get(came_to, ran)
    checkout = lost if came_to == NEVER else {**ran, "conclusion": "success"}
    after = to_come if came_to in (LOST, NEVER) else {**ran, "conclusion": "success"}
    names = "Checkout the resolver from the default branch", "Resolve protected merge", "Complete job"
    return [{"name": name, **how} for name, how in zip(names, (checkout, merging, after))]


THREADS = (
    "query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { "
    "pullRequest(number: $number) { reviewThreads(first: 100, after: $after) { pageInfo { hasNextPage endCursor } "
    "nodes { isResolved path line comments(first: 1) { nodes { authorAssociation } } } } } } }"
)


class FakeGitHub:
    """The GitHub the resolver reads: one pull request, the runs of its gate and of its Pipeline, and those of its
    reviews.

    `jobs_of` are the jobs of each review by its run, an approval of the head unless it says otherwise; `left` the name
    of the artifact that each one left, `started` when an attempt that is not the last of its run did, and `requests`
    the runs that asked for a review. `spans` are when the job that merges ran in each attempt of the resolver's run
    before this one, None if it had no such job and WAITED after the two times if no machine took it; `notes` the
    annotations of that job in each of them, as title and message; `ends` how its step that merges ended, in failure if
    it wrote one and with its machine lost if it did not, when nothing else is said; and `fails` what a request ends
    with. A list of comments is not there: nothing of the resolver may read one."""

    def __init__(
        self,
        *,
        jobs=None,
        reviews=None,
        jobs_of=None,
        left=None,
        started=None,
        requests=(),
        start=START,
        labels=(),
        gate_runs=None,
        threads=((),),
        head=HEAD,
        judged=PROVED,
        pushes=(),
        pulls=None,
    ):
        self.jobs = gate_jobs(head=head, proved=judged) if jobs is None else jobs
        self.gate_runs = [gate_run(judged, head_sha=head)] if gate_runs is None else gate_runs
        self.reviews = {run["id"]: run for run in ([review_run(head=head)] if reviews is None else reviews)}
        approved = [verdict_job("approve", base=start)]
        self.jobs_of = {**dict.fromkeys(self.reviews, approved), **(jobs_of or {})}
        self.left = {**dict.fromkeys(self.reviews, f"claude-review-of-{PR}"), **(left or {})}
        self.started, self.requests = started or {}, list(requests)
        self.pr = {
            "number": PR,
            "state": "open",
            "draft": False,
            "merged": False,
            "merged_at": None,
            "merged_by": None,
            "merge_commit_sha": None,
            "title": "ci: a change",
            "labels": [{"name": name} for name in labels],
            "user": {"login": "cdeust", "type": "User"},
            "head": {"ref": BRANCH, "sha": head, "repo": {"full_name": REPO}},
            "base": {"ref": "main", "repo": {"full_name": REPO}},
        }
        self.threads = threads  # one tuple of review threads per page
        self.pushes, self.pulls = list(pushes), pulls
        self.writes, self.asked = [], []
        self.spans, self.fails, self.notes, self.ends = [], {}, {}, {}

    def request(self, method, path, body=None):
        self.asked.append(path)
        if (method, path) in self.fails:
            raise self.fails[method, path]
        prefix = f"/repos/{REPO}"
        if method == "PUT" and path == f"{prefix}/pulls/{PR}/merge":
            self.writes.append((method, path, body))
            self.pr.update(MADE)
            return {"merged": True, "sha": MERGED}
        match = re.fullmatch(re.escape(prefix) + r"/pulls/(\d+)", path)
        if method == "GET" and match:
            [pr] = [pr for pr in [self.pr, *self.all_pulls()] if pr["number"] == int(match[1])][:1]
            return dict(pr)
        if (method, path) == ("POST", "/graphql"):
            # GitHub gives what the query names, and nothing else.
            assert " ".join(body["query"].split()) == THREADS, body["query"]
            return self.page_of_threads(body["variables"])
        match = re.fullmatch(re.escape(prefix) + r"/actions/runs/(\d+)(?:/attempts/(\d+))?", path)
        if method == "GET" and match and match[2]:
            return {"run_started_at": self.started[int(match[1]), int(match[2])]}
        if method == "GET" and match:
            runs = {run["id"]: run for run in self.gate_runs}
            return {**runs, **self.reviews}[int(match[1])]
        raise AssertionError(f"unexpected request {method} {path}")

    @staticmethod
    def named(head):
        """A head as GitHub is asked for it: the owner of its repository and its branch."""
        return f"{(head['repo'] or {'full_name': '/'})['full_name'].split('/')[0]}:{head['ref']}"

    def all_pulls(self):
        return [self.pr] if self.pulls is None else self.pulls

    def resolver_jobs(self):
        """The jobs of each attempt of the resolver's run. Those that need the one that merges began since."""
        began, late, now = "2026-12-24T01:00:00Z", "2026-12-25T00:00:00Z", len(self.spans) + 1
        rows = [("pipeline / resolve", now, began, late, 7, 700 + now, steps_of(began, late, LOST))]
        for number, span in enumerate(self.spans, 1):
            if span:
                start, end, runner = (*span, 7)[:3]
                came_to = self.ends.get(number, "failure" if number in self.notes else LOST)
                steps = steps_of(start, end, came_to) if runner else []
                rows += [("pipeline / resolve", number, start, end, runner, 700 + number, steps)]
                rows += [("pipeline / contract", number, end, late, 8, 1, steps_of(end, late, LOST))]
        named = ("name", "run_attempt", "started_at", "completed_at", "runner_id", "id", "steps")
        return [dict(zip(named, row)) for row in rows]

    def notes_of(self, job):
        """What GitHub keeps of the lines that this job wrote: it had a machine, in an earlier attempt."""
        number = job - 700
        assert number <= len(self.spans) and self.spans[number - 1][2:] in ((), (7,)), "no job of an earlier attempt"
        # The machine sends the first ten notices of a step, and no later one.
        return [{"title": title, "message": message} for title, message in self.notes.get(number, ())[:10]]

    def commits_of_main(self, since):
        """The merges that main got since then, the last one first. The commit of a merge is made a second before the
        pull request says that it was merged."""
        made = {}
        for pr in self.all_pulls():
            if pr["merged_at"] and pr["base"]["ref"] == "main":
                at = pr["merged_at"]
                made[pr["merge_commit_sha"]] = f"{at[:-3]}{int(at[-3:-1]) - 1:02}Z"
        return [
            {"sha": sha, "commit": {"committer": {"date": at}, "author": {"date": "2026-12-01T00:00:00Z"}}}
            for sha, at in sorted(made.items(), key=lambda one: one[1], reverse=True)
            if at >= since
        ]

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
        """The rows of a list, read once and one by one, as GitHub.records gives them. GitHub puts those of the actions
        under a name, and the others in a list alone."""
        name = {"runs": "workflow_runs", "jobs": "jobs", "artifacts": "artifacts"}
        assert key == name.get(urlsplit(path).path.split("/")[-1]), f"{path} has no list under {key}"
        yield from self.rows_of(path)

    def rows_of(self, path):
        self.asked.append(path)
        prefix = f"/repos/{REPO}"
        url = urlsplit(path)
        asked = {name: values[0] for name, values in parse_qs(url.query).items()}
        if url.path in (f"{prefix}/actions/workflows/{file}/runs" for file in ("gate.yml", "pipeline.yml")) and (
            asked.get("event") == "pull_request"
        ):
            assert asked.keys() == {"head_sha", "event"}, asked
            asked["path"] = f".github/workflows/{url.path.split('/')[-2]}"
            return [run for run in self.gate_runs if asked.items() <= run.items()]
        if path == f"{prefix}/actions/runs/{RESOLVER_RUN}/jobs?filter=all":
            return self.resolver_jobs()
        if match := re.fullmatch(re.escape(prefix) + r"/check-runs/(\d+)/annotations", path):
            return self.notes_of(int(match[1]))
        if url.path == f"{prefix}/actions/workflows/claude-review-request.yml/runs":
            assert asked == {"event": "pull_request", "head_sha": self.pr["head"]["sha"]}
            return self.requests
        if url.path == f"{prefix}/actions/artifacts":
            return [{"workflow_run": {"id": one}} for one, name in self.left.items() if name == asked["name"]]
        if path == f"{prefix}/actions/runs/{GATE_RUN}/jobs?filter=all":
            return self.jobs
        match = re.fullmatch(re.escape(prefix) + r"/actions/runs/(\d+)/jobs\?filter=all", path)
        if match:
            return self.jobs_of[int(match[1])]
        if url.path == f"{prefix}/pulls":
            assert asked.keys() == {"state", "base", "head"} and asked["state"] == "open", asked
            return [
                pr
                for pr in self.all_pulls()
                if (pr["state"], pr["base"]["ref"], self.named(pr["head"])) == ("open", asked["base"], asked["head"])
            ]
        if match := re.fullmatch(re.escape(prefix) + r"/commits/([0-9a-f]{40})/pulls", path):
            # Those that have the commit, their head or under it, but none that was closed without a merge. A list does
            # not say who merged.
            return [
                {name: value for name, value in pr.items() if name not in ("merged", "merged_by")}
                for pr in self.all_pulls()
                if match[1] in (pr["head"]["sha"], pr["merge_commit_sha"], *pr.get("under", ()))
                and (pr["state"] == "open" or pr["merged_at"])
            ]
        if url.path == f"{prefix}/commits":
            assert asked.keys() == {"sha", "since"} and asked["sha"] == "main", asked
            return self.commits_of_main(asked["since"])
        if path == f"{prefix}/actions/workflows/pipeline.yml/runs?event=push&head_sha={MERGED}":
            return self.pushes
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
