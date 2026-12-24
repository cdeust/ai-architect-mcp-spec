# The size of the input decides the size of the work

- **Date:** 2026-12-23
- **Decided by:** cdeust. A limit set by hand is a cause of failure at scale: "if the solution
  works for one user and not for 1,000, the code is bad". The same holds for time: a run on
  GitHub must not take days, nor a release hours, and both must last.
- **Applies to:** every package, past code included, the hosted gate, and the runs of GitHub.
- **Proved by:** [the decisions of the CI](proved-ci-decisions.md). What the judge refuses, whether
  the shares are whole and what is started again are read from tables that proved programs print.

## Context

This decision has three parts. A run of the pipeline stopped, or dropped data, at numbers that
somebody chose. A run of the gate grew with the change it judged. And a run that GitHub gave no
machine, or no answer, stayed red until a person came.

### Limits: what a run lost at a number

Every constant, schema bound, `slice` and retry count of `packages/*/src` was read at its
use, with what became of the input past it. Four classes:

- **A, meaning:** the length of a digest, an enumeration, a score between 0 and 1. Not a cap.
- **B, platform:** a limit somebody else imposes, with its source. Work past it goes on, by
  pages or batches.
- **C, guard:** protects a resource from a broken or hostile input. What is past it is named.
- **D, chosen:** a number somebody picked. It goes.

What class D did, on examples now held by tests: a Define whose third review found something
new was refused, since two revisions were spent; a Plan naming 65 files was refused; the
ninth recalled memory and the text past the 800th character of the others never reached a
drafter; the 65th run file removed a run in progress; an answer of 1,001 characters was
refused.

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

### Services: what a run lost beside a queue

Three repositories share the program that starts such a job again: this one, architect-os and
ai-architect-mcp-codebase. Their failed runs from 24 November to 24 December 2026 were read there
job by job, and the counts are its own (its ADR-0061, point 8).

| Repository | Failed runs | Jobs that GitHub lost |
|---|---|---|
| ai-architect-mcp-spec | 376 | 2 |
| architect-os | 478 | 4 |
| ai-architect-mcp-codebase | 87 | 1 |

A lost job is one whose machine went away in the middle of a step, or whose first step that failed
only asks for something, a checkout or an artifact, and got no answer. In the same month 22 reviews
of this repository ended without an answer of the model, and one merge on an `HTTP 502` of GitHub.
Nothing was wrong in any of these commits, and each run waited for a person.

## Decision

### Limits

Each of these decisions is proved in Rattle and read from the table that the proved program prints:
[what a limit became is proved before it is delivered](proved-limits.md).

1. **A loop ends when a round brings nothing new, not at round N.** One rule serves the
   repairs of a Define, of a Plan and of a section (`packages/orchestration/src/progress.ts`).
   A round brings progress when it leaves fewer findings open than every round before it, or
   when it holds a finding that none of them held.
   - *Same finding* is decided on something stable, never on a judge's words: the claim or the
     axis with the cited source and quote (Define), the acceptance criterion (Plan), the
     violation as the rule writes it (section).
   - *It ends.* A round of the first kind lowers the smallest number left open, so there are
     at most as many as the first round has findings. Each other round is charged to one
     statement of what is reviewed, whose count is fixed when the loop starts. So a loop asks
     for at most `1 + findings of the first round + statements` repairs. A Plan, whose
     findings can only name criteria of the Define, has at most twice as many redrafts as
     there are criteria.
   - *A redraft that repeats a proposal already sent back* ends the review
     (`PLAN_DRAFT_REPEATED`): its reviewer would read the same bytes.
2. **The other loops end on a set that is finite.** A judge is asked again for the claims it
   left unread while that count falls. The scope review is asked again until a reason for
   refusing its reply comes back; there are five. A question with options is asked again until
   the same answer comes back. A Plan draft holding a character no one can see is redrafted
   until its refusal (code point and field) comes back. `step()` ends when the run meets a
   position it already met.
3. **Work past the size of a response goes on by pages.** The MCP response budget of 100,000
   characters stays (class B). An action, a state, a Define, a Plan or a review past it is
   read by pages of its text (`text_offset`), with the digest of the whole on each page; a
   batch by whole invocations; a file by its content. Nothing is refused for its length.
4. **Judges get as many invocations as their claims need.** An invocation holds one page, or
   twice its first claim with the document when the document alone is longer: so the document
   is sent again at most once for as many characters of claims, and the total is at most
   twice the claims plus one document and one claim for each judge.
5. **The operator may set a budget; the server sets none.** `PRD_GEN_PLAN_VERDICT_CAP` and
   `PRD_MAX_CONCURRENT_RUNS` are optional. Absent, every claim is judged and every run starts.
   Set, what goes past them is refused with both numbers. A value that is not a positive whole
   number is refused by name and never read as "no limit".
6. **What accumulates has a way out by date.** Runs leave memory half an hour after their last
   use. A finished run's file goes with it, an unfinished one 30 days after it was last
   written. No count of runs removes any. The history of quality scores is no longer pruned at
   10,000 rows; it is read by pages (`before`), so the thousandth call costs what the first
   did.
7. **A message says all it has to say.** Identifiers, violations, quotes and errors are whole.

#### Inventory

| Bound, as it was | Class | Past it, before | Now |
|---|---|---|---|
| `HOSTED_REVISIONS` 2 (Define) | D | refused, whatever the last review found | progress |
| `MAX_PLAN_REVISIONS` 2, `MAX_PLAN_DRAFT_REDOS` 2 | D | review ended | progress; repeated refusal |
| `MAX_ATTEMPTS` 3 (section) | D | section failed | progress |
| `REVIEW_REPLY_RETRIES` 1, `MAX_SCOPE_REVIEW_ATTEMPTS` 6 | D | run ended | repeated refusal reason |
| judge asked "once more" | D | run ended | while the unread claims fall |
| 3 unmatched answers to a question | D | the default taken, or the run failed | the same answer twice |
| `COALESCE_CAP` 16 (`step()`) | D | step failed | a position met twice |
| `verdict_cap`, required; default budget with a cap | D | run ended with `review_budget_exceeded` | optional, no default |
| `PLAN_FILES_MAX` 64, `PLAN_RISKS_MAX` 16, 300 characters a risk | D | plan refused | gone |
| `PLAN_FILE_PATH_MAX` 256 | D | plan refused | 4,095 and 255 a name: Linux `PATH_MAX`, `NAME_MAX` (C) |
| `SESSION_ID_MAX` 128 | D | receipt refused | gone; the alphabet stays (A) |
| `MAX_AXIS_CITATIONS` 8, quotes at 160 characters | D | reply refused, quote cut | gone |
| `MAX_CLARIFICATION_TURNS` 50, 1,000 characters a turn | D | answer or question refused | gone |
| `MAX_PIPELINE_ERRORS`, 500 characters an error | D | oldest errors dropped, text cut | gone |
| `MODEL_REPLY_MAX_CHARS` 50,000, section shares (`review_share`) | D | draft refused | gone |
| `MODEL_ACTION_MAX_CHARS` as a refusal | B misused | `prompt_too_large`, `PLAN_ACTION_TOO_LARGE`, `plan_policy_action_too_large` | pages; it only splits batches |
| `MAX_RESPONSE_CHARS` 100,000 as a refusal | B misused | `*_response_too_large`, `policy_state_too_large` | text pages |
| policy: 8 skills, total bytes | D | `plan_policy_too_large` | gone |
| grounding: 8 KiB, 384 characters a name; `over_limit` in the answers of Codebase | D | packet refused | gone; every reference is answered |
| impact evidence: 8 KiB, 32 paths, 32 symbols, 32 facts | D | input refused | gone |
| recall: 8 results of 800 characters | D | dropped, cut | whole |
| git history at 2,400, codebase context at 2,000 characters | D | cut | whole |
| grounding in prompts: 15 symbols, 10 communities, 10 processes | D | dropped | whole |
| input bundle: per-field budgets, `limit`, `hops`, `depth` maxima | D | input refused | gone |
| Jira report of 400 words, `TICKET-` three digits | D | tickets past 999 refused | gone; more digits |
| `maxSections` 11, `maxStrategies` 16 | D | sections past them dropped | gone |
| judge rationale at 500 characters, 3 issues of a refused ticket reply | D | cut | whole |
| claim evidence at 400 or 600 characters | D | cut | the source lines, whole |
| `MAX_LISTED_IDS` 20, quoted spelling 24 | D | ids counted, not named | all named |
| opt-out window 240, dependency prose 200, code span 200 | D | text not read: false refusals | the block that holds it |
| known symbols: 200,000 names of 512 characters | D | check refused | gone |
| `DEFAULT_CAP` 8 concurrent runs | D | 9th run refused | operator's, optional |
| 64 kept runs, resident size ceiling | D | a run in progress removed | by date |
| `MAX_EVIDENCE_ROWS` 10,000, 200 rows a query | D | oldest scores deleted | pages |
| implementation diff at 400,000 characters | D | review refused | the runtime's longest string (C), refused by name |
| benchmark: 200 steps, 4,000 characters of `stderr`, 10 violations | D | run stopped, text dropped | a step that moves nothing; whole |
| `ASK_USER_MAX_OPTIONS` 4 | B | | kept: Claude Code's question takes 2 to 4 options; the question names the other kinds, and any can be typed |
| `MAX_RESPONSE_CHARS`, `ACTION_PAGE_CHARS` | B | | kept: the page size |
| `MAX_GIT_MARKER_BYTES` 1 MiB | B | | kept: Git reads no more of a `.git` file |
| `IDLE_RUN_MS`, `ABANDONED_RUN_MS` | C | | kept: retention by date, sources in `kept-runs.ts` |
| `CONNECT_TIMEOUT_MS`, call timeouts of the benchmark | C | | kept: find a process that hangs; the error names it |
| five tries on HTTP 429 of `scripts/external-judge` | C | | kept: a provider that never answers; that claim is named, the others go on |
| 100,000 filled cells a document (`markdown-it`) | C | | the library's: complete rows still count |
| nine digits in `FR-`/`AC-` numbers, `TEST-` names at 32 characters, step name 32, skill name 64 | A | | forms of identifiers; the skill name is the Agent Skills format |
| thresholds (0 to 1 scores, cluster of 5 verdicts, KPI gates) | A | | they judge quality and refuse no work |

### An interactive planning run reads the code observations

`define_grounding_v1` was refused unless `planning_stage` was given, so the three repositories
worked together in the hosted loop only. Any run started with `plan_step` now takes it, for
the same uses: the questions, the drafts and their revisions, the scope review, the judges
and the check of cited references. The judges also read the operator's answers, since an
interactive Define rests on them. Without `plan_step` it is refused
(`plan_grounding_requires_step`); beside `reviewed_define_v1` it still is
(`plan_define_mismatch`), because the review of that Define already binds it.

### A rule about tables reads tables

Issue #512, with the rules it touches: point 10 of
[document-rules-at-the-draft.md](document-rules-at-the-draft.md).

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

**A job that got no machine or no answer starts again by itself**, with the jobs that depend on it
and no other (`scripts/ci_job_retry.py`, `.github/workflows/job-retry.yml`). What a job came to, why
its run starts again, whether somebody waits for it, when, and what is asked for it are read from
the table of a proved program ([`rattle/job_retry`](proved-ci-decisions.md)).

- *For what.* One of four causes, and no other failure:

  | Cause | What happened | When it starts again |
  |---|---|---|
  | `machine` | GitHub had no machine for a job | At once: it waited already, and a place in the queue costs nothing |
  | `loss` | GitHub lost a job, for the first time | At once |
  | `outage` | GitHub lost a job of a run that was started again already | After a wait |
  | `silence` | What a job of `main` asked did not answer, and the job says so | After a wait |

- *How long a wait is.* As long as the run has lasted, from its creation to its last end. So the
  wait doubles each time, and a limit of any length is met without a number for it: the weekly one
  of the Claude account as well as an overload of a minute.
- *What a loss is.* GitHub says that it lost the machine, or the first step that failed is one that
  only asks for something, and what it wrote says that no service answered. Such a step is one that
  GitHub adds (`Set up job`, `Pull <image>`) or one that uses an action of GitHub's (`actions/`),
  and its name is read from the workflow files, so there is no list to keep. A step that judged the
  commit and failed first makes the failure its own, whatever failed after it. So does a refusal: a
  version of an action that is not there, or a file to send that no step made, does not come by
  asking again. One message says both, "Docker pull failed", and an image that is not there is asked
  for again as well, until GitHub's end. GitHub's API gives what a job wrote without the step that
  wrote it. So a refusal passes for a loss when a step before it got no answer and went on, as a
  checkout that asked twice does. It costs one more attempt, which writes its own annotations: the
  refusal is alone there, unless the service failed again.
- *What a silence is.* A job that got no answer writes one fixed word as a notice, and `UNREACHED`
  names the three that count. A session that failed says why with `scripts/ci_session_failure.py`:
  `RATE_LIMIT` and `PROVIDER` are the model's silences, and an expired credential or a request that
  is too long is a failure that a person reads. A program that asked GitHub writes `GITHUB`, under
  the title `No answer` ([which answer is one](#who-says-that-github-did-not-answer)).
- *Whose word counts.* What a job writes is the word of whoever wrote its branch, so a silence
  starts something on `main` alone. In a run of a pull request or of a tag it starts nothing. When
  the run ends, the log of `Job retry` names it once and says so, and a person or an agent runs its
  failed jobs again. The names of the steps are the author's too. They say that a job
  was lost in a run of this repository's own files only: in a run of a fork, GitHub asks nobody for
  a new agreement when it starts again, and there only GitHub's own word on its machine counts.
- *With which others.* None that failed on its machine, but those that depend on it, which GitHub
  starts with it. GitHub takes one request for a run that has ended: for one job, or for every
  failed one. When each bad job of the run has the same cause they start together, and a job that
  failed only for want of them does not count: `gate-linux` is red when a lane had no machine, and
  would have made the lanes start one after the other. It is known by its workflow, its name and its
  first step, which asks for the jobs it needs, and by no other step having failed (`AGGREGATES`).
  The jobs that say whether the proof is of the tested commit run whatever became of the proof, and
  are known the same way. A test reads the workflows for the jobs that run when one they need did
  not succeed, so a new one is noticed. The first version knew it by a step whose name begins with
  `Require`: any check may have one (review of pull request 518). Beside any other, they start one
  at a time, the one that has waited longest first, and the end of each attempt wakes the program
  for the next. GitHub lists the jobs an attempt did not run as copies, without the annotation (run
  51194495549 of architect-os, attempts 1 and 2), so the program reads the original's.
- *Which job had no machine.* The three facts of the context, together. A job that ran has a machine
  and steps, so no failure of the code passes for one. GitHub also ends a job `cancelled` when it
  loses the machine that had taken it (jobs 89677208160 and 89678094883 of
  cdeust/ai-architect-mcp-codebase, with a machine and no step), and its annotation says so: that is
  a loss. A run cancelled whole, by a person or for a newer commit, ends `cancelled` and not
  `failure`, and is left as it is.
- *Which run.* Those of `main` and of a release tag, and those of the head of an open pull request.
  A review runs on `main` and names a head in its title: it starts again only while that head is the
  one of an open pull request. A request to Claude names its issue or its pull request in its title,
  and starts again only while that one is open (`scripts/ci_run_awaited.py`).
- *When it ends.* No number of ours: GitHub runs a run again for 30 days and 50 times, its limits,
  then the log names the run and says that a person starts a new one.
- *What wakes it.* The end of every run of the other workflows, and an hourly schedule for a wait
  that ends or an end that was lost. A test derives the list from the files. Asked for every two
  hours in architect-os, GitHub gave a schedule every 7.7 hours in the median, so it cannot be the
  only one.
- *What it costs.* A run is looked into when it ended and when its wait ends, so the history adds
  nothing but the pages of its list.
- *What is done twice.* Nothing. No session of a workflow here has a permission to write in the
  repository, and a test holds that. A merge that was made, a tag, a branch and a pull request of
  the mention are found at the next attempt. Two jobs were not so. The publishers of the reviews
  posted every comment again: each comment now ends with a hidden mark, the run and the digest of
  its text, and a later attempt posts the missing ones. The job that closes the issues of a merge
  closed one, then could lose its comment: a later attempt writes it.

<a id="who-says-that-github-did-not-answer"></a>**A refusal is said, a silence is said to be one.**
A status from 400 to 499 says that the request is at fault: a wrong credential, a missing
permission, a thing that is not there. A wait changes none of it, so the program fails and writes no
word. Any other answer says nothing of what was asked: a status 5xx, no connection, a body that is
cut, a GraphQL answer without all the review threads. Three answers under 500 ask to come back, and
count as a silence too: a limit, which GitHub answers with 403 as well as 429 or with an error of
GraphQL, a request that took too long, and a merge under which `main` or the branch moved. The two facts, does it blame the request and does it
ask to wait, are read by `scripts/lib/github_silence.py`, and the section `reply` of the table
answers.

Each program that asks GitHub and that a workflow runs says it: the resolver, the two reviews, the
answer to a mention, the close of issues, and the scripts and steps that start `git` or `curl`,
which start through that same file. `git` has no status for most of its failures, so its words are
read. They were measured on a server of the test's own that refuses the connection, resets it, closes
it before its answer, in the handshake of TLS or in the middle of its answer, or goes silent: git
2.43.0, by HTTP, and by TLS with OpenSSL and with GnuTLS. The test plays them again with the library
of its machine. What was read in the source of curl and not measured is named as such in the program.

No step holds a copy of that decision. A job that has no checkout takes the file otherwise. The job
`tag`, which has the key that writes on `main` and no file of any commit, is given the program and
its table by the job that verified the proof, as a value. `recipes` checks out those files alone,
from the commit of its workflow. A step keeps what `gh`, git or ssh wrote and gives it to the program
(`--said`). Four copies in shell took a refused credential (`Authentication failed`, a status 401 to
git) for a silence. A test lists every file that asks GitHub: each says the word or has its reason
not to, and the word itself is in that program alone.

**No verdict here reads an output of a workflow it calls.** GitHub gives none when the called run
ends cancelled, and architect-os lost a green Linux verdict to that. `gate-linux` reads the result
of its producers and the plan of `gate-linux-plan`, a job of the same file, and `gate-macos` reads
nothing. The one reader is `receipt` in `pipeline-after-merge.yml`: it needs the called workflow
to succeed, and starts again with it.

### What was rejected

- *Higher numbers.* A larger N fails on a larger input, and no measure says which N is right.
- *No end to a loop but the host's.* A drafter and a reviewer that repeat themselves would
  spend the host's money for nothing. The proof of point 1 is what allows the count to go.
- *Comparing findings on their text.* A judge words the same finding another way each time,
  so every round would look new.
- *A digest or summary of what does not fit.* The reader would decide on less than the text,
  and nothing would say what is missing.
- *Reading the run files of earlier versions.* Their states count attempts that no longer
  exist. A run lasts minutes to hours: it is started again, and the refusal says so.
- *More lanes, files whole.* One file of 603 mutants with 34 to judge still costs a lane
  what 603 mutants cost.
- *A cyclic share of the mutants.* The tool ignores a piece of code with all it holds, so a
  nested mutant drags its parents into each lane: 1,687 mutants run for the 1,012 of pull
  request 508, against 1,012 with whole groups.
- *Incremental reports of the tool kept between runs.* They would have to be trusted across
  pull requests, and a stale one would hide a survivor.
- *Running every failed job of the run again.* It would run a test that failed on its merits a
  second time, and a failure of the code must stay one.
- *A program that asks again by itself, three times or for ten minutes.* An outage or a limit of the
  account lasts for hours, and the count would be a number of ours. A machine that waits costs what
  one that works does, and a run that waits costs nothing.
- *A list of the words of a refusal.* Each action refuses in words of its own. The network, a status
  5xx and an action that gives up read the same everywhere. A text that nobody has seen leaves the
  job to a person.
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

### Limits

These scenarios are tests. Each goes past an old bound, and fails on the sources before this
change:

| What goes past the old bound | Test |
|---|---|
| A Define of 2,000 claims: each is judged, once | `long-define.test.ts` |
| A Define refused 25 rounds in a row, each time for something else, then accepted; 6 rounds of 40 refusals | `long-define.test.ts` |
| A Plan sent back as long as each review says something new | `reviewed-plan.test.ts` |
| A planning run without a verdict cap; 1,000 claims of an ordinary run, judged without a question | `reviewed-plan.test.ts`, `self-check-verify-budget.test.ts` |
| A Step of 300 files and 1,000 risks | `plan-proposal-schema.test.ts` |
| A code graph packet of 1,000 symbols and 500 references; 1,000 call facts; a scope of 300 files | `impact-evidence.test.ts` |
| A model action one character over a response, and one five times as long, read whole by pages | `largest-action.test.ts` |
| A batch of 1,000 invocations whose names alone are over a response | `bound-envelope-action.test.ts` |
| A policy, a request, a review and a state longer than one response | `planning-surface.test.ts`, `semantic-review.test.ts` |
| A clarification that goes on as long as the user does; a question of 200,000 characters | `clarification-turn-bounds.test.ts` |
| 1,000 memories recalled, a git report and a skill of any length | `global-recall.test.ts`, `git-history.test.ts`, `policy-skills.test.ts` |
| 100 runs in progress in one server; a run found after 300 others | `run-semaphore-default-cap.test.ts`, `kept-runs.test.ts` |
| 1,000 quality scores read by pages while others are recorded | `evidence-learning.test.ts` |
| 1,200 tickets; each issue of a reply with 300 bad ones | `jira-tickets.test.ts`, `jira-ticket-contract.test.ts` |
| 1,000 requirements without a criterion, each named | `listed-ids.test.ts` |

How it was seen: the tests of this change were run on a copy of the tree that held the sources
of `main` (22cad6d), built and bundled. Each scenario above failed there and passes here. The
requests of the planning tests name no verdict cap, which those sources refuse; the
`orchestration` tests were run a second time with a cap of 1,000,000 filled in, so that each one
fails for its own bound.

What a host sees change is listed in the CHANGELOG.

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

`scripts/tests/test_ci_job_retry.py` and `test_ci_job_retry_causes.py` run the program against runs,
jobs, steps, annotations and pull requests in the shape of GitHub's API, with 6,000 runs in the
month in one case. With the program and the table before the three other causes, the second one ends
with 37 failures and 36 errors. `test_ci_run_awaited.py` says whom a run is waited for by.
`test_ci_no_answer.py` and `test_ci_no_answer_of_git.py` give each program that asks GitHub a silence
and a refusal, and `test_ci_no_answer_of_a_step.py` does it to the steps that need the output of
their command, with a server and a client that say what they are told. That GitHub starts the job alone was seen on the
runs a person started again: attempt 2 of run 51253860173 ran `gate-macos` and kept the 11 other
jobs. That the end of a run started by a job's own token wakes the next workflow was measured in
architect-os (run 51251761392).

On `main` since 09:06 UTC on 23 December 2026, the first version had started 22 runs again by 23:38,
67 times in all, in 56 sweeps that all succeeded (their logs). Ten of these runs are green since.
The twelve others ended on something that the program leaves as it is, as a job that failed on its
machine or a commit that is no longer the head of an open pull request.

## What this does not show

- No run of GitHub has started again yet for a loss or a silence: `job-retry.yml` runs from `main`,
  so it does so from the merge on. The words of a lost job were read on the seven that there were.
- One job at a time beside a failure, and a run that ended in the second of the last sweep, have
  run against the tests' GitHub only: it serves both events of `job-retry.yml` from `main`.
- The expected time of a lane is an average. The time of a mutant is not known before it runs, so
  the longest lane can last longer, as above.
- No live model ran on the new loops. The tests play scripted drafters and reviewers, so they
  show when a loop goes on and when it stops, not how many rounds a real model needs. The
  worst case of point 1 is large for a large Define; the host's budget is what bounds the cost.
- Text pages were read by tests over the server's own stdio, not by each MCP client.
