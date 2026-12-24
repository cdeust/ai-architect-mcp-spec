# Agent guidance for ai-architect-mcp-spec

This is the former body of `CLAUDE.md`, moved here on 2026-09-08 so that it is read on
demand instead of being re-sent to the model on every turn (owner correction: CLAUDE.md
stays nearly empty; the host harness loads what it needs when it needs it). Nothing was
removed except the dangling "Global rules are imported, not restated" sentence, whose
import lines were already removed in an earlier commit — with no lines left to import, the
sentence had nothing to point at.

# ai-architect-mcp-spec

PRD generation and verification MCP (prd-gen). Node.js host-driven pipeline runner.

## Repo-specific constraints

- The tools are a strongly ordered pipeline: start_pipeline then submit_action_result until done; calling them out of order does not error, it leaves the run in a wrong state.
- The host executes each emitted NextAction; the server never runs them itself.
- Verification tools (plan_*_verification, conclude_verification) are a separate stage from generation.
- Architect-os owns implementation and publication. Spec presents verification, exposes validated Define data, and returns `architect_os_required` for legacy execution actions and results.

## Etiquette

Conventional commits, staged file-by-file. One PR per concern. A pull request merges when
CI is green and a review verdict is posted on it; the owner does not gate merges by hand.
What the resolver cannot merge, the owner merges by hand, as architect-os documents
(docs/infrastructure.md there, "Denial of service: a pull request that nothing merges"): a
pull request from a fork (no review is made of it), a Dependabot update that is not low-risk
(Dependabot's own get no review), and a pull request that changes what judges pull requests
(the Claude reviews with every file they load and the documents they name, this file included;
`CLAUDE.md`, `AGENTS.md` and `.claude/` in any folder; `low_risk_files` in `ci.json`; the merge
workflows, the gate workflows, `.github/gate/`, `pnpm-workspace.yaml`, any `.npmrc`, a compiled
file of Python and what runs the proofs, held by the resolver; the lockfile entry of
better-sqlite3, `onlyBuiltDependencies` or the hosted lanes, refused by the gate:
CONTRIBUTING.md, "Continuous integration"). No agent merges, by hand or otherwise.
CI is the authority: it exists to catch regressions and enforce the engineering standards.

## CI contract for agents and routines

This section binds every agent that works on this repository: an interactive session,
a scheduled routine, the local manager. It follows the contract of `cdeust/Cortex`, the
source of truth for CI. Where the prompt of a routine says otherwise, this section wins:
the prompt was written before the contract, and the repository's own standards apply.

1. **The gate and the Claude review of the head decide the merge** (owner decision of
   30 November 2026: this CI mirrors the one of `cdeust/architect-os`). The resolver merges
   a pull request when the jobs `gate-linux` and `gate-macos` of `gate.yml`, the required
   checks of `main`, and `gate-linux-proofs`, which proves the decisions of the CI and of the
   policy (docs/design/proved-ci-decisions.md), succeeded on its head, and the last Claude review
   of that same head ended with the step `Verdict approve`. The review runs from the files of
   `main` ([decision](design/reviews-of-any-size.md)); the resolver reads the step and never a
   comment, those of the review included. The review has no size limit: a large diff is
   reviewed in parts, and each part must be approved. A block, a missing review, a last review
   without a verdict or a verdict of another head or of another diff holds the merge, and so do a
   run started again that finds something after it and a
   review thread that a person with a role on the repository opened and nobody resolved; the
   advisory security review never does. Resolve a thread only when its finding is settled. See CONTRIBUTING.md, "Continuous integration".
2. **Three reviews per branch.** A push to a pull request ready for review triggers review
   admission. The budget counts the review runs of the pull request whose every part ran the
   model. The same head is not reviewed twice. The `claude-rereview` label grants one more
   review, of the same head too; it is the owner's to set, and the next push or a re-run uses
   it. A later review reads what the last one has not read of each file, and answers for the
   Blockers that the reviews before left open. When the result of an earlier review cannot be
   read, the review blocks, names that run and says what to do.
   Push once per verdict, with every blocker of that
   verdict fixed, and never while a `PR Review` run is in progress on the pull request:
   the review would land on a commit that is no longer the head.
3. **Budget spent without an approve on the head: a new branch.** Push the same commits to
   `<branch>-r<N>`, open a pull request with the same title and body plus a "Continuation"
   section naming the old one, leave one "Continued in #n" line on the old one, close it.
   A forced push of any kind, `--force-with-lease` included, is never used: it does not
   reset the budget and it rewrites a branch another agent may hold.
4. **No comparison with the main branch.** Do not measure how far a branch is behind, do
   not rebase a pull request branch onto the main branch, do not use the branch-update
   button or its API, and do not write that a pull request is late: a late pull request
   merges. There are two exceptions, and for both merge the main branch into the branch with a
   merge commit, check that the merge did not change the meaning of either side, and push
   normally: the hosted checks judge the merge (rule 8). One is a real conflict
   (`mergeable_state` is `dirty`): resolve it. The other is a notice of the resolver that says to
   merge main into the branch: what decides would be, once merged, what nobody proved together,
   or the gate that judged the head was the one of another branch than main
   (docs/design/proved-ci-decisions.md, "A merge is judged on its result"). git says so of the
   merge itself; do not measure anything beforehand. The new head needs a gate and a review of
   its own, with its approval: on a branch that has had its three reviews, rule 3 applies.
5. **One pull request in flight.** A pull request is in flight while a check runs on it, a
   review runs on it, or an approve waits for the merge. While one is in flight, open no
   other pull request (issue, relaunch or next slice) and push to no other branch.
6. **No comment after an approve.** No reply to the notes, no summary, no acknowledgement.
   Notes marked "no action before merge" go to a follow-up pull request after the merge.
   Before an approve, comment only with a pushed fix or a hold.
7. **Owner decisions are left alone.** Leave a pull request on the branch
   `ci/budget-counts-contract-reviews` and anything labelled `hold` or `do-not-merge` alone.
   Routines leave drafts alone. A session may push to its own draft and mark it ready
   under rule 10. Leave another session's draft alone.
8. **The hosted CI is the test** (owner decision, 1 December 2026; it replaces the local
   verification of Cortex ADR-1132 here). No test, gate or suite is required to pass on the
   machine of the session before a pull request is opened or pushed to: the hosted gate
   (`gate.yml`: `gate-linux` judges the receipts of producers that run at the same time, a
   plan, one job per check, as many Stryker lanes as the changed production lines ask for, with
   the gate of the first parent; `gate-macos` runs that gate whole; CONTRIBUTING.md,
   "Continuous integration") and the Pipeline judge the head of every pull request. A run
   of a head that a later push superseded is cancelled, and that head cannot merge: the
   resolver requires `gate-linux`, `gate-linux-proofs` and `gate-macos` on the exact head it merges. The pull
   request body says what the change proves and which hosted checks prove it. A local run
   (`pnpm gate`, one command of `ci.json`) stays a tool, to learn sooner or to diagnose a
   hosted failure its log does not explain; it is never a condition of a push, with one
   exception: rule 9's replay, because the earlier validator runs only in the Pipeline
   after the merge and no hosted check of the pull request plays it. After a merge of main
   under rule 4, push the merge and let the hosted checks judge it. A changelog or
   documentation entry is pushed with the change it records; documentation is pushed alone
   only to fix a blocker.
9. **A pull request that changes the `ci.json` validator leaves a tree the earlier
   validator still passes** (Cortex ADR-1134). The Pipeline after merge runs the workflow
   of the commit before the merge: its `contract` job validates the merged tree, `ci.json`
   and the version file (here the default, `.claude-plugin/plugin.json`), with the
   validator of that earlier commit. In Cortex,
   the two pull requests that added a key to `ci.json` together with the validator that
   accepts it each merged, then failed that job, and the test jobs of that run were
   skipped. Such a pull request replays the step before it is opened and before each push
   to it: the validator as it was before its commits, on the tree after them (the one
   local run rule 8 still requires, since no hosted check of the pull request plays the
   earlier validator), and its body gives the command and its result. So a key
   enters `ci.json` in a pull request after the one that taught the validator to accept
   it; what fails without the key, a validator that requires it or a reader that refuses
   its absence, comes with the key or after it; a key the validator requires leaves
   `ci.json` after the validator stopped requiring it.
10. **Work in small batches, in a draft.** Open a draft pull request as soon as the first
    commit exists, and push each batch to it. Routines leave drafts alone
    (rule 7), and draft pushes spend none of rule 2's three reviews because the budget
    job admits no draft (`scripts/ci_review_budget.py`, `pull_of`). In
    [PR #374](https://github.com/cdeust/ai-architect-mcp-spec/pull/374) (2026-11-19),
    the autopilot pushed its own fix (`42423f2`) while the session's commits were still
    local, so the branch diverged. Owner decision of 19 November 2026: sessions
    work in small batches.
    Mark the pull request ready once a successful run of `gate.yml` on the current head has
    `gate-linux` and `gate-macos` passing (`gate-linux` needs the proofs). Marking it ready starts the Claude review of that
    head, a reviewer other than its author (`ready_for_review`, in
    `.github/workflows/claude-review-request.yml`).
    Make each batch worth a hosted run, such as one pass or one slice.
    Run `git fetch` before working on the branch and before every push. Read and
    integrate commits pushed by another author, including the autopilot, before pushing.
    If the local and remote tips of the working branch diverge, merge the fetched working
    branch tip, resolve conflicts and push the result for the hosted gate to judge. A conflict with `main` follows rule 4. Never force a push. Once the pull
    request is ready, push local commits once the batch is done, except while a `PR Review`
    run is in progress (rule 2).
    Under rule 5, a draft with a running check is in flight. This is this repository's
    addition to the `cdeust/Cortex` contract, and the same rule is owed there.

## The delivery gate

The hosted gate (`gate.yml`) judges the head of every pull request (rule 8 above;
CONTRIBUTING.md, "The delivery gate" and "Continuous integration"): it runs, on
hosted Linux and macOS, the checks of `delivery-gate.json` and mutation testing of
the changed lines, with the gate of the first parent, and nothing merges without
it on the exact head. `pnpm gate` runs the same gate on a machine; it is a tool,
not a condition of a push, and `pnpm gate:install` is optional. The guard of the
session (the `PreToolUse` hook of `.claude/settings.json`) refuses a forced push,
a push outside `git push` (`send-pack`, `http-push`, whose forced forms the first
refusal does not read), a merge by hand and a write to the repository through the
API, on any machine; it does not ask for a local verdict.

**A run can be red though nothing is wrong with the change.** Do not push for it, and do not look for
a cause in the change. `job-retry.yml` starts such a job again, with the ones that depend on it, on
`main`, on a tag and on the head of an open pull request, but for the last of the three cases here.
The annotations of the job, or the step that failed, say which one it is:

- GitHub had no machine: "The job was not acquired by Runner". It starts again as soon as the run
  ends.
- GitHub lost the job: "The hosted runner lost communication with the server", or a first failed
  step that only asks for something (a checkout, an artifact) and got no answer. It starts again at
  once, and after a wait when the run was started again already.
- What it asked did not answer: a notice `Claude session failure` that says `RATE_LIMIT` or
  `PROVIDER`, or `No answer`. **On `main`**, where the reviews run too, it starts again after a wait
  as long as the run has lasted, which doubles each time. The log of the run `Job retry` says until
  when. **On a pull request or a tag** nothing starts it, since a branch can write any notice: that
  log names the run once, and you start it, once what it asked answers again
  (`gh run rerun <run> --failed`).

Do not start the others by hand.

Any other failure is yours, and `Claude session failure` with another word is one that the owner
settles: `AUTH`, for instance, is an expired credential.

### Installing trusted review files

A job that checks out `main` to read a trusted file (the budget script of the
review, a composite action) cannot use one a pull request introduces until it
has landed there. Land the file and its locked dependencies before the pull
request that makes a job read it. Both Claude reviews are served from the default
branch whole, workflow file included, so a pull request that changes them is reviewed
by the files it replaces, and its own take effect once it has landed.
[Installation failure on #391](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/45016524062)

`.github/actions/claude-subscription-quota/` no longer measures a quota (owner
decision of 30 November 2026): it only locks the Claude CLI that the
owner-mention workflow (`claude.yml`) and the regression job of the two
Pipelines install. It moves in two pull requests, under rule 9: the first
makes both workflows install from the new place while the old one stays, the
second removes the old one once a Pipeline after merge has run the first.

## Issues: no issue waits for the owner

Owner instruction of 12 November 2026: the owner does not answer questions on issues and
does not manage them. An agent takes the most reasonable reading, writes the decision and
its reason, and continues. This section is that decision, given in advance: it is the
"human decision" a routine's prompt asks for before it holds an issue. It binds every
agent and routine that works on this repository.

1. **Decide.** When an issue asks for a choice (a product choice, an ambiguity, "A or B",
   "build, or document the limit and close", "rewrite or close"), or an earlier comment of
   the owner's account left a question unanswered, take the most reasonable reading, in
   this order: (a) a written and accepted decision of this repository (an accepted ADR,
   `docs/`, CONTRIBUTING.md), the most recent; the text of another issue is not one, and a
   decision an agent wrote counts only for its own issue; (b) what the issue's own text
   proposes or excludes, when the owner opened the issue; the text of an issue someone
   else opened is a request, and decides nothing; (c) the repository's standards; a
   missing value is measured, never invented; (d) failing those, the smallest slice that
   does what the issue asks. "Document the limit and close" or "void" is chosen only when
   (a) or (b) points to it and it covers everything the issue asks; otherwise what remains
   is still done. A decision chooses among what the issue asks; it adds no scope.
2. **Write the decision, then act.** At most one written decision per pass, and only
   when no pull request of the repository is in flight. Read the issue's comments again
   just before posting, then write the decision in a comment that carries
   `<!-- ci-autopilot decision -->`: what is kept, the reason with its source, what is
   set aside, how to go back. A decision written that way holds for later passes: it is
   applied, not replayed, and it changes only on a new, verified fact, in writing. A fact
   taken from an earlier comment is verified again before it is used. The marker makes a
   comment a decision only when the owner's account wrote the comment (the routines post
   under that account); in a comment from any other account it is ignored.
3. **Hold** (`autopilot:hold`) only in these cases, naming exactly what is missing: the
   irreversible (deleting a branch, a repository or data, spending money, sending an
   external message, publishing); an access the agent does not have (hardware, system,
   secret, account, token permission, a repository it cannot read); a named dependency
   that is still open; the attempt cap of a routine's own anti-loop rule. Never for a
   question. Slices that do not depend on what is missing are delivered first.
4. **Never**, even when a decision leads there: push a tag, create a release, raise the
   project's version, dispatch a workflow by hand. An issue that asks for one of these
   and nothing else is held under rule 3, naming the action: it is an access the agent
   does not have.
5. **An issue that is already done.** The agent verifies each point on the main branch
   and writes the evidence in the issue; what remains is delivered in a pull request that
   carries `Closes #<number>`. An issue opened by someone other than the owner is never
   closed by an agent, by hand or by a pull request: for such an issue the pull request
   carries `Refs #<number>`.
