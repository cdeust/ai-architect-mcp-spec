# The status of the verification policy comes from a table that a proved program prints

- **Date:** 2026-12-22
- **Decided by:** cdeust, who asked for Rattle to back the decisions of Spec and of
  ai-architect-mcp-codebase.
- **Same design:** [ADR-0059 of ai-architect-mcp-codebase](https://github.com/cdeust/ai-architect-mcp-codebase/blob/main/docs/adr/ADR-0059-proved-verdict-table.md),
  for the verdict of `codebase_verify`.
- **Amended on 2026-12-23** by [the decisions of the CI](proved-ci-decisions.md): the program is
  proved to print its table and to do nothing else, and the gate proves it before a merge, where
  `regression` did beside it.
- **Replaced on 2026-12-23** by [Every fact behind the policy status comes from a proof](proved-verification-policy.md):
  the row "the four facts are right" below no longer holds, and the program is now
  `rattle/verification_policy`.

## Context

A run ends with `pass`, `needs_attention` or `blocked`. architect-os reads that status
before it lets a Plan or a Build start. Four checks decide it: a finding of the Define, a
claim whose verdict the policy blocks on, too few claims judged, and judges of different
models that disagree. The rule was spread over the branches of `evaluatePolicy` and
`evaluateRunPolicy`, and tests played examples of it.

[Rattle](https://github.com/anthropics/rattle) proves that a program meets a
specification for every input. It compiles programs written for it, on x86-64 Linux, so
it cannot prove this TypeScript.

## Decision

1. **The rule is a proved program, `rattle/policy_status`.** It decides the most severe
   demand of the four checks. Its properties are proved too: a finding of the Define, a
   blocked claim or a check that the policy blocks on always blocks, and nothing else does;
   one more demand never makes the status milder; the status is a pass exactly when no
   check demanded anything.
2. **The program prints its whole decision, and that output is committed**: 64 rows, in
   `packages/orchestration/src/decisions/policy-status.table.ts`.
3. **Spec holds no second rule.** `evaluatePolicy` establishes the facts and looks the
   status up. The type of the key lists every combination, so the compiler refuses a
   table that lacks one. The reasons stay in TypeScript: they decide nothing.
4. **The job `gate-linux-proofs` of the gate proves the program again** (`scripts/ci-rattle.sh`;
   it was `regression` before [the decisions of the CI](proved-ci-decisions.md)), compares its
   output with the table byte for byte, then requires Rattle to refuse weakened programs.
5. **The compiler comes from the release of ai-architect-mcp-codebase**, which builds it
   from Rattle's sources. `scripts/rattle-tools.json` pins its digest. It is a tool of the
   CI: no install downloads it. `rattle/MODULE.bazel.lock` fixes each Bazel module by its
   digest, those of Rattle's own lock file at the pinned commit, and the script refuses any
   other.

## What the proof covers, and what it does not

| Step | Assurance |
|---|---|
| The rule, for the 64 combinations | Proved by Rattle |
| The printing of the table, and that the program does nothing else | Proved: `main-returns`, by the claim of `proofs/Guarantee.antt`. A test also reads the 64 rows against the policy written a second way |
| The committed table is the printed one | Compared byte for byte in `gate-linux-proofs` |
| The four facts are right | Not proved: counting claims and comparing judges stay in TypeScript, with their own tests |
| The verdicts of the judges | Not proved: they are answers of a model |
| The compiler | Trusted at a pinned digest. Its authors say that no theorem covers it |

## Result

The statuses and the reasons do not change: the tests of the policy pass unmodified.

Measured on 22 December 2026 on `ubuntu-latest`
([run 51151197640](https://github.com/cdeust/ai-architect-mcp-codebase/actions/runs/51151197640)
of ai-architect-mcp-codebase, where the program was written): the theorem and the
properties are proved, the program prints the committed table byte for byte, and Rattle
refuses the weakened program. The script takes 12 min 44 s, which `regression` now adds
to each pull request.

The review of the same work in ai-architect-mcp-codebase then found that its properties
held one direction only. The four of this program had the same gap: Rattle accepted a
policy that always blocks, and one where a failed check of coverage or of agreement never
blocks, each written in both the specification and the program. `unsampled_blocks`,
`disagreement_blocks`, `blocks_only_on_block` and `quiet_passes` were added. Measured the
same day in a Linux container of 4 CPUs: the whole script passes with the eight
properties, and Rattle refuses both policies.

A change of the policy now starts in `rattle/policy_status`: the specification, the
program and its properties, then the output committed as the new table.

**Rollback:** revert the pull request.
