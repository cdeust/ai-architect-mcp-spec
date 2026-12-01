#!/bin/bash
# Writes the gate that judges this event into a directory outside the checkout: the files of the gate
# (scripts/gate, delivery-gate.json, stryker.config.json; gate.mjs loads nothing else) as the first parent of the
# commit the event judges has them, each blob taken with `git show`, never a file of the checkout. In CI that parent
# is the commit the pull request merges into (gate.yml sets refs/remotes/origin/main to it), so a pull request that
# edits its own gate, its configuration or its base is judged by the gate it replaces. The jobs run that gate
# directly, with GATE_JUDGE=1: the launcher of the checkout, which the pull request controls, is not run.
#
# One exception, said in the log: where the first parent is exactly BOOTSTRAP, the main of before the hosted lanes
# (no `hosted` object in its delivery-gate.json), the gate of the commit itself runs the jobs. That is the pull
# request that brings the lanes (#419), whose run is evidence, not a judgement, and which the owner merges by hand
# (CONTRIBUTING.md, "Continuous integration"). Any other first parent with no hosted gate fails the job: once main
# has the lanes, a pull request that removed them would otherwise let the next one judge itself, and the gate of
# main refuses such a pull request (headRefusals in scripts/gate/gate-lib.mjs).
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
# source: origin/main on 2026-12-01, the base of #419 (b1b75bb, "bump the npm-development group with 5 updates (#415)").
BOOTSTRAP=b1b75bb65ea1d9bba3d39ef448de596e605d0c19
rev=HEAD^1
hosted() {
  git cat-file -e "$1:scripts/gate/gate.mjs" 2>/dev/null &&
    git show "$1:delivery-gate.json" 2>/dev/null |
    python3 -I -c 'import json, sys; sys.exit(0 if isinstance(json.load(sys.stdin).get("hosted"), dict) else 1)'
}
if ! hosted "$rev"; then
  parent=$(git rev-parse --verify "$rev^{commit}")
  if [ "$parent" != "$BOOTSTRAP" ]; then
    echo "::error::the first parent ($parent) has no gate with hosted lanes, and is not the main of before them ($BOOTSTRAP)" >&2
    exit 1
  fi
  echo "::warning::the first parent is the main of before the hosted lanes: the gate of this commit runs the jobs, and does not judge it (merge by hand)"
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
