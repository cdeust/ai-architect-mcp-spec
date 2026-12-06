#!/usr/bin/env python3
"""Read the published receipt of a Claude review; never post or run PR code.

Source: GitHub REST list-issue-comments (per_page <= 100). The receipt uses
the bot author and one of the resolver's two accepted formats. Comment IDs
and update timestamps distinguish a new receipt from one seen before. The
historical listing budget is three reads ten seconds apart (#361); each gh
pagination has a 60-second wall-clock limit, including all pages.
"""

import json
import os
import re
import subprocess
import sys
import time

STAMP = r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z"
READS = 3
WAIT_SECONDS = 10
GH_TIMEOUT = 60


def final_verdict(body, repository, ids):
    """The verdict of a review comment, or None.

    claude-review.yml's prompt ends the tracking comment with exactly two
    lines: the link of its own run, `[View job run](https://github.com/
    <repository>/actions/runs/<id>)`, then `Verdict: approve` or `Verdict:
    block` (as architect-os's prompt prescribes). The action can replace the
    footer link with its own completion header. In either form the link
    names this repository and a review run of this head, and no line before
    the last holds `Verdict:` anywhere (a quoted `> Verdict: block` included).
    """
    lines = [line.rstrip() for line in body.rstrip().splitlines()]
    if len(lines) < 2:
        return None
    runs = re.escape(repository) + r"/actions/runs/([0-9]+)\)"
    link = re.fullmatch(r"\[View job run\]\(https://github\.com/" + runs, lines[-2])
    # When the review ends, claude-code-action rewrites the tracking comment: its first line becomes
    # "**Claude finished …** —— [View job](<run link>)" and the model's "[View job run](…)" line is
    # dropped (PR #423, comment 7324370210: written at 20:18:10, gone at 20:18:18). That header is
    # written by the action of this run, not by the model, so its run id stands for the link.
    if link is None:
        link = re.fullmatch(
            r"\*\*Claude finished [^\n]*\*\* —— \[View job\]\(https://github\.com/" + runs,
            lines[0],
        )
    verdict = re.fullmatch(r"Verdict: (approve|block)", lines[-1])
    if link is None or verdict is None or link.group(1) not in ids:
        return None
    if any("Verdict:" in line for line in lines[:-1]):
        return None
    return verdict.group(1)


def comment_verdict(comment, repository, ids):
    user = comment.get("user") or {}
    if user.get("login") != "claude[bot]" or user.get("type") != "Bot":
        return None
    return final_verdict(comment.get("body") or "", repository, ids)


def receipts(rows, repository, run_id):
    stamps = {}
    for row in rows:
        if comment_verdict(row, repository, {run_id}) is not None:
            identity = row["id"]
            if type(identity) is not int or identity < 1:
                raise ValueError("invalid comment ID")
            stamp = row["updated_at"]
            if not isinstance(stamp, str) or not re.fullmatch(STAMP, stamp):
                raise ValueError("invalid comment timestamp")
            stamps[identity] = max(stamps.get(identity, ""), stamp)
    return stamps


def fetch(repository, pr):
    # All pages; a subprocess failure (including a later page) cannot yield
    # a partial success. No comment body or stderr from gh goes to the log.
    result = subprocess.run(
        ["gh", "api", "--paginate", "--slurp",
         f"repos/{repository}/issues/{pr}/comments?per_page=100"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        check=True, timeout=GH_TIMEOUT,
    )
    pages = json.loads(result.stdout)
    if not isinstance(pages, list) or not all(isinstance(p, list) for p in pages):
        raise ValueError("invalid page")
    return (row for page in pages for row in page)


def check(read, repository, run_id, previous, sleep):
    for attempt in range(READS):
        try:
            current = receipts(read(), repository, run_id)
            if any(stamp > previous.get(identity, "") for identity, stamp in current.items()):
                return True
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            if attempt == READS - 1:
                raise
        if attempt + 1 < READS:
            sleep(WAIT_SECONDS)
    return False


def main(args, env, read=fetch, sleep=time.sleep):
    repo, pr, run = env["GITHUB_REPOSITORY"], env["PR"], env["GITHUB_RUN_ID"]
    if not re.fullmatch(r"[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+", repo) or not all(
        re.fullmatch(r"[1-9][0-9]*", value) for value in (pr, run)
    ):
        raise ValueError("invalid run identity")
    attempt = env["GITHUB_RUN_ATTEMPT"]
    if not re.fullmatch(r"[1-9][0-9]*", attempt):
        raise ValueError("invalid attempt")
    if args == ["snapshot"]:
        # Only IDs and GitHub update timestamps enter GITHUB_OUTPUT. No text.
        print(json.dumps(receipts(read(repo, pr), repo, run)))
        return 0
    if args != ["check"]:
        raise ValueError("unknown command")
    # Attempts share a run ID. An unchanged prior receipt is not a new
    # verdict. Reusing the tracking comment is valid when GitHub recorded an
    # update since the snapshot. An indistinguishable same-second update is
    # conservatively refused. A missing rerun snapshot is never treated as {}.
    previous = {} if attempt == "1" else json.loads(env["PREVIOUS_RECEIPTS"])
    if not isinstance(previous, dict) or not all(
        re.fullmatch(r"[1-9][0-9]*", k) and isinstance(v, str) and re.fullmatch(STAMP, v)
        for k, v in previous.items()
    ):
        raise ValueError("invalid receipt snapshot")
    baseline = {int(k): v for k, v in previous.items()}
    if check(lambda: read(repo, pr), repo, run, baseline, sleep):
        print("Claude review receipt found for this run.")
        return 0
    print("::error::No published Claude review verdict found for this run.")
    return 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:], os.environ))
    except (OSError, ValueError, TypeError, KeyError, AttributeError, subprocess.SubprocessError):
        sys.exit("Claude review receipt could not be verified.")
