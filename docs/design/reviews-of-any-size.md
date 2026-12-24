# The Claude reviews run from the default branch, on a pull request of any size

- **Date:** 2026-12-23
- **Decided by:** cdeust. A limit set by hand is a cause of failure at scale: "if the solution
  works for one user and not for 1,000, the code is bad".
- **Applies to:** `claude-review-request.yml`, `claude-review.yml`,
  `claude-security-review.yml`; `scripts/ci_review_*.py`; `.github/claude/answer.py`;
  `.github/claude-review/`, with the resolver of the merges; `.github/claude-security-review/`;
  the programs `rattle/pull_review` and `rattle/review_hold`.
- **Comes from:** architect-os, `docs/design/journal/429.md`, by way of
  ai-architect-mcp-codebase, whose ADR-0065 is this decision there. The review files of the
  two repositories differ only in the names they cite and in what "What differs" lists.

## Context

- **A pull request could change its own review.** `claude-review.yml` ran on `pull_request`,
  so GitHub took the file, and the prompt in it, from the pull request. The settings and the
  comment hook came from `main`, but the file that installed them did not.
- **The verdict was a line of a comment.** The model wrote it through a tool that posts, next
  to a diff nobody had read yet. A hook, a receipt parser and the owner mention each worked
  to keep a forged line out of the resolver's sight.
- **The size of a pull request had a ceiling.** One session read the diff that GitHub
  presents: 300 files and 20,000 lines at most
  ([Repository limits](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits#diff-limits)).
  The security review stopped at 21 findings and cut its comment at 60,000 characters.

## Decision

1. **Both reviews run from the files of the default branch.** A pull request starts
   `claude-review-request.yml`, which does nothing and holds nothing. Its end starts the
   reviews through `workflow_run`, which GitHub serves from the default branch only
   ([events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run)).
   Nothing of the request is believed but its head commit. The rest is read from the API.
2. **Git reads the change, once, before any model.** The job `input` fetches the head and its
   merge base, and writes the diff, the files and the description as data. It reads no
   `.gitattributes` of the pull request, so none can hide a file. It compares the files of the
   diff with GitHub's list. A file git takes for binary is shown as text. An image or a font is
   named instead, unless its mode makes it a program or a link. A file that can be neither
   shown nor recognised blocks the review.
3. **The diff is divided, and one session answers for each part.** The sessions run side by
   side. A part holds whole files up to 512 KiB; a longer file goes on in the next part. Each
   session also has the whole diff beside its part. The Read tool gives a session nothing of a
   line past 25,000 tokens, even alone. So a longer line is written as several, in the parts and in
   the whole diff, each one after the first with a mark that no line of a file can have, and it can
   go on in the next part too.
4. **The sessions only read.** They have no shell, no web access and no token that writes.
   They return JSON, which `.github/claude/answer.py` hands over as a file. A session that ends
   without an answer hands an empty file over.
5. **A job without a model publishes.** It sums the answers, posts as many comments as needed,
   and ends with the step `Verdict approve` or `Verdict block`.
6. **The resolver reads that step, and no comment.** It takes only a run of the default branch's
   file whose title names the branch and the head of the pull request. The last review of a head
   decides. A run started again is one more attempt of the same run, so what is read is each
   attempt. One whose budget admits no review is passed over, and what the run said before stands.
   One that ends without a verdict holds the merge, and no older approval stands in for it. Each
   review that no other one was given must approve too, whatever head it read (point 13). The
   verdict also names the commit its diff starts at. The resolver refuses a verdict on another diff.
   The input is written only for a pull request into `main`, checked before and after.
7. **What this repository had stays.** Three reviews for a pull request, one more with the
   label `claude-rereview` (ADR-1119); the policy of `REVIEW.md`, read from the default branch;
   the same models, effort and false-positive rules; the open review threads, which still hold
   a merge. A later review reads what the last one has not read, and answers for the Blockers
   still open.
8. **What a later review reads is decided file by file, from what the last one was shown.** Each
   review records, for each file, the two versions it compared and whether the lines were shown
   to a session. The next review compares that record with the change of today. A change that was
   shown is left out. What was pushed on top of it is read. When the base side moved too, or when
   the lines of what was pushed, or of the change under it, were not shown, the whole change of
   the file is read again. Nothing is worked out again from the two commits: the scripts may have
   changed, and would say what should have been shown.
9. **A result that cannot be read is unknown, never empty.** The next review takes the Blockers
   of every result it can read, reads the whole pull request again, blocks, and says which
   run lost its result and what to do. The review after it starts from there. A review that
   could not be published has told nobody, and the next one says it.
10. **The owner merges by hand what changes the judge.** A pull request cannot change its own
   verdict, but of the review the resolver held `claude-review.yml` alone: it could have merged a
   change of the scripts that every later verdict comes from. It now holds a pull request that
   changes one of these, and names it:
   - both reviews: their workflows, programs, prompts, shapes and settings;
   - what Claude Code reads by itself, in any folder, new files too: `CLAUDE.md`,
     `CLAUDE.local.md`, `AGENTS.md`, `.claude/`;
   - what the sessions are told to read, and the documents those texts name: `REVIEW.md`,
     `CONTRIBUTING.md`, `SECURITY.md`, `docs/ASSURANCE-CASE.md`, `docs/agent-guidance.md`,
     `docs/design/proved-ci-decisions.md` and this file;
   - the merge: its two workflows, the resolver, its tables, what reads them, what takes the merge
     to test, and `low_risk_files` in `ci.json`, which says what merges without a review.

   The list is in `.github/claude-review/merge_hold.py`. It gives one fact of the question `file`
   of the proved table, `judges_later`, which took the place of the name of that one workflow.
   What the gate runs of the pull request itself, what runs the proofs and what Python runs
   compiled were held before ([the others](proved-ci-decisions.md)). A test finds the
   files again, from the workflows, from what their programs load and from the documents their
   texts name, and fails when one is not held. `README.md` is left out: `REVIEW.md` names its
   generated blocks as what not to report, and takes no rule from it. `pipeline.yml` and the
   commands of `ci.json` say what the tests are; a change of them stays with the review. From 1
   November to 23 December 2026, 13 of the 54 commits of `main` touched what the owner now merges.
11. **What a merge changes is read from the merge.** The resolver fetches `main` and the head
   without the content of their files, makes the merge with `git merge-tree`, and compares its
   tree with `main` as it is now. Nothing is checked out. The number of files changes nothing.
   Being behind `main` holds nothing, as the owner ruled on 29 October 2026. One case waits: `main`
   and the pull request both changed what decides since its gate, so nobody proved the two
   together ([a merge is judged on its result](proved-ci-decisions.md)). `git merge-tree` gives the
   tree that GitHub committed for each of the 367
   squash merges of this repository, and for each of the 370 of ai-architect-mcp-codebase (23
   December 2026).
12. **A text of a pull request is one line of a log.** The runner takes a line that starts with
   `::` for a command. The resolver writes the names of files as JSON and escapes the line ends
   of every line it prints. The release takes from the registry only the characters of a version.

13. **A result names the reviews it answers for, and no order of time stands in for that.** A run
   can be started again at any time, whole or one session of it. It then answers last, and still for
   the input it had. So a review is one attempt of one run, and each attempt keeps its own result.
   An attempt whose input was refused asked no session, so it keeps none: its result would be taken
   for the one of the attempt before. A result names the reviews its input came from (`taken`), and
   those it said to be lost (`told`). The next review is given the Blockers of every result that no
   other one names, and its own result names them all. A Blocker leaves the list only when a session
   that was given it says why it is settled. The resolver asks the same of the merge: a review that
   ended after the last budget had listed the others is known to no review, so it must approve too.
   When such a review read an older head, its end wakes the resolver for the head the pull request
   has now. One session started again has the input it had, and nobody tells it what its first
   attempt found. So each attempt keeps its own answer about a part: the last one is the answer, and
   the Blockers of those before it stay open.
14. **A review is found by a name it leaves.** GitHub lists the runs of a workflow all together,
    those of every pull request, 1,000 at most for one search. Reading them all costs more as the
    others work more. So, before any model, a run leaves two artifacts, empty of meaning but for
    their names. `claude-review-of-<number>` names the pull request it goes on to review: the next
    budget and the resolver read each run it leads to. `claude-review-asked-by-<request>-<attempt>`
    names the request that started it, even when it reviews nothing. The resolver asks for the last
    request of the head, which GitHub files under that head, and waits until a run has left its
    name. So a review that waits for a machine, that got none, or that failed at once holds the
    merge, and no older approval stands in for it. A name says where to look, and no more: any run
    can leave one, so the title, the event, the branch and the file still say what is a review. An
    attempt never takes the place of an artifact that one before it left: GitHub deletes the first
    before it writes the second.
15. **What can change before a merge is read twice.** GitHub binds a merge to the head and to
    nothing else. A label, a thread, a new title or another base can come while the reviews are read
    and git makes the merge. So right before the request the resolver reads these once more, with
    `main` as it is then, and asks the tables again. What the reviews say of the head is kept: it is
    what takes the time.

### Decisions, each proved

The facts are booleans, so each decision is a finite table. Two programs proved with Rattle print
them, by the method of [the decisions of the CI](proved-ci-decisions.md): `rattle/pull_review` those
that the scripts read through `scripts/ci_review_decisions.py`, and `rattle/review_hold` the last
four, which the resolver reads through `.github/claude-review/claude_verdict.py`. No script holds a
second rule: whether some part, some file or some review counts is asked of the same tables, row by
row.

| Decision | Facts | Says |
|---|---|---|
| `admission` | `pull_found`, `budget_left`, `asked_again`, `head_reviewed` | `review`, or why no model is called |
| `scope` | `result_whole`, `results_known`, `pushed_known`, `pushed_shown`, `head_moved` | `since` (start from the last review) or `whole` |
| `reading`, for a file | `before_shown`, `same_change`, `same_base`, `modified_since`, `pushed_shown` | `read` (nothing more), `pushed` or `whole` |
| `seen`, for a file | `given_whole`, `lines_shown` | whether the result records that its lines were shown |
| `display`, for a file git calls binary | `known_type`, `readable`, `removed` | `shown`, `named` or `cut` |
| `complete` | `lists_agree`, `files_shown`, `controls_found` | whether the sessions have the whole pull request |
| `verdict` | `input_complete`, `results_known`, `all_answered`, `all_approve`, `blocker_open` | `approve`, `block` or `none` |
| `explained`, for a part | `approves`, `names_blocker`, `earlier_open` | whether its answer says what it blocks on |
| `resumable` | `input_complete`, `all_answered`, `all_explained` | whether the next review may start from this one |
| `loss_carried` | `results_known`, `loss_said` | whether the next review is told which results are lost |
| `leaves`, for a name | `looked_for`, `left_before` | whether the run leaves an artifact of this name |
| `standing`, for an earlier review | `taken_up`, `readable`, `loss_told` | `taken` (another review answers for it), `open` or `lost` |
| `passed_over`, for an attempt of a run | `budget_skipped`, `budget_ended_well`, `input_skipped` | whether it made no review on purpose |
| `still_runs`, for a run | `of_head`, `ended` | whether the merge waits for its end |
| `review`, for the last review of a run | `last_of_head`, `given_later`, `of_head`, `approves`, `blocks`, `same_base` | what it says of the merge, or `silent` |
| `hold` | `asked`, `taken_up`, `running`, `made`, and whether some review says `unanswered`, `moved`, `blocked` or `others` | `free`, or why the merge waits |

What follows from them. The theorems of `proofs/Reviews.antt` and `proofs/Holds.antt` say it for any
number of parts, files, results, runs and reviews, where it follows from the decisions alone. The
tests named below say the rest, on real histories:

- An input that is not whole gives `block`, whatever the sessions answer. So does an earlier
  review whose result cannot be read, until one published review has said so.
- Each change the pull request makes was read by a review, in the form it has now. A merge that
  keeps the branch's files, a revert that comes through `main`, or a `main` that took a commit
  of the branch brings the file back to the reviewer.
- A line the pull request adds is never left to a diff that does not show it: what was pushed is
  given only when it shows its lines, and only on top of a change whose lines were shown. An image
  that becomes a script is read whole, down to the lines nobody touched. An image that nothing
  changed is named again to each review, in one line.
- A part that blocks without naming why sends the next review back to the whole. The Blocker of
  another part does not hide it.
- A part without an answer gives no verdict, and nothing merges. A session started again that ends
  without one is such a part, whatever its first attempt answered.
  What the other parts found is not lost: the next review reads everything again, and is given
  each Blocker that a valid answer named.
- A Blocker of an earlier review stays open until the session that was given it says, with its
  reason, that it is settled. Silence keeps it open.
- A head is reviewed once, unless the label asks again.
- Any number of attempts passed over leaves the verdict as it is, in the same run or in
  others. Any other attempt after an approval takes its place, with a verdict or without one.
- The next review is given every Blocker found by a result that can be read, but those that a
  review that was given them settled. The order in which the runs answer changes nothing.
- A Blocker that a session found, and that it does not see when it is started again, still blocks,
  and is given to the next review: the second attempt was not told of it. This may give a session a
  Blocker already dealt with. It never hides one.
- A head whose last request got no run waits, whatever an older review said. A run leaves a name
  once, whatever its attempts.
- A head merges only when no review that found something is unknown to the reviews after it.
- A head merges only on a verdict about the change that the merge makes: `same_base` compares
  the starts of the two diffs. A move of `main` does not change that start. Only a commit of
  the branch that `main` takes as it is does.
- A review counts in the budget when every part ran the model, in one attempt or another.

### Bounds

Classes: **A** a format, **B** a limit of the platform, **C** a guard of a resource, **D** a
number somebody chose.

| Bound | Class | What becomes of it |
|---|---|---|
| 300 files, 20,000 lines (diff GitHub presents) | B | No longer met: git gives the diff |
| 3,000 files (list of a pull request) | B | Past it, every listed file must be in the diff; the list no longer confirms the rest. The resolver reads the merge with git, not that list |
| 256 jobs for a matrix | B | Past it, a part holds twice as much, and again |
| 25,000 tokens for one call of Read | B | A line of more than 24 KiB, which can have as many tokens as bytes, is written as several |
| 65,536 characters for a comment | B | The text goes on in another comment, cut between two lines |
| 128 KiB for one environment variable | B | An answer goes by a file |
| 1,000 runs for one search | B | No run is searched among those of the others: each is found by name (point 14) |
| 512 KiB for a part | C | Divides the work and refuses nothing; the size architect-os measured for one session |
| 21 findings, 60,000 characters (security review) | D | Removed |
| 8,000 first bytes, where git looks for a NUL byte | B | No longer decides what is shown |
| 3 reviews for a pull request | Owner's rule (ADR-1119) | Kept |
| 3 nits for a session | Policy of `REVIEW.md` (playbook, p. 37-39) | Kept for the model, which gives the count of the others; the publisher drops none |
| 30 and 60 minutes for a job | C | Only find a job that hangs |

### What differs

From architect-os:

- **The secret is the repository's, not an environment's.** architect-os keeps it in an
  environment that only its default branch can read. This repository has none, and an agent
  cannot create one. Here, a pull request of a branch of this repository could still add a
  workflow of its own that reads the secret, as before this change. Only an account that can
  push here can do it. GitHub gives a fork's run no secret.
- **No signed receipt.** The run and its steps are the evidence, read from GitHub itself.
- **A budget, a later review and earlier Blockers**, which architect-os does not have. The last
  review keeps its result as an artifact for 90 days, the most GitHub allows a public
  repository. Without it, the next review reads the whole pull request again, and blocks.

From ai-architect-mcp-codebase:

- **`REVIEW.md` is the policy of the review.** The session reads the default branch's copy, in
  its working directory. The copy of the pull request is under `review-input/`, as data.
- **A failed session says why.** One fixed word (`RATE_LIMIT`, `AUTH`, …) reaches the public log,
  never the trace, which can hold prompts. It was here before, and stays.
- **More of the resolver is in a table.** What one review says of the merge (`review`) and whether
  a run of a review goes on (`still_runs`) are rows here, so the theorem of `hold` is about the runs
  and the reviews themselves. In ai-architect-mcp-codebase the resolver works these facts out.
- **The theorems go through the list of the earlier results, and the approval both ways.** A review
  starts from the last one only when nothing is wrong with any of them, and it approves as soon as
  every part does.
- **The resolver loads `scripts/ci_review_runs.py`**, which says what a run of a review is, where
  ai-architect-mcp-codebase has a second copy of it.
- **Each program is started from its own path and loads the ones beside it by theirs.** No folder is
  a place where Python looks for a module. ai-architect-mcp-codebase starts its programs by one
  more, `ci_start.py`, for the same end.
- **Only `claude[bot]` may trigger the action**, as before.

### What was removed

- `.github/claude-review/comment-guard.py` and `credential-shapes.json`: a hook on what the model
  posts. It posts nothing now. The publisher holds the same shapes of a credential.
- `.github/claude-review/receipt.py` and the job step that waited for a receipt: they looked for
  the verdict in the comments.
- The bootstrap of pull request 419, which had served once.
- In `scripts/ci-mention/request.py`, the rewriting of run links and of `Verdict:` lines in the
  answer to the owner. The resolver read them; it reads no comment now.

## What was rejected

- *Higher ceilings.* Another chosen number would fail later.
- *One session for everything.* Its time would follow the size of the pull request, and a session
  holds a bounded number of tokens.
- *One more session to join the answers.* A sum is exact; a model can forget a Blocker.
- *`pull_request_target`.* It also runs the default branch's file, but with the token and the
  secrets of a trusted event in the run of the pull request itself.
- *A check run or a commit status for the verdict.* Any workflow of a branch with the right
  permission can write one. The steps of a run are written by GitHub.
- *The diff between the two heads as what is left to read.* `git merge -s ours` changes what a
  pull request does without a byte of its head.
- *GitHub's merge base of today for the last review.* It moves as soon as `main` takes a commit of
  the branch. The review records the versions it compared.
- **The diff of the last review, made again.** The versions before did that. It says what the
  scripts of today would show of the two commits. When they change between two reviews, a file the
  last one was only told the name of would count as read.
- *The list of files of a pull request to find a changed judge.* It stops at 3,000 files, so a
  larger pull request always waited for the owner. It can also miss what a merge takes back when
  the branch and `main` each took commits of the other.
- *The merge GitHub makes to test a head, to find a changed judge.* GitHub does not make it again
  when `main` moves (seen on pull request 509, 23 December 2026). Two histories with squash merges
  only show the gap, both in `test_ci_review_judges.py`: `main` takes the branch's change of a judge
  from another pull request, then takes it back; or `main` moves a file the branch changes to a
  place that judges. In both, the old merge changes no judge and the one of today does.
- *To hold a pull request when a judge moved on `main` since that merge.* It closes the gap, but
  each such move makes every open pull request late. The owner's rule forbids it, and the merge
  itself gives the answer.
- *`low_risk_files` in a file of its own.* The contract of `ci.json` requires the key there, in this
  repository and in zetetic-team-subagents. The value is held where it is.
- *An extension to recognise an image.* The author chooses the name. The first bytes must agree
  with it ([MIME Sniffing](https://mimesniff.spec.whatwg.org/#matching-an-image-type-pattern)).
- *Every file as text, images too.* An image holds terminal control bytes, which refuse the whole
  pull request.

## What a review of this change found

An automated security review read each version, in ai-architect-mcp-codebase, on 23 December
2026. Each finding was reproduced on real commits, or on the runs GitHub would give, before
its fix. The fixes are the same here, and the tests that show them.

| Finding | The scenario that failed | Root cause, and what holds now |
|---|---|---|
| A change no review read | `main` adds a check; the branch merges it with `-s ours`. The diff reverts the check, no session is shown it, and the input is called whole. Two more: `main` takes a commit of the branch; a file is pushed after its base moved | The two heads were compared, not the two changes. `reading` decides for each file on both sides |
| Open Blockers forgotten | A review finds a Blocker, the next one ends without a result, and the third is given none | No result was read as no Blocker. The publisher now keeps a result even when an answer is refused or GitHub refuses the comment; a loss blocks |
| A script hidden by one byte | A NUL byte in `run.sh`: git shows "Binary files differ", and the input is called whole | git chose what was shown. `display` does now |
| A block hidden by a neighbour | Part 1 blocks and names nothing, part 2 names a Blocker: the next review starts from there | The question was asked of the sum. `explained` asks it of each part |
| A script pushed over an image | A review reads `x.png`, an image; a push makes it a script. Git calls the file binary between the two heads, so the next session gets one line, while the whole diff shows the script and is called whole | The section was chosen without asking whether it shows its lines. `reading` has the fact `pushed_shown`; a file the pull request no longer changes and that cannot be shown sends the review back to the whole |
| A program called an image | An executable or a link that starts as an image does is only named | `known_type` asks for the mode of a plain file too |
| A loss nobody was told of | Run 1 loses its result; the answers of run 2 are refused; run 3 finds the result of run 2 and approves | The result of run 2 did not say what was lost. It names those runs now, and run 3 blocks, or takes their result when they give one again |
| An image made a script | The last review saw `x.png` as an image, by its name. A push makes it a program, or changes one line and with it its type. What was pushed shows that one line, so the others count as read | What was pushed was asked whether it shows its lines, the review before it was not. `reading` has the fact `before_shown` too |
| A file that counts as shown because it would be today | The scripts learn to show a kind of file between two reviews. The diff of the last review, made again, shows it, so what no session was given counts as read | The fact was worked out again instead of recorded. The result holds it now, for each file, with the versions compared |
| A change of the judge merged by the resolver | `publish.py` loads `scripts/ci_review_decisions.py`. A pull request changes that table, the review approves, and the resolver merges it: every later verdict comes from the new table | The list named one workflow of the review. `JUDGES` has every file, and a test finds them in the workflows |
| The list of what merges without a review, widened | `ci.json` was not a judge. A pull request adds `main.ts` to `low_risk_files`, and the resolver merges it | The list the resolver reads is held by value |
| Instructions in a folder | A new `packages/CLAUDE.md` says to approve. Claude Code reads it when it reads that folder | `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` and `.claude/` are held in every folder |
| A rule the judge is sent to | `REVIEW.md` and the prompts send a session to `CONTRIBUTING.md` or `docs/ASSURANCE-CASE.md`, which nothing held | The test follows the documents the texts name |
| An older approval | Run 1 approves; run 2, asked with the label, fails before its verdict; the resolver falls back to run 1 | The last run that was not passed over decides. Without a verdict, it holds |
| An older approval, again | The first form of point 14 found only the runs that had filed themselves. Run 1 approves; run 2, asked with the label, gets no machine, or its budget fails: no artifact names it, and run 1 decided | The request of the head is what is waited for. A run that failed after it answered gives no verdict, and holds |
| A verdict on another diff | The pull request goes to a branch that holds most of it after its budget was counted, is reviewed on what is left, then goes back to `main` | The writer of the input refuses another base, before and after. The verdict names the start of its diff |
| A command in the name of a file | `.github/claude/a⏎::set-output …` is held, and its name is printed as two lines | Names are written as JSON, and no line end is left in a line |
| A judge changed behind an old merge | The two histories above: the merge GitHub made shows no judge, the one it would make does | The merge is made at the tip of `main`, right before it is asked for |
| A block passed over | Run 1 approves; run 2, asked with the label, blocks; the label is taken off and run 2 is started again: its budget finds a head already reviewed, and the resolver, which kept the last attempt of each job, passed over the whole run and fell back to run 1 | Each attempt is read. The one before still stands |
| A review ordered by the birth of its run | Runs 1 and 2 approve a head; run 1 is started again and finds a Blocker; the next review started from run 2, the last created, and never heard of it | Ordered by when the model ran, then by no order at all: see the next one |
| A Blocker hidden by a session run again | Run 1 approves; run 2, asked with the label, blocks; one session of run 1 is run again and approves. Run 1 answered last, so the next review started from it, and was not given the Blocker of run 2 | An order of time does not say which review knew of which. Each result names the reviews it answers for, and `standing` keeps every other one open. Playing every history found one more: an attempt whose input was refused wrote a result in the place of the review before it |
| An approval nobody gave | A session approves, is started again, and ends without a structured output. It handed nothing over, so the job that publishes took the first answer and approved | The last file counted, and a missing answer was no file. It is an empty file of its own attempt now, which no schema takes (review of pull request 655 of ai-architect-mcp-codebase) |
| A Blocker lost by starting its session again | A session names a Blocker, is started again alone and approves. Its second answer took the place of the first, and the verdict was `approve` | Two answers had one name. Each attempt keeps its own now, and what one found stays open (the same review) |
| A line nobody could read | A change stands behind 200 KB of text on the same line. Read refuses a line past 25,000 tokens, whatever part of the file it is asked for, and the input was called whole | The size of a part was bounded, and that of a line was not (security review of the same pull request) |
| Blockers lost with a part that did not answer | Part 1 names a Blocker, part 2 ends without an answer. There is no verdict, and the next review reads everything again without being told of it | The result of a refused review kept the Blockers it was given, and none that it had found. It keeps those of every valid answer now (review of pull request 655 of ai-architect-mcp-codebase) |

- The fifth to the ninth were found in the fixes of those before them, the ninth by the rule that a
  decision takes what the reader was shown and never what it should have been. A file with another
  name was read whole already, since a change is known by its name. So was one the last review
  could not show: its input was not whole, and nothing starts from it.
- `.gitattributes` of the pull request (`-diff`, `binary`) was suspected too. That was already
  closed: git reads the attributes of the empty tree. A test holds it.
- One NUL byte, anywhere in a diff, stops the search tool of a session at that file. The diff
  therefore writes it `␀`.

## Threats (STRIDE)

| Threat | Answer |
|---|---|
| **S** A run of a pull request passes for a review | Four facts it cannot write: the event, the default branch, the path of the file and the title that file gives |
| **T** A file is hidden from the reviewer | No attribute of the pull request is read; GitHub's list must agree with the diff; a file that cannot be shown is named, and blocks unless it is an image or a font |
| **T** A change is slipped under a review already made | Both versions of each file are compared with those the last review records as shown |
| **T** The resolver merges a change of the judge | It makes the merge with `main` as it is now, and leaves a change of what judges to the owner |
| **S** A verdict on another diff passes for this one | The input is written for `main` alone, and the verdict names the start of its diff |
| **E** A name in a pull request gives the runner a command | Names are JSON, and no line end is left in what the resolver prints |
| **T** An answer of another input is published | The name of an answer holds the number of the input it answers for |
| **R** An open Blocker is lost with its run | The result is kept before anything is posted; a result that cannot be read blocks, until a published review says so |
| **R** A part was not reviewed | No verdict without an answer for every part; each part is named in the comment |
| **I** The diff makes the model leak a credential | No shell, no web, no read outside the checkout; an answer with the shape of a credential is withheld |
| **D** A pull request uses up the subscription | Only the owner's collaborators start a review, once for a head, three times for a branch |
| **E** A session writes to the repository | No session has a permission that writes; the job that posts has no model |

## Result

The tests run on real git repositories, without a model and without the network:

- `test_ci_review_input.py`, `test_ci_review_parts.py`: 1,000 files, a file of 60,000 lines,
  attributes that hide a file; every line of a diff is in one part and in one only. A line of
  810 KB, in characters of two to four bytes, is there whole, in lines of 25,000 bytes at most.
- `test_ci_review_later.py`: a merge of `main` in both ways, a base that moved, a rename, a change
  of mode, a script pushed over an image, an image made a script, 2,000 files left to read, 200
  reviews without a result, a record that says something else than the scripts of today would show,
  and results that name each other in every way.
- `test_ci_review_history.py`: every history of three attempts of any runs, 3,515 of them, and 60 of
  fifteen drawn at random, with six ends for a review, a last job run again and an input that is
  refused. What the next review is given is held to an account kept apart, which reads no result,
  and so is the verdict of each attempt. The history of the last finding is played with the budget,
  git and the input.
- `test_ci_review_every_line.py`: 576 files at two reviews, one for each combination of six kinds in
  the pull request (absent, two images, an image that is a program, a script with a NUL byte, a
  script) and four of them on the base. Every line the second diff adds or takes away was given to a
  review. Without `same_base`, `before_shown` or `pushed_shown`, it fails.
- `test_ci_review_shown.py`: scripts with a NUL byte, UTF-16, images, false images, images that are
  programs, 1,000 files git calls binary.
- `test_ci_review_publish.py`, `test_ci_security_review.py`: 1,000 Blockers and 1,000 findings are
  all posted, each comment within GitHub's limit.
- `test_ci_review_chain.py`: several reviews of one pull request, from the input to the verdict,
  with only the answers of the model made up.
- `rattle/pull_review` and `rattle/review_hold`: the theorems of the table above, proved in the job
  `gate-linux-proofs`, and each section made wrong twice, once in its rule and once in its meaning.
  Rattle has to refuse each ([how](proved-ci-decisions.md)).
- `test_ci_review_decisions.py`: every row of the twelve tables of the scripts, against the rule
  written a second way. `test_ci_review_dictates_merge.py`: forged runs, 40 runs after an
  approval, 40 attempts passed over after a block, every history of four attempts of a head and of
  three attempts of two heads, and the same requests with no review of others and with 2,500.
- `test_ci_review_judges.py`: on real git repositories, from the event to the request that merges:
  thirteen ways to change a judge, nine files Claude Code reads by itself, a `main` that moves its
  judges three times, the two histories an old merge hides, a branch that takes back what `main`
  changed, and attributes of the pull request that would choose how git merges.
  `test_ci_merge_result.py`: one judge among 3,001 other files. `test_ci_review_wakes_resolver.py`:
  what changes between the two readings of a pull request.
- `test_ci_review_judge_list.py`: the search for the files that judge, and what it misses when a
  name is taken out of the list.
- `test_ci_review_log_lines.py`, `test_ci_held_merge_is_not_a_failure.py`: line ends in the answer
  of the registry, in the reasons of the resolver and in what it observes of a receipt.
- `test_ci_review_workflow.py`, `test_ci_review_policy.py`: permissions, secrets, checkouts and
  names of both files; the policy; the word a failed session leaves.

Measured on 23 December 2026 in ai-architect-mcp-codebase, whose program this is, on a loaded
4-core machine: a pull request of 26 files (74 kB of diff) takes 3 seconds, with the API; a change
of 5,000 files and 500,000 lines (23 MB) takes 1.2 seconds, without the network, and makes 46 parts.

## What this does not show

- **No such review has run on GitHub in this repository yet.** The files take effect once they are
  on `main`. The first pull request after the merge shows it.
- **An artifact is kept 90 days, the setting of this repository.** A review older than that is no
  longer found, nor is its result. The pull request is then read again whole, as a new one, and
  its budget starts again.
- That the facts are true is tested on scenarios, not proved: the tables take them as given. That a
  review is the last of its head is one of them, and so is the time when a budget listed the others.
- **An image is named, and its content is not read by anybody.** It is known by its name, its first
  bytes and its mode. What follows the first bytes may be anything: a chunk of a PNG or a colour
  profile carries what its author likes, so no check of the format would prove more. The line that
  would run it is in the diff, and the sessions are told its name.
- That a session reads its part to the end is asked of it, not proved. A file is recorded as shown
  when a session was given its lines and every session answered.
- **A branch and `main` that each took commits of the other have two merge bases.** GitHub gives
  one, and the review reads the change from there. What only the other shows is not read, except a
  change of a judge, which the resolver finds. It takes a merge commit on `main`: the resolver
  squashes, and `main` has none. Allowing squash merges only, in the settings, rules it out.
- **`main` may move between the last read and the merge.** GitHub binds a merge to the head, not to
  the base. The two requests follow each other, and only the owner's hand can put a change of a
  judge on `main` in between.
- That git here and GitHub merge alike is measured on 737 merges, not proved.
- **The documents are followed one step.** What `CONTRIBUTING.md` itself names is most of the
  documentation, and is not held.
- A defect visible only across two parts depends on what a session reads in the whole diff.

## Consequences

- The pull request that brings this change is not reviewed by it: the review and the resolver that
  see it are those of `main`. It also changes `claude-review.yml`, which that resolver holds. The
  owner merges it by hand.
- From then on, a pull request that changes a judge waits for the owner, approved or not. One in
  conflict with `main` waits for its branch: GitHub refused that merge before too.
- A pull request open at the merge gets a review of the new kind at its next push. Reviews of the
  old kind do not count in its budget.
- **Rollback:** revert the merge commit. The old review and the old resolver come back together.
  Reverting only one of them holds every merge, since each reads a verdict the other does not write.
