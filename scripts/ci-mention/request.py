"""Resolve an owner mention and publish its patch without checking out candidate code."""
from contextlib import contextmanager
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unicodedata
from urllib.parse import urlencode
from urllib.request import Request, urlopen


def request(url, token, method="GET", data=None):
    body = None if data is None else json.dumps(data).encode()
    req = Request(url, body, {"Authorization": f"Bearer {token}",
                              "Content-Type": "application/json"}, method=method)
    with urlopen(req, timeout=30) as response:
        raw = response.read()
        return json.loads(raw) if raw else None


@contextmanager
def installation_token():
    # Same audience, endpoint and installation permissions as the previously pinned
    # anthropics/claude-code-action f431ada, src/github/token.ts. App-authored
    # pushes trigger the normal PR checks. Keep this credential in this process.
    url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"]
    url += ("&" if "?" in url else "?") + urlencode({"audience": "claude-code-github-action"})
    oidc = request(url, os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"])["value"]
    result = request("https://api.anthropic.com/api/github/github-app-token-exchange", oidc,
                     "POST", {"permissions": {"contents": "write", "issues": "write",
                                              "pull_requests": "write"}})
    token = result.get("token") or result["app_token"]
    print(f"::add-mask::{token}", flush=True)
    try:
        yield token
    finally:
        request("https://api.github.com/installation/token", token, "DELETE")


@dataclass(frozen=True)
class Target:
    branch: str
    revision: str
    base: str
    pull_request: bool


def target(event, repository, sha, run, get):
    owner = event["repository"]["owner"]["login"]
    issue = event["issue"]
    if (event["repository"]["full_name"] != repository or event["sender"]["login"] != owner
            or issue["user"]["login"] != owner or issue["state"] != "open"):
        raise ValueError("Owner request is no longer eligible")
    number = int(issue["number"])
    base = event["repository"]["default_branch"]
    if issue.get("pull_request"):
        pr = get(f"pulls/{number}")
        # A deleted fork leaves head.repo null: refuse, do not crash.
        if (pr["state"] != "open" or (pr["head"].get("repo") or {}).get("full_name") != repository
                or (pr["base"].get("repo") or {}).get("full_name") != repository
                or pr["head"]["ref"] in (base, pr["base"]["repo"]["default_branch"])):
            raise ValueError("Publication requires an open, same-repository non-default branch")
        branch, sha = pr["head"]["ref"], pr["head"]["sha"]
    else:
        branch = f"claude/issue-{number}-{int(run)}"
    if branch == base or branch.startswith("refs/"):
        raise ValueError("Publication requires a non-default branch")
    if not re.fullmatch("[0-9a-f]{40}", sha):
        raise ValueError("Invalid target revision")
    subprocess.run(["git", "check-ref-format", "--branch", branch], check=True,
                   stdout=subprocess.DEVNULL)
    return Target(branch, sha, base, bool(issue.get("pull_request")))


def apply_patch(store, revision, patch, git_env):
    def git(*args, **options):
        return subprocess.run(["git", "--git-dir", str(store), "-c", "core.hooksPath=/dev/null",
                               *args], env=git_env, check=True, capture_output=True, **options).stdout
    git("read-tree", revision)
    git("apply", "--cached", "--binary", "--whitespace=nowarn", "-", input=patch)
    tree = git("write-tree").decode().strip()
    return git("commit-tree", tree, "-p", revision, "-m", "Apply owner-requested Claude changes").decode().strip()


# The previous action passed the owner's comments to the model
# (include_comments_by_actor: repository owner). Only the owner's comments posted
# before the request, and not edited since, are kept, newest last, so a request can
# refer to the discussion above it. GitHub comment IDs grow with creation, so "before"
# is decided by ID, not by a timestamp that two comments can share. An `issues`
# event (opened, assigned) has no triggering comment: its request is the issue
# itself, and no comment is passed.
THREAD_COMMENTS = 50


def owner_thread(event, api):
    trigger = event.get("comment")
    if not trigger:
        return []
    owner = event["repository"]["owner"]["login"]
    comments, page = [], 1
    while True:
        rows = api(f"issues/{int(event['issue']['number'])}/comments?per_page=100&page={page}")
        comments += [{"created_at": row["created_at"], "body": row.get("body") or ""} for row in rows
                     if (row.get("user") or {}).get("login") == owner      # a deleted account is null
                     and int(row["id"]) < int(trigger["id"])
                     and (row.get("updated_at") or row["created_at"]) <= trigger["created_at"]]
        if len(rows) < 100:
            return comments[-THREAD_COMMENTS:]
        page += 1


# A run link of GitHub Actions, as the merge resolver reads one (.github/claude-review/receipt.py,
# final_verdict), with or without its scheme, in any case.
RUN_LINK = re.compile(r"(?:https?://)?(?:www\.)?github\.com/[^\s/()]+/[^\s/()]+/actions/runs/([0-9]+)",
                      re.IGNORECASE)
VERDICT_LINE = re.compile(r"^\W*verdict\s*:", re.IGNORECASE)


def neutralise(answer):
    """The answer with nothing the merge resolver could read as a review verdict.

    The answer is posted as claude[bot], the account whose `Verdict:` line, after a
    link to a review run, decides a merge. As .github/claude-security-review/publish.py
    does for its comment: format characters are dropped and compatibility forms folded
    (a zero-width character cannot hide a word), every run link becomes plain text
    naming the run, and a line that starts with `Verdict:` becomes one code span, which
    begins with a backtick. Everything else of the answer is kept.
    """
    text = unicodedata.normalize("NFKC", "".join(c for c in answer if unicodedata.category(c) != "Cf"))
    text = RUN_LINK.sub(lambda match: f"Actions run {match.group(1)}", text)
    return "\n".join("`" + line.replace("`", "'") + "`" if VERDICT_LINE.match(line) else line
                     for line in text.split("\n"))


def publish(event, repository, token, candidate, api, scratch):
    revision = os.environ["BASE_SHA"]
    if candidate.branch != os.environ["EXPECTED_BRANCH"] or not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("The target changed during preparation")
    if api(f"issues/{int(event['issue']['number'])}")["state"] != "open":
        raise ValueError("The request was closed during preparation")
    proposal = scratch / "proposal"
    patch = (proposal / "change.patch").read_bytes()
    answer = neutralise((proposal / "answer.md").read_text()).strip()
    number = int(event["issue"]["number"])
    if patch:
        # Only a bare object store is used on the write-capable runner. The index
        # receives patch bytes. No file or hook from the candidate runs here.
        with tempfile.TemporaryDirectory(dir=scratch) as store:
            subprocess.run(["git", "init", "--bare", "--quiet", store], check=True)
            repo_url = f"https://github.com/{repository}.git"
            env = {**os.environ, "GH_TOKEN": token, "GIT_CONFIG_NOSYSTEM": "1",
                   "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_COUNT": "1",
                   "GIT_CONFIG_KEY_0": "credential.https://github.com.helper",
                   "GIT_CONFIG_VALUE_0": "!gh auth git-credential",
                   "GIT_AUTHOR_NAME": "Claude", "GIT_COMMITTER_NAME": "Claude",
                   "GIT_AUTHOR_EMAIL": "claude[bot]@users.noreply.github.com",
                   "GIT_COMMITTER_EMAIL": "claude[bot]@users.noreply.github.com"}
            timestamp = event.get("comment", event["issue"])["created_at"]
            env.update(GIT_AUTHOR_DATE=timestamp, GIT_COMMITTER_DATE=timestamp)
            git = ["git", "--git-dir", store]
            subprocess.run([*git, "fetch", "--no-tags", "--depth=1", repo_url,
                            revision], check=True, env=env)
            commit = apply_patch(store, revision, patch, env)
            if candidate.revision not in {revision, commit}:
                raise ValueError("The target advanced during preparation")
            subprocess.run([*git, "push", repo_url, f"{commit}:refs/heads/{candidate.branch}"],
                           env=env, check=True)
        if not candidate.pull_request:
            query = urlencode({"state": "all", "head": f"{repository.split('/')[0]}:{candidate.branch}",
                               "base": candidate.base})
            existing = api("pulls?" + query)
            pr = existing[0] if existing else api("pulls", "POST", {"head": candidate.branch, "base": candidate.base,
                     "title": event["issue"]["title"], "body": f"Requested in #{number}.",
                     "draft": True})
            answer += f"\n\nDraft pull request: {pr['html_url']}"
    elif candidate.revision != revision:
        raise ValueError("The target advanced during preparation")
    if answer:
        marker = f"<!-- owner-mention-run {int(os.environ['GITHUB_RUN_ID'])} -->"
        path = f"issues/{number}/comments"
        page = 1
        while True:
            comments = api(f"{path}?per_page=100&page={page}")
            if any((comment.get("user") or {}).get("login") == "claude[bot]" and
                   (comment.get("body") or "").endswith(marker) for comment in comments):
                return
            if len(comments) < 100:
                break
            page += 1
        api(path, "POST", {"body": answer + "\n\n" + marker})


def main(mode):
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    repository = os.environ["GITHUB_REPOSITORY"]

    def run(token):
        def api(path, method="GET", body=None):
            return request(f"https://api.github.com/repos/{repository}/{path}", token, method, body)
        candidate = target(event, repository, os.environ["GITHUB_SHA"], os.environ["GITHUB_RUN_ID"], api)
        if mode == "publish":
            publish(event, repository, token, candidate, api, Path(os.environ["RUNNER_TEMP"]))
        else:
            thread = Path(os.environ["RUNNER_TEMP"]) / "owner-thread.json"
            thread.write_text(json.dumps(owner_thread(event, api)))
            with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                print(f"revision={candidate.revision}", file=output)
                print(f"branch={candidate.branch}", file=output)

    if mode == "resolve":
        run(os.environ["GH_TOKEN"])
    elif mode == "publish":
        with installation_token() as token:
            run(token)
    else:
        raise ValueError(mode)


if __name__ == "__main__":
    main(sys.argv[1])
