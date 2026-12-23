"""Whether a pull request is a small update of the dependencies, which is merged without a review."""

import base64
import json
import re

from github_rest import PostMergeError, require
from pull_request import pr_files


# The ci.json key that names the files a low-risk dependency update may touch
# (ADR-1126): the manifests and locks of the ecosystems the repository
# declares in .github/dependabot.yml. The names differ per repository, so
# they live in ci.json and not in this file (ADR-1131).
# source: the contract step's validator below, LOW_RISK_KEY.
LOW_RISK_KEY = "low_risk_files"
# source: the `update-type` values Dependabot writes in its commit message,
# https://github.com/dependabot/fetch-metadata#outputs
LOW_RISK_UPDATES = frozenset({"version-update:semver-minor", "version-update:semver-patch"})


def low_risk_files(repository, api):
    """The file names ci.json lists under `low_risk_files`, or a failure.

    Read from the default branch, which no pull request can change before it
    is merged. A missing file, a missing key or a malformed list fails the
    resolver: no built-in list stands in for it.
    source: https://docs.github.com/en/rest/repos/contents#get-repository-content
    (no `ref`: the default branch; a file's content is base64).
    """
    document = api.request("GET", f"/repos/{repository}/contents/ci.json")
    require(
        isinstance(document, dict) and document.get("encoding") == "base64", "ci.json: not a file on the default branch"
    )
    try:
        data = json.loads(base64.b64decode(document.get("content") or ""))
    except ValueError as exc:
        raise PostMergeError("ci.json: not valid JSON") from exc
    require(isinstance(data, dict) and LOW_RISK_KEY in data, f"ci.json: {LOW_RISK_KEY}: missing")
    names = data[LOW_RISK_KEY]
    require(
        isinstance(names, list) and all(isinstance(name, str) and name and "/" not in name for name in names),
        f"ci.json: {LOW_RISK_KEY}: must be a list of file names of the root",
    )
    return frozenset(names)


def _declared_updates(commit):
    """Update types of one Dependabot commit, or None when it is not one.

    A git author is only a declared e-mail, and `verified` vouches for the
    committer's key. Dependabot's commits are committed and signed by GitHub
    itself (`web-flow`), where the author is the acting account and cannot be
    chosen. Every dependency the commit names must declare its update type.
    source: https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification
    """
    detail = commit.get("commit") or {}
    signed = (detail.get("verification") or {}).get("verified") is True
    author = (commit.get("author") or {}).get("login")
    committer = (commit.get("committer") or {}).get("login")
    if author != "dependabot[bot]" or committer != "web-flow" or not signed:
        return None
    message = detail.get("message") or ""
    updates = re.findall(r"^\s*update-type: (\S+)\s*$", message, re.M)
    names = re.findall(r"^\s*- dependency-name: ", message, re.M)
    return updates if updates and len(updates) == len(names) else None


def is_low_risk(pr, repository, api):
    """True for a Dependabot minor or patch update of the dependency files.

    The tier comes from the change, not from a label or a title (ADR-1126): the
    PR is Dependabot's single commit (committed and signed by GitHub), every
    update it declares is minor or patch, and every file it touches is named
    in ci.json's `low_risk_files` and lies outside `.github/`. Such a PR merges
    on green required checks without a review.
    """
    user = pr.get("user") or {}
    if user.get("login") != "dependabot[bot]" or user.get("type") != "Bot":
        return False
    allowed = low_risk_files(repository, api)
    path = f"/repos/{repository}/pulls/{pr['number']}"
    commits = list(api.records(path + "/commits"))
    # Dependabot opens and rebases a PR as one commit; a second one is
    # someone else's work on its branch.
    if len(commits) != 1:
        return False
    updates = _declared_updates(commits[0])
    if updates is None or not set(updates) <= LOW_RISK_UPDATES:
        return False
    files = pr_files(pr, repository, api)
    # A workflow or action directory never holds a dependency manifest.
    if any(name.startswith(".github/") for name in files):
        return False
    # By whole path from the root, as architect-os (LOW_RISK_FILES): the
    # manifest of a workspace package is not the root's, and an update that
    # touches one is reviewed.
    return bool(files) and files <= allowed
