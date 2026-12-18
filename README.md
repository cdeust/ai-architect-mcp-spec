<!-- mcp-name: io.github.cdeust/ai-architect-mcp-spec -->

# AI Architect MCP Spec

Check requirements, acceptance criteria and test traceability before a specification becomes code. AI Architect MCP Spec is a local MCP server with a deterministic verifier and a host-driven PRD workflow. You can run the verifier on an existing document or use the full profile to generate and verify a PRD.

## What works today

| Capability | Behavior | Evidence |
| --- | --- | --- |
| Portable verifier | `validate_prd_section` checks one Markdown section. `validate_prd_document` adds cross-section checks for requirement IDs, acceptance criteria and test links. | [MCP handlers](packages/mcp-server/src/index.ts) · [Portable runtime smoke test](scripts/smoke-portable-hosts.mjs) |
| Symbol references | Supply `known_symbols` to report unresolved inline-code references as advisory findings. The optional graph integration belongs to the full workflow. | [Validation handlers](packages/mcp-server/src/index.ts) · [Symbol check](packages/mcp-server/src/symbol-check.ts) |
| Full PRD workflow | The server emits the next action and records the result. The host runs model calls, asks questions and writes exported artifacts. The packaged `/generate-prd` command requests a model review of scope and declared edge cases. | [Host command](packages/skill/commands/generate-prd.md) · [MCP stdio scenarios](packages/mcp-server/src/__tests__/define-boundary-stdio.test.ts) |
| Accepted intent | A planning host may send `accepted_intent_v1`: SHA-256 of the original Markdown bytes (`source_sha256`) and of the exact UTF-8 `feature_description` supplied to Define (`feature_sha256`). Spec checks `feature_sha256` before starting and again before export, binds both digests to the private checkpoint and Plan inputs, and exports a private digest-bound `intent.md` (`intent.revN.md` on D5 revisions, with blockquoted clarifications noted outside the digests and without policy skill bodies) alongside `01-prd.md` via write receipts. This is a host attestation: originator identity, pre-design correction and publishing a shared `intent.md` to Git belong to the host (`P-4`). A changed scope requires a fresh intent. Legacy text makes no acceptance claim and omits `intent.md`. | [Start](packages/mcp-server/src/tools/start-pipeline.ts) · [Intent export](packages/orchestration/src/intent-artifact.ts) · [Replay](packages/mcp-server/src/__tests__/planning-surface.test.ts) |
| Repository policy | With <code>plan_step</code>, a host can send <code>policy_skills</code>: target digest, commit and one to eight ordered name/text pairs (16 KiB UTF-8 each, subject to the smaller remaining action budget). Define and Plan writers and reviewers see the same quoted data. Each skill needs a labelled acceptance criterion. The Define judge can cite a policy-only condition by <code>policy:name</code>; quotes stay in the private review. Use <code>reviewed_plan_v1</code>: this mode refuses the two older Plan projections that lack the binding. The Plan hash includes the target, commit, names and exact byte digests, not the skill bodies. The private checkpoint and model prompts contain those bodies. The host checks Git; Spec never loads a skill or grants a tool. The replay proves routing and binding, not compliance by a live model. | [Contract](packages/orchestration/src/policy-skills.ts) · [Replay](packages/orchestration/src/__tests__/plan-review-run.test.ts) |
| Planning handoff | An eligible checkpoint exposes validated requirements and acceptance criteria, and the generated tickets' estimates, prerequisites and criteria when the run generated them. Spec derives a proposal for one Step and binds it to the Define data with SHA-256. Architect OS prepares the preview and owns approval and execution. | [Define contract](packages/orchestration/src/define-handoff.ts) · [Plan projection](packages/orchestration/src/verified-plan.ts) · [Architect OS Plan](https://github.com/cdeust/architect-os/blob/227768523d7a586acb40c39e254bf98d988a9e56/docs/plan.md) |
| Independent Plan review | For runs started with `plan_step`, a second model reviews the drafted Step proposal in an isolated session (up to `MAX_PLAN_REVISIONS = 2` bound revisions) and exports `reviewed_plan_v1` once Define and Plan are both clear. | [Reviewed plan](packages/orchestration/src/reviewed-plan.ts) · [PR #420](https://github.com/cdeust/ai-architect-mcp-spec/pull/420) · [PR #432](https://github.com/cdeust/ai-architect-mcp-spec/pull/432) · [PR #435](https://github.com/cdeust/ai-architect-mcp-spec/pull/435) |
| Implementation review dossier | With an operator-approved record, Spec returns a Git comparison for the pinned revisions, marking each acceptance criterion `evidence_required` unless the out-of-checkout authority supplies a `step_record` projection matching the Step name, `base_revision`, manifest `files_sha256` digests and ordered Plan acceptance IDs (not `reviewed_revision` or the diff; `approval_sha256` covers `manifest` only), in which case Plan criteria project as `met`, `unmet`, `not_established` or `evidence_required`. | [Review contract](packages/mcp-server/src/implementation-review.ts) · [MCP stdio scenarios](packages/mcp-server/src/__tests__/define-boundary-stdio.test.ts) |
| Prompt eval harness | `bench:real` evaluates PRD and full planning runs (Define scope/edge-case review, Plan drafter and independent Plan reviewer) against deterministic pass criteria and a pass-rate gate (`evaluateSuite`), while `calibrate.mjs` enforces both agreement threshold and `AC-008` contradiction catch (`isAdmitted`). `ci.json` runs the offline contract on every regression pass; `.github/workflows/prompt-evals.yml` triggers on prompt/skill/policy changes and nightly (live hosted runs await owner `ANTHROPIC_API_KEY` budget, `P-5`). | [Eval gate](packages/benchmark/src/real-run/eval-gate.ts) · [Eval plan](packages/benchmark/real-run/plans/prompt-evals.json) · [Prompt eval tests](packages/benchmark/src/__tests__/prompt-evals.test.ts) |

The verifier reports whether the input satisfies its implemented rules. A report with no violations establishes structural conformance. Factual accuracy and implementation behavior require their own evidence. [Rule implementation](packages/validation/src/hard-output-rules/)

## The pipeline

<!-- spec-slice:begin (generated by `pnpm diagrams` from docs/diagrams/spec-slice.json; do not edit) -->
![Six stages from a request to a delivered change. Stages 1 to 3 are Spec's; each row is one capability with the badge its record in docs/diagrams/spec-slice.json computes: 17 built and tested, 0 named gaps, 5 on the roadmap. Stages 4 to 6 are architect-os's and carry no status here. Generated, not drawn by hand.](docs/diagrams/spec-delivery-flow.svg)

| Capability | Stage | Status | Playbook practice | Evidence, reason or roadmap |
| --- | --- | --- | --- | --- |
| Clarifying questions on the request | 1 · Analyse | `ready` | Capture intent, p. 12 | [code](packages/orchestration/src/handlers/clarification.ts) · [test](packages/orchestration/src/__tests__/clarification-turn-bounds.test.ts) |
| Export private intent.md with PRD | 3 · Define and Plan | `ready` | Capture intent, p. 12 | [code](packages/orchestration/src/intent-artifact.ts) · [code](packages/orchestration/src/handlers/file-export.ts) · [test](packages/orchestration/src/__tests__/file-export.test.ts) · [test](packages/mcp-server/src/__tests__/planning-surface.test.ts) |
| Optional codebase graph, advisory | 1 · Analyse | `ready` | Requirements \& design, p. 16 | [code](packages/orchestration/src/handlers/self-check-prd-validation.ts) · [test](packages/orchestration/src/__tests__/self-check-prd-validation.test.ts) |
| Drafts checked by rules, then retried | 2 · Verify the PRD | `ready` | Feedback loop, p. 31 | [code](packages/orchestration/src/handlers/section-generation.ts) · [test](packages/orchestration/src/__tests__/handler-injection.test.ts) |
| Portable verifier tools | 2 · Verify the PRD | `ready` | Feedback loop, p. 32 | [code](packages/mcp-server/src/index.ts) · [test](packages/mcp-server/src/__tests__/validation-response-budget.test.ts) |
| Claims judged by a panel of judges | 2 · Verify the PRD | `ready` | none | [code](packages/orchestration/src/handlers/self-check-verdicts.ts) · [test](packages/orchestration/src/__tests__/self-check-judge-batch.test.ts) |
| Scope and edge-case review | 2 · Verify the PRD | `ready` | Requirements \& design, p. 16 | [code](packages/orchestration/src/semantic-review.ts) · [test](packages/orchestration/src/__tests__/semantic-review.test.ts) |
| Operator answers each finding (D5) | 2 · Verify the PRD | `ready` | Requirements \& design, p. 16 | [code](packages/orchestration/src/handlers/define-findings.ts) · [test](packages/orchestration/src/__tests__/define-revision.test.ts) |
| Organization policies applied as skills | 2 · Verify the PRD | `ready` | Requirements \& design, p. 15 | [code](packages/orchestration/src/policy-skills.ts) · [test](packages/orchestration/src/__tests__/plan-review-run.test.ts) |
| Prompt eval harness and pass-rate gate | 2 · Verify the PRD | `ready` | Evals, p. 34 | [code](packages/benchmark/src/real-run/eval-gate.ts) · [code](packages/benchmark/src/real-run/run-bench.ts) · [code](scripts/external-judge/calibrate.mjs) · [test](packages/benchmark/src/__tests__/prompt-evals.test.ts) |
| Define handoff, validated | 3 · Define and Plan | `ready` | Requirements \& design, p. 16 | [code](packages/mcp-server/src/tools/get-pipeline-state.ts) · [test](packages/mcp-server/src/__tests__/define-boundary-stdio.test.ts) |
| Step proposal bound by SHA-256 | 3 · Define and Plan | `ready` | Plan mode, p. 20 | [code](packages/orchestration/src/verified-plan.ts) · [test](packages/orchestration/src/__tests__/verified-plan.test.ts) |
| Plan reviewed by a second model | 3 · Define and Plan | `ready` | Plan mode, p. 19 | [code](packages/orchestration/src/reviewed-plan.ts) · [test](packages/orchestration/src/__tests__/reviewed-plan.test.ts) |
| Plan names its files and risks | 3 · Define and Plan | `ready` | Plan mode, p. 19 | [code](packages/orchestration/src/types/plan-review.ts) · [test](packages/orchestration/src/__tests__/plan-proposal-schema.test.ts) · [test](packages/orchestration/src/__tests__/plan-proposal-schema.test.ts) |
| Exports written against a receipt | 3 · Define and Plan | `ready` | none | [code](packages/orchestration/src/handlers/file-export.ts) · [test](packages/mcp-server/src/__tests__/write-file-integrity-stdio.test.ts) |
| Implementation review dossier | 3 · Define and Plan | `ready` | PR review, p. 38 | [code](packages/mcp-server/src/tools/get-pipeline-state.ts) · [test](packages/mcp-server/src/__tests__/define-boundary-stdio.test.ts) |
| Read supplied verdict projection | 3 · Define and Plan | `ready` | PR review, p. 38 | [code](packages/orchestration/src/implementation-review.ts) · [code](packages/mcp-server/src/implementation-review.ts) · [test](packages/orchestration/src/__tests__/implementation-review.test.ts) · [test](packages/mcp-server/src/__tests__/define-boundary-stdio.test.ts) |
| Architect OS returns its step record | Paired loop | `next` | PR review, p. 38 | [P-1](docs/ROADMAP.md) |
| A release that pins the planning surface | Paired loop | `next` | none | [P-2](docs/ROADMAP.md) |
| A live paired run with a gate and CI | Paired loop | `next` | none | [P-3](docs/ROADMAP.md) |
| Host publishes shared intent.md | Paired loop | `next` | Capture intent, p. 12 | [P-4](docs/ROADMAP.md) |
| Live model eval run in CI with API key | Paired loop | `next` | Evals, p. 34 | [P-5](docs/ROADMAP.md) |

![The playbook's figure 3: its 12 practices in its six columns and its 17 dependency arrows. Spec's slice touches 6 of them; the coverage of each is computed from docs/diagrams/spec-slice.json: 3 covered, 3 planned, 0 partial. The other practices are drawn grey, with the reason they are outside the slice. Generated, not drawn by hand.](docs/diagrams/spec-playbook.svg)
<!-- spec-slice:end -->

The first view, the table and the second view are generated from [`docs/diagrams/spec-slice.json`](docs/diagrams/spec-slice.json) by `pnpm diagrams`, and a test refuses a hand edit of any of them. A capability is `ready` only when the file names its code and a test that the suite runs, that declares the named test title and that carries the marker `spec-slice: <id>`. A `gap` says what is missing, and a `next` names its entry in the [roadmap](docs/ROADMAP.md); either is refused while a test still carries the capability's marker. The second view follows figure 3 of Anthropic's [AI-native SDLC playbook](https://claude.com/resources/articles/the-ai-native-sdlc-playbook) (p. 9): each practice Spec touches carries its coverage, computed from the table: `covered` when every capability is built, `planned` when none is missing but one is on the roadmap, `partial` when one is missing. The review that replaced the hand-drawn diagram is in [docs/audits](docs/audits/DIAGRAM_PLAYBOOK_REVIEW_2026-12-10.md). The host write receipt contract is described in [Host write receipts](#host-write-receipts).

### Generate and verify a PRD

Call `start_pipeline`, execute the returned `NextAction`, and send the result with `submit_action_result`. Repeat until the server returns a terminal action. Use `get_pipeline_state` to recover the current action and inspect saved progress. When an action or report is paginated, follow `__page.next_offset` to the last page before acting on the complete result. [MCP protocol](packages/mcp-server/src/pipeline-tools.ts) · [Host dispatch rules](packages/skill/SKILL.md)

The full packaged workflow uses the companion tools and model actions described in the host skill. Set `codebase_path` only when the host can execute the graph actions through [AI Architect MCP Codebase](https://github.com/cdeust/ai-architect-mcp-codebase). Scope and edge-case review checks model findings and citations against the saved review inputs. Findings, inconclusive results, stale evidence or missing evidence can block Define. [Semantic review](packages/orchestration/src/semantic-review.ts) · [Define gate](packages/orchestration/src/define-handoff.ts)

### Host write receipts

On `main`, when a `write_file` action is too large to return inline, the host reads it with `get_pipeline_state` in `format: "action"`, starting at `content_offset: 0` and following `__page.next_offset` until it is `null`. If the action identity changes, the host discards those pages and restarts from zero. It checks the SHA-256 of the reassembled UTF-8 bytes before writing, then submits `file_written` with the path and SHA-256 of the bytes it wrote.

Spec checks the receipt, not the file. It refuses an invalid or stale receipt without advancing the run. An exact retry of the last accepted write can return the unchanged state before any other result is accepted, unless a new write to the same path is pending. After reconnecting, the host checks the pending action before resubmitting. [Host protocol](packages/skill/SKILL.md#reading-an-action-back-get_pipeline_state-format-action) · [Spec change](https://github.com/cdeust/ai-architect-mcp-spec/pull/437) · [Architect OS adapter](https://github.com/cdeust/architect-os/pull/201)

### Read a planning handoff

Use `get_pipeline_state` with the saved `run_id`. An eligible checkpoint is a successful automatic completion, a legacy checkpoint with a pending decision that permits a handoff, or a finished run whose gate kept a passed Define, while the checkpoint still projects it.

| Format | Result |
| --- | --- |
| `define_handoff_v1` | Validated requirements and acceptance criteria with explicit requirement references, and `tickets` (`id`, `story_points`, `depends_on`, `acceptance_ids`) when the run generated them. |
| `verified_plan_v1` | A deterministic proposal for the `plan_step` you supply. The hashes bind the run, Define file and proposal file. The file format is compact UTF-8 JSON with a trailing newline. |
| `reviewed_plan_v1` | For a run started with `plan_step` (routes from the server's `PRD_GEN_PLAN_DRAFTER` and `PRD_GEN_PLAN_REVIEWER`, `provider/model`, and its verdict bound from `PRD_GEN_PLAN_VERDICT_CAP`; no Cortex call): the plan its drafter wrote for that `plan_step` (`step`, `objective`, `verification`, `acceptance_ids`, then, when the drafter named them, `files`, the repository paths the Step expects to touch, and `risks`, what could go wrong; a proposal without them has neither key), with the reviewer's clear verdict on its exact bytes and the clear scope and edge-case review of its Define. Each role is named by `provider` and `model`. |
| `plan_review` | For a run started with `plan_step`, at any point of the run: every model reply its independent Plan review keeps, oldest first (the parent run's question and proposal a clarification answers, each attempt's proposal then its verdict, and the proposal of a refused revision), with why a revision was refused or the review stopped. A reply that was refused as evidence is not kept. Paged by whole replies from `entry_offset`; `__page.next_offset` names the next page, `null` on the last; restart from 0 when `__page.record_sha256` changes. Whatever `full` sheds of the review is read back here. |
| `implementation_review_v1` | A read-only dossier for the `plan_step` and `review_id` you supply. The trusted launcher config binds the approved manifest and exact Git revisions. Without a `step_record` projection, every criterion stays `evidence_required`; when the out-of-checkout authority supplies a `step_record` matching the Step name, `base_revision` (`tree.commit`), manifest `files_sha256` digests and ordered `plan.proposal.acceptance_ids` (not `reviewed_revision` or the diff; `approval_sha256` covers `manifest` only), Plan verdicts project conservatively (`met`, `unmet`, `not_established`, or `evidence_required`) while non-Plan Define criteria stay `evidence_required`. |

[Projection implementation](packages/mcp-server/src/pipeline-tools.ts) · [Review dossier setup](https://github.com/cdeust/ai-architect-mcp-spec/pull/385)

### A planning run whose review refuses its Define

A run started with `plan_step` needs three settings in the server's environment: `PRD_GEN_PLAN_DRAFTER` and `PRD_GEN_PLAN_REVIEWER` (`provider/model`, two different models), and `PRD_GEN_PLAN_VERDICT_CAP` (a positive whole number: how many judge verdicts its self-check may ask for). Without all three, `start_pipeline` answers `plan_models_unavailable`. A run whose declared kind and size plan a technical specification (a `standard` feature, or any run of undeclared kind) also needs `PRD_GEN_PLAN_PANEL_REVIEWER`, a third model: each architecture claim of that section is judged twice. Without it, `start_pipeline` answers `plan_panel_route_required` before any model is called.

When the review judges every claim and refuses some, the run does not end there. After the verification report it returns one `ask_user` per finding, under the id `define_finding_<sha256>`. The question holds the refused claim, each verdict with its judge and model, and the reviewer's reason. The id is a digest of the run, of what the review read and of the finding. Only an answer under the id of the open question is read: an answer kept from another run, from an earlier document of the run or from another finding changes nothing.

The operator answers each finding in one of three ways:

- **Their own words** (`freeform`, at most 1,000 characters, nothing selected): a decision, or a fact the draft cannot see. The answer is recorded as a clarification of the run, so every later draft and the scope review read it as an operator source.
- **`Repair from the review`**: the drafter repairs the claim from the reviewer's reason alone.
- **`Stop`**: the Define stays refused and the run ends `needs_attention`.

No answer passes a Define. Once every finding of the review has its answer, every section is drafted again as a revision of the refused text. The text of each claim the review accepted is kept as it is: a draft that rewords or drops one is refused and retried, and so is a draft that leaves a refused claim unchanged. A criterion that cites a refused requirement may change with it. New reviewer sessions then judge the whole revision, and the same gate decides.

The files of a revision are written beside those of the document before it, as `01-prd.rev1.md`, `10-verification-report.rev1.md` and so on. Each report lists the earlier findings and how they were settled. The host bounds the path: each round needs an operator answer and spends model sessions that the host counts. The server sets no number of rounds. Two limits it already had apply: 1,000 characters for an answer and 50 operator turns for a run.

A refusal that no review finding explains (an invalid document, refused tickets, a failed section, a scope review that is not clear) still ends the run. [Findings and answers](packages/orchestration/src/handlers/define-findings.ts) · [Revision](packages/orchestration/src/define-revision.ts)

### Exported files per context profile

The table shows the files of a fully passed run with the standard request size. Failed or skipped sections can reduce the export. See `00-run-notes.md` for omissions.

| Context | Files written |
|---|---|
| `proposal` | `00-run-notes.md`, `01-prd.md`, `05-testing.md`, `06-deployment.md`, `07-jira-tickets.md`, `10-verification-report.md` |
| `feature` | `00-run-notes.md`, `01-prd.md`, `02-data-model.md`, `03-api-spec.md`, `04-security.md`, `05-testing.md`, `07-jira-tickets.md`, `10-verification-report.md`, `stage-5.affected_symbols.json` |
| `bug` | `00-run-notes.md`, `01-prd.md`, `05-testing.md`, `06-deployment.md`, `07-jira-tickets.md`, `10-verification-report.md`, `stage-5.affected_symbols.json` |
| `incident` | `00-run-notes.md`, `01-prd.md`, `04-security.md`, `05-testing.md`, `06-deployment.md`, `07-jira-tickets.md`, `10-verification-report.md`, `stage-5.affected_symbols.json` |
| `poc` | `00-run-notes.md`, `01-prd.md`, `05-testing.md`, `07-jira-tickets.md`, `10-verification-report.md`, `stage-5.affected_symbols.json` |
| `mvp` | `00-run-notes.md`, `01-prd.md`, `05-testing.md`, `06-deployment.md`, `07-jira-tickets.md`, `10-verification-report.md`, `stage-5.affected_symbols.json` |
| `release` | `00-run-notes.md`, `01-prd.md`, `04-security.md`, `05-testing.md`, `06-deployment.md`, `07-jira-tickets.md`, `10-verification-report.md`, `stage-5.affected_symbols.json` |
| `cicd` | `00-run-notes.md`, `01-prd.md`, `04-security.md`, `05-testing.md`, `06-deployment.md`, `07-jira-tickets.md`, `10-verification-report.md`, `stage-5.affected_symbols.json` |

A run declared `request_size: "tiny"` writes `00-run-notes.md`, `01-prd.md`, `05-testing.md`, `07-jira-tickets.md` and `10-verification-report.md`, whatever its context except an incident. Incidents follow their table row. A planning run carrying `accepted_intent_v1` also writes a private `intent.md` (`intent.revN.md` on D5 revisions) alongside `01-prd.md`.

[Export regression](packages/orchestration/src/__tests__/readme-export-files.test.ts)

### Integration status

The status of each capability is the one in the table under [The pipeline](#the-pipeline), generated from [`docs/diagrams/spec-slice.json`](docs/diagrams/spec-slice.json). The items still open for the paired loop are named in the [roadmap](docs/ROADMAP.md#5-the-paired-loop-with-architect-os).

- **First live paired run** (2026-12-06). Architect OS drove `ai-architect-mcp-spec@013204a3` (bundle `d3d0d8a9...`, built from `main`, not a release) with real models against `cdeust/clsx-aos-demo`: Spec answered `status: "reviewed"` (Define `clear` and Plan `clear`, `claude-sonnet-5-5` drafter, `claude-opus-5-5` reviewer), and Architect OS ran `plan`, `admit`, `step` (16/16 acceptance criteria `met`, 59 s, $0.2359) and `deliver`, which opened [`clsx-aos-demo#1`](https://github.com/cdeust/clsx-aos-demo/pull/1). The record is Architect OS's, not this repository's: [journal section 162](https://github.com/cdeust/architect-os/blob/35ea1edded67cf077c9b3bbd06fc9ccbfda212b0/docs/design/journal/162-premiere-boucle-reelle-clsx.md). The record states Define `clear` and Plan `clear`; it does not say whether a Plan revision ran, since a `needs_attention` verdict is redrafted and a final `clear` can follow revisions. It also records that the D5 finding loop ran live in earlier trials on 3 December. A planning run refuses `codebase_path`, so no codebase graph ran; Architect OS reviewed the Step itself, so no review dossier was asked for; and the target declared `gate: "none"` and `ci: "none"`.

### A recorded handoff

The delivery-command fixture drives an actual Spec process over stdio and compares the resulting dossier with the approved Git revisions. Without a `step_record`, its assertions cover `ready_for_review` and `evidence_required` for each acceptance criterion; with a supplied `step_record` projection, a companion stdio scenario asserts `met`, `unmet` and `not_established` projections and fails closed on tampered records. [Input fixture](packages/mcp-server/src/__tests__/fixtures/define-delivery-command.json) · [Expected results](packages/mcp-server/src/__tests__/define-boundary-stdio.test.ts)

Earlier offline replay evidence used a candidate Spec bundle with two deterministic model fixtures to verify `pending` Plan handoff, zero-model-call resume, and materialization refusal when specimen evidence was missing. [Recorded offline replay](https://github.com/cdeust/architect-os/pull/123) · [First live paired delivery (`clsx-aos-demo#1`)](https://github.com/cdeust/clsx-aos-demo/pull/1)

## Getting started

### Portable verifier

The checked-in Codex and Gemini CLI manifests start `mcp-server/index.js --profile verifier` and expose the two deterministic validation tools. The verifier makes zero model calls. [Codex manifest](.codex-plugin/plugin.json) · [Gemini CLI manifest](gemini-extension.json)

For any stdio MCP host, clone the repository and install the bundled server dependencies. Use Node 20 or later for the launcher.

```bash
git clone https://github.com/cdeust/ai-architect-mcp-spec.git
cd ai-architect-mcp-spec/mcp-server
npm ci --omit=dev
```

Configure the host to start `node /absolute/path/to/ai-architect-mcp-spec/mcp-server/index.js --profile verifier`. Call `validate_prd_section` with `section_type` and `content`. To check cross-section traceability, pass `sections` as an array of objects with `type` and `content` to `validate_prd_document`. [Request schemas](packages/mcp-server/src/index.ts)

### Full profile in Claude Code

```bash
claude plugin marketplace add cdeust/ai-architect-mcp-spec
claude plugin install ai-architect-mcp-spec@ai-architect-mcp-spec-marketplace
```

Start a fresh session, configure the companions required by the [host skill](packages/skill/SKILL.md), then run `/generate-prd` with a feature description. The plugin uses Node and npm to start its bundled server. The host supplies the model and companion tools. [Plugin launcher](.mcp.json) · [Generate PRD command](packages/skill/commands/generate-prd.md)

#### Supported platforms

The CI matrix runs these jobs. It probes the plugin launcher, `node bin/ensure-deps.mjs`, over stdio. On macOS and Windows, the environment command then runs `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm test`, `pnpm bundle`, the portable checks and `scripts/release/smoke-mcpb.sh`.

| Platform | CI runner | Jobs |
|---|---|---|
| Linux | `ubuntu-latest` | unit, regression, e2e, environment, install |
| macOS | `macos-latest` | environment (plugin launch, the test suite and the `.mcpb` smoke), install |
| Windows | `windows-latest` | environment (plugin launch, the test suite and the `.mcpb` smoke), install |

[Platform contract](scripts/portable-distribution.test.mjs) · [CI commands](ci.json) · [CI runs](https://github.com/cdeust/ai-architect-mcp-spec/actions/workflows/pipeline.yml)

#### What the `.mcpb` carries

The bundle carries the MCP server and its launch configuration. `check_health` reports `degraded` with `skillAvailable: false` and `evidenceDbHealthy: false` for the bundle. Use the Claude Code plugin for its packaged skill and commands. [Bundle manifest](manifest.json) · [Bundle smoke test](scripts/release/smoke-mcpb.sh)

### Companion ecosystem

These are the plugin commands printed by the current full-profile preflight. The codebase companion applies when you supply `codebase_path`. The portable verifier is standalone.

```bash
claude plugin marketplace add cdeust/ai-architect-mcp-codebase
claude plugin marketplace add cdeust/Cortex
claude plugin marketplace add cdeust/zetetic-team-subagents

claude plugin install ai-architect-mcp-codebase@ai-architect-mcp-codebase-marketplace
claude plugin install hypermnesia-mcp@cortex-plugins
claude plugin install zetetic-team-subagents@zetetic-marketplace
```

[Preflight contract](packages/orchestration/src/__tests__/preflight-install-advice.test.ts)

## Reproduce the checks

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm test:portable
pnpm test:portable:runtime
```

The boundary scenarios drive MCP stdio with recorded fixture responses. The portable runtime smoke test checks the tool surface through the launchers declared in the host manifests. [Boundary scenarios](packages/mcp-server/src/__tests__/define-boundary-stdio.test.ts) · [Portable smoke test](scripts/smoke-portable-hosts.mjs)

## Contribute

The [architecture and dependency rules](CONTRIBUTING.md) describe how the core, validation, orchestration and MCP layers fit together. See the [assurance case](docs/ASSURANCE-CASE.md) for the verification evidence and [release instructions](docs/RELEASING.md) for packaging.

[MIT license](LICENSE) · [Privacy](PRIVACY.md) · [Security](SECURITY.md)
