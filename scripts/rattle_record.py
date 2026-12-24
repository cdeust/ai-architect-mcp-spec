"""Whether a run of main has proved already what scripts/ci-rattle.sh is about to prove.

  rattle_record.py name <folder>   prints the manifest of the proof of HEAD: canonical JSON of the files
                                   that judge it and of those that are judged, each with its mode, its
                                   path and its digest. <folder> has the workflow that runs the proof,
                                   as the commit that it runs from has it
  rattle_record.py ask <file>      prints the number of the run of main that signed that it proved what
                                   the manifest in that file says, or nothing
  rattle_record.py stands          fails unless the proof of this run is of the commit that the run
                                   tested: PROOF_RESULT is the result of the job that proves,
                                   PROVED_COMMIT the commit that it names, and TESTED_COMMIT the other

A commit does not say of itself that it was proved. ci-rattle.sh runs this program, its table and what it reads with as
the first parent of the commit has them: for a pull request, the commit of main that it merges into. They are what the
manifest calls `judging`, with the workflow of the proof, which says how the proof is started. What it calls `judged` is
all that a proof rests on, as rattle/surface.json lists it.

A record is an attestation: a statement about the manifest, which GitHub signs for the run that asks
(.github/workflows/proof-record.yml). The certificate is GitHub's own word, and no run can choose what is in it: the
workflow that asked, the ref of its run, the run and its attempt. Anyone who can start a run in this repository can have
something signed, so what counts is who signed, and only then what was said. A pull request's run is of its own ref,
whichever workflow it calls, and stands for nothing.

What each of these comes to is in rattle-record.table.tsv, which a proved program printed (rattle/proof_record,
docs/design/proved-ci-decisions.md). `gh` checks the signature. Only the standard library, and always `python3 -I`:
without it, Python imports a file of the working directory first.
Sources: https://cli.github.com/manual/gh_attestation_verify
https://docs.github.com/en/actions/concepts/security/artifact-attestations
https://github.com/sigstore/fulcio/blob/main/docs/oid-info.md
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import runpy
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

Record = dict[str, Any]
HERE = Path(__file__).resolve().parent
PROVED = runpy.run_path(str(HERE / "lib/proved_table.py"))["ProvedTable"](HERE / "rattle-record.table.tsv")
SURFACE = runpy.run_path(str(HERE / "lib/surface.py"))

# What says that a proof is not made again: this program, and what it finds beside itself.
JUDGES = (
    "scripts/lib/proved_table.py",
    "scripts/lib/surface.py",
    "scripts/rattle-record.table.tsv",
    "scripts/rattle_record.py",
)
# The workflow whose job runs the proof, and the one of main whose job signs.
WORKFLOW = ".github/workflows/gate-proof.yml"
SIGNER = ".github/workflows/proof-record.yml"
MAIN = "refs/heads/main"


def is_commit(it: Any) -> bool:
    return isinstance(it, str) and re.fullmatch("[0-9a-f]{40}", it) is not None


def is_number(it: Any) -> bool:
    return type(it) is int and it > 0


# All that a record says.
SAYS: dict[str, Callable[[Any], bool]] = {
    "attempt": is_number,
    "commit": is_commit,
    "job": is_number,
    "judge": is_commit,
    "manifest": lambda it: isinstance(it, dict),
    "run": is_number,
}


def git(*arguments: str) -> bytes:
    command = ["git", "--literal-pathspecs", *arguments]
    return subprocess.run(command, stdout=subprocess.PIPE, check=True).stdout


def canonical(manifest: Record) -> str:
    return json.dumps(manifest, sort_keys=True, separators=(",", ":"))


def name(folder: str) -> str:
    rows = SURFACE["rows"]
    workflow = rows(lambda *arguments: git("-C", folder, *arguments), "HEAD", [WORKFLOW])
    judging = [*rows(git, "HEAD^1", JUDGES), *workflow]
    if len(judging) != len(JUDGES) + 1:
        sys.exit(f"rattle: {WORKFLOW} or one of {', '.join(JUDGES)} is not there")
    return canonical({"judged": rows(git, "HEAD", SURFACE["paths"](git, "HEAD", SURFACE["PROOF"])), "judging": judging})


def is_whole(predicate: Any) -> bool:
    return (
        isinstance(predicate, dict)
        and sorted(predicate) == sorted(SAYS)
        and all(has_form(predicate[it]) for it, has_form in SAYS.items())
    )


class Asked:
    """What GitHub has signed about one manifest."""

    def __init__(self, file: Path, repository: str) -> None:
        self.file, self.repository = file, f"https://github.com/{repository}"
        self.manifest = file.read_bytes()
        self.kind = f"{self.repository}/proof-record/v1"
        self.signer = f"{self.repository}/{SIGNER}@{MAIN}"

    def records(self) -> list[Record]:
        """Each statement whose signature, signer and subject `gh` has checked. It fails when there is none, and says so
        itself."""
        command = ["gh", "attestation", "verify", str(self.file), "--repo", self.repository.partition(".com/")[2]]
        command += ["--cert-identity", self.signer, "--source-ref", MAIN, "--predicate-type", self.kind]
        command += ["--deny-self-hosted-runners", "--format", "json"]
        done = subprocess.run(command, stdout=subprocess.PIPE, encoding="utf-8", errors="replace", check=False)
        return [it["verificationResult"] for it in json.loads(done.stdout)] if done.returncode == 0 else []

    def is_same_run(self, certificate: Record, predicate: Record) -> bool:
        """The run that signed is the one that proved. Started again, a run keeps the jobs that succeeded, so that the
        proof of an attempt can be signed in a later one."""
        run = re.escape(f"{self.repository}/actions/runs/{predicate['run']}/attempts/")
        signed = re.fullmatch(f"{run}([0-9]+)", certificate["runInvocationURI"])
        return signed is not None and int(signed[1]) >= predicate["attempt"]

    def is_same_manifest(self, statement: Record) -> bool:
        digest = hashlib.sha256(self.manifest).hexdigest()
        named = [it["digest"].get("sha256") for it in statement["subject"]]
        return named == [digest] and canonical(statement["predicate"]["manifest"]).encode() == self.manifest

    def is_kept(self, record: Record) -> bool:
        statement, certificate = record["statement"], record["signature"]["certificate"]
        answer = PROVED.answer(
            "receipt",
            statement["predicateType"] == self.kind,
            certificate["subjectAlternativeName"] == self.signer,
            certificate["sourceRepositoryRef"] == MAIN,
            is_whole(statement["predicate"]),
            # What a record that is not whole does not have to answer.
            lambda: self.is_same_run(certificate, statement["predicate"]),
            lambda: self.is_same_manifest(statement),
        )
        return answer == "kept"


def ask(file: Path, repository: str) -> int | None:
    """The run of main whose proof stands for this one. No table gives one: it is a run whose record was kept."""
    asked = Asked(file, repository)
    kept: list[int] = []

    def counts(record: Record) -> bool:
        if asked.is_kept(record):
            kept.append(record["statement"]["predicate"]["run"])
        return bool(kept)

    is_proved = PROVED.answer("proof", PROVED.some(asked.records(), counts)) == "done"
    return kept[0] if kept and is_proved else None


# What keeps a proof from being that of the tested commit, by the answers of the table.
FALLS = {
    "not_green": "the job that proves the decisions did not succeed ({result!r})",
    "none_tested": "the run names no commit that it tested ({tested!r})",
    "none_proved": "the job that proves the decisions names no commit ({proved!r})",
    "another_commit": "the decisions of {proved} are proved, and {tested} is the commit that was tested",
}


def stands(result: str, tested: str, proved: str) -> str:
    """Why the proof of a run is not of the commit that the run tested, and nothing when it is."""
    answer = PROVED.answer("tested", result == "success", is_commit(tested), is_commit(proved), proved == tested)
    return "" if answer == "stands" else FALLS[answer].format(result=result, tested=tested, proved=proved)


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["name", folder]:
            sys.stdout.write(name(folder))
        case ["ask", file]:
            print(ask(Path(file), os.environ["GITHUB_REPOSITORY"]) or "")
        case ["stands"]:
            said = stands(*(os.environ[it] for it in ("PROOF_RESULT", "TESTED_COMMIT", "PROVED_COMMIT")))
            sys.exit(f"rattle: {said}" if said else 0)
        case _:
            sys.exit(__doc__)
