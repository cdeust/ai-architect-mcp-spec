#!/bin/bash
# Writes the gate that judges this event into a directory outside the checkout: the files of the gate
# (scripts/gate, delivery-gate.json, stryker.config.json; gate.mjs loads nothing else) as the first parent of the
# commit the event judges has them, each blob taken with `git show`, never a file of the checkout. In CI that parent
# is the commit the pull request merges into (gate.yml sets refs/remotes/origin/main to it), so a pull request that
# edits its own gate, its configuration or its base is judged by the gate it replaces. The jobs run that gate
# directly, with GATE_JUDGE=1: the launcher of the checkout, which the pull request controls, is not run.
#
# One exception, said in the log: a parent whose gate has no hosted lanes (no `hosted` object in its
# delivery-gate.json, or no gate at all) cannot run the jobs of gate.yml, and the gate of the commit itself runs
# them. That holds for the pull request that brings the lanes to main and for no later one: main has them from
# then on, and a pull request cannot change its first parent. Such a run judges the change with its own gate; it
# is evidence, not a judgement, and the pull request is merged by hand (CONTRIBUTING.md, "Continuous integration").
#
# Usage: judge.sh <directory>   (from the checkout; the directory must not exist)
set -euo pipefail
dest=$1
case "$dest" in /*) ;; *) echo "judge.sh: the directory must be an absolute path" >&2; exit 2 ;; esac
test ! -e "$dest"
rev=HEAD^1
hosted() {
  git cat-file -e "$1:scripts/gate/gate.mjs" 2>/dev/null &&
    git show "$1:delivery-gate.json" 2>/dev/null |
    python3 -I -c 'import json, sys; sys.exit(0 if isinstance(json.load(sys.stdin).get("hosted"), dict) else 1)'
}
if ! hosted "$rev"; then
  echo "::warning::the first parent has no gate with hosted lanes: the gate of this commit runs the jobs, and does not judge it (merge by hand)"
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
echo "the gate that judges: $count file(s) of $commit"
