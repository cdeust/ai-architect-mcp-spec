# Start Plan from a reviewed Define on a fresh host

- [x] Exercise the public MCP flow without a readable source run.
- [x] Bind the exact two files, intent, Step, routes and policy before any Plan action.
- [x] Reuse independent Plan review and verify errors and checkpoint restoration.

**Review.** The regression originally failed at the first expected Plan draft.
The shipped MCP bundle now carries the handoff and review between separate
stdio servers with separate home directories. Only the Plan draft and review
run on the second server. The host fixtures answer the models. Git acceptance
and provider-backed execution remain host responsibilities.

Build and lint passed. The clean rebuild matched 1,643 generated files and
the full Vitest suite passed all 5,009 tests. A targeted mutation run with
four test files detected 246 of 255 changes. All nine remaining static
mutations were among the 33 detected on a second run with normal test selection.

# Codebase observations for hosted Define

- [x] Reproduce loss of supplied observations on the hosted MCP path.
- [x] Validate a bounded, typed projection of Codebase matches independently of the intent.
- [x] Check the same evidence in drafting and scope review, including the review digest.
- [x] Verify refusal paths and the unchanged flow without observations.

**Review.** Build, bundle, lint and all 4,971 tests passed. Architect OS read its
Git archive at 4b8f919d with Codebase v0.15.0. Its hosted driver verified both
digests over stdio with the built bundle and recorded model replies. The run did
not exercise a live model or establish GitHub acceptance.

# Real Git setup on Windows

- [x] Locate the Windows failure on 34812f1b in the outer repository setup hook.
- [x] Reproduce the separate Vitest hook deadline with the real Git fixtures.
- [x] Apply the process-bounded policy of #457 to both Git setup hooks and verify the gate project.

Review. [Windows](https://github.com/cdeust/ai-architect-mcp-spec/actions/runs/50513871869/job/155865559743) stopped in the repository fixture at line 1191 after the default 10 s. In scripts/gate with the project config and a diagnostic `--hookTimeout=1`, that hook failed before the change. The same two selected cases passed after it. All 154 Gate tests then passed with the normal configuration on macOS. Each subprocess retains its 30 s hang guard. Hosted Windows must confirm the new revision.

# Hosted Define at the orchestration boundary

- [x] Read the Linux aggregate for PR #496 at `12671163`. Of 208 mutations, 50 had no coverage and two survived.
- [x] Exercise the reducer from an accepted intent, its checkpoint validation, review findings and public handoff at source.
- [x] Replay changed lines with Stryker and check compatibility with the packaged MCP server.

Review. All 4,961 tests passed across 250 files, including the bundled MCP cases. Stryker killed all 81 mutations in the targeted orchestration ranges. The rebuilt distribution matched all 1,635 files. The full hosted gate is tracked on PR #496.

# Hosted Define from an accepted intent

- [x] Reproduce the clarification request over the bundled MCP transport. Both stdio cases stopped at `clarification_compose_1` on `aca8e7d9`.
- [x] Require an accepted intent and declared context before starting the hosted stage.
- [x] Keep claim and scope reviews, preserve diagnostics and withhold Plan authority.
- [x] Check the packaged behavior and the default interactive path.

## Review

The full Vitest suite passed with 4,957 tests under Node 26.11.1. The clean rebuild matched 1,635 generated files. The bundled stdio tests use model fixtures. A live hosted job remains to be demonstrated by Architect OS.

An inconclusive verdict passed under the default policy in the bundled replay. Hosted Define now requires a conclusive result for every claim. The host owns merge decisions. A passing Define ends its job with a readable handoff. A failed review supplies reasons and no handoff. A separate Plan job needs the reviewed document and the independent review evidence.

---

# Portable Spec Verifier (Codex + Gemini, 2026-08-02)

- [x] Preserve the default `full` profile and the Claude plugin contract.
- [x] Add an opt-in `verifier` profile exposing only deterministic PRD validators.
- [x] Package the same verifier MCP server and skills for Codex and Gemini CLI.
- [x] Add profile-gating, distribution, manifest, and skill validation tests.
- [x] Rebuild committed `dist/` and `mcp-server/` artifacts.
- [x] Document scope, installation, validation evidence, and residual risks.

## Review

- `pnpm build`, `pnpm bundle`, and `pnpm lint` pass.
- `pnpm test` passes all 1,503 Vitest tests; the portable distribution suite
  adds 3 passing Node contract tests outside that documented count.
- Both portable skills and the Codex plugin pass the official validators.
- The existing Claude manifest still selects no profile, preserving the
  17-tool `full` default. The packaged launchers use Bash, as documented, so a
  Windows host needs a Bash-compatible shell.

---

# Fix e2e gaps (run run_mrlqa0aj_u2rh15, 2026-07-15) — rentabilité + fonctionnalité

Réf. preuve : session-optimizer/prd-output/run_mrlq/10-verification-report.md + mémoire Cortex 4334566.

## Lot 1 — packages/validation (agent A)
- [ ] A1. Calibrer les hard-output rules par périmètre projet : les règles transverses (security/data-protection/observability/resilience/database…) doivent (a) accepter un « Non applicable + justification » explicite dans la section, et/ou (b) être conditionnées au profil du projet. Vérifier l'hypothèse racine : règles à mots-clés ANGLAIS sur un PRD FRANÇAIS (no_magic_numbers/consistent_naming rejetés alors que couverts verbatim en français).
- [ ] A2. test_traceability_integrity : reconnaître les fonctions bash (`name() {` et `function name() {`) dans les fences (bash ou non typées), en plus des syntaxes existantes.
- [ ] A3. Tests unitaires pour A1+A2 (fixtures françaises + bash).

## Lot 2 — packages/orchestration/self-check (agent B)
- [ ] B1. Jury : réduire le panel par défaut (1 juge/claim, configurable), ajouter `model`/`effort` aux invocations spawn_subagents (défaut haiku/low pour les juges mécaniques), et gate budget : au-delà d'un cap configurable (défaut 20 invocations), émettre une ask_user au lieu de spawner.
- [ ] B2. Tolérer nativement les réponses `error: skipped` (déjà → INCONCLUSIVE, vérifier + tester).

## Lot 3 — export + enveloppe (agent C)
- [ ] C1. file-export : ne plus écrire de placeholders d'une ligne ; les sections absentes vont dans un unique 00-run-notes.md (sections omises + raison). Exporter le rapport de vérification (self-check summary, verdicts jury, validation graphe) en 10-verification-report.md.
- [ ] C2. Borner l'enveloppe de réponse submit_action_result (même budget/shedding que get_pipeline_state format full — 100K chars MCP).

## Lot 4 — issues amont automatised-pipeline (host)
- [ ] D1. validate_prd_against_graph : symbole d'un fichier non indexable (ex. .sh) → « unverifiable (language not indexed) », pas « hallucinated/critical ».
- [ ] D2. prepare_prd_input : faux positifs lexicaux (« ancre » → _CONCRETE_ANCHOR).

## Gates
- [ ] build tsc clean, suite complète verte (≥631 tests), pas de --no-verify, commits conventionnels sur fix/e2e-gaps, pas de push sans OK user.
