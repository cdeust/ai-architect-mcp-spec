#!/bin/bash
# Writes the gate that judges this event into a directory outside the checkout: the files of the gate
# (scripts/gate, delivery-gate.json, stryker.config.json; gate.mjs loads nothing else) as the first parent of the
# commit the event judges has them, each blob taken with `git show`, never a file of the checkout. In CI that parent
# is the commit the pull request merges into (gate.yml sets refs/remotes/origin/main to it), so a pull request that
# edits its own gate, its configuration or its base is judged by the gate it replaces. The jobs run that gate
# directly, with GATE_JUDGE=1: the launcher of the checkout, which the pull request controls, is not run.
#
# One exception, said in the log: where neither the first parent nor any commit of its history had a hosted gate (a
# `hosted` object in delivery-gate.json, beside scripts/gate/gate.mjs), the gate of the commit itself runs the jobs.
# That is the pull request that brings the lanes (#419), whose run is evidence, not a judgement, and which the owner
# merges by hand (CONTRIBUTING.md, "Continuous integration"). It holds whatever main does before #419 lands, and is
# false forever after: every later main has #419's delivery-gate.json in its history. Any other first parent with no hosted gate fails the job, a main whose
# tip dropped the lanes included: a pull request that removed them would otherwise let the next one judge itself,
# and the gate of main refuses such a pull request (headRefusals in scripts/gate/gate-lib.mjs). The history is read
# with `git log --full-history` (every commit that touched the file, merges that resolved it included), each version
# judged by the same predicate as the first parent; a shallow clone cannot show it, so judge.sh refuses one, and the
# jobs check out the whole history (fetch-depth: 0). Once #419 is on main the exception can never apply again; it is
# removed in its own pull request, held for a hand merge.
#
# With a second directory, it also writes there the manifests of the same commit (package.json, pnpm-lock.yaml,
# pnpm-workspace.yaml, an .npmrc, packages/*/package.json, and patches/, which pnpm-workspace.yaml's
# patchedDependencies name), from which the job installs the sandbox runtime the
# gate starts outside the sandbox: the runtime then comes from the commit whose gate judges, never from the pull
# request's lockfile.
#
# Usage: judge.sh <directory> [<runtime directory>]   (from the checkout; neither may exist)
set -euo pipefail
dest=$1
runtime=${2:-}
case "$dest" in /*) ;; *) echo "judge.sh: the directory must be an absolute path" >&2; exit 2 ;; esac
test ! -e "$dest"
if [ -n "$runtime" ]; then
  case "$runtime" in /*) ;; *) echo "judge.sh: the runtime directory must be an absolute path" >&2; exit 2 ;; esac
  test ! -e "$runtime"
fi
# Replace objects (refs/replace) would let a ref of the clone stand in for a commit of the history: git reads the
# objects themselves.
export GIT_NO_REPLACE_OBJECTS=1
# A shallow clone shows part of the history, from which the exception below cannot be refused (fetch-depth: 2 saw 3
# of the 11 commits of delivery-gate.json on #419's branch): refused before anything is read.
if [ "$(git rev-parse --is-shallow-repository)" != false ]; then
  echo "::error::the clone is shallow: judge.sh reads the whole history of the first parent (check out with fetch-depth: 0)" >&2
  exit 1
fi
rev=HEAD^1
hosted() {
  git cat-file -e "$1:scripts/gate/gate.mjs" 2>/dev/null &&
    git show "$1:delivery-gate.json" 2>/dev/null |
    python3 -I -c 'import json, sys; sys.exit(0 if isinstance(json.load(sys.stdin).get("hosted"), dict) else 1)'
}
if ! hosted "$rev"; then
  parent=$(git rev-parse --verify "$rev^{commit}")
  # Every commit of the first parent's history that touched delivery-gate.json, merges that resolved it included.
  while IFS= read -r version; do
    if hosted "$version"; then
      echo "::error::the first parent ($parent) has no hosted gate, and its history had one at $version" >&2
      exit 1
    fi
  done < <(git log --full-history --format=%H "$parent" -- delivery-gate.json)
  echo "::warning::no commit of the first parent's history had hosted lanes: the gate of this commit runs the jobs, and does not judge it (merge by hand)"
  rev=HEAD
  hosted "$rev"
fi
commit=$(git rev-parse --verify "$rev^{commit}")
mkdir -p "$dest"
count=0
while IFS= read -r -d '' file; do
  mkdir -p "$dest/$(dirname "$file")"
  git show "$commit:$file" > "$dest/$file"
  count=$((count + 1))
done < <(git ls-tree -r -z --name-only "$commit" -- scripts/gate delivery-gate.json stryker.config.json)
test -f "$dest/scripts/gate/gate.mjs"
# Read-only from here: the jobs run it, and nothing they run as their user may rewrite it (gate.yml then gives it to root).
chmod -R a-w "$dest"
echo "the gate that judges: $count file(s) of $commit"
if [ -n "$runtime" ]; then
  mkdir -p "$runtime"
  count=0
  while IFS= read -r -d '' file; do
    case "$file" in
      package.json | pnpm-lock.yaml | pnpm-workspace.yaml | .npmrc | packages/*/package.json | patches/*) ;;
      *) continue ;;
    esac
    case "$file" in packages/*/*/*) continue ;; esac
    mkdir -p "$runtime/$(dirname "$file")"
    git show "$commit:$file" > "$runtime/$file"
    count=$((count + 1))
  done < <(git ls-tree -r -z --name-only "$commit")
  test -f "$runtime/pnpm-lock.yaml"
  echo "the manifests of its runtime: $count file(s) of $commit"
fi
