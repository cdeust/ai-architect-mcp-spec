# A decision of the CI is proved before it is delivered

- **Date:** 2026-12-23
- **Decided by:** cdeust: "a proof is never postponed, it must precede the delivery". Pull
  request 519 changes what the gate accepts, what is started again, how the lanes share their
  work, what a column of story points is, and what a merge waits for. It is not delivered until
  these decisions are proved.
- **Same method:** [the verification policy](proved-verification-policy.md), and ADR-0062 of
  ai-architect-mcp-codebase.
- **Code:** `rattle/`; `scripts/ci-rattle.sh`; the job `gate-linux-proofs` of
  `.github/workflows/gate.yml`.

## Context

Each of these decisions was JavaScript, TypeScript or Python, with tests of examples. A test
shows that a case is right. It doesn't show that one bad mutant among any number of them refuses
a change, or that no order of jobs makes a run start twice. Some of these decisions judge every
later change, so a mistake in one is not caught by another check.

## Decision

1. **A table for one row, a theorem for all of them.** A program of `rattle/` prints what is
   decided of one mutant, job, cell, file or thread, and what is decided of the whole. The
   theorems are about lists of any length.
2. **A certificate for an algorithm.** How the mutants are shared among the lanes is a search for
   a good answer, and a table cannot hold it. Its result is checked, each time, before a lane runs
   any of it; the theorems say what a result is that passes the check. This is the method of
   R. M. McConnell, K. Mehlhorn, S. Näher and P. Schweitzer, "Certifying algorithms", *Computer
   Science Review* 5(2), 2011, pages 119–161
   ([doi:10.1016/j.cosrev.2010.09.009](https://doi.org/10.1016/j.cosrev.2010.09.009)).
3. **The callers hold no rule.** They read the facts and ask the table. The rules they had are
   removed. A question that a table does not answer is an error, never a default. Each language
   has one reader: `provedTable` (`packages/core/src/utils/proved-table.ts`), `tableReader`
   (`scripts/gate/proved-table.mjs`, which runs before anything is installed) and `ProvedTable`
   (`scripts/lib/proved_table.py`).
4. **A fact that costs a request is asked only while the answer depends on it.** The Python
   reader narrows the rows of the table fact by fact, so the order of the columns is the order of
   the questions, and no second rule says when to stop.
5. **The proof runs on the commit that is judged, and the merge requires it.** See "The required
   check".
6. **The search of a list is proved once.** `rattle/row_search` is the library of the step
   `held`: whether some row counts, for any number of rows. The six programs use it.

### The programs

| Program | What it decides | Its table | Who asks it |
|---|---|---|---|
| `gate_acceptance` | Whether a mutant is judged, what it is worth, whether the change is accepted | `scripts/gate/gate-acceptance.table.mjs` | `scripts/gate/acceptance.mjs`, for the gate on a machine and for `gate-linux` |
| `lane_shares` | Whether the shares hold each mutant once, and whether one matrix starts the lanes | `scripts/gate/lane-shares.table.mjs` | `scripts/gate/shares.mjs`, in each lane and in the plan |
| `job_retry` | What a job was to its run, whether somebody waits for the run, what is asked for it | `scripts/ci_job_retry.table.tsv` | `scripts/ci_job_retry.py` |
| `story_points` | Whether a table has a column of story points | `packages/validation/src/hard-output-rules/rules/story-points.table.ts` | `sp-column-rule.ts` |
| `merge_hold` | Whether a required job passed, whether a file judges the pull request, whether a thread holds, whether to merge | `.github/claude-review/merge-hold.table.tsv` | `.github/claude-review/merge_hold.py`, for the resolver |
| `verification_policy` | The status of a run | `packages/orchestration/src/decisions/verification-policy.table.ts` | [Its own record](proved-verification-policy.md) |

`rattle/tables.tsv` says which program prints which file. The script refuses a program without a
table, and a file named `*.table.*` that no program prints.

### The required check

`gate-linux-proofs` is a job of `gate.yml`. It checks out the commit of the event, the one that
the rest of the gate judges, takes Bazel and Rattle at the digests of `scripts/rattle-tools.json`,
and runs `scripts/ci-rattle.sh`: every theorem, every table byte for byte, and each weakened set
refused. A failed, cancelled, skipped or missing proof refuses the merge in two places:

- **`gate-linux` needs it.** Any result of `gate-linux-proofs` but success makes `gate-linux` red.
  So the branch protection of `main` needs no new name: `gate-linux` and `gate-macos`, as
  `ruleset-main.json` has them.
- **The resolver requires it by name.** A pull request runs its own `gate.yml`. One without the
  job, an older one included, is not merged by the resolver, which runs from `main`. It reads the
  jobs of the head of the pull request, so the proof of another head counts for nothing.

What runs the proofs is held for the owner's hand like the gate itself: `scripts/ci-rattle.sh`,
`scripts/lib/pinned-fetch.sh`, `scripts/rattle-tools.json`, and in `rattle/` the files
`.bazelrc`, `.bazelversion`, `MODULE.bazel` and `MODULE.bazel.lock`. A change to a program, a
theorem or a table is not held: the proof judges it, and the review reads it.

A run that finds the record of a run on `main` with the same files takes it, and the job ends in
seconds. The Pipeline of a pull request proved the same files a second time; it now leaves that to
the gate. The run after a merge and the tested receipt still prove for themselves.

### What was not chosen

- **Tests alone, with the proof in a later pull request.** The owner refused it: what is not
  proved is not delivered.
- **A proof of the search for the shares.** It would hold for one way of sharing, and have to be
  made again for a better one. The certificate holds for any.
- **A new name in the branch protection.** It would block every open pull request until its gate
  has the job, and add nothing to what `gate-linux` already requires.

## What is proved

"Any number" means that the theorem holds for lists of any length.

| Decision | Assurance | Theorems |
|---|---|---|
| A mutant is judged exactly when its span overlaps a line of the change | Proved, any number of changed ranges | `on_change_has_a_changed_line`, `a_changed_line_is_on_change` |
| A mutant is accounted for exactly when it was killed, timed out, did not compile or did not run, or was left out for the reason "equivalent" | Proved | `accounted_for_is_known`, `known_is_accounted_for` |
| The change is accepted exactly when every mutant is on a changed line, at a place that the text has, and accounted for, every lane shared the list that they report together, and no file turns mutation off | Proved, any number of mutants, lanes and files | `accepted_has_nothing_wrong`, `nothing_wrong_is_accepted` |
| Each mutant of the change is in exactly one lane, once; nothing else is in one; the mutants of one span are in one lane | Proved of every result that passes the check, any number of mutants and lanes | `each_mutant_has_one_lane`, `nothing_else_has_a_lane`, `one_span_has_one_lane` |
| There is a lane, and one matrix starts them all | Proved for the check, at GitHub's limit of 256 | `one_matrix_starts_the_lanes` |
| A job is started again only when GitHub gave it no machine, or it waited for one of those | Proved, any number of jobs | `a_stopped_job_ran_nowhere`, `any_other_job_waited`, `all_failed_are_stopped_or_waited`, `one_job_had_no_machine` |
| A run is started again only while GitHub allows it, and never when its pull request is closed or a sweep has dealt with it | Proved | `started_run_is_open`, `nobody_waits_for_a_closed_pull`, `nobody_waits_twice` |
| One request or none: every failed job, or one job with those that depend on it, never both | Proved: the answer is one of four, and the program prints no other | `its_claim`, with the four theorems above |
| No job without a machine is forgotten: it is started, or a person is asked | Proved | `nothing_is_forgotten`, `a_person_is_asked_at_the_end` |
| A column of story points is found exactly when a header says so in words, or the unit stands over an amount in a table of requirements | Proved, any number of columns and rows | `a_found_column_is_there`, `a_column_named_in_words_is_found`, `a_column_of_amounts_is_found` |
| A pull request is merged exactly when each required job passed, it is open and no draft, neither title nor label holds it, no file judges it, it is low-risk or approved, and no thread holds it | Proved, any number of files and threads | `merged_only_if_all_allow`, `merged_if_all_allow` |
| A file judges the pull request, or a thread holds it, exactly for the reasons listed | Proved | `a_file_that_judges_nothing`, `any_other_file_allows`, `a_resolved_thread_allows`, `a_stranger_holds_nothing`, `an_open_thread_holds` |
| Whether some row of a list counts | Proved, any number of rows | `found_is_some_row`, `some_row_is_found`, `none_counts`, `none_is_found` |
| Each program writes its table and does nothing else | Proved, for each of the six | `its_claim` |
| How each section is read back | Proved for the rule of the readers | `reads_<section>`, on `reads_back` of `decision_table` |
| The committed tables are the printed ones | Compared byte for byte in each run | `scripts/ci-rattle.sh` |

## What is not proved

**Inputs.** Each is read by a program with tests, and no theorem says that it is read right.

| Input | Where | What it is trusted for |
|---|---|---|
| The changed lines of a file, counted as the mutation tool counts them | `changedLines`, `toolRanges` of `gate-lib.mjs` | The ranges that a span is compared with |
| The mutants of the change, and the result of each | Stryker, `mutants.mjs`, `reportOfShare` | The list, its places and its statuses. A lane that drops or adds one gives another digest, and is refused |
| Two lists of mutants are the same | `mutantsDigest`, SHA-256 | Equal digests are taken for equal lists |
| A file turns mutation off for more than one line, and the reason of a directive | `blanketDisables`, one regular expression | One fact each |
| How many lanes the change asks for | `delivery-gate.json`: 2.06 s for a changed line, 2.93 s for a mutant, 223 s for a lane, measured on 23 December 2026 | The time of a run. Any count gives whole shares |
| What GitHub says of a run, a job, its steps and its annotations; which copy of a job is the original | `ci_job_retry.py` | The facts of a job. The names of the jobs that wait for others are held to the workflows by a test |
| Which runs a sweep reads | `ended_runs`, `last_sweep` | That a run is looked into at all |
| The tables of a section, without quoted and fenced ones | `section-tables.ts`, `requirement-definitions.ts` | The cells |
| What a header or a cell says | Five patterns of `sp-column-rule.ts` | The facts of a cell |
| The verdict of the Claude review on this head | `_review_refusal`, from the steps of its run ([decision](reviews-of-any-size.md)) | The fact "approved" |
| Whether a dependency update is low-risk | `_is_low_risk`: Dependabot's identity, a minor or patch version, the files of `ci.json` | The fact "low-risk" |
| The files the merge changes in `main` as it is now, held when the head conflicts with it | `_changed`, `git merge-tree` ([decision](reviews-of-any-size.md)) | The names |
| Which files judge pull requests, beside those the question `file` names | `_judges` of `merge_hold.py`, held to the workflows by a test | The third fact of `file` |
| The review threads | GitHub's GraphQL answer, `_review_threads` | Whether each is resolved, and what its author is to the repository |

**What the callers do between a fact and a table.** The JavaScript, the TypeScript and the Python
name the cells and go through the lists. Their tests compare them with the rule written a second
way or with examples of each answer, and check that another table gives another result. No mutant
of the changed production lines survives (JavaScript and TypeScript; the mutation tool does not
read Python).

**Changes of pull request 519 that decide nothing.** `excerpt` shortens what a violation quotes,
and gives its length. `lane-ignorer.mjs` leaves out of a lane what another lane runs: a mistake
there changes the digest, and the change is refused. `job-retry.yml` says when the program runs.

**The trusted base.** The Rattle compiler and its proof checker, at a pinned digest (its authors
say that no theorem covers them), the engines of JavaScript and of Python, git, and GitHub.

## Results

**The answers.** The tests of the gate, of the retry, of the rule and of the resolver that were
there pass, with the wording of some messages changed. Three answers are new:

- A lane that reports a span which ends before it begins, or a place that is no whole number, is
  refused as evidence of another change. It was refused as an unreadable report.
- A pull request that changes what runs the proofs is merged by the owner's hand.
- A pull request whose gate has no `gate-linux-proofs` is not merged.

**A checker that accepts anything would be seen.** The script makes the sources wrong in fourteen
sets, `rattle/weakened/`, and requires Rattle to refuse each of the 59 files that they name. Each
section of each table is wrong once in its rule alone (the code against its specification) and once
in its meaning (rule and specification changed together, so that only a theorem of
`proofs/` can see it). So are the reading, the printing and the claim of each program, and the code
and the meaning of the two libraries. All were refused. One was not at first: a wrong meaning of
"accounted for" passed, because no theorem said what it means. `accounted_for_is_known` and
`known_is_accounted_for` were added for it.

**Time.** The whole script took 5 min 16 s on 23 December 2026, in a Linux container with
4 CPUs that other work was using, as it did with one program: 31 s for the build, 4 min 12 s for
the fourteen refusals, the rest for the tools and the files. Rattle's own library and the proofs
of the six programs came from a cache filled at the same pins. Proved one after the other with
that library alone, the six take 62 s (6.5 s to 17 s each). The sets weaken several programs at
once and Rattle refuses them side by side, so a new program adds to the sets and not to their
number. On `ubuntu-latest`, with nothing cached, the first version with one program took
12 min 44 s; the first run of `gate-linux-proofs` will give the figure for six. It runs beside the
lanes and `gate-macos`, not before them.

The tables are small: the resolver reads what holds a pull request of 3,000 files in 0.22 s, and
`sp_not_in_fr_table` reads a table of 10,000 rows in 0.17 s.

**Size.** `gate-lib.mjs` went from 1,406 to 1,208 lines. Its new parts are files of their own.

## Consequences

- A change of one of these rules starts in its program: the specification, the code, the
  properties, then the output committed as the new table.
- An open pull request needs a run of the gate that started after this change is on `main`: its
  earlier runs have no `gate-linux-proofs`.
- This change edits `gate.yml` and the resolver, so the owner merges it by hand.

**Rollback:** revert the pull request. The tables, the programs and their callers are only in
this repository.
