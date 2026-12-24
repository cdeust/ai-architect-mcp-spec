# Contributing to AI Architect MCP Spec

Thanks for considering a contribution. This project's quality bar comes from
[`rules/coding-standards.md`](https://github.com/cdeust/zetetic-team-subagents/blob/main/rules/coding-standards.md)
(the zetetic standard) — every change goes through the same audit cycle that
shaped Phase 3 and Phase 4.

---

## What this project is

A stateless reducer (`step(state, result?) → next_state, action`) packaged as
an MCP server, with multi-judge verification, deterministic Hard Output Rules
validation, and research-evidence-backed strategy selection. Ten workspace
packages with strict Clean Architecture layering. See [README](README.md) for
the architecture diagram.

---

## Dev setup

**Prerequisites:** Node.js 26.11.1, the version every CI job pins (`actions/setup-node`, held by `scripts/tests/test_ci_node_pinned.py`), and pnpm 10.34.9 (`corepack enable && corepack prepare pnpm@10.34.9`). The suite is the toolchain's: the counted complexity tests (`regexp-steps.ts`) read the regular-expression steps V8 traces, which a release build of Node 26 prints and one of Node 24 does not; on another Node they fail by name (`regexp step counter unavailable on node <version>`), never silently. What the server needs to run is another matter: `engines` says Node 20.19 or later (`markdown-it` 15 depends on `entities` 8, which requires Node 20.19.0), and the bundle targets node20; no CI job runs it on a Node below 26.

```bash
git clone https://github.com/cdeust/ai-architect-mcp-spec.git
cd ai-architect-mcp-spec
pnpm install --frozen-lockfile
pnpm build              # builds all 9 buildable packages
pnpm test               # runs the full test suite (currently 258 tests + 2 integration skipped)
```

Keep `engines.pnpm` aligned with the CI installer. [Dependabot reads that constraint](https://github.com/dependabot/dependabot-core/blob/main/npm_and_yarn/lib/dependabot/npm_and_yarn/package_manager.rb)
before inferring a writer from the lockfile. Both pnpm 10 and 11 write lockfile version 9,
but the hash-only patch entries in #498 and #499 lost the Zod patch path required by
pnpm 10. Regenerate with the CI version and verify with a frozen install.

The `pnpm verify` script runs install + build + test together — same as CI.

---

## Branching + workflow

- `main` is the integration branch. PRs land here.
- Branch naming: `feature/<short-slug>`, `fix/<short-slug>`, `docs/<short-slug>`, `refactor/<short-slug>`.
- One concern per PR. A bug fix doesn't need surrounding cleanup; a refactor doesn't add features.
- Conventional commit messages preferred but not enforced.

---

## The audit cycle (mandatory for non-trivial changes)

Every non-trivial change goes through a cross-audit before it lands. The
process is automated — agents do the audits — but the discipline is real:

1. **Engineering team review.** Spawn `code-reviewer`, `architect`, `test-engineer`,
   `refactorer`, `security-auditor` (when relevant). Each produces a ranked
   finding list against `rules/coding-standards.md`.
2. **Genius team review.** Spawn the relevant reasoning patterns from
   [zetetic-team-subagents](https://github.com/cdeust/zetetic-team-subagents):
   `feynman` (integrity), `curie` (measurement), `popper` (falsifiability),
   `dijkstra` (correctness), and others depending on the change shape.
3. **Address findings.** CRIT and HIGH must be closed before merge. MEDs may
   be deferred with explicit follow-up tasks.
4. **Re-run the cycle** if any structural change was made in step 3.

The Phase 3+4 audit cycle is documented in [`docs/PHASE_4_PLAN.md`](docs/PHASE_4_PLAN.md)
and the cross-audit findings are visible in commit history. Every PR
description should reference which audits ran and what was found.

---

## Coding standards (excerpt)

Full text in [`rules/coding-standards.md`](https://github.com/cdeust/zetetic-team-subagents/blob/main/rules/coding-standards.md). Key load-bearing rules:

- **§2.2 Layer dependency:** `core ← validation/verification/strategy/meta-prompting ← orchestration ← mcp-server`. Inner layers MUST NOT import outward. Layer violations block merge.
- **§3.2 No `any`:** in production code. `as any` requires an ADR.
- **§4.1 File ≤500 lines.** §4.2 Function ≤50 lines. Test files exempt from §4.1, not §4.2.
- **§7 Local reasoning:** prefer explicit dispatch tables over reflection; the next reader should understand the function from its signature + body alone.
- **§8 Source discipline:** every numeric constant ≥3 significant digits requires `// source: <citation | benchmark | measured | provisional heuristic>`. The pre-commit hook from
  [zetetic-team-subagents](https://github.com/cdeust/zetetic-team-subagents) enforces this.

---

## Testing

**The policy, stated plainly: every change that adds or alters externally
observable behaviour must arrive with tests for that behaviour, in the same
pull request.** A bug fix carries a regression test that fails on the pre-fix
code. A new function carries contract tests for its postconditions. A new error
path carries a test asserting the observable effect of taking it, including the
signal it emits — not only a downstream side effect. Changes that alter no
behaviour (formatting, comments, documentation) are exempt, and saying so in the
PR description is enough.

This is checked during review, and a PR that adds behaviour without tests is
sent back rather than merged with a follow-up promise.

- **Contract tests, not implementation mirrors.** Assertions go on observable
  postconditions, not on the formula the function uses to compute its output.
  See `packages/benchmark/src/__tests__/pipeline-kpis.test.ts` for examples.
- **Mutation survival check.** When adding a test, ask: "what mutation would
  this test fail to catch?" If the answer is "any non-trivial one," the test
  is too weak. The delivery gate asks the same question with Stryker, below.
- **Coverage by package:**
  - `core` / `validation` / `meta-prompting`: contract tests for every public
    surface.
  - `verification`: invariant tests on consensus distribution.
  - `orchestration`: per-handler injection tests + smoke harness for full runs.
  - `benchmark`: KPI gate tests + golden-fixture HOR scoring.
  - `ecosystem-adapters`: unconditional schema-contract pin against the
    live `ai-architect-mcp-codebase` wire shapes (see
    `docs/INTEGRATION-TESTING.md`).

### The delivery gate

Use [CI contract rule 10](docs/agent-guidance.md#ci-contract-for-agents-and-routines)
for the draft pull request, batch pushes and the move to ready for review.

The hosted gate (`gate.yml`, "Continuous integration" below) judges the head
of every pull request, and the resolver merges only the exact head it passed
(owner decision, 1 December 2026): nothing is required to pass on a machine
before a push, except the replay of rule 9 of the CI contract for a change of
the `ci.json` validator. `pnpm gate` runs the same gate on a machine, as a
tool. It runs the checks listed
in `delivery-gate.json` (build, which also bundles and fails when the committed
`dist` or `mcp-server/index.js` differ from a clean rebuild, including files no longer emitted by the compiler
(`scripts/check-dist-in-sync.mjs --rebuild`), the unit suite with coverage,
perf, the Python suites of `scripts/tests`), then mutation testing of the
production files the commits touch (`stryker.config.json`). Every mutant
that touches a changed line must be detected by a test. One that no test can
tell from the original is marked on the line above, with its reason:
`// Stryker disable next-line <Mutator>: equivalent: <why>`. A mark without
that reason does not pass, and a file that turns mutation off for more than
one line fails the gate.

The gate judges the committed tree: it refuses work that is not committed.
It writes that tree, each file as git stores it (no checkout, so no filter
of the machine runs on it), into a directory of its own, beside the verdicts
in the git directory, with the installed dependencies of the worktree
(`carry` in `delivery-gate.json`), runs everything there, records a verdict
for the tree, and removes the directory. The worktree is never written: what
a check leaves behind is in the copy, so the verdict is for the tree the
checks ran on, and nothing a check wrote stays to be run later.

Three layers, and what each one holds against:

- **The sandbox, against what a check executes** (dependencies, build
  scripts, tests). Each operation is started in its own sandbox
  (`@anthropic-ai/sandbox-runtime`) with the profile `delivery-gate.json`
  names for it, in `scripts/gate/profiles/`. A profile is the contract of
  the operation: `offline` (build, perf) has no network; `loopback` (unit,
  mutation testing) adds the loopback the tests' servers need, which on macOS
  is every local port. Both write the directory of the run and nothing else,
  and read nothing of the user's home but that directory, the files of the
  gate that judges, and the tools: the directories of PATH, the one of node
  with the packages installed beside it, and the real directory of each
  program a check starts. Before it runs anything, the gate tries
  under each profile, with a canary, a write in the worktree, the git
  directory, the files of the gate, the home and a directory outside, each
  write the profile denies, a read of a file the gate plants with content in
  each directory the profile denies to reading (and of each such file), and,
  for `offline`, a port of the host. A write is judged on the host, after
  the canary ended: on Linux the sandbox runtime covers a directory denied
  to reading with an empty, writable tmpfs (srt 0.0.83), so a write there
  succeeds inside and reaches nothing, and a listing shows an empty
  directory; a read is a breach when it returns content. The gate refuses
  to run on a breach, or when the canary does not say it made every
  attempt. What this process reads back from the copy (a
  source, the mutation report) is refused when a link leads it outside the
  copy, a link put in place of the copy itself included. There is no unsandboxed fallback. The sandbox
  runtime and the operation get a PATH without any entry of the judged tree
  or of the run, and without relative entries: the runtime starts programs
  by name before the sandbox is up. A
  check passes when its command ran to its end with status 0: the sandbox
  runtime exits 0 when its command is ended by a signal, so the gate asks the
  command for a mark of its success as well.
- **The pre-push hook of git, optional.** `pnpm gate:install` puts in the
  git directory a hook that refuses a push whose tip has no passed verdict of
  the gate of the base revision (`base` in `delivery-gate.json`), read from
  git, never from a checkout. Nothing requires it: the hosted gate judges
  the head of every pull request.
- **The guard of the session.** The `PreToolUse` hook of
  `.claude/settings.json` refuses what the rules of `guard.refuse` name: a
  forced push, a push outside `git push` (`send-pack`, `http-push`, whose
  forced forms the first rule does not read), a merge by hand, a write to the
  repository through the API;
  and the GitHub tools that send content from their input. It asks for no
  local verdict. `.claude/settings.json` is the one permission file of the
  repository.

What the gate does not hold against, and what does:

- A session that writes a verdict file by hand, or moves the base revision,
  on purpose: the session can write what the gate writes. A command written
  to escape the guard's expressions: they are a list of known ways, not a
  proof. The hosted gate is what holds there: it runs the gate of the first
  parent, mutation testing included, on the head of every pull request, and
  the resolver merges no other head ("Continuous integration").
- A release tag (`v*.*.*`) pushed by a session on a commit no gate judged:
  `release.yml` starts on the tag push, and no pre-push hook is required any
  more to stop it on the machine. The `tag` job of the Pipeline is the one
  writer of release tags; what makes it the only one is a rule of GitHub on
  tags, which this repository does not hold yet.
- The truth of the results: they come from the tree that is judged. A test
  suite that lies passes.
- Dependencies that are not the ones of the lockfile: the copy takes
  `node_modules` as it is in the worktree. The hosted gate installs from
  the lockfile.
- A change that only deletes lines: no line of it is left to mutate.
- On macOS, under `loopback`, a service of the host that listens on
  localhost; and what is readable outside the user's home.
- What the canary does not try: that nothing outside the machine is
  reachable (it tries a port of the host, for `offline` only), and a hard
  link from outside into the directory of the run. Those rest on the sandbox
  runtime.
- The base revision is what the local repository has under that name: a
  fetch that is not made judges with the gate of an older base, and a ref
  moved by hand judges with whatever it names.
- The sandbox runtime is the one installed in the main checkout, or in the
  worktree when the main checkout has none; the hash of the gate does not
  cover it, so a change of its version is judged with the new one.
- The guard of the session reads its rules from the checkout, and is off in
  a checkout whose commit has no gate. Git's optional hook, where it is
  installed, is not: it has its own revision.
- The `ci-contract` check needs PyYAML where the Python of PATH finds it
  without the user's home (a system or Homebrew install): a user-site or
  virtual-environment install under the home is not readable in the sandbox.
- The guard reads the commands of what a tool hands to a shell, not the
  text they carry: a quoted string and a here-document are not read, so a
  comment, a commit message or a script that names a refused command is not
  refused. What the shell runs inside a string (a command substitution) is
  read up to its first closing parenthesis: a subshell or a second
  substitution inside it ends the reading there, and what follows in the
  string is taken for text. Not read at all: what a program is handed as a
  string (`sh -c '…'`), a quoted word of a command (a quoted refspec, a
  quoted payload for the API), a push through an alias, and a command that
  follows a word of the shell's grammar (`then`, `do`, `{`, `!`) or a
  comment with an apostrophe. Its rules are a list of known ways, not a
  proof: a forced push written in one of those ways is stopped by nothing on
  the machine. What such a push sends to a pull request is judged by the
  hosted gate before it can merge; the rewrite of a branch itself is not
  undone by it.

What the gate runs, what counts as production code, what an operation may
reach and what the guard refuses are in `delivery-gate.json` and
`scripts/gate/profiles/`: change those files, not `scripts/gate/*.mjs`. The
decisions are in `gate-lib.mjs`, `acceptance.mjs` and `shares.mjs`, tested with
doubles and inside the gate's own mutation perimeter; what the last two answer is
read from tables that proved programs print
([`docs/design/proved-ci-decisions.md`](docs/design/proved-ci-decisions.md)); `gate.mjs` holds the adapters and is tested as a
program: a real repository, a real push, and a run with a stand-in for the
sandbox runtime. The sandbox runtime itself is proved by the canary at each
run. It needs Node 22.12 or later, and macOS or Linux.

### Continuous integration

Owner decision of 30 November 2026: the CI of this repository mirrors the one
of `cdeust/architect-os` (its `gate.yml`, `pipeline-after-merge.yml`,
`claude-review.yml`, `claude-security-review.yml` and the ruleset of its
`main`).

- **The gate** (`.github/workflows/gate.yml`, on every pull request) runs
  the delivery gate on the merge commit GitHub built for the event. The base
  of the gate, `refs/remotes/origin/main`, is set to the first parent of
  that commit, so the changed lines Stryker mutates are those of the pull
  request. Every job writes the gate that judges out of that first parent
  with `.github/gate/judge.sh` (`scripts/gate`, `delivery-gate.json`,
  `stryker.config.json`, each blob by `git show`) into a directory outside
  the checkout, and runs it directly: a pull request that edits its gate,
  its configuration or its base is judged by the gate it replaces
  (`scripts/tests/test_ci_gate_lanes.py`). One exception, said in the log:
  where neither the first parent nor any commit of its history had a
  hosted gate (`git log --full-history` over `delivery-gate.json`, each
  version read like the first parent), the commit's own gate runs the
  jobs; that is the pull request that brings the lanes (#419), which the
  owner merges by hand. A first parent whose history had one fails the
  job, naming the commit that had it, and the gate refuses a commit that
  removes them. `judge.sh` refuses a shallow clone, which cannot show that
  history, so the jobs check out with `fetch-depth: 0`. Once #419 is on
  main the exception can never apply again; it is removed in its own pull
  request, held for a hand merge. The gate is written out
  before the install, made read-only and given to root (`sudo chown`), and
  every install runs with `--ignore-scripts
  --ignore-pnpmfile`: pnpm 10.34.9 runs the repository's own postinstall
  scripts otherwise, outside the sandbox, even when `onlyBuiltDependencies`
  lists another package. better-sqlite3, whose native binding
  `packages/core` loads, is built by the check `native` (first in
  `delivery-gate.json`, and in `hosted.before`), in the sandbox, with no
  network, from the headers of the node that runs the gate (22 s on
  macOS). The sandbox runtime, which the gate starts outside the sandbox,
  comes from the same commit as the gate: `judge.sh` writes that commit's
  manifests (package.json, pnpm-lock.yaml, pnpm-workspace.yaml,
  packages/*/package.json, patches/) to `/tmp/gate-runtime`, the job
  installs them there with no script, then makes the directory read-only
  and root's, and `GATE_RUNTIME` points at it; the pull request's own
  install is only what the checks run, in the sandbox. Every install runs
  with `npm_config_manage_package_manager_versions=false`: pnpm 10 otherwise
  downloads and runs the pnpm a `packageManager` field names (reproduced
  with pnpm@9.15.0). The gate refuses a commit that changes
  `onlyBuiltDependencies`, the lockfile entries of a dependency it lists,
  the `packageManager` or `pnpm` field of package.json, or removes the
  hosted lanes (`headRefusals`): the owner merges such a change by hand.
  What a pull request still controls, and the review must keep honest:
  `gate.yml`, `gate-lane.yml` and `.github/gate/` (a pull request runs its
  own workflow files; the resolver holds such a pull request for the
  owner); a `managePackageManagerVersions` setting in its
  pnpm-workspace.yaml, which wins over the environment and lets its install
  run an official pnpm version of its choice, with `--ignore-scripts`, outside
  the sandbox (the resolver holds that file for the owner too); what its
  install writes as the job's user (the gate and the runtime are root's
  and read-only by then); and the tests the gate runs.
  `gate-linux` (Ubuntu 24.04) is split as architect-os splits its own
  (docs/design/platform-v3-srt.md §7 there): `gate-linux-plan` derives the
  plan from the commit, `{"checks":[…],"lanes":[1,…,n]}`: the checks of
  `delivery-gate.json`, and as many mutation lanes as the change asks for:
  its changed production lines times the measured cost of one
  (`hosted.lane.secondsPerChangedLine`), over the time a lane should run
  mutants (`hosted.lane.mutationSeconds`), and one lane when there are none.
  A larger change starts more lanes, not longer ones, up to the 256 jobs of
  a matrix; past them the plan says that each lane runs longer
  (docs/design/work-follows-its-input.md). Then, at the same time,
  `gate-linux-check-<name>` runs one check in its sandbox and leaves a
  receipt bound to the head and the base, and `gate-linux-lane-<n>`
  (`gate-lane.yml`, reported as `gate-linux-lane-<n> / mutation`) derives
  the plan again, refuses a number outside it, lists every mutant whose span
  overlaps a changed line with Stryker's own instrumenter
  (`scripts/gate/mutants.mjs`), then runs its share of that list and leaves its
  manifest (lane, lanes, head, base, files), the digest of the list and the
  report of its share. The mutants that are judged are those that run: a
  file is not mutated whole for the lines that did not change. The plan
  counts lines, and a comment has no mutant: as many lanes as the mutants
  fill (`hosted.lane.secondsPerMutant`) share them, and one past those ends
  before it builds anything. Each
  producer first runs, in its own copy, the checks of `hosted.before`
  (`build`), as the whole gate runs them first in its one: the `dist/` of
  the packages is not committed, and unit, perf and Stryker resolve
  `@prd-gen/core` to it (in an Ubuntu 24.04 container, `check perf` alone
  failed on "Failed to resolve entry for package"). The
  judge `gate-linux` requires the success of every producer (any other
  result is red), derives the plan from its own checkout, refuses an
  announced plan that differs from it text for text, a receipt missing,
  outside the plan or not byte for byte the one of its part, a lane report
  with a mutant on no line its own checkout changes, and lane
  reports that are not, together, the list every lane read (a mutant no lane
  ran, or two did, gives another digest), and then judges the reports
  as the local gate judges its one (`collectHosted` in
  `scripts/gate/gate-lib.mjs`, `judge` in `scripts/gate/acceptance.mjs`). Every lane says how long its mutants took
  beside what was planned: when the two part, measure the numbers of
  `hosted.lane` again as its `source` says. The unit suite is not sharded:
  it took 146 s on macOS in run 46535340162 (build 6.6 s, perf 10.7 s,
  ci-contract 8.5 s), less than one lane. The timeouts of the jobs find a job
  that hangs; they are not raised to let more work in.
  `gate-linux-proofs` calls `gate-proof.yml`, which runs `scripts/ci-rattle.sh`
  on the commit of the event, the one that the name of the job says:
  it proves the programs of `rattle/` with the toolchain that
  `scripts/rattle-tools.json` pins, holds each table that the CI and Spec read
  to what its program prints, and sees every weakened copy refused. What it
  proves is what git holds at that commit, so commit before you run it. It
  proves nothing when a file is at fault, and names each one that is
  (`scripts/rattle_export.py`). A new
  program needs the `BUILD.bazel` that it prints when it finds another, and the
  `proofs/Guarantee.antt` of the others with its own name: a program prints its
  table and does nothing else. A weakened set changes `.rt` and `.antt` files that
  the commit has, and nothing else. The job has two steps, and only the one that
  builds and runs nothing has the token. When a
  run of `main` had a proof of the very same files signed (`proof-record.yml`,
  `gh attestation verify`), it does not prove them again:
  the files of `main` say so, never those of the pull request. A file that asks
  a table, reads one or says how the proof is made goes on the list
  `rattle/surface.json`, and so does one that the resolver or the review names;
  `scripts/tests/test_ci_surface.py` finds one that does not.
  `gate-linux` needs it and asks whether the proof is of the commit judged
  (`scripts/rattle_record.py stands`, which reads that from a proved table), so a
  decision whose proof fails, is left out or is of another commit is a red gate
  ([`docs/design/proved-ci-decisions.md`](docs/design/proved-ci-decisions.md)).
  `gate-macos` (macOS 26) stays one job that runs the whole gate, as
  architect-os keeps its own. On Linux the jobs that run a sandbox install
  bubblewrap, socat and ripgrep from the Ubuntu archive and allow
  unprivileged user namespaces (`.github/gate/linux-host`), as architect-os
  does; PyYAML comes from a place outside the home on both systems, for the
  `ci-contract` check. Every job copies the checkout to `/tmp/gate-work` and
  runs there: the sandbox denies the home, where a runner's workspace lies,
  and a check that reads above its copy (vitest does) then fails on EPERM.
  These two jobs become the required checks of `main` when the ruleset of
  [`docs/design/ruleset-main.json`](docs/design/ruleset-main.json)
  (architect-os's, with no approving review and no bypass) is applied. It
  is not applied yet: on 1 December 2026 `main`'s branch protection still
  requires the Pipeline's `merge` check and nothing else. The session
  applies the ruleset after the pull request that brings this gate (#419)
  is green and merged; until then the resolver itself requires
  `gate-linux` and `gate-macos` before it merges. It always requires
  `gate-linux-proofs` by name: a pull request runs its own `gate.yml`, and one
  without the proofs is not merged.
- **The merge** (`pipeline-after-merge.yml`, resolver in
  `pipeline-post-merge.yml`): woken by the completion of the gate or of the
  Claude review, in either order, it merges a pull request when `gate-linux`,
  `gate-linux-proofs` and `gate-macos` succeeded in its last gate on its head and
  the last Claude review of that head ended with the step `Verdict approve`. The
  gate is the one in which GitHub names the pull request by its number: the run
  of another one that has the same commit counts for nothing, and an older one
  that succeeded does not stand in for one that failed or runs since. The review
  counts only when it ran from `main`'s file, on `workflow_run`, and when its
  title names the branch and the head of the pull request, which that file
  writes. An attempt whose budget admits no review is passed over, and what
  the run said before stands; a last review that gave no verdict holds the
  merge, and no older one stands in for it. So does a verdict on another diff
  than the one the merge makes, and a run started again that finds something
  after that review. No comment is read. A block, a review that is
  still running, a missing one, or one of another head holds the merge; a red
  gate refuses it; a `hold` or `do-not-merge` label, or "do not merge" in the
  title, holds it. A draft and a closed pull request wait too. A merge that waits
  is no failure of `main`: the run ends green, and its notice says what wakes the
  merge again. The Pipeline runs when a draft is marked as ready and when a pull
  request is reopened, and its end wakes the resolver. Once the title or the
  label holds no more, run the Pipeline of the head again.
  A review thread that a person with a role on the repository opened and nobody
  resolved holds the merge: the gate and the Claude review can both pass beside a
  finding (pull request 513 merged so, and issues 514 to 517 came of it).
  The job that merges runs once at a time, in the order the runs came
  (`concurrency` with `queue: max`), so each reads what the one before it left.
  Last, just before it asks for the merge, git makes it from the head and `main` as
  it is then. What the result has of the list `rattle/surface.json` must be what
  the gate of this head judged, or what `main` has already. When both the pull
  request and `main` changed it since, nobody has proved the two together, and the
  notice says "Merge main into the branch: the gate then judges the two together".
  A conflict holds the merge too. So does a gate that ran on another base than
  `main`: it was then the gate of that base. A pull request opened on another
  branch and turned to `main` needs a new run, so merge `main` into the branch, or
  push to it. A gate of an older `main` counts. In each of these cases the new
  head needs a gate and a review of its own, with its approval, and the notice
  says so. The resolver takes what it judges by from `main` when its turn comes,
  not when its run began. If `main` changes it once more before the merge, or git
  fails, the run ends red and says to run the job again: no new head would change
  that. A job that GitHub cancelled in the queue merged nothing. What judges again
  is a new run of the resolver, which the next gate, review or Pipeline of the
  head starts, or the same run started again.
  The run that merges tests the commit. One that is started again tests it too,
  for it may have merged and stopped, unless a push of `main` tests it. It finds
  what it merged in `main`, by its time and by who merged, whatever became of the
  branch since. When GitHub gave no answer to its request, it finds the pull request
  by the number that it wrote on its job.
  Whoever settles a finding resolves its thread, right after the push that
  settles it. A thread resolved without a push wakes nothing: run the Pipeline
  of the head again, whose end wakes the resolver.
  Which gate and which pull request it judges, what holds a merge, and what its
  reviews say of it are read from the tables that three proved programs print
  (`rattle/gate_run`, `rattle/merge_hold` and `rattle/review_hold`), checked out
  from `main` with their readers (`.github/claude-review/gate_run.py`,
  `merge_hold.py` and `claude_verdict.py`) at the turn of the job. What can change while the
  reviews are read is read once more right before the merge is asked for: the
  state of the pull request, its title, its labels, its base, its threads and
  what git says of `main`.
  The Pipeline of pull requests wakes it too. A merge that GitHub refuses for a
  required check of `main` (the Pipeline's `merge`, while the branch protection
  requires it) is held, not failed: the Pipeline's completion wakes the resolver
  again. So is one whose branch moved on meanwhile, for the new head has its own
  gate, and one that was closed or made a draft. One that someone else merged
  meanwhile is tested here, unless a push of `main` tests it. Any other refusal
  ends the run red, unless another pull request with the same commit is merged
  after it. When GitHub asks to send the request again (`main` or the branch
  moved under the merge, a limit), the job says that it got no answer and starts
  again by itself. Otherwise its message says to run the job again.
  A Dependabot minor or patch update that touches only the files ci.json
  lists under `low_risk_files` merges on a green gate without a review
  (ADR-1126; architect-os keeps the same path, with its own file list).
  The files are matched by their whole path from the root, as architect-os
  does: the root's `package.json` and `pnpm-lock.yaml`, never the manifest
  of a workspace package, which is reviewed. What the resolver cannot
  merge the owner merges by hand, as in architect-os: a pull request from a
  fork (no review is made of it), a Dependabot update that is not low-risk,
  and a pull request that changes what judges pull requests: the
  Claude reviews with every file they load (`.github/workflows/claude-*`,
  `.github/claude/`, `.github/claude-review/`,
  `.github/claude-security-review/`, `scripts/ci_review_*`,
  `scripts/ci_session_failure.py`, `scripts/lib/`),
  what they tell a session to read and the documents that names (`REVIEW.md`,
  this file, `SECURITY.md`, `docs/ASSURANCE-CASE.md`,
  `docs/agent-guidance.md`, `docs/design/proved-ci-decisions.md`,
  `docs/design/reviews-of-any-size.md`), what Claude Code reads by itself in
  any folder (`CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.claude/`), the
  merge itself (`pipeline-after-merge.yml`, `pipeline-post-merge.yml`,
  `scripts/ci_merged_commit.sh`, `scripts/ci_job_retry.table.tsv`,
  `low_risk_files` in `ci.json`), the
  gate workflows (`.github/workflows/gate*.yml`), `.github/gate/`,
  `pnpm-workspace.yaml` or an `.npmrc` (at the root or
  below, which sets how the install lays packages out), a compiled file of
  Python (`__pycache__/`, `*.pyc`, `*.pyd`, `*.so`: it runs in place of the
  source beside it, and the review reads no line of it), or what runs the
  proofs (the part `proves` of `rattle/surface.json` and, anywhere in
  `rattle/`, the files that Bazel reads for itself: `BUILD`, `*.bazel`,
  `*.bzl`, `.bazel*`, `MODULE.bazel.lock`, `WORKSPACE*`), which the resolver
  holds with "the PR changes what judges pull requests, and the owner merges
  it by hand";
  and one the gate refuses for a change to `onlyBuiltDependencies`, to the
  lockfile entries of a dependency it lists (a Dependabot update of
  better-sqlite3 included) or to the hosted lanes. No agent merges. git says
  which files the merge changes in `main`, and there is no limit to their
  number, as there is to those that GitHub lists. It says too which ones the
  judged commit had otherwise than the `main` that it was made with. When one
  of those judges a pull request, the gate ran by files of the pull request,
  so the merge is held even if `main` has the same by now: merge `main` into
  the branch, and the gate runs by those of `main`. A release tag waits for
  the tests after the merge and for the proofs, which must be of the commit
  that was tested (the job `proof-stands`), and the SEC-009 receipt names
  both.
- A successful Claude action alone is not a completed review (#361). A review
  is complete when every part of the change has an answer of the shape the
  workflow asks for, and only then does its last job give a verdict. A run
  without one holds the merge, and spends no round of the budget when a part
  never handed an answer over.
- **The Claude review** (`claude-review.yml`,
  [the decision](docs/design/reviews-of-any-size.md)): on every
  same-repository pull request that is not a draft and not Dependabot's, of
  any size, at most three times (`scripts/ci_review_budget.py`, ADR-1119).
  The pull request only starts `claude-review-request.yml`; the review runs
  on its completion, from the files of `main`, under the managed settings
  installed as root and with `REVIEW.md` of `main` as its policy. A trusted
  job divides the change into parts, and one session answers for each. The
  job `publish`, without a model, posts the answers as `github-actions[bot]`
  and ends with the verdict. When the result of an earlier review cannot be
  read, the review blocks, names that run and says what to do. Each of these
  decisions is read from a table that a proved program prints
  (`rattle/pull_review`): change the program first
  ([how](docs/design/proved-ci-decisions.md)). The OAuth secret is a
  repository secret: "What differs" in the decision
  says why. Only `claude[bot]` may trigger the action (`allowed_bots`). There
  is no quota measurement, no routing between reviewers and no Codex review
  any more. The review runs Claude Sonnet 5.6 and the security review Claude
  Opus 5.6, both at effort `medium` and on the same commit of the action
  (`scripts/tests/test_ci_review_claude_runtime.py`).
- **A job without a machine or an answer** (`job-retry.yml`,
  `scripts/ci_job_retry.py`): a run can be red with nothing wrong in the
  commit. GitHub finds no macOS machine and cancels the job after 15 to 31
  minutes in the queue; it loses a machine, or a checkout gets no answer; the
  Claude account is at its limit; GitHub answers `HTTP 502`. Such a job starts
  again by itself, with the jobs that depend on it and no other, on `main`, on
  a release tag and on the head of an open pull request; do not push for it.
  A job without a machine and a first loss start at once. A second loss and a
  job without an answer wait as long as the run has lasted, which doubles each
  time, and the log of the run `Job retry` says until when. A job without an
  answer starts again on `main` alone, where the reviews run too: the word
  that says it is one that any branch can write. In a run of a pull request or
  of a tag, that log names the run once, and a person or an agent starts its
  failed jobs again. A job that failed
  for the commit is not started again, unless it depends on one that is.
  Several with the same cause start together when nothing else is wrong with
  the run, and one at a time beside another failure. It has no count of its
  own: GitHub runs a run again for 30 days and 50 times, and past that the log
  says that a person starts a new one. What it knows of the workflows is held to
  the files by `scripts/tests/test_ci_job_retry_workflow.py`: the ones it
  listens to, all but itself, and the jobs that need others and run whatever
  became of them, with the step in which each asks for them (`AGGREGATES`).
  Failed there and nowhere else, such a job failed for the others.
- **A program that asks a service says when it got no answer.** A job that
  runs a session ends with `scripts/ci_session_failure.py`. A program that
  asks GitHub reads `scripts/lib/github_silence.py`, and a step that starts
  `git` or `curl` starts it through that file, or gives it what the command
  wrote (`--said`) when it needs the output: a refusal (a status from 400 to
  499 that does not ask to come back later) writes nothing, since it does not
  come by asking again. No step holds
  the word or a copy of the decision. A name of a
  step that uses an action of GitHub's (`actions/`) is never the name of a
  step that runs a command. `scripts/tests/test_ci_no_answer_of_git.py` lists
  every file that asks GitHub, and the ones that have a reason not to say it.
- **The security review** (`claude-security-review.yml`, architect-os's
  design): advisory, once for each pull request, run and divided as the
  other. The sessions return findings as JSON and post nothing; the job
  `publish` validates them with `.github/claude-security-review/publish.py`
  and posts them as `github-actions[bot]`. The resolver never reads it: its
  block holds no merge. Its prompts are adapted from
  `anthropics/claude-code-security-review` (provenance at the head of each
  file).
- **The Pipeline of pull requests** (`pipeline.yml`: contract, unit,
  regression, e2e, environment, install, merge) still runs, and its `merge`
  job is the check the branch protection of `main` requires until that
  protection is replaced by `docs/design/ruleset-main.json`; the resolver
  does not read it. On a push to `main` it runs the five categories, proves the
  decisions (`proofs`) and publishes the release tags.

What is only proven on hosted runners: the sandbox runtime on Ubuntu 24.04
(bubblewrap, the AppArmor setting), that the packages and PyYAML resolve
where the steps say, and the run time of the gate there.

---

## What NOT to do

- Don't add `// TODO` without an issue reference.
- Don't add backwards-compatibility shims for code paths nobody uses. If it's
  built, it must be called.
- Don't introduce a new abstraction with one implementation. Three concrete
  uses before extracting.
- Don't catch errors "just in case." Either name the failure mode or let it
  propagate.
- Don't add a test that mirrors the implementation. The implementation is
  what we're testing — the test must independently verify the contract.

---

## Code of Conduct

This project follows [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Same
standard applies to issues, PRs, and review discussion as to the project's
own audit cycle: cite, disagree on merits, and acknowledge what you can't
verify.

---

## Reporting security issues

See [`SECURITY.md`](SECURITY.md). Don't open public issues for security
concerns; use the disclosure channel documented there.

---

## License

MIT. Contributions are licensed under the same.
