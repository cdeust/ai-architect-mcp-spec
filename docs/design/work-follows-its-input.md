# The size of the input decides the size of the work

- **Date:** 2026-12-23
- **Decided by:** cdeust. A limit set by hand is a cause of failure at scale: "if the solution
  works for one user and not for 1,000, the code is bad". The same holds for time: a run on
  GitHub must not take days, nor a release hours, and both must last.
- **Applies to:** the hosted gate, and the runs of GitHub.
- **Proved by:** [the decisions of the CI](proved-ci-decisions.md). What the judge refuses, whether
  the shares are whole and what is started again are read from tables that proved programs print.

## Context

This decision has two parts. A run of the gate grew with the change it judged. And a run that
GitHub gave no machine stayed red until a person came.

### Time: what the gate cost

Measured on 23 December 2026, in the job logs of GitHub, on the runs of `gate.yml`:

| Run | Lanes | Mutants run | Mutation, all lanes | Longest lane job |
|---|---|---|---|---|
| 51098264594 (pull request 508) | 15 | 5,147 | 15,631 s | 3,481 s |
| 51114303441 (pull request 508) | 15 | 5,147 | 15,094 s | 3,458 s |
| 51215828765 (pull request 510) | 15 | 2,057 | 10,049 s | 2,293 s |
| 51253860173 (pull request 511) | 4 | 603 | 344 s | 360 s |

Run 51215828765 judged pull request 510 before its last commit, which touched two more files:
as merged, its files hold 2,457 mutants, the figure used below.

A lane spends 185 s besides its mutants: 115 s before the tool starts, 66 s for its first run
of the suite, 4 s after it (medians). `gate-macos` took 3.8 to 6.8 minutes when it did not
wait for a machine. The release took 2.5 minutes.

Three causes were found:

1. **Whole files were mutated, and only the mutants on changed lines were judged.** The tool
   ran 9,729 mutants to judge 1,308, on the four last pull requests:

   | Pull request | Changed production lines | Mutants judged | Mutants run |
   |---|---|---|---|
   | 507 | 81 | 57 | 1,522 |
   | 508 | 1,440 | 1,012 | 5,147 |
   | 510 | 422 | 205 | 2,457 |
   | 511 | 24 | 34 | 603 |

2. **At most 15 lanes.** Past it, a lane held several files, and its time grew with the change.
3. **Files were shared by their size in bytes**, which does not predict their cost: 70 to 99 %
   of the mutants of the slow lanes were static ones, which run the whole suite each.

### Machines: what a run lost in a queue

GitHub cancels a job for which it finds no machine. In the red runs of this repository from 16
to 23 December 2026, 27 jobs ended so, all of them on macOS, after 15 to 28 minutes in the
queue: 11 in the gate, 6 in the Pipeline, and 10 after a merge, before the job that tags the
release. Nothing started them again. Each has `runner_id` 0, no step, and the annotation "The
job was not acquired by Runner of type hosted even after multiple attempts".

## Decision

### Time

1. **A lane runs the mutants that are judged, and no others.** `scripts/gate/mutants.mjs`
   lists the mutants on changed lines with the tool's own instrumenter, and a plugin of the
   tool (`lane-ignorer.mjs`) leaves out of a lane what another lane runs. A mutant that
   nobody judged before is no longer run; one that was judged still is. A changed line is
   counted as the tool counts it (`toolRanges`): git ends a line at a line feed alone, and the
   parser of the tool also at a lone carriage return, at U+2028 and at U+2029 (ECMA-262 §12.3),
   so that one such character moved every line under it (review of pull request 519).
2. **The mutants are the unit of the share, not the files.** A mutant and those inside it stay
   together up to an even share, and the mutants of one span always do: the tool runs all it
   makes of a span, or none. The largest group goes first, to the lane with the fewest. So the
   tool runs the mutants of a share and no other. The plugin knows a file by the name the tool
   gives it, so two files of one lane never lend each other a mutant. `evenShares` of
   `scripts/gate/shares.mjs` carries the argument; the tests check it on 60 trees of expressions,
   and with the tool itself on two files of the same length. Whatever it makes is checked before a
   lane runs: each mutant in one lane, once, and those of a span together (`rattle/lane_shares`).
3. **The count of lanes follows the change:** the changed production lines, times 2.06 s, over
   223 s, rounded up. 223 s is what is left of the longest job that is not divided
   (`gate-macos`, 408 s) once the 185 s of a lane are taken. 2.06 s is measured: 2.93 s for a
   mutant, times 1,012 mutants on 1,440 lines. They are in `delivery-gate.json` with their
   derivation, and each lane prints its measured seconds beside the planned ones.
   The job that proves the decisions, `gate-linux-proofs`, came after this measure. It takes about 12
   minutes when it proves, and the lanes are not sized on it: it proves only what no run of `main`
   has signed ([proved-ci-decisions.md](proved-ci-decisions.md)).
   **Its mutants decide how many of those lanes work.** The plan reads git, which knows lines and
   not mutants, and a comment that no mutant spans is on a line without one. So a lane lists the
   mutants before it builds anything, as many lanes as the mutants fill (2.93 s each, over 223 s)
   share them, and one past those ends there. A lane reaches that point 25 s after it starts (run 51280247626).
4. **The 256 jobs of a matrix are GitHub's limit**, so past them the plan says on its log that
   each lane runs longer. No lane is dropped. The former bound of 15 is gone.
5. **The judge does not trust the lanes.** Each lane reports a digest of the list it shared.
   The judge refuses reports whose digests differ, or do not match the mutants they hold: a
   lane that skipped its share cannot pass for one that had none. It refuses a mutant on a line
   its own checkout does not change, or at a place the committed text of its file has not: that
   is evidence of another change. It cannot make the list again, since the tool is not installed
   where it judges; it holds every lane to the same one.
6. **No time limit is raised.** The 60 minutes of a lane job stay, to find one that hangs.
7. **The release stays as it is.** It builds and tests the tag again, in 2.5 minutes. To
   publish what the gate tested, a receipt must first bind that artifact to the commit: the
   pilot of `tested-receipt.yml` does this. The gain is 2.5 minutes at most, and until the
   receipt is required, a release that trusts an unproved artifact would weaken the check.

`gate.yml` already asked the plan for its lanes. The gate that judges a
pull request is the one of its first parent, so the pull request that brings this change is
still judged with 15 lanes and whole files.

### Machines

**A job that no machine ran starts again by itself**, with the jobs that depend on it and no
other (`scripts/ci_job_retry.py`, `.github/workflows/job-retry.yml`, the machine part of what
architect-os runs). It starts at once: it waited already, and a place in the queue costs nothing.

- *With which others.* None that failed on its machine, but those that depend on it, which GitHub
  starts with it. GitHub takes one request for a run that has ended: for one job, or for every
  failed one. When each bad job of the run had no machine they start together, and a job that failed
  only for want of them does not count: `gate-linux` is red when a lane had no machine, and would
  have made the lanes start one after the other. It is known by the file of its workflow, its name and
  its first step, which asks for the jobs it needs, and by no other step having failed (`AGGREGATES`).
  The name of a workflow says nothing: GitHub gives the title of the run in its place when the file has
  a `run-name`, and a pull request runs its own file. The
  jobs that say whether the proof is of the tested commit run whatever became of the proof, and are
  known the same way. A test reads the workflows for the jobs that run when one they need did not
  succeed, so a new one is noticed. The first version knew it by a step whose name begins with
  `Require`: any check may have one (review of pull request 518). Beside any other, they start one
  at a time, the one that has waited longest first, and the end of each attempt wakes the program
  for the next. GitHub lists the jobs an attempt did not run as copies, without the annotation (run
  51194495549 of architect-os, attempts 1 and 2), so the program reads the original's. The copy of a
  job without a machine has no number of a machine, where the original has 0, and GitHub calls that
  attempt `cancelled`, not failed (run 51537229102 of ai-architect-mcp-codebase, attempt 2). The first
  version read the failed runs alone and the number 0, so the second of two such jobs never had its
  turn.
- *Which job.* The three facts above, together. A job that ran has a machine and steps, so no
  failure of the code passes for one. A run that a person or a newer commit cancelled ends `cancelled`
  too, and is left as it is: a job of it was cancelled, and GitHub does not say that it had no machine
  for that one. Such a job is `halted`, and of a run that ended cancelled with one, nothing starts. GitHub
  says no more of a job that ran past its time limit (run 45162457452 of architect-os: three jobs
  cancelled after 360 minutes), so a run with one is left as it is too: it is red for that job whatever
  becomes of the others, and who starts it again starts them all. A
  first attempt copies no job, so one that ended cancelled is not looked into.
- *Which run.* Those of `main`, and those of the head of an open pull request. Of a pull request, only
  the last run of a workflow that lets a newer one cancel the older (`cancel-in-progress`): one that is
  closed and opened again has a second run at the same head, and the first, started again, would be the
  newer of the two and cancel it. The number of the pull request says which runs are of the same one, for a
  branch can have one into each base. It says too which pull request has to be open: another branch can be
  put on the same commit, and have one of its own. Without a number, it is one of the branch of the run.
- *When it ends.* No number of ours: GitHub runs a run again for 30 days and 50 times, its limits,
  then the log names the run and says that a person starts a new one.
- *What wakes it.* The end of every run of a workflow that asks for a macOS machine, and an
  hourly schedule for an end that was lost. Asked for every two hours in architect-os, GitHub
  gave a schedule every 7.7 hours in the median, so it cannot be the only one. The run that woke it is read by
  the number that the event gives, and no sweep before stands for this one: a list of GitHub can lack a run
  for some seconds after its end (run 51703929510 of ai-architect-mcp-codebase: ended at 02:08:20, in the
  list at 02:08:25, not yet at 02:08:23). The first version read the lists alone, so a sweep that was given
  one without that run succeeded, and every later one passed the run over. For the same reason each sweep
  that waits has its turn (`queue: max`): cancelled by a newer one, it would leave its run to the lists.
- *Which sweep was the last.* A run of this repository, on `main`, started by one of the two events of the
  file. The first version asked for the last run of the file on a branch called `main`. A pull request from
  the `main` of a fork can give the file an event of its own: its run has that name and that branch, and
  the runs that ended before it began were passed over.
- *What it costs.* A run is looked into once for each attempt, so the history adds nothing but
  the pages of its list.
- *What it cannot read.* Any error while one run is looked into is named in the log, stops no other run, and
  ends the sweep red. The next one then reads again all that ended since the last that succeeded.

**No verdict here reads an output of a workflow it calls.** GitHub gives none when the called run
ends cancelled, and architect-os lost a green Linux verdict to that. `gate-linux` reads the result
of its producers and the plan of `gate-linux-plan`, a job of the same file, and `gate-macos` reads
nothing. The one reader is `receipt` in `pipeline-after-merge.yml`: it needs the called workflow
to succeed, and starts again with it.

### What was rejected

- *Higher numbers.* A larger N fails on a larger input, and no measure says which N is right.
- *More lanes, files whole.* One file of 603 mutants with 34 to judge still costs a lane
  what 603 mutants cost.
- *A cyclic share of the mutants.* The tool ignores a piece of code with all it holds, so a
  nested mutant drags its parents into each lane: 1,687 mutants run for the 1,012 of pull
  request 508, against 1,012 with whole groups.
- *Incremental reports of the tool kept between runs.* They would have to be trusted across
  pull requests, and a stale one would hide a survivor.
- *Running every failed job of the run again.* It would run a test that failed on its merits a
  second time, and a failure of the code must stay one.
- *Fewer lanes for a change that looks large.* A person who may start the runs of a pull request
  can write 27,605 lines, and 256 lanes start. The judged mutants of a real change of that size
  need them, and lines are all the plan can read. What such a change of comments costs went from
  256 builds to 256 jobs of about half a minute; who may start a run is GitHub's approval of
  outside contributors, not a number here.
- *Another image or a longer wait for macOS.* The images are pinned already, and the wait is
  GitHub's.
- *A measured time per file, kept in the repository.* It is wrong at the next change of the
  suite, and nothing would say so.

## Result

### Time

| Pull request | Lanes before | Mutants run before | Lanes now | Mutants run now | Longest lane before | Expected now |
|---|---|---|---|---|---|---|
| 508 | 15 | 5,147 | 14 | 1,012 (72 or 73 each) | 57.6 min | 6.6 min |
| 510 | 15 | 2,457 | 4 | 205 (51 or 52 each) | 38.2 min | 6.7 min |
| 511 | 4 | 603 | 1 | 34 | 6.0 min | 3.9 min |

The change of pull request 511 was run both ways on one machine, with the lanes set to 2: 34
mutants in 52 s, judge included, against 603 mutants in 872 s. The 34 on changed lines had the
same places and the same results in both, all detected.

Expected: changed lines x 2.06 / lanes + 185 s. The lanes start together while the account has
free machines (20 jobs at once on the smallest plan); past them they wait their turn.

Measured since, in the gate of pull request 519
([run 51339328045](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/51339328045), 23
December 2026): 1,046 changed lines, ten lanes, 480 mutants, 48 in each, all detected. The lanes
spent 1,801 s on their mutants, for 2,150 s planned. They share the mutants by number, and one takes
longer than another: a lane spent from 35 s to 446 s on its 48, and the longest lasted 9 min 35 s,
for 6.7 min expected.

### Machines

`scripts/tests/test_ci_job_retry.py` runs the program against runs, jobs, annotations and pull
requests in the shape of GitHub's API, with 6,000 runs in the month in one case. That GitHub
starts the job alone was seen on the runs a person started again: attempt 2 of run 51253860173
ran `gate-macos` and kept the 11 other jobs. That the end of a run started by a job's own token
wakes the next workflow was measured in architect-os (run 51251761392).

On `main` since 09:06 UTC on 23 December 2026, the first version had started 22 runs again by 23:38,
67 times in all, in 56 sweeps that all succeeded (their logs). Ten of these runs are green since.
The twelve others ended on something that the program leaves as it is, as a job that failed on its
machine or a commit that is no longer the head of an open pull request.

## What this does not show

- One job at a time beside a failure, a run that ended in the second of the last sweep, and one
  read by its number before a list has it have run against the tests' GitHub only: it serves both
  events of `job-retry.yml` from `main`.
- A run whose end woke nothing, and that the lists of the next sweep lacked as well, is not started
  again: two faults of GitHub on the same run. It stays red, and a person starts it.
- The expected time of a lane is an average. The time of a mutant is not known before it runs, so
  the longest lane can last longer, as above.
