#!/usr/bin/env bash
# Proves the programs of rattle/ again and compares what they print with the
# tables that Spec and its CI read (docs/design/proved-ci-decisions.md). The
# workflow gate-proof.yml runs this for the gate of a pull request and for the
# Pipeline of main, and the job `proofs` of tested-receipt.yml runs it too.
#
#   ci-rattle.sh name <folder> <workflow>
#       writes to <folder> what the commit gives to be proved, and says its commit, the
#       commit that judges it, the manifest of the proof, and the run of main that has
#       proved the very same, if one has. <workflow> is a checkout with gate-proof.yml
#       as the run has it
#   ci-rattle.sh prove <folder>
#       proves what `name` wrote there, and removes the folder
#   ci-rattle.sh
#       proves the commit, whoever has proved the same
#
# In a workflow these are two steps, and the first alone gets a token. It runs no
# program of rattle/. The second builds and runs them, and the job takes nothing from
# it but whether it succeeded.
#
# A table is accepted only when the theorems are proved in this run and the program
# that rattle/tables.tsv names prints the committed file byte for byte. The checker
# is then made to refuse each weakened set of sources, rattle/weakened/*.patch: a
# checker that accepts one would prove nothing here.
#
# What is proved is what git holds at the commit, never a file beside it:
# rattle_export.py writes it to a folder of its own, and refuses what could leave
# a proof out or let a program do more than print. When a run of main has signed
# that it proved the very same, it is not proved again (rattle_record.py). The commit
# itself has no say in that: its first parent has, the commit of main that a pull
# request merges into. Any doubt, or any error, proves everything.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib/pinned-fetch.sh
source "$here/lib/pinned-fetch.sh"

# Which file each program of rattle/ prints: a program, a tab, a path of the
# repository. Every file named *.table.* is one of them.
TABLES=rattle/tables.tsv

# What says whether a run of main has proved the same: rattle_record.py, with what it
# looks for beside itself.
JUDGES=(scripts/rattle_record.py scripts/lib/proved_table.py scripts/lib/surface.py scripts/rattle-record.table.tsv)

# `output <name> <value>`: what the step gives to the ones after it.
output() {
  [[ -z "${GITHUB_OUTPUT:-}" ]] || echo "$1=$2" >>"$GITHUB_OUTPUT"
}

# `take_judges`: JUDGES, as the first parent of the commit has them. It fails when
# that commit lacks one, as before the change that adds them, or is not fetched.
take_judges() {
  local path
  for path in "${JUDGES[@]}"; do
    mkdir -p "$scratch/judge/${path%/*}" || return
    git -C "$root" cat-file blob "HEAD^1:$path" >"$scratch/judge/$path" || return
  done
}

# `judge <arguments>`: what those say of this commit.
judge() {
  (cd "$root" && python3 -I "$scratch/judge/${JUDGES[0]}" "$@")
}

# `install_toolchain`: Bazel, and Rattle's sources with their compiler where
# rattle/MODULE.bazel looks for them.
install_toolchain() {
  local upstream="$files/build/rattle-upstream" url expected source revision
  local pins="$files/scripts/rattle-tools.json"
  url="$(pinned_value "$pins" bazel url)"
  expected="$(pinned_value "$pins" bazel sha256)"
  pinned_fetch "$url" "$expected" "$scratch/bazel"
  chmod +x "$scratch/bazel"

  source="$(pinned_value "$pins" rattle source)"
  revision="$(pinned_value "$pins" rattle commit)"
  git init --quiet "$upstream"
  # The commit is a digest of the whole tree: git refuses other content.
  python3 -I "$here/lib/github_silence.py" git -C "$upstream" fetch --quiet --depth 1 "$source" "$revision"
  git -C "$upstream" checkout --quiet --detach "$revision"

  url="$(pinned_value "$pins" rattle url)"
  expected="$(pinned_value "$pins" rattle sha256)"
  pinned_fetch "$url" "$expected" "$scratch/rattle.zst"
  mkdir -p "$upstream/rattle/build"
  zstd --quiet -d "$scratch/rattle.zst" -o "$upstream/rattle/build/rattle"
  chmod +x "$upstream/rattle/build/rattle"
}

# `run_bazel <command> <arguments>`: with no option but those given here. A file of
# the machine, of its user or of the workspace could add some.
run_bazel() {
  "$scratch/bazel" --nosystem_rc --nohome_rc --noworkspace_rc --output_user_root="$scratch/bazel-root" "$@"
}

# `prove <arguments>`: with the modules of rattle/MODULE.bazel.lock and no others.
prove() {
  run_bazel build \
    --noshow_progress --sandbox_default_allow_network=false --lockfile_mode=error "$@"
}

# `compare_tables`: what each proved program prints is its committed table. A
# here-string ends its last row, whether the file does or not: `read` gives up on
# one that no newline ends. A program runs only once it is proved, and
# rattle_export.py admits no claim but this: it writes its table, and makes no
# other call to the system.
compare_tables() {
  local name table printed="$scratch/printed"
  while IFS=$'\t' read -r name table; do
    env -i "bazel-bin/$name/$name" >"$printed"
    if ! cmp "$printed" "$files/$table"; then
      echo "$table is not what rattle/$name prints: commit its output" >&2
      return 1
    fi
  done <<<"$(<"$files/$TABLES")"
}

# `refuse <patch>`: the sources with this change fail, each crate that the patch
# names on its theorem or its contracts, and at the file that the patch names.
refuse() {
  local patch="$1" output status=0 names file crate
  # rattle_export.py admits no patch that names none.
  names="$(sed -n 's/^Refused: //p' "$patch")"
  git apply "$patch"
  output="$(prove --keep_going //... 2>&1)" || status=$?
  git apply --reverse "$patch"
  for file in $names; do
    crate="${file%%/*}"
    if [[ "$status" -eq 0 || "$output" != *"--> $file:"* ||
      ! "$output" =~ Checking\ the\ (theorem|contracts)\ of\ //$crate:$crate\ failed ]]; then
      printf '%s\n' "$output" >&2
      echo "Rattle did not refuse $file as $patch weakens it (exit $status)" >&2
      return 1
    fi
  done
}

# `clean_up`: Bazel leaves its server running and its outputs read-only.
clean_up() {
  cd /
  if [[ -x "$scratch/bazel" ]]; then
    (cd "$files/rattle" && run_bazel shutdown) || true
  fi
  chmod -R u+w "$scratch"
  rm -rf "$scratch"
}

# `take <folder>`: works there. What the commit holds is apart from the tools and
# from what judges it.
take() {
  mkdir -p "$1"
  scratch="$(cd "$1" && pwd)"
  files="$scratch/files"
}

# `name <workflow>`: what is to be proved, checked and written. It sets `run` to the
# run of main that has proved the same, or to nothing. The manifest is given even when
# no run has: it is what a run of main that proves it signs.
name() {
  local manifest="" judge=""
  run=""
  (cd "$root" && python3 -I scripts/rattle_export.py "$files")
  if ! { take_judges && manifest="$(judge name "$1")" && judge="$(git -C "$root" rev-parse HEAD^1)"; }; then
    echo "rattle: the commit before this one does not say what its proof rests on" >&2
    manifest="" judge=""
  else
    printf '%s' "$manifest" >"$scratch/manifest"
    run="$(judge ask "$scratch/manifest")" || echo "rattle: what main has proved could not be read" >&2
  fi
  if [[ "$run" =~ ^[0-9]+$ ]]; then
    echo "rattle: run $run of main has proved these very files"
  else
    echo "rattle: no run of main says that it has proved these files, so they are proved now" >&2
    run=""
  fi
  output commit "$(git -C "$root" rev-parse HEAD)"
  output judge "$judge"
  output manifest "$manifest"
  output run "$run"
}

# `prove_all`: in the folder that `name` wrote, since the weakened sets rewrite it.
prove_all() {
  local patch system
  system="$(uname -s) $(uname -m)"
  if [[ "$system" != "Linux x86_64" ]]; then
    echo "Rattle proves programs for Linux x86_64 only, not $system" >&2
    return 1
  fi
  install_toolchain
  cd "$files/rattle"
  time prove //...
  compare_tables
  for patch in weakened/*.patch; do
    time refuse "$patch"
  done
  echo "rattle: every program proved, every table compared, every weakened set refused"
}

main() {
  root="$(dirname "$here")"
  case "$#:${1:-}" in
    3:name)
      take "$2"
      name "$3"
      ;;
    2:prove)
      take "$2"
      trap clean_up EXIT
      prove_all
      ;;
    0:)
      take "$(mktemp -d "${TMPDIR:-/tmp}/rattle.XXXXXX")"
      trap clean_up EXIT
      (cd "$root" && python3 -I scripts/rattle_export.py "$files")
      prove_all
      ;;
    *)
      echo "usage: ci-rattle.sh [name <folder> <workflow> | prove <folder>]" >&2
      return 2
      ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
