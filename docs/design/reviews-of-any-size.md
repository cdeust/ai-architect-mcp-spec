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
   Nothing of the request is believed but its branch and its head commit, which GitHub gives. The
   rest is read from the API.
2. **Git reads the change, once, before any model.** The job `input` fetches the head and its
   merge base, and writes the diff, the files and the description as data. It reads no
   `.gitattributes` of the pull request, so none can hide a file. It compares the files of the
   diff with GitHub's list. A file git takes for binary is shown as text. An image or a font is
   named instead, unless its mode makes it a program or a link. A file that can be neither
   shown nor recognised blocks the review. A terminal control character that the pull request
   leaves in a file, a name or its description refuses it. One that it takes out is written by its
   number, `<U+001B>`: its author can do nothing more about it.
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
   and ends with the step `Verdict approve` or `Verdict block`. It runs whatever became of the
   jobs before it. When a session failed, got no machine or was cancelled, there is no verdict: the
   comment names the parts without an answer and the Blockers of the others, and the next review is
   given those. When the input could not be written, the comment says that no session read anything
   this time, and that the run of a newer commit judges that one. The security review says too when a
   session of it failed: the findings of the others are not the whole.
   GitHub tells this job how the others ended the last time they were started. A session that is
   started again and fails hands nothing over, and its approval of the attempt before does not count.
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
   texts name, and fails when one is not held. `README.md`, `docs/capabilities.md`,
   `docs/how-a-change-gets-in.md`, `docs/how-it-works.md` and `docs/playbook.md` are left out:
   `REVIEW.md` names their generated blocks as what not to report, and takes no rule from them.
   `pipeline.yml` and the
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
   An attempt has answered when the answer of a session of it is among the artifacts of the run,
   where the last job takes it. What a model found and no other job received was said to nobody, so
   nothing is lost with it. A session can be cut once its answer is there: it failed, so there is no
   verdict, and what it found was published and is given to the next review.
   A result names the attempts whose answers it holds (`attempts`): its own, and each one before it
   that answered the same input. The result of a review is the last one that names its attempt. So the
   last job, started again alone or with one session, gives a lost result back, and an attempt that
   had another input speaks for no other. A result also names the reviews its input came from
   (`taken`), and those that its comment said to be lost (`told`). Each result of a review keeps its
   own account of that: a comment that was posted stays posted, whatever the attempt after it could
   say. The next review is given the Blockers of every result that no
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
    can leave one, so the title, the event, the branch and the file still say what is a review, for
    both names. An
    attempt never takes the place of an artifact that one before it left: GitHub deletes the first
    before it writes the second.
15. **What can change before a merge is read twice.** GitHub binds a merge to the head and to
    nothing else. A label, a thread, a new title or another base can come while the reviews are read
    and git makes the merge. On the same head a review can be asked for, one can start, and one that
    ran can end with a Blocker. So right before the request the resolver reads all of these once
    more, with `main` as it is then, and asks the tables again. A first verdict that no longer
    stands lets nothing in, and the notice says why: the last request has no review yet, a review
    has not ended, or one blocks. This asks more of GitHub and nothing of a model. What is kept is
    whether the head is a small update, which its one commit says. The last gate is read once more
    too, after all the rest: it can have been started again meanwhile, and a pull request that was
    closed and opened again has a new one. The merge waits when that gate has not ended well. One
    that judged another merge than the first reading is judged anew: all of this is read again for
    it.
16. **Every review that is asked for has its run.** One runs at a time for a branch, and the others
    wait, up to 100 (`queue: max`). GitHub would otherwise keep the last one that came alone. That one
    can be of an older head, whose request ended later, and the newer head would then have no review.
    A run whose head the branch has left asks no model.
17. **Who opens a pull request says whether a model can start for it**, and a proved table says who
    (`admitted`, `candidate` and `found` below): the owner, a member, a collaborator and the app of
    the repository. `claude[bot]` opens the one asked for with `@claude`, which only those who may
    write here can do. GitHub calls it a contributor, as it calls any stranger whose commit was
    merged. So it is known by its name, which no person's account can take. Dependabot starts none:
    its low-risk updates merge by rule, and the owner merges the others by hand. The pull request of
    anybody else is as if it were not there.
18. **A pull request is known by its number, and a commit says nothing of it.** Another branch can be
    put on the head of a pull request and have one of its own, and the same branch can have a second
    one into another base. GitHub gives a run the open pull requests of its branch and those of its
    commit alike
    ([`pull_requests`](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run)), so
    that list is not read.
    - A request for a review gives its branch and its commit. The review asks for the pull request of
      that branch into `main`
      ([`head` and `base`](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests)): GitHub
      opens no second one while the first is open.
    - A gate is that of the pull request whose number GitHub writes in it, in the `ref` of the
      workflows that it called (`refs/pull/<number>/merge`). It judged the merge of that one, and the
      merge of another is another commit. A pull request can have several gates on one head, since one
      that is closed and opened again has a new one, on the `main` of then. The last one decides: while
      it runs, and after it failed, an older one that succeeded merges nothing. The rule is proved:
      `rattle/gate_run`. The list of the runs only says which one that is. The run itself is read
      before its jobs and after them, and all of it once more right before the merge (point 15). One
      that still goes on is waited for, whatever its jobs say, and
      one that was started again meanwhile counts as it is now.
    - GitHub names no pull request in a gate that did not start, or that called no workflow of its own
      commit: that of a second pull request of the branch, into a base with an older `gate.yml`, is one.
      It merges nothing. It is not waited for either beside a gate that names this pull request, though
      it is newer: when it fails, nothing wakes the resolver. If it is of this one after all, GitHub did
      not start it, or its file is at fault. That file is the one of the merge, so `main` has it, or the
      pull request changes it, and then the owner merges it. When no gate names this pull request, the
      merge is held, and the notice of the resolver says why.
    - A check is kept with the commit, whatever pull request it ran for. While that of another one runs
      there, GitHub refuses the merge. So the run that ends lets the resolver judge its own pull request
      first, then each other one that is open on the commit, each by its own gate and its own reviews.
      What is wrong with one keeps no other from its merge: its reason is said, and the next one is
      judged. From the request to merge on nothing else is judged, for a merge that may have been made
      has to be tested. That is proved too, for any number of them. One that is merged already is looked
      at for its own runs, and for the run that merged it when that one is started again
      ([the commit of a merge is tested](proved-ci-decisions.md)).

### Decisions, each proved

The facts are booleans, so each decision is a finite table. Three programs proved with Rattle print
them, by the method of [the decisions of the CI](proved-ci-decisions.md): `rattle/review_request` the
first three and `rattle/pull_review` those that follow, which the scripts read through
`scripts/ci_review_decisions.py`, and `rattle/review_hold` the last four, which the resolver reads through `.github/claude-review/claude_verdict.py`. No script holds a
second rule: whether some part, some file or some review counts, and whether more than one pull request
does, is asked of the same tables, row by row.

| Decision | Facts | Says |
|---|---|---|
| `admitted`, for an author | `trusted`, `its_app`, `dependabot` | whether a pull request of this author can start a model |
| `candidate`, for a pull request | `is_open`, `this_head`, `from_here`, `into_default`, `into_here`, `admitted` | whether a review can be asked for it |
| `found` | `some`, `several`, `ready` | whether the branch has one pull request to review |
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
| `attempt`, for an attempt of a run | `answered_now`, `every_part` | `review` (it counts, and is read), `in part` (it is read) or `nothing` |
| `standing`, for an earlier review | `taken_up`, `readable`, `loss_told` | `taken` (another review answers for it), `open` or `lost` |
| `passed_over`, for an attempt of a run | `budget_skipped`, `budget_ended_well`, `input_skipped` | whether it made no review on purpose |
| `still_runs`, for a run | `of_head`, `ended` | whether the merge waits for its end |
| `review`, for the last review of a run | `last_of_head`, `given_later`, `of_head`, `approves`, `blocks`, `same_base` | what it says of the merge, or `silent` |
| `hold` | `asked`, `taken_up`, `running`, `made`, and whether some review says `unanswered`, `moved`, `blocked` or `others` | `free`, or why the merge waits |

What follows from them. The theorems of `proofs/Pulls.antt`, `proofs/Reviews.antt` and `proofs/Holds.antt` say
it for any number of pull requests, parts, files, results, runs and reviews, where it follows from the decisions alone
([each with its name](proved-ci-decisions.md)). The tests below say the rest, on real histories:

- An input that is not whole blocks, whatever the sessions answer. So does an earlier review whose
  result cannot be read, until one published review has said so. That loss may be said twice: when the
  last job of the review that said it is started again after another review took that one up, nobody
  reads its new result, and the next review says the loss once more. It is never said to nobody.
- Each change the pull request makes was read by a review, in the form it has now. A merge that
  keeps the branch's files, a revert that comes through `main`, or a `main` that took a commit
  of the branch brings the file back to the reviewer.
- What was pushed is given alone only when it shows its lines, on top of a change whose lines were
  shown. An image that becomes a script is read whole, down to the lines nobody touched.
- A part that blocks without naming why sends the next review back to the whole. A part without an
  answer gives no verdict, even when an attempt before it answered, and nothing merges.
- The next review may be given a Blocker already dealt with. None is ever hidden from it.
- A review counts in the budget when the session of every part handed its answer over and ended well, in one
  attempt or another. One that misses a part, or whose session failed once its answer was handed over, spends
  nothing of it: there was no verdict, so the head can be reviewed again, and what was found is given to the next
  review.
- A head merges only on a verdict about the change that the merge makes: `same_base` compares the
  starts of the two diffs. A move of `main` does not change that start. Only a commit of the branch
  that `main` takes as it is does.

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
| 100 runs that wait in one group | B | For one branch. Past it, GitHub refuses the run, and its request then holds the merge (point 14) |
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
  its working directory. The copy of the pull request is under `review-input/`, as data. A file
  committed at that path would stop every later review, so a test of the pipeline refuses one, for
  each folder that a workflow writes.
- **A failed session says why.** One fixed word (`RATE_LIMIT`, `AUTH`, …) reaches the public log,
  never the trace, which can hold prompts. It was here before, and stays.
- **More of the resolver is in a table**: what one review says of the merge (`review`) and whether a
  run of a review goes on (`still_runs`), which are worked out in Python there.
- **No folder is a place where Python looks for a module.** Each program is started from its own path
  and loads the ones beside it by theirs. ai-architect-mcp-codebase starts them by `ci_start.py`.
- **Only `claude[bot]` may trigger the action**, as before.

### What was removed

- What watched the comments, since the resolver reads none now: the hook `comment-guard.py` with
  `credential-shapes.json` (the publisher holds the same shapes), the parser `receipt.py` with the
  step that waited for a receipt, and the rewriting of the answer to the owner in
  `scripts/ci-mention/request.py`.
- The bootstrap of pull request 419, which had served once.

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
- *The list of files of a pull request to find a changed judge.* It stops at 3,000 files, so a
  larger pull request always waited for the owner. It can also miss what a merge takes back when
  the branch and `main` each took commits of the other.
- *The merge GitHub makes to test a head, to find a changed judge.* GitHub does not make it again
  when `main` moves (seen on pull request 509, 23 December 2026). Two histories in
  `test_ci_review_judges.py` show the gap: the old merge changes no judge, and the one of today does.
- *To hold a pull request when a judge moved on `main` since that merge.* Each such move would make
  every open pull request late, which the owner's rule forbids.
- *`low_risk_files` in a file of its own.* The contract of `ci.json` requires the key there, in this
  repository and in zetetic-team-subagents. The value is held where it is.
- *An extension to recognise an image.* The author chooses the name. The first bytes must agree
  with it ([MIME Sniffing](https://mimesniff.spec.whatwg.org/#matching-an-image-type-pattern)).
- *Every file as text, images too.* An image holds terminal control bytes, which refuse the whole
  pull request.

## What a review of this change found

An automated security review read each version, in ai-architect-mcp-codebase, on 23 December
2026, and the review of its pull request 655 found the last three. Each of the 24 findings was
reproduced on real commits, or on the runs GitHub would give, before its fix. The scenario, the
cause and the fix of each are in the table of
[its ADR-0065](https://github.com/cdeust/ai-architect-mcp-codebase/blob/main/docs/adr/ADR-0065-reviews-of-any-size-from-the-default-branch.md#what-a-review-of-this-change-found).
The fixes are the same here, and so are the tests that play them. One more was found while the
decisions were proved: part 1 named a Blocker, part 2 gave no answer, and the next review was not
told, because the result kept the Blockers it was given and none that it had found. It keeps those of
every valid answer now.

Independent reviews of pull request 522 found more here, on 24 December 2026. Each has a test
that fails without its fix:

- One part named a Blocker and the job of another failed. The last job did not run, so the Blocker
  was in no comment and no result, and no later review was told.
- No review ran for a pull request opened by `claude[bot]`, though the documents said that one did.
- Any run could leave the artifact that says "the last request was taken up", and so end the wait.
- The run of an older head could take the place of a newer one's among those that wait.
- The comment said nothing of a session that failed. It now names what the others found.
- A pull request that took a terminal control character out of a file was refused for it, so nothing
  could ever clean `main`.
- A file committed in a folder where a workflow writes ended every review after its merge, or was read
  as one that the workflow wrote. Such a file is refused now.
- Two open pull requests on one commit, of two branches: neither had a review, since the request was
  known by its commit alone, and the resolver refused both. Whoever may write here could hold a pull
  request so. The successful gate of a fork on that commit held it too, when it was the newest.
- The first fix of that one knew a gate by its branch and its commit. The gate of a second pull request
  of the same branch, into a branch that stood on an older `main`, then let the first one in though its
  own gate had failed. Both were played on real repositories before the merge of this change.
- Once the first pull request was merged, the gate of that second one tested the merge again, and closed
  again an issue that a person had opened since. Any later run of the merged pull request did so too. The
  job asks now what happened to the issue since the merge, and looks for its own comment on one that is open.
- Known by its number, a gate still left three faults, which an attack of that correction found before it
  was published. A run that merged a pull request other than the one that woke it, and stopped before its
  tests, found nothing to do once it was started again, and ended green: nothing tested or tagged that
  commit. A pull request that could not be judged ended the run, so another one that was ready was not
  merged, and no later run would come for it. And the last gate that *succeeded* was asked for: one that
  failed since on the same head was not seen.
- A second attack, of that fix, found four more before it was published. What a run had merged was looked
  for by the head that the review names, so once the branch had moved, or had a new pull request, that
  commit was not tested either. A gate that ended between the reading of its jobs and its own was red for
  nothing. A push during the last second before the merge ended the run red, though the new head has a
  gate of its own. And a merge that GitHub refused because `main` had just moved ended green, with nothing
  to ask for it again.
- A third one found what the second fix had brought. GitHub gives a job that no machine took the time of
  its wait. What another run merged meanwhile was taken for the merge of this one, which then tested it
  again and never judged its own pull request. And one that was closed, made a draft or merged by hand in
  the last second ended the run red.
- A fourth one found that the correction of that let a merge wait which another run had made, and which no
  run of `main` tests. And a pull request turned to another branch in the last second kept the next one from
  being judged. A fifth one found that the correction of that went too far: when nothing said whether the
  refused one had been merged, the next one merged and the run ended green. It stops there now.
- The notice of a head without a review did not say that a pull request turned to `main` after it was
  opened has none, nor what starts one.
- A path, or the name of a branch, a step or an artifact, with U+2028 in it ended the reading of
  GitHub's answer: Python takes that character for the end of a line. One such branch stopped the program
  that starts lost jobs again, for every run, and no review of it counted.

The last job that runs whatever became of the sessions opened others, found the same day before the
merge by an automated security review, by the model of the histories and by a second reading of the
independent reviewer:

- One session approved, was started again, and its machine was lost. No file said so, and the approval
  of the attempt before gave `approve`. The last job is now told how the sessions ended.
- All the jobs of a run were started again, and every session failed. The last job kept an empty result
  for that attempt. It was read in place of the one before it, whose Blockers were lost.
- Part 1 named a Blocker, and part 2 and the last job got no machine. Started again, together or the last
  job alone, they gave a result that was not read as that of the first attempt: the next review blocked,
  for a loss that was none. An order of time still stood in, inside one run, for what a result answers
  for. A result now names the attempts whose answers it holds, and the reader asks for that name alone.
- The comment named one part without an answer, and not the others. It said nothing when the input could
  not be written.
- One session was started again. Its model ended well, and the upload of its answer failed. The budget
  counted an attempt that answered, and the last job named it in its result, so the loss was in no
  comment. The budget now looks at the step that hands the answer over, not at the one that ran the
  model: that attempt has no answer, its session failed, and the review approves nothing.
- A session handed its answer over, and a clean-up step of its job failed. GitHub then calls the job a failure, so
  there was no verdict. The budget looked at the step alone: a round was spent, and a new request for that head was
  answered "already reviewed". It now looks at the end of the job too.
- A comment said which earlier review was lost, and the attempt after it said nothing. Only the last
  result was asked what had been said, so the next review blocked for the same loss once more.
- The head had moved while the input was written. The comment promised a whole review to who would start
  the run again, which that run refuses for the same reason each time.

The model had one part and no session that fails, so it could play none of the first four. It has two
now, and each session can fail, alone or with the last job. Its account of what was said to be lost was
the last comment's alone, as in the code: it now holds every comment that was posted.

What they teach:

- A decision takes what the reader was shown, never what it should have been: the fifth to the ninth
  were found in the fixes of those before them.
- No order of time says which review knew of which. Each result names those it answers for.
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
| **R** A Blocker is lost because another part failed | The last job runs whatever became of the sessions, and keeps what the others found |
| **S** An older approval passes for a session that failed since | GitHub says how the sessions ended the last time; anything but `success` for all gives no verdict |
| **S** A run says that it answers the last request | Only a review of this head, by the same four facts, ends the wait |
| **I** The diff makes the model leak a credential | No shell, no web, no read outside the checkout; an answer with the shape of a credential is withheld |
| **D** Another pull request on the same commit keeps this one from its review | A review is asked for by the branch, and only of what goes into `main` |
| **D** Another pull request on the same commit keeps this one from its merge | GitHub refuses the merge while a required check of the other one runs or has failed on the commit: this is its rule, and no setting of it. When that check succeeds, the resolver judges the pull requests that have the commit, one after the other, until it merges one. After a failure, a push to the branch gives a commit of its own |
| **S** The gate of another pull request passes for that of this one | GitHub names the pull request in the gate, by its number, and `rattle/gate_run` proves that no other gate counts |
| **D** A newer gate that names no pull request hides the one that lets this one in | It merges nothing and hides none (`the_last_one_decides`), and it holds the merge only when no gate names this pull request (`an_unnamed_gate_merges_nothing`) |
| **T** An older gate that succeeded hides one that failed since | The last one of the pull request decides, whatever became of those before (`after_a_failure_nothing_merges`) |
| **T** Another review of the head is asked for, starts or blocks once the resolver has read them | What they say is read again right before the merge, by new requests, and the first verdict alone lets nothing in |
| **T** The last gate is started again while the resolver reads it, or while it reads the reviews | The run is read before its jobs and after them, and the last gate once more right before the merge: it holds the merge unless it ended well by then, and one of another merge is judged anew |
| **I** A test of a merge gets the token with which its history was read | Only the step that fetches has it. git asks `gh` for it when the server does, and keeps it nowhere |
| **D** A pull request uses up the subscription | Only the owner's collaborators start a review, once for a head, three times for a branch |
| **E** A session writes to the repository | No session has a permission that writes; the job that posts has no model |

## Result

The tests (`scripts/tests/test_ci_review_*.py`) run on real git repositories, without a model and
without the network. What they play that no table says:

- a pull request of 1,000 files with one of 60,000 lines, a line of 810 KB, and 1,000 Blockers: each
  line is in one part and in one only, and every Blocker is posted;
- 576 files at two reviews, one for each combination of six kinds in the pull request and four on
  the base: every line that the second diff adds or takes away was given to a review. Without
  `same_base`, `before_shown` or `pushed_shown`, it fails;
- every history of three attempts of any runs, 11,090 of them, held to an account kept apart, which
  reads no result; for the merge, every history of four attempts of a head and of three attempts of
  two heads;
- from the event to the request that merges: each way to change a judge, one judge among 3,001 other
  files, a `main` that moves its judges three times, and the two histories that an old merge hides.

`rattle/review_request`, `rattle/pull_review` and `rattle/review_hold` are proved in the job `gate-linux-proofs`, with each
section made wrong twice, once in its rule and once in its meaning: Rattle has to refuse each
([how](proved-ci-decisions.md)). `test_ci_review_decisions.py` holds every row of the tables of the
scripts to the rule written a second way.

No tool of the gate mutates Python. So on 24 December 2026 a script made 1,300 changes in the changed
lines of it, one at a time (a comparison, a condition, a number, a statement left out), each run
against the tests that reach its function: 1,280 fail a test. The other 20 give the same answer: a
`None` for a false, a code point that its category removes already, the indent of a file, a file or
an image read once more for nothing, a second check that the first makes certain.

The corrections of the independent review were put to the same test: 178 changes, of which 12 passed at
first. A test now fails for 7 of them, and 2 were in a constant that nothing read, which is removed. The
last 3 give the same answer: a text without a control character that is looked through all the same, an
image that is read and then only named, and what stands in for an address that is not given.

Measured on 23 December 2026 in ai-architect-mcp-codebase, whose program this is, on a loaded
4-core machine: a pull request of 26 files (74 kB of diff) takes 3 seconds, with the API; a change
of 5,000 files and 500,000 lines (23 MB) takes 1.2 seconds, without the network, and makes 46 parts.

## What this does not show

- **No such review has run on GitHub in this repository yet.** The files take effect once they are
  on `main`. The first pull request after the merge shows it.
- **An artifact is kept 90 days, the setting of this repository.** A review older than that is no
  longer found, nor is its result. The pull request is then read again whole, as a new one, and
  its budget starts again. GitHub lists no artifact that expired: on 24 December 2026 cdeust/Cortex, which
  had 2,500 runs between 1 August and 20 September, listed none from before 26 September. So an answer is kept
  as long as the result.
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
