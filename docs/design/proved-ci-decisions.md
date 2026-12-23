# A decision of the CI is proved before it is delivered

- **Date:** 2026-12-23
- **Decided by:** cdeust: "a proof is never postponed, it must precede the delivery". Pull
  request 519 changes what the gate accepts, what is started again, how the lanes share their
  work, what a column of story points is, what a merge waits for, and when a proof made before is
  taken for this one. It is not delivered until these decisions are proved.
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
4. **A fact that costs a request is asked only when the answer still depends on it.** The Python
   reader takes a function for such a fact. It narrows the rows of the table fact by fact, and
   calls the function only when the rows with a yes and those with a no differ, so the order of the
   columns is the order of the questions, and no second rule says what to leave out. The first
   version stopped only once every row that was left agreed: a low-risk dependency update was then
   asked for its Claude review, which changes nothing for it, because an open thread still could
   hold it. An error of that request would have held the merge.
5. **The proof runs on the commit that is judged, and the merge requires it.** See "The required
   check".
6. **The search of a list is proved once.** `rattle/row_search` is the library of the step
   `held`: whether some row counts, for any number of rows. The seven programs use it.

### The programs

| Program | What it decides | Its table | Who asks it |
|---|---|---|---|
| `gate_acceptance` | Whether a mutant is judged, what it is worth, whether the change is accepted | `scripts/gate/gate-acceptance.table.mjs` | `scripts/gate/acceptance.mjs`, for the gate on a machine and for `gate-linux` |
| `lane_shares` | Whether the shares hold each mutant once, and whether one matrix starts the lanes | `scripts/gate/lane-shares.table.mjs` | `scripts/gate/shares.mjs`, in each lane and in the plan |
| `job_retry` | What a job was to its run, whether somebody waits for the run, what is asked for it | `scripts/ci_job_retry.table.tsv` | `scripts/ci_job_retry.py` |
| `story_points` | Whether a table has a column of story points | `packages/validation/src/hard-output-rules/rules/story-points.table.ts` | `sp-column-rule.ts` |
| `merge_hold` | Whether a required job passed, whether a file judges the pull request, whether a thread holds, whether to merge | `.github/claude-review/merge-hold.table.tsv` | `.github/claude-review/merge_hold.py`, for the resolver |
| `proof_record` | Which paths are an input of the proof, what the record of a run is worth, whether to prove | `scripts/rattle-record.table.tsv` | `scripts/rattle_record.py`, for `ci-rattle.sh` |
| `verification_policy` | The status of a run | `packages/orchestration/src/decisions/verification-policy.table.ts` | [Its own record](proved-verification-policy.md) |

`rattle/tables.tsv` says which program prints which file. The script refuses a program without a
row, a row without a program, and a file named `*.table.*` that no row names. It reads every row,
whether or not a newline ends the last one: the first version skipped that row, and its table was
compared with nothing.

### The required check

`gate-linux-proofs` is a job of `gate.yml`. It checks out the commit of the event, the one that the
rest of the gate judges, takes Bazel and Rattle at the digests of `scripts/rattle-tools.json`, and
runs `scripts/ci-rattle.sh`: every theorem, every table byte for byte, and each weakened set
refused. It does so in two steps, and the job believes only the first
([why](#what-a-program-may-do-while-it-is-proved)). A failed, cancelled, skipped or missing proof
refuses the merge in two places:

- **`gate-linux` needs it.** Any result of `gate-linux-proofs` but success makes `gate-linux` red,
  and so does the proof of another commit: the job says which commit it proved, and `gate-linux`
  compares that with the one it judges. A job that names none is refused too. So the branch
  protection of `main` needs no new name: `gate-linux` and `gate-macos`, as `ruleset-main.json` has
  them.
- **The resolver requires it by name.** A pull request runs its own `gate.yml`. One without the job,
  an older one included, is not merged by the resolver, which runs from `main`. It reads the jobs of
  the head of the pull request, so the proof of another head counts for nothing.

What says which proofs run, and how, is held for the owner's hand like the gate itself:

- the script `scripts/ci-rattle.sh`, what it fetches with (`scripts/lib/pinned-fetch.sh`), and the
  versions and the claim that `scripts/rattle-tools.json` pins;
- what decides that a proof is left out: `scripts/rattle_record.py`, its table
  `scripts/rattle-record.table.tsv` and the reader of that table, `scripts/lib/proved_table.py`;
- the list of the tables, `rattle/tables.tsv`: a row that goes takes a comparison with it;
- every file that Bazel reads for itself, wherever it is in `rattle/`: `BUILD`, `*.bazel`, `*.bzl`,
  `.bazel*`, `MODULE.bazel.lock` and `WORKSPACE*`.

A change to a program, a theorem or a table is not held: the proof judges it, and the review reads
it. A new program comes with a `BUILD.bazel` and a row of the list, so the owner merges it.

After a merge, `main` proves in a job of the same two steps, `proofs`, in the Pipeline that a push
starts and in the one that follows a merge by the resolver. The release tag waits for it. It runs
beside the tests, so it no longer adds its time to theirs: in run
[51288264914](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/51288264914) the job
`regression`, with the proof of one program in it, took 12 min 27 s of a chain of jobs that wait for
one another. The Pipeline of a pull request leaves the job out, since the gate proves. The tested
receipt has a job `proofs` too. It has no permission to ask what another run proved, and proves
everything.

### What a program may do while it is proved

The proof builds the programs of a pull request, then runs them, on a machine that holds the token
of the job and says whether they are proved. The log of [run
51339328045](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/51339328045) counts 102
actions of Bazel under `processwrapper-sandbox`. That gives an action a folder of links to its
inputs, and hides nothing: a process can read every file of the machine, see the other processes and
use the network ([Bazel's documentation](https://bazel.build/docs/sandboxing)). So nothing here
rests on that sandbox:

- **The token is in another step.** `ci-rattle.sh name` has it. It writes what the commit holds,
  names the record and asks GitHub, and it builds and runs no program. `ci-rattle.sh prove` has no
  token in its environment. To unset it in one script would not do: Linux keeps the environment that
  a process started with in `/proc/<pid>/environ`, where another process of the same user reads it
  ([proc_pid_environ(5)](https://man7.org/linux/man-pages/man5/proc_pid_environ.5.html)).
- **The second step has no word to say.** The commit, the name of the record and the run that proved
  come from the first. The job takes one thing from the second: whether it succeeded
  (`steps.proof.outcome`). Whatever a program writes to the outputs of its step, nothing reads it.
- **A program has one claim.** Rattle proves that a program keeps its own claim, which its author
  writes. One that claims less could do anything once it is proved, and Rattle's threat model says
  not to rely on the author's text ([its
  details](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/THREAT_MODEL_DETAILS.md)).
  So `proofs/Guarantee.antt` has to be, byte for byte but for the name of the program, the text
  whose SHA-256 is in `scripts/rattle-tools.json`: the program writes its table on the standard
  output, makes no other call to the system, and does not panic.
  `rattle/decision_table/specs/Lib.antt`, which says what printing is, is held the same way.
  `proofs/Lib.antt` has to begin with the header and `mod Guarantee`: a claim that is not a part of
  the proofs, or is in a comment, would be checked by nothing. The seven programs have this one
  claim. None reads anything, so no other claim is allowed.
- **A program gets an empty environment**, by `env -i`.
- **A weakened set changes sources, and nothing else.** Before anything is built, `git apply
  --numstat` and `git apply --summary` say what each set would change. A file that the commit has
  not, one that is no `.rt` or `.antt`, a new, removed or renamed file and a new mode each stop the
  script. A set could otherwise change a build file, and be refused for that. `git apply` then
  applies it, with no fuzz. The first version used GNU `patch`, and looked at no set beforehand.

### One merge at a time

Each end of the gate, of the review or of the Pipeline starts a run of the resolver, so two pull
requests could be merged by two runs at once. Each had read the state of its pull request before the
other merged. The job `resolve`, which reads and then merges, now runs once at a time for the whole
repository, in the order the runs came (`concurrency`, group `merge-into-main`). `queue: max` makes
them wait: without it, GitHub keeps one waiting job and cancels it when another comes. With it,
GitHub lets a hundred wait and cancels the next ([the
syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax), [the
limits](https://docs.github.com/en/actions/reference/limits)). To start a cancelled run again takes
it up. The job took 12 s in run 51288264914, and the tests that follow a merge are not in the group.

### What is proved is what the commit holds

`scripts/rattle_record.py` lists the inputs as git has them at the commit: `rattle/`, the tables,
and the files of the list above. Each must be a file, of mode 100644 or 100755. A link or a commit
of another repository says where bytes are and not which they are, so it stops the script. An input
that the commit lacks, or that differs from it in the working tree, stops it too. The programs and
the tables that are proved are written from the blobs of the commit to a folder of its own. Nothing
is copied from the working tree. The first version did copy it, and passed over links in silence.

`rattle/` holds sources (`src/*.rt`), specifications and proofs (`specs/`, `proofs/`, `*.antt`),
`weakened/*.patch`, `tables.tsv` and the files that Bazel needs. Any other path stops the script: a
`.bazelrc` could add an option, and a `.bzl` file a rule. The rules of Rattle take `proved = False`,
`unproved` and `axioms`, which leave a part of the proof out. So each `BUILD.bazel` has to be, byte
for byte, what `rattle_record.py` writes for a crate with nothing but its name and what it depends
on, and `MODULE.bazel` what it writes for the sources of Rattle that the script fetched. Bazel runs
with `--nosystem_rc`, `--nohome_rc` and `--noworkspace_rc`, so no file adds an option to those of
the script. The first version believed the build files, and left them to the review.

Python runs with `-I` in every script and workflow of the repository that gives it a program as a
text, or a module (`-m`). Without it, Python looks for `hashlib` or `json` in the working directory
first, so a file `hashlib.py` in a pull request could have written the digest of its choice
([the `-I` option](https://docs.python.org/3/using/cmdline.html#cmdoption-I)). One test plants such
files, and another reads every command.

### When a proof is not made again

**The commit that is judged has no say in it.** `ci-rattle.sh` asks `rattle_record.py`, with its
table and the reader of that table, as the first parent of the commit has them, `HEAD^1`: for a pull
request, the commit of `main` that it merges into. They are written from git to a folder outside the
tree. The first version asked the files of the commit itself. A pull request that changed `proof 0
needed` to `proof 0 done` in the table would have had a green job, with no proof and nothing to
compare its table with. Three more things hold, whatever the tables say:

- When the first parent lacks one of the three, everything is proved. This pull request adds them.
- The answer is the number of a run, that GitHub lists and that counted. Without one, everything is
  proved, even if the table of `main` says `done`.
- After an error of any kind, everything is proved.

The name of a record is the SHA-256 of the mode, the blob and the path of every input, and of the
three files that judge, as the first parent has them. Any run can leave an artifact of any name, so
an artifact only says which run to look at. What is in it is never read. A run counts when GitHub
says all of this, asked in this order:

1. the artifact comes from this repository, and from the branch `main`;
2. the run was started by a push, or by the end of another workflow, and it is the run of the
   workflow that proves on `main` after such an event: `pipeline.yml` for a push,
   `pipeline-after-merge.yml` for the other;
3. in one of its attempts, its job of the proof succeeded, and so did the step of that job which
   leaves the record. That step runs only if the step that proves succeeded, so a record never rests
   on another;
4. the commit that this job proved and its first parent, listed from the trees that GitHub gives for
   them, have the same name. A tree that GitHub cuts is an error.

The facts of the first line are in the answer that lists the artifacts. Each of the others costs
requests, made only when those before it hold.

**The commit is not the `head_sha` of the run.** A merge by the resolver starts no push run, since
its token starts none. Its tests run in the `workflow_run` run that merged it, and that run has the
head that `main` had before. Run
[51288264914](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/51288264914) has the
`head_sha` 22cad6d3, and the log of its job shows the checkout of 71765c94, the merge of pull
request 513, made 15 s after the run began. Six other runs of this kind, from 51253297461 back to
50900280906, are alike: none has the `head_sha` of the commit it tested. So the job says it in its
name, `proofs of <commit>`: GitHub fills that name in when the job starts, from the workflow of
`main` and from the same expression as the checkout. A test holds the two expressions to each other,
and the names of the jobs and of the step to what `rattle_record.py` looks for.

### What was not chosen

- **Tests alone, with the proof in a later pull request.** The owner refused it: what is not proved
  is not delivered.
- **A proof of the search for the shares.** It would hold for one way of sharing, and have to be
  made again for a better one. The certificate holds for any.
- **The cache of the CI for the record.** A pull request has caches of its own,
  `actions/cache/restore` looks there first, and it doesn't say where it found one: a pull request
  could leave the record it needs. And a run that follows a merge can't write the caches of `main`
  ([GitHub's
  documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#cache-access-for-low-trust-workflow-triggers)).
- **To believe the name, the branch and the event of a record.** The first version did. It never
  asked whether the job of the proof had succeeded, on which commit, or with which files.
- **The commit from the artifact.** It is what the run says of itself.
- **The script of `main` for the whole proof.** A change of the script, or of the versions it pins,
  would be proved by the ones it replaces, and first run after its merge. The script of the pull
  request proves, and the owner's hand holds a change to it. What it asks of `main` is only whether
  to prove at all.
- **`ci-rattle.sh` as one step, with the token taken out of the environment before the programs
  run.** The environment of the shell that started them keeps it, and they could still write what
  the job gives.
- **The proof as a part of `regression`.** The first version had it there. The other commands of
  that job come from the commit too, and each would have run beside the token and before the record.
- **A new name in the branch protection.** It would block every open pull request until its gate has
  the job, and add nothing to what `gate-linux` already requires.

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
| An input of the proof is a file, and any other path is refused | Proved | `a_counted_path_is_a_file`, `any_other_path_is_refused` |
| The proof is left out exactly when a run counts: this repository, `main`, the event and the workflow that prove there, a job of the proof that succeeded, the same files | Proved, any number of runs | `what_is_left_out_was_proved`, `what_was_proved_is_left_out`, `what_others_leave_is_nothing`, `one_is_enough` |
| Whether some row of a list counts | Proved, any number of rows | `found_is_some_row`, `some_row_is_found`, `none_counts`, `none_is_found` |
| Each program writes its table and does nothing else | Proved, for each of the seven. The text of this claim is held by its digest | `its_claim` |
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
| The verdict of the Claude review on this head | `receipt.py`, `_review_refusal` | The fact "approved" |
| Whether a dependency update is low-risk | `_is_low_risk`: Dependabot's identity, a minor or patch version, the files of `ci.json` | The fact "low-risk" |
| The files of the pull request, refused when GitHub's list may be partial | `_pr_files` | The names |
| The review threads | GitHub's GraphQL answer, `_review_threads` | Whether each is resolved, and what its author is to the repository |
| What git says of the commit: modes, blobs, paths | `rattle_record.py` | The inputs. A blob has git's own digest, SHA-1 with the detection of collisions, and GitHub names it the same way |
| What GitHub says of the run that left a record, of its jobs, and the tree of a commit | `rattle_record.py` | The six facts of a run |
| Two lists of inputs are the same | `name_of`, SHA-256 | Equal digests are taken for equal lists |
| The job named `proofs of <commit>` ran the proof on that commit, and its step left the record because of it | The workflows of `main`, held by tests. They are not in the name of the record | The commit whose files are compared |
| The claim of a program, and what printing is | Two texts, held by their SHA-256 in `rattle-tools.json`. That they say what this page says of them is read, not proved | That a proved program does nothing to the machine that runs it |
| What proves a pull request | Its own `gate.yml`, `ci-rattle.sh`, `pinned-fetch.sh`, `rattle_record.py` for what it writes and refuses, `rattle-tools.json` and `MODULE.bazel.lock`. The gate runs them as the pull request has them, the first step with the token, and the resolver holds a change to any of them for the owner's hand | That everything is proved, or that `main` is asked |

**What the callers do between a fact and a table.** The JavaScript, the TypeScript and the Python
name the cells and go through the lists. Their tests compare them with the rule written a second way
or with examples of each answer, and check that another table gives another result. No mutant of the
changed production lines survives (JavaScript and TypeScript). The mutation tool does not read
Python or shell. There, 115 changes made by hand in `rattle_record.py`, `ci-rattle.sh`,
`proved_table.py` and `merge_hold.py` each fail a test. One more changes nothing: a run whose jobs
name no commit is refused by its own fact, and would be refused by the next, since there are no
files to compare. The three jobs that prove and the job that merges are read by a test, which sees
each of 12 broken copies of the first and 4 of the second.

**Changes of pull request 519 that decide nothing.** `excerpt` shortens what a violation quotes,
and gives its length. `lane-ignorer.mjs` leaves out of a lane what another lane runs: a mistake
there changes the digest, and the change is refused. `job-retry.yml` says when the program runs.

**The trusted base.** The Rattle compiler and its proof checker, at a pinned digest (its authors
say that no theorem covers them), the engines of JavaScript and of Python, git, and GitHub.

## Results

**The answers.** The tests of the gate, of the retry, of the rule and of the resolver that were
there pass, with the wording of some messages changed. Four answers are new:

- A lane that reports a span which ends before it begins, or a place that is no whole number, is
  refused as evidence of another change. It was refused as an unreadable report.
- A pull request that changes what runs the proofs is merged by the owner's hand.
- A pull request whose gate has no `gate-linux-proofs` is not merged.
- A gate whose proof is of another commit, or names none, is red.

Two more things are red: a program that claims anything but to print its table, and a weakened set
that changes more than sources.

**A checker that accepts anything would be seen.** The script makes the sources wrong in fourteen
sets, `rattle/weakened/`, and requires Rattle to refuse each of the 68 files that they name. Each
section of each table is wrong once in its rule alone (the code against its specification) and once
in its meaning (rule and specification changed together, so that only a theorem of
`proofs/` can see it). So are the reading, the printing and the claim of each program, and the code
and the meaning of the two libraries. All were refused. One was not at first: a wrong meaning of
"accounted for" passed, because no theorem said what it means. `accounted_for_is_known` and
`known_is_accounted_for` were added for it.

**Time.** Measured on 23 December 2026, in a Linux container with 4 CPUs that other work was using
(load average 11 to 20). The first step took 0.8 s. The second took 10 min 39 s: 38 s for the build,
8 min 13 s for the fourteen refusals, the rest for the tools and for removing the files. A second
run took 39 s and 7 min 42 s for the same two parts, and the script before it had two steps 23 s and
5 min 8 s. The builds asked for are the same in the three, so the load of the machine is the likely
cause; it was not measured apart. Rattle's own library and proofs already made came from a cache
filled at the same pins, which a copy of the script was given for these runs. Proved one after the
other with that library alone, the first six programs take 62 s (6.5 s to 17 s each). The sets
weaken several programs at once and Rattle refuses them side by side, so a new program adds to the
sets and not to their number. On a hosted runner, with nothing cached, `gate-linux-proofs` took 11
min 57 s for the first six programs ([run
51339328045](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/51339328045)): 9 min 23 s
for the build, which proves Rattle's own library too, and 2 min 11 s for the fourteen refusals. The
first version, with one program, had taken 12 min 44 s. The job runs beside the lanes and
`gate-macos`, not before them.

The tables are small: the resolver reads what holds a pull request of 3,000 files, the most GitHub
lists, in 0.11 s, and `sp_not_in_fr_table` reads a table of 10,000 rows in 0.17 s.

**Size.** `gate-lib.mjs` went from 1,345 lines on `main` to 1,208. Its new parts are files of their
own.

## Consequences

- A change of one of these rules starts in its program: the specification, the code, the properties,
  then the output committed as the new table.
- An open pull request needs a run of the gate that started after this change is on `main`: its
  earlier runs have no `gate-linux-proofs`.
- This change edits `gate.yml` and the resolver, so the owner merges it by hand.
- No run of `main` has left a record that counts. The first run after the merge has a parent that
  lacks what judges: it proves everything and leaves none. The next one proves everything and leaves
  the first. A later change of one of the three files that judge has the same effect. Until then the
  path that finds a record is tested with GitHub replaced
  (`scripts/tests/test_ci_rattle_record.py`).
- An artifact lives 90 days, unless the repository says less. If no input changes for that long, the
  next run on `main` proves again and leaves a new record.

**Rollback:** revert the pull request. The tables, the programs and their callers are only in
this repository.
