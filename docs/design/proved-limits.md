# What a limit became is proved before it is delivered

- **Date:** 2026-12-23
- **Decided by:** cdeust: a decision that a pull request adds or changes is proved, and read from
  the table that the proved program prints, before the pull request is delivered.
- **What was changed:** [the size of the input decides the size of the work](work-follows-its-input.md).
  A count that somebody chose no longer stops a run. This record says which decisions took the
  place of the counts, and what is proved of them.
- **Same method:** [the decisions of the CI](proved-ci-decisions.md). The libraries, the reader
  (`provedTable`), the script, the job `gate-linux-proofs` and the weakened sets are the same.
- **Code:** eight programs of `rattle/`, and the modules that read their tables.

## Context

A loop that stops at round 3 ends whatever it does. One that goes on while something new comes
back ends only if "something new" cannot go on for ever, and no test of examples shows that. The
same holds for a text read by pages (does the last page come, is a character lost between two?), and
for a list of claims shared among invocations (is one left out, is one asked twice?). These are
statements about any number of rounds, pages and claims, so they are proved for any number.

## Decision

1. **Each decision is a function of named facts, in a program of `rattle/`.** The program prints
   its table; the module beside the table names the facts and asks it. The rules that the callers
   had are removed. A missing line is an error, never a default.
2. **A loop is proved to end by a measure that falls, or by a set that fills up.** The program holds
   the loop as a recursion on the list of its rounds, replies or pages, and the theorem bounds it by
   the size of the input.
3. **A fact that takes work stays with the caller:** sizes, clocks, regular expressions, membership
   in a set. "What is not proved" names each.
4. **A decision that had two copies has one.** Six pagers each refused an offset and named the next
   one in their own words; `reply_pages` decides for all. The two loops of the benchmark share one
   end of a run. One search finds how many items fit a page (`largestFittingCount`), for the pages
   and for the prompts that an envelope keeps. A Plan's code observations beside a reviewed Define were
   refused in the schema and again where the Define is read; `server_runs` refuses them, for both.
5. **The tables of the server are beside those of the run,** in `decisions/` of orchestration, which
   has the budget of a response as well. The compiled output of `packages/mcp-server` is committed, so
   a table there would have a second copy that no program prints, and `scripts/ci-rattle.sh` refuses
   such a file.
6. **Nothing of the CI changes.** `scripts/ci-rattle.sh` proves every program that `rattle/` holds and
   compares every table that `rattle/tables.tsv` lists. The weakenings of these programs are in the
   eleven sets by section that were there, and in four more for the programs of five and six sections.

### The programs

| Program | What it decides | Its table | Who asks it |
|---|---|---|---|
| `asked_again` | What follows a review, a reply, a drafted Plan, a drafted section; whether a finding is one that came back | `packages/orchestration/src/decisions/asked-again.table.ts` | `asked-again.ts` |
| `work_size` | Whether every claim is judged; whether a claim joins the open invocation; whether the user is asked another question; whether a benchmark drives a run on | `packages/orchestration/src/decisions/work-size.table.ts` | `work-size.ts` |
| `server_runs` | Whether a run starts; whether it reads the observations of the code, or refuses them; when it leaves the memory; when its file goes | `packages/orchestration/src/decisions/server-runs.table.ts` | `server-runs.ts` |
| `reply_pages` | Whether an answer is given in one; whether a page starts at an offset; whether another follows; how many items it holds; what is left out of an envelope, and what a line stands for | `packages/orchestration/src/decisions/reply-pages.table.ts` | `reply-pages.ts` |
| `text_blocks` | Which lines are one block; which blocks a heading or a lead speaks of; whether a block opts out of a topic | `packages/validation/src/hard-output-rules/rules/text-blocks.table.ts` | `text-blocks.ts` |
| `stated_dependencies` | The item that a dependency is written for; the item that a dependency word is said of; whether an item needs itself | `packages/validation/src/stated-dependencies.table.ts` | `stated-dependencies.ts` |
| `table_findings` | Which numbers make a run; how missing numbers are named; whether a risk has no answer; whether requirements have no source | `packages/validation/src/hard-output-rules/rules/table-findings.table.ts` | `table-findings.ts` |
| `claim_evidence` | How far the item of a claim goes; how much of it a judge reads | `packages/verification/src/claim-evidence.table.ts` | `claim-evidence.ts` |

### Every decision that the change adds or changes

*Finite*: booleans in, one of a few answers out. *List*: what it comes to over any number of rows.
The facts of each are the columns of its table.

| Decision | Where it is asked | Its answers | Kind |
|---|---|---|---|
| A round of review findings brings progress | `progress.ts` `bringsProgress`, for the Define, the Plan, a section, the feasibility gate and the implementation review | settled, fewer, charged, ended | Finite, and a list of rounds |
| A finding is one that came back | `define-findings.ts` `sameFinding`, for the Define and its scope review | came_back, different | Finite |
| Judges are asked again for the claims they left unread | `self-check-replies.ts` `readPlanningReplies` | the same | The same |
| A refused reply is asked again: scope review, question with options | `semantic-review.ts`, `match-offered-option.ts` | taken, again, refused | Finite, and a list of replies |
| `step()` goes on without the host | `runner.ts` `step` | the same: a position is a reply | The same |
| What follows a drafted Plan | `plan-progress.ts` `afterDraft` | reviewed, repeated, again, unusable | Finite |
| What follows a drafted section | `validate-and-advance.ts` | passed, again, failed | Finite |
| A verdict cap refuses the panel, or asks the user | `self-check.ts` | all, refused, asked | Finite |
| A claim joins an invocation | `self-check-verdicts.ts` `buildJudgeIndex` | joins, begins | Finite, and a list of claims |
| The clarification asks a question, asks whether to go on, or goes on | `clarification.ts` | question, ask, proceed | Finite |
| A benchmark drives a run on | `pipeline-kpis.ts` `afterStepOf` | stopped, ended, goes_on | Finite, and a list of steps |
| A run starts under the operator's limit | `start-pipeline.ts` `capacityRefusal` | starts, run_limit_invalid, run_capacity_exceeded | Finite, and a number |
| Observations of the code are read on a planning run, an interactive one included, and refused beside a reviewed Define | `start-pipeline.ts`, `types/plan-review.ts` `PlanningRequestSchema` | absent, read, plan_grounding_requires_step, plan_define_mismatch | Finite |
| A run leaves the memory; its file is removed | `kept-runs.ts` `sweep`, `run-files.ts` `sweep` | stays, leaves, dropped; kept, removed | Finite, and a list of runs or files |
| An answer is given in one, or by pages of its text | `text-page.ts` `boundText`, `get-pipeline-state.ts` | one, page | Finite |
| A page starts at an offset, and which is the next | `text-page.ts`, `plan-review-page.ts`, `page-plan-response.ts`, `page-validation-report.ts`, `page-action-response.ts`, `quality-history-page.ts` | page, empty, no_number, past_the_end; another, last | Finite, and a text |
| How many items a page holds | `fit-page.ts` `largestFittingCount`, for the six pagers, the prompts of an envelope and the questions of a state | found, longer, shorter | Finite, and a search between two numbers |
| A line stands for a prompt, or for an action | `bound-envelope-action.ts` `withPromptsKept`, `withActionShed` | itself, stub | Finite, and a list of prompts |
| What an envelope leaves out to fit | `bound-envelope-action.ts` | nothing, content, action, later_prompts, prompts | Finite |
| The text that speaks of a block, and an opt-out in it | `text-blocks.ts`, `lexicon.ts` `hasExplicitOptOut` | gap, joins, begins; part, list, next, itself; opts_out, nothing | Finite, and lists of lines and blocks |
| The item that "Depends on" belongs to | `cross-ref-validator.ts` `addDependencies` | this, none, same; on_line, opened, named, nobody | Finite, and a list of lines |
| A sentence says that an item depends on itself | `quality-rules.ts` `selfDependencies` | of_it, of_another; names, on_itself | Finite, and a list of names and words |
| How missing numbers are named | `listed-ids.ts` `missingIds` | nothing, one, both, ends | Finite, and a list of numbers |
| Which of the numbers that are there make a run | `listed-ids.ts` `presentIds` | joins, begins | The same |
| A risk has no mitigation; requirements have no source | `quality-rules.ts`, `numbering-rules.ts` | complete, missing; traced, untraced | Finite, and a list of cells |
| The evidence of a claim | `claim-definition.ts` `itemEnd`, `claim-extractor.ts` | belongs, ends; item, two | Finite, and a list of lines |

No other line of the change decides anything: a bound of a schema that is gone, a text that is no
longer cut, a list that is given whole, and the forms of identifiers (`TICKET-1000`, a code symbol),
which are regular expressions.

### What was not chosen

- **A program for each package, or one for all.** A program is proved in one step, and holds one
  subject. Eight of two to six sections each are read and weakened section by section.
- **To leave the search for the size of a page to its tests.** The first version of this record did,
  since the length of a JSON text is known only when it is written. The theorems need no length: they
  hold for any answer to "does it fit", and say what the search makes of it.
- **Weakened sets of their own.** Each set is one more build. The numbered ones weaken a section
  of every program at once.

## What is proved

"Any number" means that the theorem holds for lists of any length.

| Decision | Assurance | Theorems |
|---|---|---|
| A repair loop ends | Proved, any number of rounds: it asks for at most 1 + the findings of the first round + the allowance repairs | `a_loop_ends`, `a_repair_brings_progress` |
| A round is sent for repair exactly when it leaves fewer findings than every one before it, or a new one while the allowance lasts | Proved | `fewer_is_sent`, `something_new_is_sent`, `nothing_open_ends` |
| A finding came back when it is about the same claim or axis, and cites nothing, as before, or a longer or shorter quote of the same source; the order of the two changes nothing | Proved | `a_finding_given_again_came_back`, `a_longer_or_shorter_quote_came_back`, `without_a_text_the_subject_tells`, `another_subject_is_different`, `another_source_is_different`, `the_order_changes_nothing` |
| A reply is asked for at most once for each kind of refusal; one that is usable is taken | Proved, any number of replies | `each_kind_is_asked_once`, `something_new_is_heard`, `a_usable_reply_is_taken`, `only_a_repetition_ends_it` |
| The reviewer of a Plan never reads one that it sent back; a drafter reads each reason once; a refused section never passes | Proved | `the_reviewer_reads_a_new_plan`, `a_new_plan_is_read`, `a_drafter_reads_a_new_reason`, `only_a_plan_sent_back_is_repeated`, `a_section_is_drafted_while_it_brings_progress`, `a_refused_draft_never_passes` |
| Without a cap every claim is judged; the run is refused, or the user asked, only over a cap that is set | Proved | `without_a_cap_all_are_judged`, `within_the_cap_all_are_judged`, `only_over_a_cap_is_the_run_refused`, `only_over_a_cap_is_the_user_asked` |
| Every claim is in one invocation, none asks one twice, none is empty, and each is as long as it may be | Proved, any number of claims | `with_none_open_one_begins`, `every_claim_is_asked`, `no_invocation_asks_a_claim_twice`, `an_invocation_is_as_long_as_it_may`, `no_invocation_is_empty` |
| Only the user ends the questions, and is asked whether to once enough are answered | Proved | `only_the_user_ends_the_questions`, `the_user_ends_the_questions`, `the_user_is_asked_at_the_minimum`, `below_the_minimum_a_question_follows` |
| No number of steps ends the run of a benchmark; a step that moves nothing is the last | Proved, any number of steps | `no_number_of_steps_stops_a_run`, `a_step_that_moves_nothing_is_the_last`, `only_the_last_action_ends_a_run` |
| Without a limit every run starts; with one, there are never more in progress than it says | Proved, any number of starts and ends | `without_a_limit_every_run_starts`, `a_limit_that_is_no_number_is_said`, `with_room_a_run_starts`, `never_more_than_the_limit` |
| Observations are read on every planning run that has no reviewed Define, on no other, and never dropped in silence | Proved | `a_planning_run_reads_its_grounding`, `only_a_planning_run_reads_a_grounding`, `a_grounding_not_read_is_refused`, `a_second_grounding_is_refused` |
| A run in use stays; one that leaves is in its file; no other run and no other file, however many, removes one | Proved, any number of runs and files | `a_run_in_use_stays`, `a_dropped_run_is_finished`, `a_run_that_leaves_is_in_its_file`, `an_idle_run_that_is_written_leaves`, `an_idle_finished_run_is_dropped`, `a_removed_file_is_old`, `an_old_file_is_removed`, `no_other_run_removes_one`, `no_other_file_removes_one` |
| The pages of a text, joined, are the text; the last one comes; the offset that a page names is one that is served, and further | Proved, any length, any size of page | `the_pages_are_the_text`, `the_pages_end`, `a_next_page_starts`, `a_next_page_is_further`, `an_offset_outside_is_said`, `an_empty_page_has_nothing_to_hold`, `nothing_is_one_empty_page` |
| A page holds an item as soon as there is one, and never more than there are; what it holds fits, unless it is one item that is too long by itself; no longer page fits, when a page that holds less is never longer | Proved, any sizes, any number of items | `a_page_holds_an_item`, `no_more_than_there_are`, `what_a_page_holds_fits`, `no_longer_page_fits`, `the_server_measures_between` |
| To leave parts out never makes an answer longer; a part that stays is sent as it is; one part more is never shorter | Proved, any number of parts | `what_is_left_out_makes_it_no_longer`, `a_part_that_stays_is_sent`, `one_part_more_is_no_shorter` |
| A refusal is never cut in pages; what fits is whole; what is too long is never refused | Proved | `a_refusal_is_read_in_one`, `a_page_that_is_asked_is_given`, `too_long_is_given_by_pages`, `what_fits_is_given_in_one` |
| An envelope that keeps something fits, and leaves out no more than it has to | Proved | `only_what_fits_is_untouched`, `what_fits_is_untouched`, `only_a_file_leaves_its_content`, `what_keeps_prompts_fits`, `no_prompt_is_left_out_that_fits`, `the_action_is_left_out_last` |
| No length splits a block, or hides what a heading or a lead says of its items | Proved, any number of lines and blocks | `no_length_splits_a_block`, `a_heading_an_item_or_a_row_begins_a_block`, `after_a_gap_a_block_begins`, `a_heading_speaks_of_its_whole_part`, `a_lead_speaks_of_its_whole_list`, `any_other_block_speaks_of_itself`, `nothing_speaks_over_a_heading`, `a_lead_speaks_of_its_paragraph` |
| An opt-out counts exactly when its block names the topic | Proved, any number of blocks | `an_opt_out_speaks_of_its_topic`, `no_length_hides_an_opt_out` |
| A dependency belongs to the item it is written under, however far; a heading ends the item | Proved, any number of lines | `no_length_leaves_an_item`, `a_heading_leaves_every_item`, `an_identifier_opens_its_item`, `the_nearest_name_is_the_owner`, `else_the_item_it_stands_under`, `only_a_text_without_an_item_has_no_owner` |
| An item that a dependency word is said of, and that is named after it, needs itself, whatever other names stand between them. One that no word is said of needs nothing, so two items may need the same third one | Proved, any number of names and words | `no_number_of_names_hides_it`, `a_dependency_on_itself_is_said`, `a_word_after_and_is_said_of_the_same_item`, `a_loop_through_another_item_is_said`, `a_sentence_without_a_name_speaks_of_the_opening_item`; `only_an_item_with_a_word_needs_itself`, `two_items_may_need_the_same_one`, `an_item_may_begin_the_next_clause`, `a_sentence_about_something_else_says_nothing_of_it`, `the_next_sentence_starts_anew` |
| Every missing number is told, and no wide gap is cut. Every number that is there is told, and no other | Proved, any numbers | `every_number_of_a_run_is_told`, `no_missing_number_is_left_out`, `every_number_that_is_there_is_told`, `only_numbers_that_are_there_are_told` |
| One answer completes a risk; without a column of answers, or of sources, only what the rule is about is refused | Proved, any number of cells | `one_answer_completes_a_risk`, `no_answer_is_said`, `no_column_refuses_nothing`, `a_requirement_without_a_source_is_said`, `only_a_table_of_requirements_needs_a_source` |
| A judge reads the whole item of a claim, and two lines after a row | Proved, any number of lines | `no_length_ends_an_item`, `an_item_is_given_whole`, `a_row_is_given_two_lines`, `a_heading_ends_an_item`, `another_claim_ends_an_item` |
| Each program writes its table and does nothing else; each section is read back as it was decided | Proved, for each of the eight | `its_claim`, `reads_<section>` |

## What is not proved

| Input | Where | What it is trusted for |
|---|---|---|
| Two findings name one subject, and one quote holds the other, however their spaces and lines are set | `define-findings.ts` `words`; the criterion of a Plan finding; the text of a violation | "It holds a finding that no round before it held". A comparison that is too narrow lets a loop use its allowance; it never lets it go past it |
| The allowance: how many statements what is reviewed has, and how many rounds were charged | `progress.ts`, the callers of `bringsProgress` | The bound of `a_loop_ends`. It is counted once, when the loop starts |
| Two replies, two refusals or two positions are the same | Equality of texts, `isDeepStrictEqual`, `Set.has` | "Heard before" |
| Sizes: an answer, a page, an invocation, an envelope | The length of the JSON text that is sent | Each "fits" and "within". They are measured on what is sent |
| A page that holds less is never longer | Items are added to one list of the JSON text; a line that takes the place of a prompt also has the number of prompts that are kept, whose digits may be one more | `no_longer_page_fits`. A page fits in any case |
| The count that is measured next | `fit-page.ts`: twice what fits, or the middle | That it is between the two that are known. `the_server_measures_between` proves it for that formula, which the code has a second time |
| The end of a page of text does not cut a pair of UTF-16 units | `contentEnd` | The pages are the text in any case; this keeps each page a valid text |
| Clocks, dates of files, the operator's variables | `kept-runs.ts`, `run-files.ts`, `pipeline-runs.ts` | "Idle", "ended", "abandoned", "a positive whole number" |
| What a line is: a heading, an item, a row, a lead, an opt-out, a dependency word and what joins it to the text before, an identifier | The patterns of `text-blocks.ts`, `lexicon.ts`, `cross-ref-validator.ts`, `quality-rules.ts`, `claim-definition.ts` | One fact of a line each. A growth test holds each pattern to a linear number of steps |
| The numbers that a section uses, in order | `listed-ids.ts` | `no_missing_number_is_left_out` is about a list in ascending order |
| The records of the quality history, newest first | The SQL query, by identifier | Where a page of them starts, `before` a record |
| The end of a sentence, and of the text of a section | `quality-rules.ts`, `cross-ref-validator.ts` | Where a list of words or of lines ends |

**What the callers do between a fact and a table.** They name the cells and go through the lists. The
tests compare each reader with its rule written a second time, on every combination of its facts;
they give it a table with the contrary answers, which it has to follow, and an empty one, which it
has to refuse (`packages/validation/src/__tests__/decision-tables.ts`).

**The trusted base** is the one of [the decisions of the CI](proved-ci-decisions.md).

## Results

**The answers.** The tests of the loops, of the panel, of the pages, of the kept runs and of the rules
that were there pass. Four answers are new:

- A `text_offset` that is no whole number of zero or more is said to be that, as each other offset
  was. It was said to be out of range.
- Code observations beside a reviewed Define are refused for that alone, before the Define is read. The
  error is the same, `plan_define_mismatch`.
- A benchmark takes one step at least. A cap of zero took none, and reported a run that failed
  without one.
- Two items that need the same third one no longer say that the third needs itself. "US-001 depends on
  FR-001, and US-002 depends on FR-001" blocked its section, on `main` as well: the rule refused an
  item that stands before some dependency word and after it. The first version of `stated_dependencies`
  proved that very rule. A test for a mutant that lived showed the sentence, and the rule is now
  about the item that a word is said of. A sentence that begins with something else ("FR-001: Sign in.
  The audit trail requires FR-001") no longer speaks of the item before it either. A proof holds a
  rule to its specification; that the specification is the right one is still read in its examples.

**What decides is on the list.** [`rattle/surface.json`](proved-ci-decisions.md) gets the eight tables,
the modules that ask them and those that work out their facts, 31 files. Of the 56 commits of `main`
since 20 November 2026, 40 changed a file of the list, where 25 had changed one before. Such a pull
request waits only when `main` changed the list too since its gate.

**A checker that accepts anything would be seen.** The 38 weakened sets name 252 files, 88 of them in
these programs, and Rattle refused each where its set names it. One was not at first: "a page
that holds nothing is followed by itself" passed, and a host that follows such pages never ends. No
theorem said that the next page is further. `a_next_page_is_further` was added for it.

**Changed lines have no surviving mutant,** apart from those that a comment in the source shows to be
equivalent. Most of these are a fact that the table does not need in that case.

**Time.** Measured before the 33 sets of [the gate](proved-ci-decisions.md) came. The eighteen refusals of
that moment took 1,524 s of building, one after the other, on 23 December 2026 in a
Linux container whose four CPUs other work shared (load average 17 to 25). The steps that have to wait
for each other add up to 606 s. An hour earlier, at a load of 14 to 21, the first fourteen took 782 s, with
295 s of such steps: the machine decides more than the programs do, and a runner of its own is still to
be measured. The four sets for the fifth and sixth sections are 64 s of the 1,524. With six programs
instead of fourteen the whole script took [5 min 16 s](proved-ci-decisions.md). The job that runs it is
beside the lanes of the mutants, and proves nothing again when no input of a proof changed.

## Consequences

- A change of one of these rules starts in its program: the specification, the code, the
  properties, then the output committed as the new table.
- A new loop, a new pager or a new cap has to say what makes it end, or whom it refuses, in a theorem
  about any size.
- `packages/mcp-server` holds no table: a decision of the server goes in `decisions/` of orchestration.

**Rollback:** revert the pull request. The tables, the programs and their callers are only in this
repository.
