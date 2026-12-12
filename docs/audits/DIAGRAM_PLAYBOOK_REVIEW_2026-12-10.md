# Diagram and playbook review — 2026-12-10

**Trigger:** the owner's request: « ai-architect-mcp-spec devrait aussi voir ses diagrammes revues pour etre plus proche du playbook ». The standing rule: every change follows Anthropic's AI-native SDLC playbook, and a diagram tells the truth in both directions. It never draws a gap as built, and it never draws something built as a gap or as `next`.
**Scope:** `docs/diagrams/spec-delivery-flow.svg` (hand-drawn until this change), the statuses the README states, and `docs/ROADMAP.md`. `assets/banner.svg` is out of scope.
**Method:** each box, arrow, badge, count and quoted claim was checked against the code, the tests, the CHANGELOG and the live evidence. The method is the one architect-os used for its own views ([journal §225](https://github.com/cdeust/architect-os/blob/main/docs/design/journal/225.md), [§226](https://github.com/cdeust/architect-os/blob/main/docs/design/journal/226.md)). Nothing was imported from that repository.

## 1. What the hand-drawn diagram and the README said, checked

Verdicts:

- **true:** backed by code and a test in this repository.
- **unbacked here:** may be true, but no file or test of Spec can show it.
- **false:** contradicted by the code, a test or the record it cites.
- **hidden gap:** a real gap the diagram did not draw.

| # | Claim (where) | Verdict | Evidence | Correction |
| --- | --- | --- | --- | --- |
| 1 | Legend: `ready` = « built in its repository » (SVG) | unbacked here | It let the Spec diagram stamp architect-os items `ready`, which no Spec test can prove | `ready` = built and tested here. architect-os stages carry no badge. |
| 2 | Codebase graph box, `ready`: index, supply the graph, check the PRD, advisory (SVG) | true | `self-check-prd-validation.test.ts`, « validation failure is advisory » | row `codebase-grounding`, `ready` |
| 3 | Review dossier box, `ready` (SVG) | true | `define-boundary-stdio.test.ts`, « prepares a review of the operator-approved revisions… » | row `review-dossier`, `ready` |
| 4 | Independent review box, `ready`, « Live-proven on main » (SVG) | true for the review | `reviewed-plan.test.ts`; live record §162: Plan `clear` | row `plan-review`, `ready`, listed as run live |
| 5 | « Measured replay » box, `ready`: specimens, live Step and Deliver (SVG) | unbacked here | architect-os capability (`admit`, specimens) | dropped from Spec's rows. Stage 5 is architect-os's and unbadged. |
| 6 | « Acceptance evidence » box, `ready`: 16/16 ACs met (SVG) | false as a Spec capability | The per-criterion verdicts are architect-os's Step record. Spec's dossier still marks every criterion `evidence_required`, and the same diagram drew their return as planned. | the return is row `verdict-return`, `next` (ROADMAP P-1). The 16/16 fact is in the README's live-run paragraph, attributed to architect-os. |
| 7 | Stage 4 Approve, `ready` (SVG) | unbacked here | architect-os `plan approve` | unbadged architect-os stage |
| 8 | Stage 5 Build and check, `ready` badge on an amber (gap-colour) outline (SVG) | false (the box contradicts itself) | The outline colour `#bf8700` is the gap colour, under a `ready` badge | unbadged architect-os stage, neutral outline |
| 9 | Stage 6 Deliver, `ready`: « Gate and CI are tied to the delivered commit » (SVG) | unbacked here | architect-os Deliver. The one live run declared `gate: "none"`, `ci: "none"`. | unbadged architect-os stage. The live run with a gate and CI is row `gated-live-run`, `next` (P-3). |
| 10 | Next card: a Spec release pinning S1/S2/#435/#437 (SVG, README) | true, without a roadmap entry | Latest release v0.9.0 (2026-11-11) predates #432/#435/#437 | row `spec-release`, `next` (P-2, added to the ROADMAP) |
| 11 | Next card: live paired delivery with a host gate and hosted CI (SVG, README) | true, without a roadmap entry | §162: `gate: "none"`, `ci: "none"` | row `gated-live-run`, `next` (P-3) |
| 12 | Dashed return arrow: delivered verdicts back to the dossier (SVG) | true, without a roadmap entry | README « also remains planned » | row `verdict-return`, `next` (P-1) |
| 13 | Write-receipt inset, `ready` (SVG) | true | `write-file-integrity-stdio.test.ts` | row `write-receipts`, `ready`. The four-step contract stays in the README section « Host write receipts ». |
| 14 | Alt text and `desc`: optional graph analysis « ready and live-proven on clsx-aos-demo#1 » (README, SVG) | false | A planning run refuses `codebase_path` (`plan_external_codebase_unsupported`, CHANGELOG), so the live planning run had no graph | live-run note: « no codebase graph » |
| 15 | Same text: the pinned review dossier « live-proven » | false | §162 shows architect-os reviewing the Step itself. No `implementation_review_v1` read is recorded. | live-run note: « no review dossier » |
| 16 | Same text: Plan review « with up to 2 bound revisions » live-proven | unbacked | §162 records Plan `clear` only. It does not say whether a revision ran: `reviewed-plan.ts` at `013204a3` redrafts a `needs_attention` verdict, so a final `clear` can follow revisions. The revision loop is proven by tests (`plan-review-run.test.ts`). §162 also records that D5 ran live on 3 December, in earlier trials. | live-run note: « does not say whether a Plan revision ran; D5 ran live on 3 December » |
| 17 | Same text: « measured replay and per-criterion acceptance evidence are ready on main » | unbacked here | Not Spec's `main` | removed |
| 18 | README « Ready on Spec `main` (`013204a3`) » | true but stale | `main` is now past `013204a3` | the status table is generated from the file at the current tree |
| 19 | README « Live-proven paired loop »: facts of the 6 December run | true, external record only | No record in this repository. architect-os [journal §162 at `35ea1edd`](https://github.com/cdeust/architect-os/blob/35ea1edded67cf077c9b3bbd06fc9ccbfda212b0/docs/design/journal/162-premiere-boucle-reelle-clsx.md) holds it, with hashes. | paragraph rewritten with the pinned link and what was not exercised. `live_runs` in the file. |
| 20 | ROADMAP §4: steps 12 to 20 of the implementation loop « implemented and shipped » | false | #382 moved execution to architect-os. `architect-os-boundary.ts` answers `architect_os_required` (`architect-os-boundary.test.ts`). | §4 rewritten as handed to architect-os |
| 21 | ROADMAP « will not do » 1: the implementation loop runs after « Implement » | false | same | rewritten: Spec does not write code; execution is architect-os's |
| 22 | Nothing drawn for the intent artifact (playbook p. 12) | hidden gap | Spec writes no `intent.md` for the originator to correct | row `intent-artifact`, `gap` |
| 23 | Nothing drawn for organization policy skills (p. 15) | hidden gap | Spec checks its own rules only | row `policy-skills`, `gap` |
| 24 | Nothing drawn for real-model evals of the prompts (p. 34) | hidden gap | Two harnesses call real models and are partial evidence. `bench:real` records cost and tokens per call, with no pass criterion. `calibrate.mjs` admits an external judge on 10 ground-truth claims. Neither runs on a prompt change, neither gates a merge, and neither drives a planning run. | row `model-evals`, `gap`, its text naming both |
| 25 | Nothing drawn for a plan naming its files and risks (p. 19–20) | hidden gap | `PlanProposalSchema` on `main` had neither while PR #456 was open. | row `plan-files-risks`, drawn `gap` until #456 merged. Its probe `PLAN_NAMING_RULES` then refused the gap as built (`GAP_BUILT`), and the row is now `ready` on `plan-proposal-schema.test.ts`. 
| 26 | `package.json`: « 16 MCP tools » | true | `tool-profiles.test.ts`: `ALL_TOOL_NAMES` has length 16 | none |

**Count.**

| Verdict | Rows |
| --- | --- |
| False claims | 6: rows 6, 8, 14, 15, 20 and 21 |
| Unbacked claims | 6: rows 1, 5, 7, 9 and 17 (ready drawn without Spec evidence), and row 16 (a live claim the record does not make). Row 6 is counted above. |
| `next` items without a roadmap entry | 3: rows 10, 11 and 12 |
| Stale anchor | 1: row 18 |
| Hidden gaps | 4: rows 22 to 25 |
| False gaps (something built drawn as a gap or `next`) | 0 |

## 2. What replaces it

- **`docs/diagrams/spec-slice.json`**, the descriptive file. It holds:
  - the twelve practices of the playbook's figure 3, with their columns and pages, and its 17 arrows: 13 that require and 4 that help. Read from the PDF; see section 3.
  - the six stages. Three are Spec's; three are architect-os's and carry no status.
  - one row per capability of Spec's slice. Each row carries a status (`ready`, `gap` or `next`), the practice and page it serves, and its grounds:
    - for `ready`: code with a symbol, plus a test with its exact title and a name that both the test and the code hold;
    - for `ready`, also: the test carries the marker `spec-slice: <id>` (`EVIDENCE_TEST_UNMARKED` otherwise), and the title is declared by an `it(` or `test(` call;
    - for `gap`: the reason, and an absence probe: a file and a name that building the capability would add. Once the name is there, the gap is refused as built (`GAP_BUILT`). This keeps a capability that lands, for example through PR #456 (`PLAN_NAMING_RULES`), from staying drawn as missing.
    - for `next`: a roadmap id.
  - the live run, with what it exercised and what it did not.
- **No coverage is written in the file.** A practice is `covered` when every one of its capabilities is ready, `planned` when none is a gap but one is `next`, and `partial` when one is a gap; the count « R of M built » is computed from the rows. A practice no row cites must say why it is outside the slice, and no practice can be both cited and outside.
- **`scripts/diagrams/`**: `slice-model.mjs` (the reading and its refusals), `svg-kit.mjs`, `flow-view.mjs`, `playbook-view.mjs` (arrows routed on straight segments; an arrow that crosses a practice or runs along another is refused), `readme-block.mjs` and `spec-diagrams.mjs` (the command: `pnpm diagrams` writes, no flag checks).
- **Generated views, never edited by hand:**
  - `docs/diagrams/spec-delivery-flow.svg`: same name, the six stages kept;
  - `docs/diagrams/spec-playbook.svg`: new, figure 3 restricted to Spec's slice, with outside practices drawn grey so that no arrow is dropped;
  - the block of `README.md` between `spec-slice:begin` and `spec-slice:end`: both images and the status table.
- **Tests** (`scripts/diagrams/spec-diagrams.test.mjs`, project `diagrams` of the root vitest config, so `pnpm test` and the gate's `unit` check run them):
  - load-and-schema of the committed file, and a broken copy refused by name for each rule;
  - each kind of lie refused:
    - a gap turned ready;
    - evidence that is missing, unlinked, untitled or outside a vitest project;
    - a `next` without its roadmap id;
    - a practice left unaccounted;
    - a live run that claims a gap;
    - a status word in a title;
  - the figure checked against an independent table of the 17 edges, plus the five entry points;
  - the rendered views follow the file: a gap turned ready draws `ready` and its practice `covered`; a ready row turned gap draws `gap` and its practice `partial`;
  - a ready row turned gap or next while its test still carries the marker `spec-slice: <id>`: refused (`OPEN_STILL_PROVEN`);
  - one badge per capability;
  - the README row status equal to the file's;
  - a hand edit of either SVG or of the README block refused;
  - the typography rule: no status word outside a badge, in either SVG.

## 3. The playbook, read

- **The PDF.** Downloaded from the address architect-os's watch records (`tools/watch/documents/playbook.txt`) into a new empty directory outside every repository, and read only. Its SHA-256 is `af28dce8b85a299b8d99712e84992edbeaeef8efff709534d9c5a96aee88b4cf`, the hash `tools/watch/watch.json` records.
- **Pages read:**
  - p. 2: contents;
  - p. 4–5: figures 1 and 2;
  - p. 8–9: figure 3, rendered with `pdftoppm` and read as an image;
  - in full: p. 11–13 (Capture intent), 15–17 (Requirements and design), 19–21 (Plan mode), 27–29 (Subagents; the play « Parallel sessions and subagents » starts on p. 27), 31–32 (Feedback loop), 34–35 (Evals), 37–39 (PR review);
  - the « Prerequisites » line of every play: p. 12, 15, 19, 23, 25, 28, 31, 34, 37, 40, 44 and 49.
- **Figure 3 as read.** The nodes, columns and arrows match architect-os's reading in §226: thirteen arrows that require and four that help. The five entry points are Capture intent, CLAUDE.md, Plan mode, Feedback loop and Hooks. They are computed from the arrows, never written.
- **Cross-check against the written prerequisites.** Every arrow agrees with the « Prerequisites » line of its play, with two exceptions. The file keeps the figure in both cases:
  - p. 25: Skills says « None required. Having a CLAUDE.md helps », where the figure draws CLAUDE.md → Skills as a required arrow.
  - p. 37: PR review also names « defined subagents », which the figure does not link to PR review.
- **Plays outside figure 3.** Auto mode (p. 21), Parallel sessions (p. 28) and Claude on call (p. 52) are plays the figure does not draw. The view names them in a note, and Spec touches none of them.
- **The lens chosen.** The view shows what Spec delivers to the loop, not how this repository runs its own CI. CLAUDE.md, Skills, Subagents, CI/CD, Hooks and Closing the loop are outside Spec's slice, and the file gives each one its reason.
- **Practices Spec touches:**
  - Capture intent: clarifying questions; the intent artifact is a gap.
  - Requirements & design: scope review, the D5 finding loop, the Define handoff and the advisory codebase graph; organization policy skills are a gap.
  - Plan mode: the hash-bound proposal and the independent review; files and risks are a gap.
  - Feedback loop: rules checked on each draft then retried, and the portable verifier (p. 32: a check that exits non-zero on failure).
  - Not counted under any practice: the multi-judge claim verification and the export write receipts. P. 31 says the feedback loop « should not be confused with a verifier subagent »; the judges are closer to that verifier (p. 29), but Spec emits them as model actions for the host and defines no subagent of the team. So the row cites no practice rather than a wrong one.
  - Evals: a gap, with partial evidence (`bench:real`, `calibrate.mjs`) named in its row.
  - PR review: the review dossier, with the return of verdicts as `next`.

## 4. Three pillars

| Pillar | Done | Planned at a named step | Not applicable, with reason |
| --- | --- | --- | --- |
| Research | The figure was read from the hashed PDF and cross-checked against each play's prerequisites. Every claim in section 1 was checked against code, tests and the external record. One command regenerates every view (`pnpm diagrams`), deterministically: the same bytes twice, LF line ends. | The real-model evals of the prompts (row `model-evals`) are the playbook's Evals practice. They are not built and no step plans them yet. This is named as a gap, not given a date. | No model was called. A model baseline is not applicable to a drawing. |
| Software (SSDLC) | STRIDE below. the tests in project `diagrams`. Stryker run on the six generator files with this project's tests (section 5). | Independent review by a session that did not write this change, then the hosted gate on the pull request. | No dependency added: lockfile, SBOM and pinning unchanged. The generator is outside the gate's mutation perimeter (`delivery-gate.json`, `mutation.production` matches `packages/*/src` and `scripts/gate/gate-lib.mjs`), so it was mutated by a dedicated run (section 5). |
| Operations | The PDF stayed untrusted data in a scratch directory outside the repository and was never executed. The directory is removed at the end of the session. No secret and no key were read. | Nothing. | No human data, no network at run time: the generator reads tracked files and writes three views. |

**STRIDE of what is added:**

- **S (spoofing):** a view that claims to be generated but was drawn by hand. Refused: the committed bytes must equal what the file gives (`staleViews`).
- **T (tampering):** a badge or a coverage flipped in an SVG, or a README row flipped. Refused by the same byte equality. A coverage typed into the file is an unknown key. A `ready` without evidence that exists, carries its test title and links code to test is refused.
- **R (repudiation):** every refusal names its code and where it is (`SLICE_*`, `EVIDENCE_*`, `READY_*`, `NEXT_*`, `GAP_*`, `PRACTICE_*`, `LIVE_RUN_NOT_READY`, `TYPOGRAPHY_STATUS_WORD`, `PLAYBOOK_EDGE_*`, `LAYOUT_*`, `README_BLOCK_MISSING`, `VIEW_STALE`).
- **I (information disclosure):** the views carry only text written in the tracked file. No secret is read.
- **D (denial of service):** not applicable. Work is bounded by the number of rows, practices and arrows; routing tries a closed list of shapes and offsets.
- **E (elevation of privilege):** not applicable. The generator starts no process, and its only writes are the three views, through an injected writer.

## 5. Mutation

- **What the gate's figure covers.** `pnpm gate` mutates only the changed production files its perimeter names (`delivery-gate.json`, `mutation.production`). This change touches none of them, so the gate's figure for this change covers none of the generator's lines.
- **A dedicated Stryker run.** The six generator files (`scripts/diagrams/*.mjs` except the test) were mutated with Stryker 10.1.1, `coverageAnalysis: perTest`, and the `diagrams` vitest project, after the correction pass:

```
pnpm exec stryker run <scratch>/stryker.json
# mutate: scripts/diagrams/*.mjs, !scripts/diagrams/*.test.mjs; vitest configFile: scripts/diagrams/vitest.config.mts
```

| File | Killed | Timeout | Survived | No coverage | Ignored (justified) |
| --- | --- | --- | --- | --- | --- |
| `slice-model.mjs` | 765 | 0 | 1 | 0 | 0 |
| `playbook-view.mjs` | 228 | 0 | 0 | 0 | 4 |
| `flow-view.mjs` | 170 | 0 | 0 | 0 | 0 |
| `svg-kit.mjs` | 106 | 0 | 0 | 0 | 0 |
| `spec-diagrams.mjs` | 69 | 5 | 1 | 5 | 2 |
| `readme-block.mjs` | 50 | 0 | 0 | 0 | 0 |
| **Total** | **1388** | **5** | **2** | **5** | **6** |

  - **The two survivors.**
    - The optional read of a gap probe whose file does not exist (`slice-model.mjs`, line 200).
    - The sort of a directory listing (`spec-diagrams.mjs`, line 43).

    Each now has a test: a probe on a missing file, and a listing whose disk order differs from its sorted order. Stryker was run again on those lines: 13 mutants, 9 killed and 4 timeouts, 0 survived. The suite now has 161 tests.

- **How the mutants are killed.** Most are killed by byte equality: the committed views must equal what the generator gives. The others are killed by the refusal tests and their exact places (`{code, where}`), the route-point tests, the margin and outline tests of the router, and the tests that a title too wide for its place is refused.
- **The five without coverage.** They are in the command's entry block, which runs only in a child process that Stryker cannot instrument. They were played by hand, one at a time, with the `diagrams` project:
  - block emptied: killed;
  - root path emptied: killed;
  - writer emptied: killed;
  - `process.argv` not sliced: killed;
  - logger emptied: killed.

  Played again after the correction pass, with the same results. The test « runs as a command » copies the generator, the slice and the evidence into a temporary directory and runs it with `node`.
- **The ignored ones.** Each sits on a line carrying the repository's form, `// Stryker disable next-line <Mutator>: equivalent: <why>`:
  - `side` and `vertical` compare two centres, which always differ for the shape that uses them;
  - a gutter is never at a practice's centre;
  - a non-segment in the list of drawn arrows overlaps nothing;
  - the entry test is `true` when imported by the test: the command would only check views that the test itself proves current. Played by hand, this mutant survives, as declared. The same comment also makes Stryker ignore the `false` mutant of that line; played by hand, that one is killed.

- **The gate on the final tree.** `pnpm gate` ran twice on this machine, on the tree of the correction pass (`a2d3b262`, the commit before this paragraph).
  - **First run:** red on `perf`. `test-claims.perf.ts`, in the verification package, which this change does not touch, measured a growth exponent of 1.4097 against its ceiling of 1.4.
  - **Second run:** passed.
    - unit: 4118 of 4118 tests;
    - perf: 38 of 38;
    - ci-contract: 266 tests;
    - mutation: « the change touches no production line ».

  The same perf test was red once before, on the first tree, at 1.4117. It is sensitive to the load of the machine, and other sessions' mutation runs were active. It is named for the hosted gate to judge.

## 6. What is not proven

- **What is refused mechanically, and what is left to review.**
  - Refused by the check:
    - a ready row whose code, test, test title (in an `it(` or `test(` call), link or marker is missing;
    - a gap or `next` row whose capability is still marked `spec-slice: <id>` in a test the suite runs, so turning a proven capability into a gap by editing `spec-slice.json` alone is refused;
    - a gap whose probe name has landed;
    - a `next` without its roadmap id;
    - a hand-edited view.
  - Left to review:
    - a gap row created for something that was never marked, which can carry an invented probe;
    - a demotion that also deletes the marker from the test;
    - a probe that names a different symbol from the one the building would really add.

    In each of these cases the diff touches a test or invents a name, and only a reviewer can judge it.

- **That a `ready` row is right about behaviour beyond its named test.** The file proves that the evidence exists, runs in the suite, carries its title and names a symbol the code holds. It does not prove that the test is strong. The gate's mutation testing of the evidence's own production lines is what holds that.
- **That the reading of figure 3 is exact.** It comes from one rendering, read by eye, and agrees with architect-os's independent reading. An arrow that brushes another could be misattributed.
- **That the text fits in every renderer.** It was checked with `rsvg-convert` only. The width bound (`CHAR_EM` = 0.55 of the font size) is a heuristic that held for every text on that rendering.
- **The live-run claims.** They rest on architect-os's record (journal §162 at `35ea1edd`), not on a record in this repository.
- **The test-count claims.** The suite grows by the tests. The counts quoted in `package.json`, `manifest.json`, `.claude-plugin/*.json`, `.bestpractices.json` and the README are not changed here, because PR #456 edits the same files. Its body reports 4054 tests on its branch, while `package.json` quotes 3957. The release workflow runs `pnpm check:docs`, which refuses the drift, and `node scripts/check-doc-claims.mjs --fix` rewrites the counts. That is the release's step (`.github/workflows/release.yml`).
