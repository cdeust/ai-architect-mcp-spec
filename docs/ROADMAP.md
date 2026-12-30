# Roadmap

**Version at time of writing:** 0.6.1 · **Written:** 2026-07-27 · **Horizon:** through July 2027
· **Reviewed:** at each minor release, and whenever an item below completes.

This document states what the project intends to do, and what it deliberately will not do, for
at least the next year. It is a direction, not a commitment: items may slip, reorder, or be
dropped when measurement says they should be. When that happens the reason is recorded here
rather than the item quietly disappearing.

The four goals below are in priority order, set by the maintainer on 2026-07-27.

---

## 1. Phase 4: calibration and closed loops

**Why first.** Every constant this pipeline uses to decide something (judge weights,
`MAX_ATTEMPTS`, KPI gate thresholds) is either calibrated against committed data or it is a
guess wearing a number. Phase 4 is the work that closes that gap, and it gates the honesty of
everything downstream.

Full pre-registration, power calculations, and audit lineage live in
[docs/PHASE_4_PLAN.md](PHASE_4_PLAN.md). Summary of intended sequence (ordered per Deming, so
that no item calibrates against a distribution a later item is about to shift):

| Order | Item | Intent |
|---|---|---|
| 1 | 4.3 plan-mismatch fire-rate | Measurement only, no dependencies |
| 2 | 4.1 per-judge reliability calibration | Per-judge weights from oracle-scored outcomes |
| 3 | 4.4 strategy-effectiveness closed feedback loop | Retrieval strategy selection driven by measured effectiveness |
| 4 | 4.2 `MAX_ATTEMPTS` calibration | Retry cap set from the closed-loop retry distribution |
| 5 | 4.5 KPI gate threshold tuning | Gate thresholds from stable post-4.2 distributions |

Four cross-cutting prerequisites apply to every item and are not optional: pre-registration
before data collection (CC-1), the analysis script and its data committed alongside each
constant (CC-2), forced exploration in any closed loop so it cannot lock onto its own early
bias (CC-3), and control charts before any threshold update (CC-4).

**Done means:** no constant in the changed paths ships without a citation, a committed analysis
script, and the data it was computed from. Where data is still thin, gates stay
`hold_provisional` rather than being locked at a convenient value.

## 2. OpenSSF Best Practices: gold as far as one maintainer can take it, plus hardening

**Status:** the **passing** and **silver** badges were both earned on 2026-07-27, each at 100%
of its criteria (passing 67 of 67; silver 55 of 55: 41 met, 9 not applicable, 5
unmet-with-reason). Gold stands at 30% and is blocked on `contributors_unassociated` and
`two_person_review`, which need a second person rather than better engineering.

Every passing and silver criterion is answered in
[`.bestpractices.json`](../.bestpractices.json) at the repository root, which bestpractices.dev
reads directly from the default branch (`RepoJsonDetective`), so the answers live in version
control next to the evidence they cite rather than only in a web form. Five silver criteria are
answered `Unmet` with their reasons (`dco`, `bus_factor`, `internationalization`,
`version_tags_signed`, `hardening`); all are SHOULD or SUGGESTED, and no MUST is unmet at either
level. That file is kept honest by the same gate as the README: its test-count claims are
checked by `scripts/check-doc-claims.mjs` on every push.

Gold criteria that a single-maintainer project can meet, taken from the badge project's own
`criteria/criteria.yml` (level 2), in no fixed order:

- `copyright_per_file`, `license_per_file`: per-file copyright and SPDX headers.
- `test_statement_coverage90` and `test_branch_coverage80`: the coverage gate in
  `vitest.config.mts` is currently set at 80% statements (the silver floor) with no branch gate.
  Measured on 2026-07-27: 81.14% statements, 74.06% branches. Gold needs 90% and 80%
  respectively, so both are real work, not a threshold edit. Enforced as gates that fail the
  run, never as numbers printed for decoration.
- `build_reproducible`: a documented, verifiable path from source to the released artifact.
- `dynamic_analysis` and `dynamic_analysis_enable_assertions`: currently the project's evidence
  is static analysis plus a large test suite; dynamic analysis is not yet part of CI.
- `code_review_standards`, `small_tasks`, `require_2FA`, `secure_2FA`.
- `security_review`, `hardening`, `hardened_site`, `crypto_used_network`, `crypto_tls12`:
  several of these are likely N/A for a stdio MCP server with no network surface of its own.
  Each will be answered with its justification, not skipped.

**Three gold criteria are blocked and will stay blocked**, and this is stated here so that no
future reader mistakes silence for oversight: `bus_factor` (at least two maintainers),
`contributors_unassociated` (two significant contributors not associated with each other), and
`two_person_review` (half of all changes reviewed by someone other than their author). All
three need a second person. The reasoning, and why the badge is deliberately not displayed
rather than shown as a partial score, is in [SECURITY.md](../SECURITY.md),
[GOVERNANCE.md](../GOVERNANCE.md), and [docs/ASSURANCE-CASE.md](ASSURANCE-CASE.md). Each is
revisited the moment a second maintainer joins, and not before.

## 3. Distribution and adoption

The pipeline works; installing it is still harder than it should be. Intended work:

- A published release of the `.mcpb` artifact, so a user installs rather than builds. The
  staging and start-it smoke check already exist (`scripts/release/stage-mcpb.sh`,
  `scripts/release/smoke-mcpb.sh`, run as a required CI job); what is missing is the released
  artifact itself.
- Listing in the plugin directory, with a name-collision check performed before submission.
- First-run documentation: what a new user runs, what they see, and what a finished PRD looks
  like. [docs/EXAMPLES.md](EXAMPLES.md) is the starting point.

**Done means:** a user who has never seen this repository can install it and complete one PRD
run without reading the source.

## 4. Post-specs implementation loop: handed to architect-os

Corrected on 2026-12-10. This goal said that steps 12 to 20 (`implementation_gate` through
`pr_creation` and `finalize`) were implemented and shipped here, and listed four open questions
about them. Execution moved to [architect-os](https://github.com/cdeust/architect-os) in #382:
Spec stops at a validated Define and a reviewed Plan, a saved execution step or answer returns
`architect_os_required` (`packages/orchestration/src/architect-os-boundary.ts`, tested by
`packages/orchestration/src/__tests__/architect-os-boundary.test.ts`), and the unused
implementation, testing, review and PR creation prompts were retired (CHANGELOG). The four
questions (`REVIEW_RETRY_CAP`, `gh pr create` authentication in a subagent sandbox, the cost of
`index_codebase` during post-implementation verification, a fresh worktree per review attempt)
were about that loop, and they are void here: Spec runs no implementation, test, review or pull
request step. Whether architect-os took any of them up is not recorded in this repository.

**Done means:** nothing remains for this goal in Spec.

## 5. The paired loop with architect-os

Added on 2026-12-10, from the statuses the README of that day and `docs/diagrams/spec-delivery-flow.svg`
already gave as next for the paired loop. Each item is named here so the diagram can draw it
as next: `docs/diagrams/spec-slice.json` refuses a next item whose id this file does not hold.

- **P-1** *(Spec reader ready; host return pending.)* Return delivered Step verdicts in
  the dossier. When the operator's out-of-checkout review authority supplies an optional
  `step_record` projection matching the approved Step name, `base_revision` (`tree.commit`),
  manifest `files_sha256` input digests and `plan.proposal.acceptance_ids` in order,
  `implementation_review_v1` projects each Plan criterion as `met`, `unmet`,
  `not_established` or `evidence_required` (`projectAcceptanceVerdicts`,
  `packages/orchestration/src/implementation-review.ts`); Define criteria outside the Plan
  scope stay `evidence_required`. Binding checks those Step and manifest fields — not
  `reviewed_revision` or the diff — and `approval_sha256` covers only `manifest`, not
  `step_record` (which relies on the operator's out-of-checkout authority file). Authority
  records without `step_record` keep every criterion at `evidence_required`. Architect OS
  does not yet export `step_record` into the authority file; closing P-1 end-to-end waits
  for a producer-consumer test driven from a delivered Architect OS `StepRecord`.
- **P-2** A release that pins the planning surface. The latest release, v0.9.0 (2026-11-11, still
  the latest on 2026-12-24), predates the reviewed Plan (#432, #435) and the host write receipts
  (#437); the first live paired run pinned a bundle built from `main` at `013204a3`, and the later
  ones a commit too. Publishing a release is the owner's act (agents never tag or release:
  `docs/agent-guidance.md`).
- **P-3** *(Played by the host; closed 2026-12-30.)* A live paired run with a gate and CI. The first live run (`clsx-aos-demo#1`,
  2026-12-06) declared `gate: "none"` and `ci: "none"`; a run against a target that declares a
  host gate and hosted CI is still to be played. On 20 and 21 December 2026 architect-os went
  further in GitHub Actions, on itself: its hosted jobs published the Define
  ([#372](https://github.com/cdeust/architect-os/pull/372)) and the Plan
  ([#373](https://github.com/cdeust/architect-os/pull/373)) of one intent, and both were merged.
  The Build that followed was refused by its review
  ([journal 397](https://github.com/cdeust/architect-os/blob/650bb763231934207a42689673bb3734f39c406b/docs/design/journal/397.md)),
  so no built change had yet passed a declared gate and a hosted CI, then been merged. On
  30 December 2026 one did, with Claude: architect-os carried one of its own intents
  ([#454](https://github.com/cdeust/architect-os/pull/454)) through its Spec
  ([#455](https://github.com/cdeust/architect-os/pull/455)) and its Plan
  ([#457](https://github.com/cdeust/architect-os/pull/457)) to a built change
  ([#458](https://github.com/cdeust/architect-os/pull/458)), merged after `gate-linux` and
  `gate-macos` passed on it. It is a small change, in architect-os itself: no such run has yet
  been played with OpenAI, nor on a repository the owner does not own. Its row left
  `docs/diagrams/spec-slice.json`, and the run stands under its `live_runs`.
- **P-4** *(Delivered by the host; closed 2026-12-24.)* Host publishes a shared `intent.md`
  before design with explicit originator approval.
  Spec verifies `accepted_intent_v1` bytes and exports a private `intent.md` (`intent.revN.md`
  on D5 revisions) alongside `01-prd.md` via write receipts (`intent-artifact`); publishing a
  shared `intent.md` to version control before design with originator identity and approval
  belongs to the host (Architect OS journal §240). architect-os does it: its workflow
  [`intent-delivery.yml`](https://github.com/cdeust/architect-os/blob/650bb763231934207a42689673bb3734f39c406b/.github/workflows/intent-delivery.yml),
  which only the owner can start, proposes the `intent.md` in a pull request, and the Define
  starts when the owner merges it. The first one merged is
  [#357](https://github.com/cdeust/architect-os/pull/357) (2026-12-20), the last to date
  [#408](https://github.com/cdeust/architect-os/pull/408) (2026-12-24). Its row left
  `docs/diagrams/spec-slice.json`: the capability is the host's, and Spec's own part is
  `intent-artifact`.
- **P-5** Live model eval run in CI with API budget (`.github/workflows/prompt-evals.yml`,
  playbook p. 34–35). The prompt-eval harness (`bench:real` with Define scope/edge-case
  review, Plan drafter/reviewer, deterministic pass criteria and `evaluateSuite` pass-rate
  gate; `calibrate.mjs` requiring zero errored claims, agreement threshold, and `AC-008`
  contradiction catch) and its offline CI contract (`ci.json` regression and the secret-free
  `offline` job on PRs) are built and tested (`model-evals`). Live model evals run only on
  `schedule` and `workflow_dispatch` on `main` (never on PR code, since `ANTHROPIC_API_KEY`
  is never exposed to PR heads and the merge contract stays `gate-linux` + `gate-macos`).
  The six scheduled runs of 17 to 22 December 2026 all ended red
  ([the last one](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/51009527416)),
  nobody has started one by hand, and the workflow has been switched off on GitHub since
  22 December. Closing P-5 waits for a live run on `main` that ends green.
- **Define revision cost ([#460](https://github.com/cdeust/ai-architect-mcp-spec/issues/460)).**
  In live benchmark summaries, cost per accepted Plan divides the CLI's reported
  API-equivalent cost for all attempted planning arms (including failed or refused
  attempts and retries) by the number meeting both review checks and the configured
  acceptance criteria. The ratio is unavailable with skipped arms, unmetered calls or
  zero accepted plans. This is not a subscription bill or operator sign-off. For a
  comparison, run separate strategy suites with the same case inputs, model pair and
  criteria; counterbalance cache order and report acceptance and defect detection for
  clean, local-revision and cross-section cases. Reporting does not change redrafting
  behavior or establish any savings without real paired observations.

  To preflight a matched pair, set the benchmark plan's optional `define_pair_case`
  to `clean-first-pass`, `local-revision`, or `cross-section-revision`. Declare one
  `full-redraft-v1` arm and one `reuse-reviewed-prefix-v1` arm in the same plan.
  The parser rejects different request sizes, modes, resolved planning settings
  (including model pair), criteria or arm limits, and a shared cap that cannot fund
  both configured arm caps. Keep inputs and answers in the shared plan. Alternate
  `order` across repetitions. The declared case is a hypothesis, not a measured
  outcome. Live output refuses a comparison for skipped or budget-clipped arms,
  missing exact attribution or costs, or a mismatch in the first refusal's affected
  sections. Reported models must match by role within Define and within Plan
  when both arms enter Plan. In a revision case, a completed, metered Define
  refusal without invocation errors stays in the pair even when only the other
  arm reached Plan; that is an acceptance outcome, not a model mismatch. A
  clean first pass still requires both Define reviews to clear without a revision.
  Review the call records and independent quality/defect observations before
  pooling; dry runs only validate the configuration.

  The live Claude CLI host requests structured output for the Define scope/edge-case
  judge using the reducer's two-axis reply schema. Narrative text is not a fallback
  for a missing structured payload; the existing reducer refusal/retry and citation
  checks still apply, and available metering is retained. Other model roles are
  unchanged. Transport tests and a schema smoke call are not a paired benchmark.

**Done means:** each item is built or played, and its row in `docs/diagrams/spec-slice.json`
turns ready with its evidence, or is removed with the reason recorded here.

---

## What this project will not do

These are decisions, not gaps waiting to be filled.

1. **It will not write code.** The PRD pipeline produces documents, a validated Define and a
   reviewed Plan. Approval, implementation, checks and delivery belong to architect-os: a saved
   execution checkpoint of an earlier version answers `architect_os_required` and does not
   resume. The server does not edit source files, push branches or open pull requests.
2. **It will not judge prose quality.** Hard Output Rules check structural invariants. Whether a
   sentence is persuasive is out of scope, and the multi-judge phase returns verdicts on atomic
   claims rather than on style.
3. **It will not display an OpenSSF badge it has not earned.** No partial-score shield, no
   self-approval routed through a second account to make a review metric go green.
4. **It will not hand-pick KPI gate thresholds.** Gates are calibrated against the frozen
   baseline or they stay `hold_provisional`.
5. **It will not become a general-purpose agent framework.** It is one pipeline with one job.
   Ecosystem composition happens through the MCP boundary, with
   [Cortex](https://github.com/cdeust/Cortex) and
   [ai-architect-mcp-codebase](https://github.com/cdeust/ai-architect-mcp-codebase) as separate projects.
6. **It will not add a second maintainer for the sake of a badge criterion.** The three blocked
   gold criteria stay blocked until a second person genuinely joins the project.

---

## Beyond this horizon

Nothing is planned past July 2027. Items that emerge will be added here with the date they were
added and the reason they were prioritized.

The real-run benchmark accepts an explicit `define_revision_experiment` on a
planning arm: `full-redraft-v1` or `reuse-reviewed-prefix-v1`. Both arms may
answer the offered “Repair from the review” choice when the fixture does not
supply an exact question answer; neither invents an operator decision. The
targeted arm checks the exact refused document and reuses only the prefix
before the earliest affected section, since each later draft reads all
earlier passed sections. Missing evidence and new operator facts fall back to
a full redraft. Both arms independently review the assembled Define again,
then follow the same Plan review path. On comparison arms, every attempted subagent call has a benchmark arm UUID,
the reducer phase, the dispatch step and a one-based call ordinal assigned
before invoking the host. Batch ID, invocation ID, purpose and agent type
identify the operation and role, including multiple dispatches during the
same reducer phase. Failed calls keep their identity and any reported
usage; rejected replies and retries occupy separate ordinals. Parallel
completion order does not change those ordinals. This is attribution for
the benchmark adapter, not for Architect OS host sessions or billing.
The arm record identifies the refused
digest and exact reused section digests; summary costs stay separate by arm
strategy. Local fixtures verify behavior, not savings. Real comparisons need
matched model routes, inputs, criteria and independently observed first-pass,
local-repair and dependency-repair cohorts; unobserved cohorts are not passes.
