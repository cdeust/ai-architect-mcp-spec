"""The files a verdict of the Claude review depends on, found in the workflows and in the programs they start.

Nothing here is a list to keep: a workflow says which it calls, listens to and starts, a program says which it loads.
"""

from pathlib import Path
import ast
import posixpath
import re
import sys

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from rattle_played import every_file

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ".github/workflows/"
# The one workflow GitHub starts to merge a pull request; every other one is reached from it.
MERGES = WORKFLOWS + "pipeline-after-merge.yml"
# source: https://code.claude.com/docs/en/settings, the project settings, and .../memory, the project's CLAUDE.md:
# Claude Code reads both in its working directory, which is a checkout of the default branch, without being told.
# AGENTS.md is read in the place of an absent CLAUDE.md, or beside it by an option (its version 2.1.357).
READ_BY_CLAUDE_CODE = {"CLAUDE.md", "AGENTS.md", ".claude/settings.json"}
DOCUMENTS = (".md", ".txt")
LISTS = {"JUDGES", "MEMORY"}  # where merge_hold.py keeps the names it holds
# Named by them, and holding no merge: why, for each.
RUN_BY_THE_PULL_REQUEST = "what the tests of a pull request are: it runs its own, and the review reads a change of them"
GENERATED_BLOCKS = "REVIEW.md names its generated blocks as what is not to be reported, and takes no rule from it"
ASIDE = {
    WORKFLOWS + "gate.yml": RUN_BY_THE_PULL_REQUEST + "; held as a gate workflow (test_ci_merge_rule.py)",
    WORKFLOWS + "pipeline.yml": RUN_BY_THE_PULL_REQUEST,
    "ci.json": "the same, but for the list the resolver reads in it, which the resolver compares by its value",
    WORKFLOWS + "tested-receipt.yml": "its receipt is observed, and holds nothing (SEC-009, phase B)",
    "README.md": GENERATED_BLOCKS,
    "docs/capabilities.md": GENERATED_BLOCKS,
    "docs/how-a-change-gets-in.md": GENERATED_BLOCKS,
    "docs/how-it-works.md": GENERATED_BLOCKS,
    "docs/playbook.md": GENERATED_BLOCKS,
}
# Held, and followed no further: named to say where a rule is written, so a session is not told to follow what they name.
SAY_WHY = {
    "CONTRIBUTING.md": "where a message sends a person",
    "docs/design/reviews-of-any-size.md": "where the prompt says that a rule comes from",
}


def strings(value):
    """Every string of a YAML document, its keys left out. A comment is none of them."""
    if isinstance(value, dict):
        value = value.values()
    if isinstance(value, str):
        yield value
    elif hasattr(value, "__iter__"):
        for one in value:
            yield from strings(one)


def workflow(path):
    document = yaml.safe_load((ROOT / path).read_text())
    return document, document.get("on", document.get(True))


def named(path):
    """The name of a workflow, which another one listens to."""
    return workflow(path)[0].get("name")


def runs_the_model(path):
    return any("anthropics/claude-code-action@" in text for text in strings(workflow(path)[0]))


def reviews(files):
    """The workflows whose completion wakes the merge and that run the model, and the reviews that judge beside them."""
    flows = {path for path in files if path.startswith(WORKFLOWS) and path.endswith((".yml", ".yaml"))}
    by_request = {path for path in flows if runs_the_model(path) and "workflow_run" in workflow(path)[1]}
    heard = {name for path in by_request for name in workflow(path)[1]["workflow_run"]["workflows"]}
    return by_request | {path for path in flows if named(path) in heard}


def in_text(text, files):
    """The files of the repository that a command or a prompt names by their whole path, outside of a comment.

    A Python program written in the text is read as a program: what its docstrings speak of is not what it reads."""
    said, *programs = re.split(r"<<'PY'\n(.*?)\nPY\b", text, flags=re.DOTALL)
    said = "\n".join([said, *programs[1::2]])
    said = "\n".join(line for line in said.splitlines() if not line.lstrip().startswith("#"))
    found = {word.removeprefix("./").rstrip(".") for word in re.findall(r"[\w./-]+", said)} & files
    return found.union(*(in_program("", program, files) for program in programs[::2]))


def assigned(node):
    return {target.id for target in node.targets if isinstance(target, ast.Name)}


def in_program(path, text, files):
    """The files a Python program names: what it imports, and each string or joined path that ends as a file does."""
    folder = path.rpartition("/")[0]
    words = set()
    program = ast.parse(text)
    # What the search is held against: a name of the list is no proof that something reads the file.
    program.body = [node for node in program.body if not (isinstance(node, ast.Assign) and LISTS & assigned(node))]
    for node in ast.walk(program):
        if isinstance(node, ast.Import):
            words |= {alias.name for alias in node.names}
        elif isinstance(node, ast.ImportFrom) and node.module:
            words.add(node.module)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            words.add(node.value)
        elif isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
            # `HERE / "a" / "b"` is read from its end: the last part is the nearest to the top of the expression.
            parts = [part.value for part in ast.walk(node) if isinstance(part, ast.Constant)]
            end = "/" + "/".join(str(part) for part in reversed(parts))
            words |= {file for file in files if f"/{file}".endswith(end)}
    beside = {f"{folder}/{word}{end}" for word in words for end in ("", ".py")}
    return (words | beside) & files


def in_document(path, files):
    """The documents a document names, by their path from the top of the repository or from its own folder."""
    words = re.findall(r"[\w./-]+", (ROOT / path).read_text())
    folder = path.rpartition("/")[0]
    named_here = {posixpath.normpath(posixpath.join(at, word.rstrip("."))) for word in words for at in ("", folder)}
    return {file for file in named_here & files if file.endswith(DOCUMENTS)}


def judges(aside=ASIDE):
    """Every file a merge by the resolver, or the review it reads, depends on. The documents a session is given or told
    to read send it to others, which hold rules too: those are followed one step, since the ones they name in turn are
    all the documentation. What else a document names, a program or a page of settings, is what it speaks of."""
    files = {*every_file()} - set(aside)
    found, left = set(), {MERGES} | reviews(files) | (READ_BY_CLAUDE_CODE & files)
    while left:
        path = left.pop()
        found.add(path)
        if path.startswith(WORKFLOWS):
            jobs = workflow(path)[0]["jobs"]
            # Of the workflow that merges, the job that does. The ones after it test what is merged already, but for the
            # step that takes the merge, which they run as the main before it has it.
            takes = [step for job in jobs.values() for step in job.get("steps", []) if "MERGE" in step.get("env", {})]
            read = [jobs["resolve"], takes] if "resolve" in jobs else jobs
            left |= {file for text in strings(read) for file in in_text(text, files)} - found
        elif path.endswith(".py"):
            left |= in_program(path, (ROOT / path).read_text(), files) - found
    return found.union(*(in_document(path, files) for path in found - set(SAY_WHY) if path.endswith(DOCUMENTS)))
