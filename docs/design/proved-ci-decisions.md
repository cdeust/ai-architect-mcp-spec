# A decision of the CI is proved before it is delivered

- **Date:** 2026-12-23
- **Decided by:** cdeust: "a proof is never postponed, it must precede the delivery". Pull request
  519 changed what the gate accepts, what is started again, how the lanes share their work, what a
  column of story points is, what a merge waits for, what of a commit can be proved, and when a
  proof made before is taken for this one. It was held until these decisions were proved, and closed
  for the two parts below, since it was too large to be reviewed whole.
- **Delivered in two parts:** first the gate of the proofs (pull request 520), with `merge_hold`,
  `proof_record` and the status of the policy; then `gate_acceptance`, `lane_shares`, `job_retry`
  and `story_points`, each with the change that it proves, and `verification_policy`, which takes
  the place of the program for the status and proves the facts behind it too. A decision could not
  wait for its proof if nothing on `main` required one. The reviews of [a pull request of any
  size](reviews-of-any-size.md) came after them, with `review_request`, `pull_review` and
  `review_hold`.
- **Same method:** [the verification policy](proved-verification-policy.md), and ADR-0062 of
  ai-architect-mcp-codebase.
- **Code:** `rattle/`; `scripts/ci-rattle.sh`; `.github/workflows/gate-proof.yml`, which the job
  `gate-linux-proofs` of `gate.yml` calls; `.github/workflows/proof-record.yml`; the resolver of
  the merges, `.github/claude-review/resolver.py` and the files beside it. The list of all that
  decides is `rattle/surface.json`.

## Context

Each of these decisions was JavaScript, TypeScript or Python, with tests of examples. A test
shows that a case is right. It doesn't show that one bad mutant among any number of them refuses
a change, or that no order of jobs makes a run start twice. Some of these decisions judge every
later change, so a mistake in one is not caught by another check. Pull request 513 was merged with
four findings of a reviewer still open, since nothing read the threads (issues 514 to 517). Each is
a case that the examples had left out.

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
6. **A decision of many facts is asked in stages.** Each fact more doubles the rows of a table. What
   holds a merge, and whether a commit can be proved, would each be a table of thousands of rows or of
   hundreds. Each is divided into three sections, whose rows add up instead: `request`, `review` and
   `landing` for the merge, `listed`, `built` and `claimed` for the commit. A stage says what it
   decides, or `next`, and then the one after it is asked (`decide` of
   `scripts/lib/proved_table.py`). The specification still has the whole rule, over all the facts at
   once, and the theorems are about that rule: `the_stages_are_the_rule` says that the three
   together are it, for every combination, and `reads_merge` and `reads_export` that a reader which
   goes on while it is told to gets it from the text of the table. No fact of a later stage is asked
   before that stage is reached. The first version had one row for each combination, in tables of
   1,126 and 591 lines. They have less than a third of that, though each has sections that it did
   not have.
7. **The search of a list is proved once.** `rattle/row_search` is the library of the step `held`:
   whether some row counts, for any number of rows. The programs that go through a list use it.

### The programs

| Program | What it decides | Its table | Who asks it |
|---|---|---|---|
| `gate_acceptance` | Whether a mutant is judged, what it is worth, whether the change is accepted | `scripts/gate/gate-acceptance.table.mjs` | `scripts/gate/acceptance.mjs`, for the gate on a machine and for `gate-linux` |
| `lane_shares` | Whether the shares hold each mutant once, and whether one matrix starts the lanes | `scripts/gate/lane-shares.table.mjs` | `scripts/gate/shares.mjs`, in each lane and in the plan |
| `job_retry` | What a job was to its run, whether somebody waits for the run, what is asked for it | `scripts/ci_job_retry.table.tsv` | `scripts/ci_job_retry.py` |
| `story_points` | Whether a table has a column of story points | `packages/validation/src/hard-output-rules/rules/story-points.table.ts` | `sp-column-rule.ts` |
| `merge_hold` | Whether a required job passed, whether a file judges pull requests, whether a thread holds, whether what the merge gives main was proved, whether to merge, and which run tests the commit of the merge | `.github/claude-review/merge-hold.table.tsv` | `.github/claude-review/merge_hold.py`, for the resolver |
| `gate_run` | Whether a run is the gate of a pull request, whether its last one lets it merge, which pull requests a run of the resolver looks at, whether it looks at the next one, and what is written on an issue that the merged one closes | `.github/claude-review/gate-run.table.tsv` | `.github/claude-review/gate_run.py` and `pull_request.py`, for the resolver, and `closer.py` |
| `review_hold` | Whether an attempt of a review was passed over, what a review says of the merge, and what holds it | `.github/claude-review/review-hold.table.tsv` | `.github/claude-review/claude_verdict.py`, for the resolver |
| `review_request` | Whether a pull request of this author can start a model, whether a review can be asked for it, and whether a branch has one to review | `scripts/ci_review_request.table.tsv` | `scripts/ci_review_decisions.py`, for `ci_review_budget.py` |
| `pull_review` | Whether to review, what the sessions are given and shown, the verdict, and what the next review is told | `scripts/ci_review_decisions.table.tsv` | `scripts/ci_review_decisions.py`, for [the reviews](reviews-of-any-size.md) |
| `proof_record` | Which paths are an input of the proof, whether the commit can be proved, what a record is worth, whether to prove, whether the proof of a run is of the commit that it tested | `scripts/rattle-record.table.tsv` | `scripts/rattle_export.py` and `scripts/rattle_record.py`, for `ci-rattle.sh`, the gate and the Pipelines |
| `verification_policy` | The status of a run | `packages/orchestration/src/decisions/verification-policy.table.ts` | [Its own record](proved-verification-policy.md) |

`rattle/tables.tsv` says which program prints which file, one row for each. The script reads every
row, whether or not a newline ends the last one: the first version skipped that row, and its table
was compared with nothing.

### What decides is one list

`rattle/surface.json` names the paths that turn a fact into a decision, in three parts: `proves`,
what says which programs are proved, with what, and when not again; `proved`, the programs and their
tables; `asks`, each reader of a table, each program that asks one, the workflows that start the
proof or that merge, and what a merge is judged by beside the tables: the gate, the review and the
files of policy that they read. The resolver, the script and the record of a proof read this one
list, where each had its own. What a commit has of it is what `git ls-tree` says of these paths: the
mode, the path and the digest of each file, or of each folder with all that is in it. Each commit is
read with its own list, and the list is on it.

A test (`scripts/tests/test_ci_surface.py`) works the list out from the repository, and refuses one
that has less or more. It begins with every file, but documents and tests, that names `rattle/`, a
table, a reader of tables, a module that asks one or a script of the proof, and with every file that
[judges the pull request that changes it](#a-pull-request-does-not-judge-itself). Then it follows
them, until nothing is added:

- a workflow that calls one of them, for it says when a decision is asked, and with which rights;
- what a program among them takes from others: its modules, and each file that it names, such as the
  policy that it reads or the workflow whose run it believes;
- what a workflow among them calls or starts: other workflows, actions and programs;
- what the review goes by: its command, its budget, `REVIEW.md` and the documents that this bar
  names.

The first list went by the names of the tables alone. So `ci.json`, which says what an update may
change without a review, was not on it, and neither were the review, whose approval a merge needs,
and the gate itself. One pull request could change one of them while `main` changed another, and
nobody had judged the two together. The tests of a commit are not on the list, nor what `ci.json`
has them run: they are what is judged. The manifests from which the sandbox of the gate is installed
are not either. They say no rule, and every update of a dependency changes them.

The list is longer for it: of the 54 commits of `main` since 20 November 2026, 21 changed a file of
it, where 8 had changed one of the first list. Such a pull request asks for nothing more by itself.
It waits only when `main` changed the list too since its gate.

The test also found one that had been forgotten here:
`packages/orchestration/src/handlers/finalize.ts`, which asks the verification policy whether a run
is blocked.

**One file is left out on purpose**, and the test names
it: `mcp-server/index.js`, the bundle. It is built from the files of the list. The first check of
the gate builds it again and refuses another (`scripts/check-dist-in-sync.mjs --rebuild`), so it can
decide nothing that they do not. Thirty-two of the 54 commits of `main` since 20 November 2026
changed it, most of them for other code, and each would have asked every open pull request that
changes it too for another proof.

### The required check

The job `gate-linux-proofs` of `gate.yml` calls `gate-proof.yml`. That checks out the commit of its
run, the one that the rest of the gate judges, takes Bazel and Rattle at the digests of
`scripts/rattle-tools.json`, and runs `scripts/ci-rattle.sh`: every theorem, every table byte for
byte, and each weakened set refused. It does so in two steps, and the job believes only the first
([why](#what-a-program-may-do-while-it-is-proved)). A failed, cancelled, skipped or missing proof
refuses the merge in two places:

- **`gate-linux` needs it.** Any result of `gate-linux-proofs` but success makes `gate-linux` red,
  and so does the proof of another commit ([how it is
  told](#the-commit-that-was-tested-is-the-one-that-is-proved)). So the branch protection of `main`
  needs no new name: `gate-linux` and `gate-macos`, as `ruleset-main.json` has them.
- **The resolver requires it by name.** A pull request runs its own `gate.yml`. One without the job,
  an older one included, is not merged by the resolver, which runs from `main`. It reads the jobs of
  the head of the pull request, so the proof of another head counts for nothing. The name says which
  commit was proved, `gate-linux-proofs of <commit>`, and it has to be the one that GitHub says the
  gate judged ([where it is read](#the-gate-that-judged)).

What says which proofs run, and how, is held for the owner's hand
([below](#a-pull-request-does-not-judge-itself)). A change to a program, a theorem or a table is
not: the proof judges it, and the review reads it. A new program comes with a `BUILD.bazel` and a
row of `tables.tsv`, so the owner merges it.

**No caller chooses the commit.** The first version of `gate-proof.yml` took it as an input, and one
caller, the run that follows a merge, is in the context of `main`. CodeQL found the same in
ai-architect-mcp-codebase, with two alerts: a program of a commit that nobody reviewed could run
there, and could poison the caches that the later runs of `main` read
([CWE-349](https://cwe.mitre.org/data/definitions/349.html),
[CWE-829](https://cwe.mitre.org/data/definitions/829.html); the queries
`actions/cache-poisoning/poisonable-step` and `actions/untrusted-checkout/medium` of
[CodeQL](https://github.com/github/codeql)). GitHub gives such a run its caches read-only, unless a
repository says otherwise ([its
documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#cache-access-for-low-trust-workflow-triggers)),
which leaves the first of the two. CodeQL reads the TypeScript of this repository and not its
workflows, so it said nothing here. The job now checks out the commit of its run. GitHub gives the
run after a merge the commit that `main` had before, so its caller names the merge. The job then
fetches the history of `main`, and nothing else, and looks for the commit there: one that `main`
does not have is unknown to git, and the job is red. That fetch took 4.9 s on 23 December 2026.

After a merge, `main` proves with the same `gate-proof.yml`, in the job `proofs` of the Pipeline
that a push starts and of the one that follows a merge by the resolver. The release tag waits for
it. It runs beside the tests, so it no longer adds its time to theirs: in run
[51288264914](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/51288264914) the job
`regression`, with the proof of one program in it, took 12 min 27 s of a chain of jobs that wait for
one another. The Pipeline of a pull request leaves the job out, since the gate proves. The tested
receipt has a job `proofs` too, which runs the script with no argument: it asks nobody and proves
everything.

### The commit that was tested is the one that is proved

Three steps let something through because a job proved the decisions: `gate-linux`, for the merge,
and the release tag of each of the two Pipelines. The first compared the two commits in its own
words, and the two others asked only whether the job had succeeded. That is a decision like the
others, and it is now a section of the program `proof_record`, `tested`, with four facts: the job
succeeded, the run names the commit that it tested, the job names the one that it proved, and the
two are the same. Any answer but `stands` is red and says which fact is missing. One command reads
it at each of the three steps, `scripts/rattle_record.py stands`, and a test finds no other
comparison in the workflows.

Before a tag, it runs in a job of its own, `proof-stands`, with the right to read and no secret. The
job `tag` has the key that writes to `main`, so it takes no file of a commit and runs none. The
tested receipt compares nothing: its job `proofs` takes the commit that is tested itself, and proves
what it took.

### No job is told what to test

In both Pipelines the job `contract` named the commit that it had checked out, and the five jobs of
the tests checked out what it named; the tested receipt did the same. A job that runs what another
one names runs whatever that one says: "Checkout of untrusted code in a non-privileged context", as
CodeQL says of such a checkout in ai-architect-mcp-codebase. It does not read the workflows here.

- **On a pull request, and after a push,** each job checks out the commit of its run, the same for
  all of them.
- **After a merge by the resolver,** the run has the commit that `main` had before. Each job checks
  that one out, then `scripts/ci_merged_commit.sh` fetches the history of `main` alone and takes the
  merge from there, as `gate-proof.yml` does. The job is red on a commit that `main` does not have.
  No checkout of a workflow keeps the token of its job, which every later program could read in a
  file, so in a private repository that step could not read the history.
  `gh` gives git the token of the step when the server asks for one, and no step that runs the tests
  has it.
- **The tested receipt** takes the head of the pull request from the event of the run, or a merge in
  the same way.

`test_ci_merged_commit.py` plays the script on real repositories: a merge, an older commit of
`main`, one of another branch, and names that are no commit. It plays it too on one that git reads with
the token of the step alone. It refuses a `ref` in any workflow but
the commit of the run, that of its workflow, `main`, and the head that the event names. One more is
listed by name: an answer to a mention of the owner reads the head that a step of its own job has
checked.

### What a program may do while it is proved

The proof builds the programs of a pull request, then runs them, on a machine that holds the token
of the job and says whether they are proved. The log of [run
51339328045](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/51339328045) counts 102
actions of Bazel under `processwrapper-sandbox`. That gives an action a folder of links to its
inputs, and hides nothing: a process can read every file of the machine, see the other processes and
use the network ([Bazel's documentation](https://bazel.build/docs/sandboxing)). So nothing here
rests on that sandbox:

- **The token is in another step.** `ci-rattle.sh name` has it. It writes what the commit holds,
  names what the proof rests on and asks GitHub, and it builds and runs no program. `ci-rattle.sh
  prove` has no token in its environment. To unset it in one script would not do: Linux keeps the
  environment that a process started with in `/proc/<pid>/environ`, where another process of the
  same user reads it
  ([proc_pid_environ(5)](https://man7.org/linux/man-pages/man5/proc_pid_environ.5.html)).
- **The second step has no word to say.** The commit, the commit that judges it, the manifest and
  the run that proved come from the first, and the number of the job and of the attempt from GitHub.
  The job takes one thing from the second: whether it succeeded (`steps.proof.outcome`). Whatever a
  program writes to the outputs of its step, nothing reads it.
- **No job that runs a program can sign.** `gate-proof.yml` has the rights to read the repository
  and its attestations. Who signs is [below](#when-a-proof-is-not-made-again).
- **A program has one claim.** Rattle proves that a program keeps its own claim, which its author
  writes. One that claims less could do anything once it is proved, and Rattle's threat model says
  not to rely on the author's text ([its
  details](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/THREAT_MODEL_DETAILS.md)).
  So `proofs/Guarantee.antt` has to be, byte for byte but for the name of the program, the text
  whose SHA-256 is in `scripts/rattle-tools.json`: the program writes its table on the standard
  output, makes no other call to the system, and does not panic.
  `rattle/decision_table/specs/Lib.antt`, which says what printing is, is held the same way.
  `proofs/Lib.antt` has to begin with the header and `mod Guarantee`: a claim that is not a part of
  the proofs, or is in a comment, would be checked by nothing. The eleven programs have this one
  claim. None reads anything, so no other claim is allowed.
- **A program gets an empty environment**, by `env -i`.
- **A weakened set changes sources, and nothing else.** Before anything is built, `git apply
  --numstat` and `git apply --summary` say what each set would change. A file that the commit has
  not, one that is no `.rt` or `.antt`, a new, removed or renamed file and a new mode each stop the
  script. A set could otherwise change a build file, and be refused for that. `git apply` then
  applies it, with no fuzz. The first version used GNU `patch`, and looked at no set beforehand.

### A merge is judged on its result

A gate judges a pull request merged into the `main` of that moment. When two pull requests change
what decides, each can be proved with the other's old files, and nobody has proved the two together.
So just before it asks for the merge, the resolver makes it: `git merge-tree --write-tree` of `main`
as it is then and the head, in a repository of its own (`.github/claude-review/merge_result.py`).
The proved table has two facts about what the list has in the result (the section `result`):

- it is what the gate of this head judged, in the commit that GitHub says the run was on
  ([below](#which-commit-was-judged));
- it is what `main` has already.

Either is enough. With neither, the merge is held. The run is green, and its notice names the files
and says what to do: merge `main` into the branch, so that the gate judges the two together. It says
too that the new head needs a gate and a review of its own, with its approval, and what to do when
the branch has had its three reviews. The first version did not, so whoever pushed waited for a
merge that nothing allowed. Two
pull requests that change only documents or other code never wait for each other, since neither
changes what decides. A conflict holds the merge too, with the names of the files.

<a id="the-gate-that-judged"></a>**The gate that judged is one of main's.** The gate that runs is the one of the base
(`.github/gate/judge.sh`), and so are the four files that say whether to prove. A pull request can
be opened on another branch, whose gate accepts more, judged there, and then turned to `main`: its
runs still count for its head. What the list has in the result does not always say so: when the pull
request changes nothing of it, the result has what `main` has, whichever gate judged. So one more
fact is read: whether the commit that the gate merged the head into is one that `main` was at. The
judged commit has the base as its first parent and the head as its second. When it is no merge of
this head, nothing says which gate judged. The merge is held then, and when the base is none of
`main`, whatever the two other facts say, and for a low-risk update of a dependency too; the notice
says to merge `main` into the branch, or to push to it, so that the gate runs again. The base is not
compared with the tip of `main`: a gate of an older `main` counts for this fact. What the merge
gives `main` is another fact, and that one can hold a pull request because `main` went on: when both
changed what decides. architect-os needs no such fact: its signed receipt names the base, and its
resolver requires `main`.

**Which commits `main` was at.** `git rev-list --first-parent` lists them: the last commit of
`main`, the first parent of that one, and so on. The first parent of a merge is the `main` that it
was made with. The first version asked whether the commit is in the history of `main`, and that is
not enough: a merge commit brings every commit of its branch, behind its other parents. When a
branch had weakened the gate and taken that back, a pull request judged on the weak commit would
have been merged: `test_what_a_merge_brought_was_never_main` shows it in a real repository. No gate
of an older `main` is lost by the stricter question: each of the 450 commits that GitHub's log of
activity gives for `main` of this repository, from its creation on 12 April 2026 to 24 December, is
on that line, and 61 of the commits on it are merges. git can't tell one thing: a merge by rebase,
or a push of several commits, also puts commits on the line that `main` was never at. The resolver
makes neither, since it squashes. When git can't list the line, that is an error of the run.

<a id="which-commit-was-judged"></a>**GitHub says which commit was judged, and not the gate.** The `gate.yml` of another branch gives its
jobs the names that it likes, and can call the proof of a commit that it chooses. So a name says
nothing. GitHub keeps with each run the workflows that it called and the commit of each
(`referenced_workflows`), and no step can write there. `gate.yml` calls with `./`, so from the commit
that it ran on: GitHub then has that commit in `path` and `sha`, and `refs/pull/<number>/merge` in
`ref`. A call of a digest has no `ref`; one of a branch, or of the merge of another pull request, has
its name in `path`. The resolver takes the commit when every call of the run is of the first kind, and
of one commit. Otherwise the run names no pull request and merges nothing. When no other gate of the
head names this one, the merge is held, with the way out: merge `main` into the branch, or push to it.
The proof has to be one of these calls, and its job has to have the name of that commit. The first
version read the commit in the name alone. Its test shows the merge that this allowed
(`scripts/tests/test_ci_resolver_reads_one_pull_request.py`). Source: the schema
`referenced-workflow` and the example `workflow-run` of GitHub's description of its API (npm
`@octokit/openapi` 24.0.0), and what GitHub kept of run 51464334149 of this repository.

**Why the result, and not what moved.** The first design asked whether the pull request brings a
change of what decides, and whether `main` had one since. Two ordinary histories defeat it. `main`
takes a change that the pull request has too, then takes it back: the pull request brought nothing
when it was judged, and the merge gives the change again. Or `main` moves a file into a folder that
decides while the pull request edits it under its old name. Both are tests, with real repositories
(`scripts/tests/test_ci_merge_result.py`).

**Why not the merge that GitHub keeps of a pull request.** It can be one with an older `main`: on 23
December 2026 that of pull request 509 had the parent 925e395d while `main` was at 71765c94, and to
read the pull request again did not renew it.

The repository of git has the commits and the trees (`--filter=blob:none`), and it fetches the bytes
of a file only when both sides changed it. On the real repository the whole question took 0.8 s. The
token comes from `gh`, through git's own way to ask for one: no argument and no file has it.

What is left open is the time between git's answer and the merge itself, one request later. GitHub's
request names the head and not the commit of `main`, so nothing can close it from here. The resolver
merges [one at a time](#one-merge-at-a-time), so only a merge by hand can fall in it.

### A pull request does not judge itself

A pull request runs its own copy of some of the files that judge it. With one of them changed, a
green gate says what the pull request had it say. The reviews and the merge run from `main`, so a
change of theirs judges every pull request after it. These are what the section `file` of the table
names:

- the workflows of the gate (`gate*.yml`) and `.github/gate/`;
- the Claude reviews with all that they load and go by, the merge, and `low_risk_files` in `ci.json`
  ([the list](reviews-of-any-size.md), point 10);
- `pnpm-workspace.yaml` and every `.npmrc`, which say what is built and where it is installed;
- what proves: the part `proves` of `rattle/surface.json`, that list among it, and every file that
  Bazel reads for itself, wherever it is in `rattle/` (`BUILD`, `*.bazel`, `*.bzl`, `.bazel*`,
  `MODULE.bazel.lock` and `WORKSPACE*`);
- a compiled file of Python, wherever it is (`__pycache__/`, `*.pyc`, `*.pyd`, `*.so`).

The resolver already left such a pull request to the owner, by the list that GitHub gives of its
files, and before anything was asked about the merge itself. Two facts of the landing stage say it
now, after the fact that the base of the gate is one of `main`. git gives the files of each (`git
diff-tree -r -z --name-only --no-renames`):

- **the merge changes one of these files in `main`** (`changes_its_judge`): the owner merges it by
  hand;
- **the commit that the gate judged had one of them otherwise than its first parent**
  (`other_judges`), which is the `main` that the gate merged the head into. The gate then ran by
  files of the pull request. The first fact does not say so when `main` has the same files by now:
  the merge changes none of them any more, and the green gate is still the one that the pull request
  wrote. `main` is merged into the branch, and the gate runs by the files of `main`.

**The files of a merge have no last page.** GitHub lists 3,000 files of a pull request and no more
([its documentation](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files)). The
first version compared their count with the one that the pull request says, and refused a longer
list. git gives every one, with both names of a file that moved. A test merges 3,001. A low-risk
update is judged on the files that git says the branch changed since it left `main`, so it has no
such limit either.

**A compiled file replaces the one that was reviewed.** Python runs
`__pycache__/merge_hold.cpython-312.pyc` in place of `merge_hold.py`, and such a file can say not to
be compared with its source ([unchecked hash-based
files](https://docs.python.org/3/reference/import.html#cached-bytecode-invalidation)). git shows no
line of it, so neither does the review. A pull request could have brought one for a module of the
resolver, and each later merge would have been decided by it. A test has Python itself run one
beside a source that says something else. The repository has no compiled file, `.gitignore` names
that folder, and the resolver itself runs none, as the next paragraph says.

**What only the gate reads of `main` needs no hand.** The files of the gate itself
(`scripts/gate/`, `delivery-gate.json`, `stryker.config.json`) come from `main` whatever the pull
request has, so a change to them decides nothing of its own merge. They are on the list of what
decides, so it is judged with any other. The resolver and its tables come from `main` too, and were
left to the review at first. They are now held with the review itself: a change of either decides
every later merge.

**No file of the repository answers for a module by its name.** Without `-I`, Python looks for a
module in the folder of its program first, or in the working directory when it is given a text. With
`-I` it does not, and the resolver then has to find the modules beside it. The first version put
their folder last on the path. That is still a place where Python looks, and it looks for modules
that no Linux has: `subprocess` tries `msvcrt`, so a `msvcrt.py` in that folder, a file that nothing
names, ran in the job that merges. The folder is on no path now. The resolver names its modules
(`BESIDE`) and gives Python those and no other, each from its text: no folder of that name, no
library and no compiled file. A test plants each of these beside it, and five of them ran before.
Another starts every Python program that a workflow or a script starts, with the texts
and the modules (`-c`, `-m`), with a file planted for each module of Python beside it and in the
working directory. None is taken, and without `-I` one is, for each of them. The programs of the
gate that judge are for Node: they take modules of Node's own (`node:`) and one another by path, and
a test refuses a bare name, which the `node_modules` of a pull request could answer. What runs in
the sandbox asks the tools of the checkout, as it has to, and judges nothing.

### One merge at a time

Each end of the gate, of the review or of the Pipeline starts a run of the resolver, so two pull
requests could be merged by two runs at once. Each had read the state of its pull request before the
other merged. The job `resolve`, which reads and then merges, now runs once at a time for the whole
repository, in the order the runs came (`concurrency`, group `merge-into-main`). `queue: max` makes
them wait: without it, GitHub keeps one waiting job and cancels it when another comes. With it,
GitHub lets a hundred wait and cancels the next ([the
syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax), [the
limits](https://docs.github.com/en/actions/reference/limits)). The job took 12 s in run 51288264914,
and the tests that follow a merge are not in the group.

**What becomes of a job that GitHub cancelled in the queue.** It merged nothing. What judges again
is a new run of the resolver: the next gate, review or Pipeline of that head that completes starts
one.

**The rules are those of `main` when the turn comes.** A run is of the commit that `main` had when
it began, and its workflow keeps that commit, however long it waits and when it is started again
([GitHub's
documentation](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)).
Another merge can change what decides in the meantime, and then nothing that the older files say may
be used. So the job checks out `refs/heads/main` once GitHub gives it its turn, and everything that
judges comes from there: the resolver, its tables, their readers and the list. The resolver was a
text inside the workflow, which only a new run would have changed, so it is a file now. What the
workflow still says is when the job starts, with which rights, and that it runs this file.

Only a merge by hand can come between that checkout and the request to merge. So one more fact of
the table is whether `main` still has the same rules, compared by git in the same repository. When
it has not, the run merges nothing and ends red, since no other run may come for this head. Its
message says to run the job again: it then takes the rules that `main` has.

architect-os answers the same question otherwise. Its job compares the files of its run with those
of `main` when its turn comes, and starts a new run when they differ. That needs the right to start
runs (`actions: write`), which this job, the one that merges, does not have and would need for
nothing else. Its rule that a merge job started again merges nothing would not do here either:
`scripts/ci_job_retry.py` starts the jobs of the resolver again when GitHub had no machine for them
([its record](work-follows-its-input.md#machines)), and the pull request of such a run may have
nothing left to complete, so that no new run would come.

**A merge that waits is no failure, and a proved word says which it is.** A pull request that was a
draft, that was closed, or that its title or a label held made the run of the resolver red, on
`main`, where nothing was wrong. ai-architect-mcp-codebase had the same, in run
[51484750763](https://github.com/cdeust/ai-architect-mcp-codebase/actions/runs/51484750763). Which
of its messages meant "wait" was a comparison of their first words, beside the table and proved by
nothing. Now each answer of the table begins with `hold_` or with `refuse_`, and the resolver ends
green for the first and red for anything else. Two theorems say when: of these answers, only the
rules that `main` has no more end the run red, and a pull request that is not ready waits, whatever
else is true of it. Two more say that the words are named so. The notice says what wakes the merge
again: the Pipeline, which runs when a draft is marked as ready or a pull request is reopened, and
which a person runs again once a title or a label holds no more. The Claude review is not what is
asked for: its end wakes the resolver as well, but it can cost one of the three reviews of a branch.

**A fault of git is no reason to wait.** The merge waits for what a new head can change: a conflict,
a gate that says nothing for `main`, decisions that nobody proved together. When git itself fails,
because the network does or with a status that `git merge-tree` does not give for a conflict, no new
head changes it. The first version said "merge held" in three such cases and ended green, so nothing
showed that the pull request would never merge. Each now ends red and says to run the job again.

**A server that goes silent holds the queue for a minute, and no longer.** Every merge waits for the
one that asks, and a job that waits for an answer of git ends after six hours ([GitHub's
limit](https://docs.github.com/en/actions/reference/limits)). git now gives up on a server that
sends less than a byte a second for 60 seconds ([`http.lowSpeedLimit` and
`http.lowSpeedTime`](https://git-scm.com/docs/git-config)), as the resolver does for GitHub's API,
which itself ends a request after 10 seconds ([its
documentation](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api)). It
bounds the silence and not the work: a slow fetch that goes on is left alone.

### A review counts for the change that it read

The review reads the change from the base of the pull request to its head. The base of an open pull
request can be changed with no new head, and that starts neither a gate nor a review: the change is
then another one, which nobody read, and the approval was still counted. The first answer compared
dates: the review had to begin after the last change of the base. A review now says in its verdict
the commit that its diff starts at, and it counts when the head leaves `main` there (the section
`review` of `review_hold`; [the decision](reviews-of-any-size.md), points 6 and 13). A move of
`main` does not change that commit.

### The commit of a merge is tested, whoever stops

GitHub starts no run for a merge that a run made with its own token, so the run that merges also
starts the tests of the commit. One that finds the pull request merged leaves them to another, and
could be wrong. It merged, then its machine was lost before the tests; started again, it found its
own merge, said that it was "Already merged", and ended green: nobody had tested the commit, and no
release tag came. Whether it tests is now a decision of the table (the sections `push_run` and
`after`). It tests what it merges. It tests a commit that was merged before too, unless a push of
`main` does, in a run that is to come or that said whether the commit passed: one that was cancelled
said nothing. And it leaves the commit to the run that merged only when a review or a Pipeline woke it, a
job had merged the pull request when it listed them, and it is not started again (`GITHUB_RUN_ATTEMPT`, [the
variables](https://docs.github.com/en/actions/reference/workflows-and-actions/variables)). The merge of a
person is no such one. Its push starts a run of `main`, which can be cancelled, or which the message of the
commit can turn off, and it was once taken for tested all the same (`what_a_person_merged_is_tested`). One
that the run finds merged when it reads it, before it judges it, right before the merge or after a refusal,
is tested by the same rule. One that something else holds is not read again: the push of a person's merge
starts a run of `main`, and no other job of this repository merges (`test_ci_rattle_workflows.py` holds it).
A commit can be tested twice. None is left out because the run that merged it stopped.

That was not enough. A run can merge another pull request than the one that woke it, when a check of
that one held both ([reviews of any size](reviews-of-any-size.md), point 18). Started again after it
stopped, it looked at its own one, had nothing to do and ended green. What it merged is known by what it
wrote now (`.github/claude-review/earlier_attempts.py`). The run writes the number of the pull request on
its job right before it asks GitHub for the merge (`Merge asked for`), because its process can be killed
while GitHub makes it. It wrote the number after the answer at first, and a run that was killed between the
two left a merge without a word and without a test. It writes `Merged` once GitHub confirmed the merge,
`Merge without an answer` when nothing says what came of the request, and takes the number back when GitHub
refused (`Merge refused`): another run can still merge that one. GitHub may make a merge after the job has
ended, and the next attempt knows it by that number, whoever made it and
whenever. It looks at what was merged into `main`, and not at the head that the run which woke it names:
that branch may have moved since, or have a new pull request. A run that is started again looks at that
pull request alone, whichever woke it (the section `turn` of `gate_run`: `what_it_merged_comes_alone`,
`none_that_is_open_is_left_out`).

The machine sends each line to GitHub as it comes, so what an attempt wrote is missing when that machine
was lost, or its job cancelled, while its step `Resolve protected merge` ran. The time says the rest then. A
machine also sends the first ten notices of a step and no later one, and each merge that GitHub refused is two:
an attempt that has as many is read by its times too. One that was killed after five refusals, while GitHub
made the merge of a sixth, left that merge without a test. If GitHub made it only after the job had ended,
nothing names it, and a person starts its last gate again. The time is read for
no other attempt: one of fewer notices whose step ended, killed or not, had named what it asked for, and one that
no machine took, or whose step never began, asked for nothing. GitHub can also leave the steps of a job out. When
a machine had it, nobody knows where it stopped, so the time is asked about too. The job that merges is alone in its
group once a machine has it, so what `main` got by the merge of a job (`merged_by`) while that job ran, it
merged, or GitHub made late what another run had asked for. The first answer took both for its own, tested
the merge of the other run once more, and left its own pull request, still open, without a word. It is
this run's own when it has a head that the run came for, or, for a run that a review woke, the branch of
the review. A review whose branch moved on comes for two heads, and a merge at one of them says nothing while
another pull request is open at the other: the run may have been merging that one. Nothing says so of any
other one, and a merge that an attempt named goes before one that is known by its time. When a pull request
of the run is still open then, the run
ends red, names both, and says what to start again (`in_doubt_it_ends`, `unsure_is_in_doubt`). When none
is open the merge is tested: a second test does no harm.
Its gate is not asked again: a gate that ran since would leave the commit without a test.

Its issues are closed once (the section `closing` of `gate_run`, `.github/claude-review/closer.py`).
One that was opened again since the merge stays open, by the events that GitHub keeps of it, whoever opened it
and whoever had closed it. Who opens an issue again wants it open. The first rule kept only one that this job
had closed itself. Of each issue the job says first which pull request resolves it, then closes it. That word
is its receipt: it has the number of the pull request, and an attempt after one that was cut closes what is
said and still open. The first version closed the issue, then wrote `Closed by`. An attempt that was cut
between the two left the next one to find an end without a word, and to write it. But an issue can be resolved
by two pull requests, whose jobs run at once: the job of the first then wrote `Closed by` its own number on the
issue that the job of the second had just closed. One that is closed when the job reads it gets no word now,
whoever closed it. One that is closed between that reading and the word still gets it, and the word is true: GitHub
has no request that both reads and writes.
Several runs can come to one merge, so the job is alone in a group for its pull request, and none is cancelled:
two that both read an issue as open would each say so, or close one that was opened again between. It runs the
program that `main` has, and reads the issues and the pull request with a token that writes on issues alone.

An attempt that finds the pull request of an earlier one still open judges it as any other. If something holds
it by then, and GitHub makes the merge after that, the commit waits for the next run that looks at this pull
request, or for a push of `main`.

What is wrong with one pull request keeps no other from its merge. Its cause is said, and the next
one is judged. From the request to merge on, nothing else is judged: a merge that may have been made
has to be tested, so a run that got no answer to it ends red, and tests that merge once it is started
again. `Merge already in progress` (405) is no answer either: GitHub says it while it works on the
request before. The section `tried` of `gate_run` says it after each pull request: go on to the next, take the
commit of the merge, or stop.

The event that wakes the resolver says that a run ended, and for a while GitHub can still give that run as
it was before: under way, or at an attempt before that one. It can give the jobs of the run so too, or list the
runs of the commit without it. The resolver took that for a run whose end is to
come and waited, green, for the event that it had in hand, and nothing asked for the merge again. Such an
answer is older than the event, so it is none now: the run ends red and says to run the job again
(`AfterItsEnd` of `github_rest.py`), whether a gate, a review or a Pipeline woke it. A later attempt that is
under way is waited for: its end is to come. The number of its pull request is all that is read of a Pipeline
to begin with, and that run has it from its start on, so no answer is too old for that.

A gate can end while the resolver reads the reviews, when the pull request was closed and opened again. The
last gate is read once more right before the merge, and one that judged another merge is judged itself then,
with everything asked again. The resolver waited for the end of that gate at first, though the run which that
end had started could have come and gone.

What GitHub refuses waits only for something that is to come: a check that `main` requires, while a run of the
workflow that gives it has not ended well, for its end wakes the resolver; a branch that moved on, whose new head
has its own gate; or a pull request that was closed or made a draft in that second, whose Pipeline runs when
it is back. The Pipeline gives `merge`, and the gate `gate-linux` and `gate-macos`, which the
[ruleset](ruleset-main.json) requires. GitHub names the check that is missing, and none when several are: then a
run of either is waited for. Once the last run of that workflow succeeded, the check that GitHub still asks for
is there and no end of it is to come, so that refusal ends the run red like any other (`awaits_its_check` of
`gate_run.py`). A run that GitHub did not start (`startup_failure`) has no job and so gives no check: those before
it say what the commit has. The notice names the run that is waited for, and says to start it again when it ended
without the check, for nothing else would. The first rule looked at the Pipeline alone, whatever check was missing. So the pull request is read
again after a refusal, and one that someone merged first is found there, with the commit to test. When
nothing says whether it was merged, or by which commit, the run stops there, red: a merge may have been
made that has to be tested. Any other refusal ends the run red too, once the other pull requests of the
commit were judged, unless one of them is merged: `main` lacks nothing of the refused one then, and a notice
says the refusal. A review whose branch moved on since asks for the merge of the new head, and of what else
has the head that it read: a run that stopped there can have left one that no other run would come for. A
run merges once, so when both are ready, the second waits for a new run of its Pipeline or of its review.
When `main` moves while GitHub merges, it answers "Base branch was modified": that was
taken for a check that has not ended, so the run was green and nothing asked for the merge again.

**A cause is printed on one line.** What holds a merge can name files of the pull request. A name
can have a line break in it, and after that what the runner takes for a command: one that sets an
output of the step, for instance, such as the commit that was merged. The resolver now writes `%`,
the return and the line feed as the runner's own library does
([`escapeData`](https://github.com/actions/toolkit/blob/main/packages/core/src/command.ts)). The
resolver of `main` prints the names of the files that judge a pull request as they are.

### What is proved is what the commit holds

`scripts/rattle_export.py` writes what the parts `proves` and `proved` of the list have at the
commit, from the blobs that git names, to a folder of its own. Nothing is copied from the working
tree: the first version did copy it, and passed over links in silence. Whether the commit is proved
then is a decision of the table, `exported` exactly when each of nine facts holds. It is asked in
three stages, and every fact is worked out whichever stage decides:

| Stage | Fact | What it asks |
|---|---|---|
| `listed` | `only_files` | Each path is a file, of mode 100644 or 100755. A link or a commit of another repository says where bytes are and not which they are |
| `listed` | `none_missing` | The commit has every path of the list |
| `listed` | `committed` | None of them differs in the working tree, or is there beside the commit |
| `listed` | `only_known` | `rattle/` holds sources, specifications, proofs, weakened sets, the two lists and the files that Bazel needs. A `.bazelrc` could add an option, and a `.bzl` file a rule |
| `built` | `tables_match` | Each program has one table and each table one program, and the list names each table |
| `built` | `builds_prove` | Each `BUILD.bazel` is, byte for byte, the one of a crate with nothing but its name and what it depends on, and `MODULE.bazel` the one of the sources that the script fetched. The rules of Rattle take `proved = False`, `unproved` and `axioms`, which leave a part of the proof out |
| `built` | `tools_pinned` | Each part of the toolchain has its address and its digest, and the two claims have theirs |
| `claimed` | `claims_print` | Each program claims to print its table, and nothing else ([above](#what-a-program-may-do-while-it-is-proved)) |
| `claimed` | `weaken_sources` | Each weakened set changes sources that the commit has, and says which are to be refused |

Each fact is worked out over every file, whatever the others came to, and a refusal names every file
at fault, those that are missing included. The first version stopped at the first one, and none of
this was in a table: what is refused before a proof decides as much as the proof.

Bazel runs with `--nosystem_rc`, `--nohome_rc` and `--noworkspace_rc`, so no file adds an option to
those of the script. Python runs with `-I` in every script and workflow of the repository that gives
it a program as a text, or a module (`-m`). Without it, Python looks for `hashlib` or `json` in the
working directory first, so a file `hashlib.py` in a pull request could have written the digest of
its choice ([the `-I` option](https://docs.python.org/3/using/cmdline.html#cmdoption-I)). One test
plants such files, and another reads every command.

### When a proof is not made again

**The commit that is judged has no say in it.** `ci-rattle.sh` asks `rattle_record.py`, with its
table and the two files that it reads them with, as the first parent of the commit has them,
`HEAD^1`: for a pull request, the commit of `main` that it merges into. They are written from git to
a folder outside the tree. The first version asked the files of the commit itself. A pull request
that changed `proof 0 needed` to `proof 0 done` in the table would have had a green job, with no
proof and nothing to compare its table with. Three more things hold, whatever the tables say:

- When the first parent lacks one of the four, everything is proved, as for the change that added
  them.
- The answer is the number of a run whose record counted. Without one, everything is proved, even if
  the table of `main` says `done`.
- After an error of any kind, everything is proved.

**What a proof stands for is a manifest**: canonical JSON of two lists of files, each with its mode,
its path and its digest. `judged` has the parts `proves` and `proved` of the list, at the commit.
`judging` has the four files that say whether to prove, as the first parent has them, and
`gate-proof.yml` as the run has it, since that is how the proof is started. After a merge that
workflow is the one of the `main` that the run began on, not the one of the commit; GitHub names its
commit (`job.workflow_sha`, [the contexts of a
job](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts)). A listed path
that the commit lacks has no line. The manifest is no less exact for it: the list itself has one,
and a commit that lacks a path of the list is refused before a manifest is written (`none_missing`).

**A record is that manifest, signed.** It is an attestation
([GitHub's documentation](https://docs.github.com/en/actions/concepts/security/artifact-attestations)):
its subject is the manifest, and it says the manifest, the commit that was proved, the commit that
judged it, and the run, the attempt and the job that proved. The certificate that comes with it is
GitHub's own word about the run that asked, and no run can choose what is in it. `gh attestation
verify` checks the signature, for one signer, one kind of statement and GitHub's own machines. Then
six facts are asked, and the table keeps a record exactly when all hold:

1. it is a statement of this kind;
2. `proof-record.yml` of `main` had it signed;
3. for a run of `main`. Any pull request can call that file of `main`, with whatever it likes to
   say: its certificate then names the same file, and the ref of the pull request;
4. it says all that it has to, each in its form, and nothing else;
5. the run that signed is the run that it names, at the attempt that proved or a later one: a run
   that is started again keeps the jobs that succeeded;
6. its subject and what it says are the manifest that is asked about.

**Who can sign.** `proof-record.yml` is called on `main` alone, after a proof that the run made
itself. Its one job is the only one here with the right to sign a proof. It checks out nothing,
downloads nothing, and runs nothing of what was proved: what it is given was named before any
program of the proof ran.

**The gate of a pull request signs nothing, and why.** The certificate of its run names the files of
the pull request (`refs/pull/<number>/merge`), which it wrote, so nothing that it signs can be told
from what a changed copy signs. Only a file of `main` that both proves and signs, called by its name
there, would give a signer to believe. It is not on `main` before this pull request is merged, and
GitHub starts no run that calls a workflow it cannot reach ([its
documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations)).
What the resolver reads instead is GitHub's word too: the record of the run, with the name of the
job, which has the commit, and its success, in a workflow of the gate that the pull request has not
changed (one that it has changed waits for the owner's hand). What that commit holds is then read by
git, by its digest.

**The record that this replaces** was an artifact, whose name was the digest of the inputs. Anyone
who can start a run can leave an artifact of any name, so everything was read again from GitHub: the
branch, the event and the workflow of the run, the name and the steps of its jobs, the trees of two
commits. The certificate says the first of these, and the signed manifest the last, in one request.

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
- **To keep every pull request up to date with `main` before it merges**, which GitHub can require.
  Each merge would start the gate of every open one again. Only those that change what decides, when
  `main` did too, are asked for it.
- **A new run of the resolver when `main` changed the rules**, as architect-os starts one. The job
  that merges would need the right to start runs ([above](#one-merge-at-a-time)).
- **The commit of `main` in the name of the gate's job**, to compare later mains with. The merge
  commit that the gate judged has it as a parent, and it is the result that is compared.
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
| A run is started again only while GitHub allows it, and never when its pull request is closed, a sweep has dealt with it or a newer run of the same pull request stands for it. Nor is one that was called off: it ended cancelled, and so did a job of it without GitHub saying that it had no machine for that one. Somebody cancelled it then, or that job ran past its time limit: GitHub gives both the same end. The run whose end started a sweep is looked into whatever sweeps came before | Proved, any number of jobs and runs | `what_is_called_off_starts_nothing`, `a_halted_job_is_no_fault_of_github`, `a_cancelled_job_without_a_word_is_halted`, `started_run_is_open`, `nobody_waits_for_a_closed_pull`, `nobody_waits_twice`, `what_woke_it_is_looked_into`, `nobody_waits_for_a_replaced_run`, `what_is_replaced_starts_nothing`, `what_stands_for_it_is_its_own`, `the_runs_of_others_replace_none`, `the_last_run_is_not_replaced` |
| One request or none: every failed job, or one job with those that depend on it, never both | Proved: the answer is one of four, and the program prints no other | `its_claim`, with the four theorems above |
| No job without a machine is forgotten in a run that was not called off, one that GitHub calls cancelled too: it is started, or a person is asked | Proved | `nothing_is_forgotten`, `a_person_is_asked_at_the_end` |
| A column of story points is found exactly when a header says so in words, or the unit stands over an amount in a table of requirements | Proved, any number of columns and rows | `a_found_column_is_there`, `a_column_named_in_words_is_found`, `a_column_of_amounts_is_found` |
| A pull request is merged exactly when each required job passed, it is open and no draft, neither title nor label holds it, it changes no file that judges it, it is low-risk or its reviews leave it free, no thread holds it, `main` has the rules of the job and had the gate that judged it, that gate ran by the files of `main`, and what it gives `main` was proved | Proved, any number of jobs, labels, files and threads | `merged_only_if_all_allow`, `merged_if_all_allow` |
| Of the answers of the table, one alone is a failure: the rules of the job are old ones. A pull request that is closed, a draft, or held by its title or a label waits, and the word of each answer says which it is | Proved, any number of labels | `only_old_rules_end_red`, `what_is_not_ready_waits`, `a_failure_is_named`, `what_waits_is_named` |
| What the merge gives `main` to decide by was proved exactly when it is what the gate judged, or what `main` has | Proved; each alone is enough, and neither is not | `proved_is_judged_or_mains`, `what_was_judged_is_proved`, `what_main_has_is_proved`, `neither_is_stale` |
| A pull request is merged on its last gate: one of its branch and at its head, that ended well, and that GitHub says ran for it. After one that failed, and while one runs, nothing merges, whatever an older one said. The gates in which GitHub names another pull request count for nothing, and it waits for one of its own | Proved, any number of runs | `merged_on_its_own_gate`, `the_last_one_decides`, `after_a_failure_nothing_merges`, `while_one_runs_nothing_merges`, `its_own_gate_ends_the_wait`, `the_gates_of_others_merge_nothing`, `it_waits_only_for_a_gate`, `named_for_another`, `this_is_all`, `all_is_this` |
| A gate in which GitHub names no pull request merges nothing, and keeps none from the merge that its own last gate allows, however new it is and whatever became of it. It holds the merge only when no gate names this pull request, and the notice says so | Proved, any number of runs | `an_unnamed_gate_merges_nothing`, `the_last_one_decides`, `it_waits_only_for_a_gate` |
| A run of the resolver that is started again looks at what it merged before it stopped, and at no other. When only the time says that it may have merged one, and one of its own is still open, it judges nothing and ends red. Any other run looks at its own pull request first, then at each one that is open on the commit | Proved | `what_it_merged_comes_alone`, `alone_was_merged_here`, `in_doubt_it_ends`, `unsure_is_in_doubt`, `none_that_is_open_is_left_out` |
| However many pull requests of the commit are held or refused before it, the merge that GitHub made of a ready one is the one that is taken and tested. After a request to merge that got no answer the run judges no other, and it leaves none behind that was merged | Proved, any number of pull requests | `ready_is_taken_after_any_held`, `held_goes_on`, `refused_goes_on`, `without_an_answer_it_stops`, `none_behind_was_merged`, `a_request_behind_was_refused`, `what_it_takes_was_let_in` |
| An issue that the merged pull request resolves is told so once, then closed, however many attempts of the job are cut and wherever. One that somebody else had closed when the job read it, the job of another pull request among them, gets no word of this one, and one that was opened again since the merge stays open. None is closed without the word that says for which pull request | Proved, any number of attempts | `all_attempts_write_what_one_writes`, `an_open_issue_is_answered_once`, `nothing_is_said_of_the_end_that_another_made`, `one_opened_again_stays_open`, `nothing_is_closed_without_its_word` |
| Nothing but a low-risk update is merged that its reviews do not leave free | Proved | `merged_on_its_reviews` |
| What a request for a review is of is one pull request, a candidate and no draft, and the branch has no other candidate; and one that is so is found, wherever it is in the list. Only an author whom the repository trusts and its app are admitted, and the pull request of anybody else changes nothing of what is found | Proved, any number of pull requests | `what_is_found_is_alone`, `what_is_alone_is_found`, `anybody_else_is_a_stranger`, `a_stranger_changes_nothing` |
| The reviews leave a merge free exactly when a run took up the last request for one of this head, none of them goes on, the last one approves the change as it is, and so does each one of another head that no later review was given | Proved, any number of runs and reviews | `free_only_if_all_allow`, `free_if_all_allow`, `what_was_asked_for_holds`, `an_older_review_is_silent` |
| An attempt of a review is passed over only when its budget said so | Proved | `a_failure_is_counted`, `a_review_is_counted` |
| A model is called only for an open pull request with a review left, whose head was not reviewed or is asked for again | Proved | `review_is_asked` |
| The result of an earlier review is given to the next one, or is lost, and then it blocks until the owner is told, unless a review said that it answers for it | Proved | `readable_stays_open`, `unreadable_is_lost`, `taken_is_answered_for`, `loss_is_told_or_carried`, `lost_result_blocks` |
| A review reads less than the whole only after one that left nothing unread, unknown or unexplained | Proved, any number of earlier results and of parts | `since_is_after_the_whole`, `resumed_explains_every_part` |
| Less than the whole change of a file is given only when a review was given its lines | Proved, any number of reviews | `less_was_shown`, `recorded_was_shown` |
| A script that git takes for a binary is shown, a file that nobody can read is cut, and the input is whole only when no file is | Proved, any number of files | `script_is_shown`, `unread_is_cut`, `complete_is_of_every_file`, `incomplete_blocks` |
| A review approves exactly when its input is whole, no result is lost, and each part was answered for, is approved and has no Blocker open | Proved, any number of parts | `approve_is_of_every_part`, `approved_if_every_part_is` |
| A run leaves an artifact of a name once | Proved | `left_once` |
| An attempt of a run that gave an answer is read by the next review, and it is a review only when every part has one | Proved | `answer_is_never_passed_over`, `review_is_of_every_part` |
| A run tests what it merges, and what was merged before it when it is started again, unless a push does. It leaves the commit to another only when a push tests it, or when a review or a Pipeline woke it, a job had merged the pull request and it is its first attempt | Proved, any number of runs of pushes | `what_it_merges_is_tested`, `started_again_it_tests`, `what_a_person_merged_is_tested`, `left_to_the_push`, `left_to_the_merge`, `a_push_is_enough` |
| What nobody proved is never merged, and neither is anything by a job whose rules `main` has no more, after a gate that `main` never had, or after one that ran by files of the pull request | Proved, whatever the rest says | `what_nobody_proved_never_merges`, `old_rules_merge_nothing`, `another_base_merges_nothing`, `another_judge_merges_nothing` |
| The stages of a decision, asked in their order, are its whole rule | Proved, for the merge and for the commit | `the_stages_are_the_rule`, `reads_merge`, `reads_export` |
| A file judges the pull request, or a thread holds it, exactly for the reasons listed | Proved | `a_file_that_judges_nothing`, `any_other_file_allows`, `a_resolved_thread_allows`, `a_stranger_holds_nothing`, `an_open_thread_holds` |
| An input of the proof is a file, and any other path is refused | Proved | `a_counted_path_is_a_file`, `any_other_path_is_refused` |
| A commit is proved exactly when the nine facts of it hold, and so exactly when no file is at fault for any of them | Proved, any number of files | `exported_only_if_all_hold`, `exported_if_all_hold`, `one_fault_refuses`, `exported_only_without_a_fault`, `without_a_fault_it_is_exported` |
| A record is kept exactly when it is of this kind, of this signer, of a run on `main`, whole, of the run that it names and of the same manifest | Proved | `a_record_kept_is_a_proof`, `a_proof_is_kept` |
| The proof is left out exactly when a record is kept | Proved, any number of records | `what_is_left_out_was_proved`, `what_was_proved_is_left_out`, `what_others_leave_is_nothing`, `one_is_enough`, `without_a_record_it_is_needed` |
| The proof of a run stands exactly when its job succeeded and it is of the commit that the run tested | Proved | `what_stands_is_of_the_tested`, `the_proof_of_the_tested_stands`, `the_proof_of_another_is_named_so` |
| Whether some row of a list counts | Proved, any number of rows | `found_is_some_row`, `some_row_is_found`, `none_counts`, `none_is_found` |
| Each program writes its table and does nothing else | Proved, for each of the eleven. The text of this claim is held by its digest | `its_claim` |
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
| What GitHub says of a run, a job, its steps and its annotations; which copy of a job is the original | `ci_job_retry.py` | The facts of a job. The jobs that wait for others, each by the file of its workflow and its name, are held to the workflows by a test |
| Which runs a sweep reads | `as_it_ended`: the run whose end started the sweep, by the number that the event gives. An answer older than that end is refused. `ended_runs`, `last_sweep`: of the others, those that failed, and those that ended cancelled after the first attempt, by GitHub's lists, which can lack a run for some seconds after its end. They are read from the beginning of the last sweep that succeeded: a run of `job-retry.yml` in this repository, on `main`, started by one of the two events of that file | That a run is looked into at all |
| Which pull request a run is of | `on_open_pull`: the number in `referenced_workflows`; when GitHub gives none, the branch and the repository of the run | The fact `on_open_pull` of `job_retry` |
| Which runs may stand for one | `replaced` of `ci_job_retry.py`: the runs of the same workflow and branch since it began, when the file of that workflow in `main` lets a newer one cancel an older. A test reads every workflow and holds it to the forms that the program reads. GitHub's `referenced_workflows` gives the number of the pull request; when it gives none, the branch is all that is known | The facts of `newer` of `job_retry` |
| The tables of a section, without quoted and fenced ones | `section-tables.ts`, `requirement-definitions.ts` | The cells |
| What a header or a cell says | Five patterns of `sp-column-rule.ts` | The facts of a cell |
| The pull requests of a branch, which has one open into `main` at most, and for each its state, its head, where it comes from and goes to, its author and what that author is to the repository | GitHub's answer, `pull_of` of `ci_review_budget.py` | The facts of `review_request` |
| Which runs are reviews, of which head, when each began, and what the steps of its last job say | GitHub's record of the runs, their attempts, their jobs and their artifacts; `ci_review_runs.py` and `claude_verdict.py` | The facts of a review |
| Where the diff of a review starts, and where the head leaves `main` when the merge is asked for | GitHub's comparison, in `ci_review_input.py`; `git merge-base`, in `merge_result.py` | Whether the review read the change as it is |
| The change of each file, what of it was shown, and the answer about each part | git, the results that the reviews keep, and the shape that an answer must have ([what this does not show](reviews-of-any-size.md)) | The facts of `pull_review` |
| Which runs a push of `main` started for the commit of a merge, and where each is | GitHub's record of the runs, read once. One that GitHub does not list yet can cause the same tests twice | The facts of `push_run` |
| Which pull requests a run can let in, and which runs have their commit | GitHub's answers, `pull_request.py` and `gate_run.py`: the pull requests of this repository that go into `main` and have the commit as their head, and the runs of the gate at that commit | The ones that the facts of a merge are asked of |
| Which pull request a gate ran for | GitHub's record of the run: the number in the `ref` of each workflow that it called, when each was taken from the commit of the run | The facts `names_one` and `same_number` of `gate_run` |
| Whether the run that woke the resolver ended, and at which attempt | The event, which says it. An answer of GitHub that says less is refused (`AfterItsEnd` of `github_rest.py`) | That a merge which waits, waits for an end that is to come |
| Whether a pull request was merged, may merge, or was refused, and whether GitHub answered | The record of the pull request, then what GitHub said to the request to merge: a refusal of it is an answer, and any other failure is none, nor is a merge in progress (`tried` of `resolver.py`, `request` of `github_rest.py`) | The facts of `tried` of `gate_run` |
| Whether a pull request was merged by an earlier attempt of this run | What the job of that attempt wrote: the number of each one whose merge it asked for, and of those that GitHub refused. For an attempt whose step was cut, whose steps GitHub does not give, or that wrote as many notices as GitHub keeps, when that job began and ended, the commits that `main` got meanwhile, the pull requests of each, who merged each of these, when, by which commit, and from which head and branch (`earlier_attempts.py`, `_turns` of `pull_request.py`). Tests hold the names of the job and of its step to the two workflows that give them | The facts `merged_here`, `merged_meanwhile`, `one_is_here` and `one_is_open` of `gate_run` |
| Whether an issue is open, whether somebody closed it or opened it again since the merge, and whether this job said on it that the pull request resolves it | GitHub's answers, `closer.py`: the issues that it links to the pull request, their events, and the comments of the job, each known by its first words, which have the number | The facts of `closing` of `gate_run` |
| Whether a dependency update is low-risk | `low_risk.py`: Dependabot's identity, a minor or patch version, the files that git says it changes, and those that the `ci.json` of `main` allows | The fact "low-risk" |
| The files that the merge changes in `main`, and those that the judged commit had otherwise than its first parent | `git diff-tree`, `merge_result.py` | The names |
| The review threads | GitHub's GraphQL answer, `pull_request.py` | Whether each is resolved, and what its author is to the repository |
| What git says of a commit: modes, blobs, trees, paths, and what a merge comes to | `scripts/lib/surface.py`, `rattle_export.py`, `merge_result.py` | The files that decide, at each commit. A blob and a tree have git's own digest, SHA-1 with the detection of collisions |
| `rattle/surface.json` names all that decides | The list, held to the repository by a test that looks for names and follows them. A file that is reached by a name put together when a program runs would be missed | What is compared, and what a proof rests on |
| Which files are at fault for each of the nine facts | `rattle_export.py` | The facts of a commit |
| The signature of a record, its certificate and its subject | `gh attestation verify`, Sigstore, and GitHub, which gives each run its identity | The facts of a record. That the run which signed also proved is what the workflows of `main` do, held by tests |
| Which commit the gate of a pull request judged, and that its proof succeeded | GitHub's record of the run: the workflows that it called, and the name and the result of the job | The commit whose files are compared with the result of the merge, and whose first parent is the base of the gate |
| `main` is, when GitHub merges, what git read one request before | [The resolver merges one at a time](#one-merge-at-a-time) | That the result which was judged is the one that `main` gets |
| The claim of a program, and what printing is | Two texts, held by their SHA-256 in `rattle-tools.json`. That they say what this page says of them is read, not proved | That a proved program does nothing to the machine that runs it |
| What proves a pull request | Its own `gate.yml`, `gate-proof.yml`, `ci-rattle.sh`, `pinned-fetch.sh`, `rattle_export.py`, `rattle-tools.json` and `MODULE.bazel.lock`. The gate runs them as the pull request has them, the first step with the token, and the resolver holds a change to any of them for the owner's hand | That everything is proved, or that `main` is asked |

**What the callers do between a fact and a table.** The JavaScript, the TypeScript and the Python
name the cells and go through the lists. Their tests compare them with the rule written a second way
or with examples of each answer, and check that another table gives another result. No mutant of the
changed production lines survives (JavaScript and TypeScript): all 480 were detected in [run
51339328045](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/51339328045), and these
files have not changed since. The mutation tool of the gate does not read Python or shell. There,
changes were made by hand. In the first version, 257 of them in `rattle_export.py`,
`rattle_record.py`, `surface.py`, `proved_table.py`, `ci-rattle.sh`, `merge_result.py`,
`merge_hold.py`, the resolver of `pipeline-post-merge.yml` and `proof-record.yml` each fail a test.
Three more change nothing: `git status --short` for `--porcelain`, which say the same with `-z`, a
record whose manifest is no object, which the comparison with this one refuses too, and `==
"refused"` for `!= "exported"`, the two words there are. After the findings on the merge and on the
list, 340 more in the resolver, its nine modules, `rattle_record.py`, the workflows and
`surface.json` each fail a test, and one changes nothing: the head that a merge names is fetched
with `main`, and git would fetch it when it is read. In `ci_job_retry.py` and `job-retry.yml`, 94
each fail a test. Ten of these failed none at first: they changed how a job ended, what of it is
known, or how often GitHub is asked, and the tests now have these cases. The workflow that proves,
the job that signs and the one that merges are read by tests, which see each of 20 broken copies of
the first and 4 of the last.

**Changes delivered with these that decide nothing.** `excerpt` shortens what a violation quotes,
and gives its length. `lane-ignorer.mjs` leaves out of a lane what another lane runs: a mistake
there changes the digest, and the change is refused. `job-retry.yml` says when the program runs.

**The trusted base.** The Rattle compiler and its proof checker, at a pinned digest (its authors
say that no theorem covers them), the engines of JavaScript and of Python, git, and GitHub.

## Results

**The answers.** The tests of the gate, of the retry, of the rule, of the policy and of the resolver
that were there pass, with the wording of some messages changed. These answers are new:

- An open review thread of a person with a role on the repository holds the merge.
- A lane that reports a span which ends before it begins, or a place that is no whole number, is
  refused as evidence of another change. It was refused as an unreadable report.
- A pull request that changes what runs the proofs is merged by the owner's hand.
- A pull request whose gate has no `gate-linux-proofs` is not merged.
- A gate whose proof is of another commit is red. One in which GitHub names no pull request merges
  nothing, and neither one that runs nor one that failed keeps an older gate, which names this pull
  request, from its merge.
- A pull request whose review read another change, against another base, is not merged on that
  review.
- A resolver that finds the pull request merged tests the commit when it is started again, unless a
  push does.
- A pull request whose last gate failed or still runs is not merged on an older one that succeeded.
- A resolver goes on to the next pull request of the commit after one that it cannot judge.
- It tests a merge that GitHub made after the attempt which asked for it had ended, once it is started again.
- One that is started again after it was cut, and that cannot tell its own merge from the late one of another
  run while a pull request of its own is still open, ends red and names both.
- A merge that GitHub refuses for another reason than a required check or a head that moved ends the
  run red. So does a required check, once the last run of the workflow that gives it succeeded.
- A resolver to which GitHub gives the run that woke it, its jobs or the list of the runs as they were before its
  end ends red. It waited.
- One that was killed between its request to merge and the answer tests that merge once it is started again.
- A gate that ended on another merge while the resolver judged the first one is judged itself.
- A pull request that is a draft, closed, or held by its title or a label is a merge that waits. The
  run was red.

Two more things are red: a program that claims anything but to print its table, and a weakened set
that changes more than sources. Three more hold a merge: what it would give `main` was not proved,
the gate that judged is one that `main` never had, and that gate ran by files of the pull request.
Three more end the resolver red: `main` changed its rules while it judged, git failed, and GitHub
did not confirm the merge that it had made.

**The defects were shown first.** On the code before these findings, a test showed each: a pull
request that brings a compiled file merged by itself; so did one that changes `ci.json` after `main`
had changed the bar of the review, and one that changes that bar after `main` had changed the
review; the approval of a review against another base merged the pull request; a resolver started
again after its own merge said "Already merged" and asked for no test; three failures of git
(`merge-tree`, `cat-file`, and the fetch of the judged commit) each ended green as a merge that
waits; and the resolver ran a `msvcrt.py` beside it.

**A checker that accepts anything would be seen.** The script makes the sources wrong, once for
each set of `rattle/weakened/`, and requires Rattle to refuse each file that the set names. Each
section of each table is wrong once in its rule alone (the code against its specification) and once
in its meaning (rule and specification changed together, so that only a theorem of
`proofs/` can see it). So are the reading, the printing and the claim of each program, and the code
and the meaning of the two libraries. All were refused. One was not at first: a wrong meaning of
"accounted for" passed, because no theorem said what it means. `accounted_for_is_known` and
`known_is_accounted_for` were added for it.

**Time.** Measured on 23 and 24 December 2026 on the files of this change, in a Linux container with
4 CPUs that other work was using. The first step took 4.0 s, with a request to GitHub that this
container's network refused. The second took 7 min 30 s with a load average of 7 to 12: 10 s for the
build, 6 min 55 s for the refusals of the 33 sets there were then, the rest for the tools and for
removing the files. With a load of 12 to 16 it took 16 min 46 s: 49 s and 14 min 22 s. The gate of
the proofs alone, with three programs and as many sets, had taken 12 min 16 s, and 9 min 13 s
another time (load average 7 to 18). With two programs of the reviews, nine in all, it took 7 min 20 s with a load of 5 to 10:
11 s for the build and 6 min 49 s for the refusals. Rattle's own library and proofs already made came
from a cache filled at the same pins, which a copy of the script was given for these runs.

On a hosted runner, with nothing cached, `gate-linux-proofs` took 11 min 57 s for six programs and
fourteen sets ([run
51339328045](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/51339328045)): 9 min 23 s
for the build, which proves Rattle's own library too, and 2 min 11 s for the refusals. The first
version, with one program, had taken 12 min 44 s. The sets weaken several programs at once and
Rattle refuses them side by side, so a new program adds to the sets and not to their number: the
program with the most ways to be wrong says how many there are. The job runs beside the lanes and
`gate-macos`, not before them, and a pull request that changes nothing of the manifest does not
prove again what `main` has signed.

The tables are small: the resolver asks for each of 3,000 files whether it judges the pull request
in 0.17 s, and `sp_not_in_fr_table` reads a table of 10,000 rows in 0.17 s.

**Size.** `gate-lib.mjs` went from 1,345 lines on `main` to 1,208. Its new parts are files of their
own.

## Consequences

- A change of one of these rules starts in its program: the specification, the code, the properties,
  then the output committed as the new table.
- An open pull request needs a run of the gate that started after this change is on `main`: its
  earlier runs have no `gate-linux-proofs`, or one that does not say which commit it proved. The
  resolver that such a run wakes ends red. In both cases it says to merge `main` into the branch, or to
  push to it.
- A pull request that changes what decides waits, when `main` changed it too since its gate, until
  `main` is merged into its branch. That is one more run of its gate and of its review.
- A new file that asks a table goes on the list, `rattle/surface.json`, or a test fails.
- This change edits `gate.yml` and brings what runs the proofs, so the owner merges it by hand.
- No run of `main` has signed a proof yet, and none can before these files are on `main`. The first
  run after the merge has a parent that lacks what judges: it proves everything and signs nothing.
  The next one proves everything and signs the first record. A later change of one of the files that
  judge has the same effect. Until then, that GitHub signs what `proof-record.yml` gives it is
  known from the tested receipt alone, which has its statements signed the same way; what is
  signed, and what is believed of it, are tested with GitHub's answer replaced
  (`scripts/tests/test_ci_rattle_workflows.py`, `scripts/tests/test_ci_rattle_record.py`).
- When the job that signs fails, its run is red and the release tag is not held: the next proof of
  the same files is made again.

**Rollback:** revert the pull request. The tables, the programs and their callers are only in
this repository.
