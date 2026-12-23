# Every fact behind the policy status comes from a proof

- **Date:** 2026-12-23
- **Decided by:** cdeust, who asked on 23 December for a proof of the two steps that
  [the first record](proved-policy-status.md) said were not proved: the printing of the
  table, and the four facts that the status reads.
- **Same design:** ADR-0062 of ai-architect-mcp-codebase, for the nine facts of `codebase_verify`.
- **Extended by:** [the decisions of the CI](proved-ci-decisions.md), the same day: five more
  programs, a library for the search, and the job of the gate that proves them all.
- **Code:** `rattle/`; `packages/orchestration/src/decisions/`;
  `packages/orchestration/src/handlers/verification-policy.ts`; `scripts/ci-rattle.sh`.

## Context

A run ends with `pass`, `needs_attention` or `blocked`. The rule that gives this status was
proved. The four facts it reads were TypeScript, with tests of examples: a claim whose verdict
the policy blocks on, too few claims judged, two models that disagree, and a finding of the
Define. A fact is about any number of verdicts, judges and claims, and a table answers for a
finite number of combinations, so a table alone cannot hold it.

## Decision

1. **The printing is in the theorem.** `main` builds the bytes of the committed file and
   writes them. A run that ends with status 0 has written exactly `specs.output`, and makes no
   other call than those writes. `reads_status`, `reads_held` and `reads_heard` prove that the
   rule by which Spec reads the file (the first line that begins with the section and the
   cells) gives the decision's own answer.
2. **What a loop does at each step is a table.** `rattle/verification_policy` prints three
   sections: `status` (256 rows), `held` (4 rows: does some row count so far) and `heard` (256
   rows: what the judges of a claim said so far). An answer of `held` or `heard` is, letter for
   letter, the first cells of the next step (`held_goes_on`, `heard_goes_on`).
3. **What a loop comes to is a theorem of any length.** The proofs go by induction over the
   list of verdicts. `disagree` is true for a claim exactly when two models gave it different
   verdicts, whatever the number of judges and however the claims are mixed.
4. **Spec holds no rule of its own.** `decisions/verification-policy.ts` gives the cells of a
   line, and `provedTable` of `@prd-gen/core` takes the rest of the line as the answer. A missing line is an error, never a
   default. `finalize.ts` asks the same table whether the policy blocks on a verdict; it had a
   second copy of that rule.
5. **The proof of the printing and of the reading is shared.** `rattle/decision_table` is the
   library of ai-architect-mcp-codebase, word for word. Its proof is made again here, so a
   copy that drifts is still proved. The step `held` and its theorems are in `rattle/row_search`,
   which the six programs use.
6. **What is proved is not proved again.** The digest of all the inputs of the proof
   (`rattle/`, the table, the pins, the scripts) names a record. A run that finds a record of
   this name, left by a run on `main`, takes it. Any change of an input proves everything.

### What was not chosen

- **`rattle/row_rules` of ai-architect-mcp-codebase for the search.** Its theorems are about a
  loop that the server compiles from the proved text. Rattle's text does not compile to
  TypeScript, so the loop here goes through a table, and the theorem has to be about the steps
  of that table.
- **A cache of the CI for the record.** The caches of a pull request are its own, and
  `actions/cache/restore` looks there first and doesn't say where it found one. A run started
  by `workflow_run` can't write the caches of `main`
  ([GitHub's documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#cache-access-for-low-trust-workflow-triggers)),
  and the pipeline after a merge is such a run. The record is an artifact. It counts only if its
  run was on `main` of this repository, and was started by a push or after a merge.
- **The record for the tested receipt.** `tested-receipt.yml` gives its test jobs no permission
  but to read the code, and says that the tests ran on a commit. It proves everything each time.

## What the proof covers, and what it does not

"Any number" means that the theorem holds for lists of any length.

| Step | Assurance | Where |
|---|---|---|
| The status, for all combinations | Proved | `finding_blocks`, `claim_blocks`, `unsampled_blocks`, `disagreement_blocks`, `blocks_only_on_block`, `passes_only_quiet`, `quiet_passes`, `is_monotone` |
| The printing of the table | Proved | `decision_table`: `is_printing`, `is_printed`, `has_stopped`; `verification_policy`: `its_claim` |
| How the table is read back | Proved for the rule | `decision_table`: `reads_back`; `reads_status`, `reads_held`, `reads_heard`, `held_goes_on`, `heard_goes_on` |
| A claim has a verdict that the policy blocks on | Proved, any number of verdicts and any list | `found_is_some_row`, `some_row_is_found`, `blocking_is_some_listed`, `some_listed_is_blocking` |
| Two models disagree on a claim | Proved, any number of claims, judges and verdicts | `claims_are_apart`, `disagree_is_two_models`, `two_models_disagree`, `disagreement_is_two_models`, `two_models_are_a_disagreement` |
| Which claims were judged, for the share that the policy asks for | Proved, any number of verdicts | `judged_is_by_a_judge`, `by_a_judge_is_judged` |
| The committed table is the printed one | Compared byte for byte | `scripts/ci-rattle.sh` |

Each rule of the policy has a proof. This is what is not proved:

- **The inputs.** The verdicts of the judges, which are answers of a model. The findings of the
  document rules, one of which is enough for the fact "a finding of the Define"; each rule has
  its own tests. The number of claims that had to be judged.
- **One division and one comparison.** "Too few claims judged" is the number of judged claims,
  divided by the number that had to be judged, below the policy's minimum. The theorem says which
  claims count as judged. The arithmetic is that of the JavaScript engine, on floating-point
  numbers, and is trusted like the rest of the engine.
- **The TypeScript between a verdict and the table.** It names the cells, asks once per verdict
  and keeps each answer in a map by claim. `verification-policy-table.test.ts` compares it with
  the policy written a second way, on every combination of the status and on every list of up to
  four verdicts for one claim and three for two. Rattle proves only code of its own language.
- **The trusted base.** The Rattle compiler at its pinned digest, with its proof checker (its
  authors say that no theorem covers the compiler), and the JavaScript engine.

## Results

**The answers do not change.** The tests of `verification-policy.test.ts` pass unmodified.
Two were added, for the text of the reasons and for a share exactly at the minimum: no test
failed when one of those was wrong. The old and the new `evaluatePolicy` were also compared
on 300,000 generated inputs, in a test that is not kept: same status, same claims, same
ratio, same reasons. One order may differ. The claims with a disagreement are listed in the
order of their first verdict, and before it was the order of their first verdict by a named
model.

**A checker that accepts anything would be seen.** The stage made the sources of this program
wrong in twelve ways, `rattle/weakened/`, and required Rattle to refuse each at the file that the
patch names; the sets of today cover [the six programs](proved-ci-decisions.md). They are: each rule against its specification, each meaning (rule and specification changed together), the
reading, the printing, the claim of `main`, and the library's code and meaning.

**Time**, with this program alone. Measured on 23 December 2026 in a Linux container with 4 CPUs that other work was
using. The whole script took 5 min 16 s, with the proofs of Rattle's own library taken from a
cache that was filled at the same pins: 53 s for the build, which proved the two crates of this
repository, and 1 min 45 s for the twelve refusals. The rest went on fetching the tools and
removing the files. The library was not proved again there: that needs up to 9.0 GB of memory, and
other work was running in the same 16 GB. It was proved from clean the same day for
ai-architect-mcp-codebase, in 29 min 11 s with the ten programs of that repository (its ADR-0062).
On `ubuntu-latest`, the stage took 12 min 44 s for the first version of this program. The first
run of this change there will give the new figure.

When nothing that the proof reads has changed, the digest takes 0.08 s and the question to GitHub
0.6 s. No run on `main` has left a record yet, so the path that finds one is tested with GitHub
replaced (`scripts/tests/test_ci_rattle.py`).

`evaluatePolicy` takes 2 ms for 100 verdicts, 26 ms for 1,000 and 188 ms for 10,000, in the same
container. Each verdict costs a call to a model first.

## Consequences

- A change of the policy starts in `rattle/verification_policy`: the specification, the
  program, its properties, then the output committed as the new table.
- The jobs that prove, `gate-linux-proofs` and `regression`, read the list of artifacts and the
  event of a run. Their token has `actions: read` for it. If GitHub doesn't answer, everything is
  proved.
- An artifact lives 90 days. If no input changes for that long, the next run on `main` proves
  again and leaves a new record.

**Rollback:** revert the pull request. The table and the rules are only in this repository.
