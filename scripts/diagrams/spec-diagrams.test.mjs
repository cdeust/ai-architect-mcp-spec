/**
 * The views of docs/diagrams/spec-slice.json tell the truth in both directions:
 * nothing is drawn ready that the repository does not show built and tested,
 * nothing built is drawn as a gap, and no view is edited by hand.
 */

import { describe, expect, it } from "vitest";
import path, { dirname, join, resolve, win32, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import {
  FLOW_PATH, PLAYBOOK_PATH, README_PATH, SLICE_PATH, fileRepo, generate, isEntry, main, staleViews,
} from "./spec-diagrams.mjs";
import { entryPractices, markedCapabilities, practiceCoverage, validateSlice, vitestProjects, witnessLine } from "./slice-model.mjs";
import { renderFlow } from "./flow-view.mjs";
import { layout, onBoundary, pathConflict, renderPlaybook, routeEdges } from "./playbook-view.mjs";
import { BEGIN, END, markdownText, renderReadmeBlock, withReadmeBlock } from "./readme-block.mjs";
import { badge, esc, fit, textWidth, wrap } from "./svg-kit.mjs";

// Vitest returns absolute module IDs with slash separators. Only convert the
// native separator; on POSIX a backslash is an ordinary filename character.
function collectionId(root, relative, paths = path) {
  return paths.resolve(root, relative).split(paths.sep).join("/");
}

/** First establish uniqueness in the collector, including modes our static evidence grammar refuses. */
function uniquelyCollected(rows, file, title, line) {
  const matches = rows.filter(row => row.file === file && (row.name === title || row.name.endsWith(" > " + title)));
  return matches.length === 1 && matches[0].location?.line === line;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = fileRepo(ROOT);
const SLICE = JSON.parse(REPO.read(SLICE_PATH));

const copy = () => structuredClone(SLICE);
const cap = (slice, id) => slice.capabilities.find((each) => each.id === id);
/** The repository with some files replaced (a string) or removed (undefined). */
const overlay = (files) => ({ read: (path) => (path in files ? files[path] : REPO.read(path)), list: (dir) => REPO.list(dir) });
/** The marker a test carries for the capability `id`, built so this file carries none itself. */
const vitestImports = 'import { describe, it, test } from "vitest";\n';
const mark = (id) => ["spec-slice", id].join(": ");
const codes = (slice, repo = REPO) => validateSlice(slice, repo).map((error) => error.code);

// Figure 3 of the playbook (p. 9, "The play dependency graph"), read from the PDF
// whose SHA-256 the slice records, and cross-checked against each play's
// "Prerequisites" (p. 12, 15, 19, 23, 25, 28, 31, 34, 37, 40, 44, 49), which
// agree but on two points the figure is kept for (p. 25, p. 37; see the audit).
// Written here, independently of the file, so a file that redraws it is refused.
const FIGURE_PRACTICES = [
  ["capture-intent", "Plan"], ["requirements-design", "Design"], ["skills", "Build"], ["claude-md", "Build"],
  ["subagents", "Build"], ["plan-mode", "Build"], ["evals", "Test"], ["feedback-loop", "Test"],
  ["pr-review", "Deploy"], ["ci-cd", "Deploy"], ["hooks", "Deploy"], ["closing-the-loop", "Maintain"],
];
const FIGURE_EDGES = [
  "capture-intent>requirements-design requires", "capture-intent>closing-the-loop requires",
  "skills>requirements-design requires", "claude-md>skills requires", "claude-md>subagents requires",
  "claude-md>evals requires", "claude-md>pr-review requires", "feedback-loop>evals requires",
  "pr-review>ci-cd requires", "pr-review>closing-the-loop requires", "hooks>ci-cd requires",
  "hooks>closing-the-loop requires", "ci-cd>closing-the-loop requires", "skills>pr-review helps",
  "feedback-loop>subagents helps", "requirements-design>plan-mode helps", "claude-md>plan-mode helps",
];

describe("the committed slice", () => {
  it("holds, and every view equals what it gives", () => {
    const { errors, views } = generate(REPO);
    expect(errors).toEqual([]);
    expect([...views.keys()]).toEqual([FLOW_PATH, PLAYBOOK_PATH, README_PATH]);
    expect(staleViews(REPO, views)).toEqual([]);
  });

  it("draws the playbook's figure 3 as read from the PDF, no edge added or dropped", () => {
    expect(SLICE.practices.map((p) => [p.id, p.column])).toEqual(FIGURE_PRACTICES);
    expect(SLICE.edges.map((e) => `${e.from}>${e.to} ${e.kind}`).sort()).toEqual([...FIGURE_EDGES].sort());
    expect([...entryPractices(SLICE)].sort()).toEqual(["capture-intent", "claude-md", "feedback-loop", "hooks", "plan-mode"]);
  });

  it("finds the tests only in the projects the root vitest config runs", () => {
    expect(vitestProjects(REPO)).toContain("scripts/diagrams");
    expect(vitestProjects(REPO)).toContain("packages/orchestration");
    expect(vitestProjects(overlay({ "vitest.config.mts": undefined }))).toEqual([]);
  });
});

const HEX40 = "a".repeat(40);
const HEX64 = "a".repeat(64);

describe("a broken copy of the slice is refused by name and place", () => {
  const cases = [
    ["an unknown top key", (s) => { s.extra = 1; }, "SLICE_UNKNOWN_KEY", "slice.extra"],
    ["a coverage typed by hand", (s) => { cap(s, "plan-review").coverage = "covered"; }, "SLICE_UNKNOWN_KEY", "capabilities[12].coverage"],
    ["a status outside the list", (s) => { cap(s, "plan-review").status = "done"; }, "SLICE_BAD_STATUS", "capabilities[12]"],
    ["another version", (s) => { s.version = 2; }, "SLICE_BAD_VERSION", "version"],
    ["practices that are not a list", (s) => { s.practices = {}; }, "SLICE_NOT_LIST", "practices"],
    ["live runs that are not a list", (s) => { s.live_runs = null; }, "SLICE_NOT_LIST", "live_runs"],
    ["a null playbook", (s) => { s.playbook = null; }, "SLICE_NOT_OBJECT", "playbook"],
    ["a playbook that is a string", (s) => { s.playbook = "x"; }, "SLICE_NOT_OBJECT", "playbook"],
    ["a null practice", (s) => { s.practices.push(null); }, "SLICE_NOT_OBJECT", "practices[12]"],
    ["a null edge", (s) => { s.edges.push(null); }, "SLICE_NOT_OBJECT", "edges[17]"],
    ["a null stage", (s) => { s.stages.push(null); }, "SLICE_NOT_OBJECT", "stages[6]"],
    ["a null architect-os", (s) => { s.architect_os = null; }, "SLICE_NOT_OBJECT", "architect_os"],
    ["a null capability", (s) => { s.capabilities.push(null); }, "SLICE_NOT_OBJECT", `capabilities[${SLICE.capabilities.length}]`],
    ["a capability that is a list", (s) => { s.capabilities.push([]); }, "SLICE_NOT_OBJECT", `capabilities[${SLICE.capabilities.length}]`],
    ["a null code entry", (s) => { cap(s, "plan-review").code.push(null); }, "SLICE_NOT_OBJECT", "capabilities[12].code[1]"],
    ["a null test entry", (s) => { cap(s, "plan-review").tests.push(null); }, "SLICE_NOT_OBJECT", "capabilities[12].tests[1]"],
    ["a null absence probe", (s) => { s.capabilities.push({ id: "synthetic-gap", stage: "verify", title: "Synthetic missing capability", status: "gap", practice: "evals", page: 34, gap: "missing", absent: [null] }); }, "SLICE_NOT_OBJECT", `capabilities[${SLICE.capabilities.length}].absent[0]`],
    ["a null live run", (s) => { s.live_runs.push(null); }, "SLICE_NOT_OBJECT", "live_runs[2]"],
    ["a null live record", (s) => { s.live_runs[0].record = null; }, "SLICE_NOT_OBJECT", "live_runs[0].record"],
    ["a playbook hash that is not SHA-256", (s) => { s.playbook.sha256 = "af28"; }, "SLICE_BAD_SHA256", "playbook.sha256"],
    ["a playbook hash with a prefix", (s) => { s.playbook.sha256 = `x${HEX64}`; }, "SLICE_BAD_SHA256", "playbook.sha256"],
    ["a playbook hash with a suffix", (s) => { s.playbook.sha256 = `${HEX64}x`; }, "SLICE_BAD_SHA256", "playbook.sha256"],
    ["a playbook without its title", (s) => { s.playbook.title = " "; }, "SLICE_MISSING_TEXT", "playbook.title"],
    ["a column the figure lacks", (s) => { s.practices[0].column = "Ops"; }, "SLICE_BAD_COLUMN", "practices[0]"],
    ["a row below the figure", (s) => { s.practices[0].row = 4; }, "SLICE_BAD_ROW", "practices[0]"],
    ["a negative row", (s) => { s.practices[0].row = -1; }, "SLICE_BAD_ROW", "practices[0]"],
    ["a row that is not whole", (s) => { s.practices[0].row = 0.5; }, "SLICE_BAD_ROW", "practices[0]"],
    ["pages in reverse", (s) => { s.practices[0].pages = [13, 11]; }, "SLICE_BAD_PAGES", "practices[0]"],
    ["a page past the PDF", (s) => { s.practices[0].pages = [50, 55]; }, "SLICE_BAD_PAGES", "practices[0]"],
    ["a page zero", (s) => { s.practices[0].pages = [0, 3]; }, "SLICE_BAD_PAGES", "practices[0]"],
    ["three pages", (s) => { s.practices[0].pages = [11, 12, 13]; }, "SLICE_BAD_PAGES", "practices[0]"],
    ["pages that are not a list", (s) => { s.practices[0].pages = "11-13"; }, "SLICE_BAD_PAGES", "practices[0]"],
    ["a last page that is not whole", (s) => { s.practices[0].pages = [11, 12.5]; }, "SLICE_BAD_PAGES", "practices[0]"],
    ["a first page that is not whole", (s) => { s.practices[0].pages = [10.5, 12]; }, "SLICE_BAD_PAGES", "practices[0]"],
    ["a practice without a title", (s) => { s.practices[0].title = ""; }, "SLICE_MISSING_TEXT", "practices[0]"],
    ["an empty outside reason", (s) => { s.practices[2].outside = ""; }, "SLICE_MISSING_TEXT", "practices[2].outside"],
    ["an edge to an unknown practice", (s) => { s.edges[0].to = "ship-it"; }, "SLICE_UNKNOWN_PRACTICE", "edges[0]"],
    ["an edge from an unknown practice", (s) => { s.edges[0].from = "ship-it"; }, "SLICE_UNKNOWN_PRACTICE", "edges[0]"],
    ["an edge to itself", (s) => { s.edges[0].to = s.edges[0].from; }, "SLICE_SELF_EDGE", "edges[0]"],
    ["an edge of another kind", (s) => { s.edges[0].kind = "maybe"; }, "SLICE_BAD_EDGE_KIND", "edges[0]"],
    ["an edge of an unknown shape", (s) => { s.edges[0].route = "curve"; }, "SLICE_BAD_ROUTE", "edges[0]"],
    ["an edge offset past the bound", (s) => { s.edges[0].offset = 21; }, "SLICE_BAD_ROUTE", "edges[0]"],
    ["an edge offset below the bound", (s) => { s.edges[0].offset = -21; }, "SLICE_BAD_ROUTE", "edges[0]"],
    ["an edge offset that is not whole", (s) => { s.edges[0].offset = 1.5; }, "SLICE_BAD_ROUTE", "edges[0]"],
    ["an edge drawn twice", (s) => { s.edges.push({ ...s.edges[0] }); }, "SLICE_DUPLICATE_EDGE", "edges[17]"],
    ["a capability listed twice", (s) => { s.capabilities.push({ ...cap(s, "intent-artifact") }); }, "SLICE_DUPLICATE_ID", "capabilities:intent-artifact"],
    ["a practice listed twice", (s) => { s.practices.push({ ...s.practices[2] }); }, "SLICE_DUPLICATE_ID", "practices:skills"],
    ["a stage listed twice", (s) => { s.stages[5].id = "approve"; }, "SLICE_DUPLICATE_ID", "stages:approve"],
    ["stages out of order", (s) => { s.stages[1].number = 3; }, "SLICE_STAGE_ORDER", "stages[1]"],
    ["a stage of a third owner", (s) => { s.stages[0].owner = "other"; }, "SLICE_BAD_OWNER", "stages[0]"],
    ["a stage with one line", (s) => { s.stages[0].text = ["one"]; }, "SLICE_MISSING_TEXT", "stages[0]"],
    ["a stage with a blank line", (s) => { s.stages[0].text = ["one", ""]; }, "SLICE_MISSING_TEXT", "stages[0]"],
    ["a stage without a title", (s) => { s.stages[0].title = ""; }, "SLICE_MISSING_TEXT", "stages[0]"],
    ["a stage whose text is not a list", (s) => { s.stages[0].text = "one two"; }, "SLICE_MISSING_TEXT", "stages[0]"],
    ["a short architect-os commit", (s) => { s.architect_os.commit = "35ea1edd"; }, "SLICE_BAD_COMMIT", "architect_os.commit"],
    ["an architect-os commit with a prefix", (s) => { s.architect_os.commit = `x${HEX40}`; }, "SLICE_BAD_COMMIT", "architect_os.commit"],
    ["an architect-os commit with a suffix", (s) => { s.architect_os.commit = `${HEX40}x`; }, "SLICE_BAD_COMMIT", "architect_os.commit"],
    ["architect-os without its note", (s) => { s.architect_os.note = ""; }, "SLICE_MISSING_TEXT", "architect_os"],
    ["architect-os without its repository", (s) => { s.architect_os.repository = ""; }, "SLICE_MISSING_TEXT", "architect_os"],
    ["a capability without a title", (s) => { cap(s, "plan-review").title = ""; }, "SLICE_MISSING_TEXT", "capabilities[12]"],
    ["a capability without an id", (s) => { cap(s, "plan-review").id = ""; }, "SLICE_MISSING_TEXT", "capabilities[12]"],
    ["a capability id with a quote", (s) => { cap(s, "plan-review").id = 'plan"review'; }, "SLICE_BAD_ID", "capabilities[12]"],
    ["a capability id with a trailing dash", (s) => { cap(s, "plan-review").id = "plan-"; }, "SLICE_BAD_ID", "capabilities[12]"],
    ["a capability id in capitals", (s) => { cap(s, "plan-review").id = "Plan-review"; }, "SLICE_BAD_ID", "capabilities[12]"],
    ["a code path with a parenthesis", (s) => { cap(s, "plan-review").code[0].path = "a)b.ts"; }, "SLICE_BAD_PATH", "capabilities[12].code[0]"],
    ["a test path with a space", (s) => { cap(s, "plan-review").tests[0].path = "a b.test.ts"; }, "SLICE_BAD_PATH", "capabilities[12].tests[0]"],
    ["a code path with a prefix outside the set", (s) => { cap(s, "plan-review").code[0].path = " packages/x.ts"; }, "SLICE_BAD_PATH", "capabilities[12].code[0]"],
    ["a code path with a suffix outside the set", (s) => { cap(s, "plan-review").code[0].path = "packages/x.ts)"; }, "SLICE_BAD_PATH", "capabilities[12].code[0]"],
    ["a roadmap id that is not an id", (s) => { cap(s, "verdict-return-host").roadmap = "**P-1**"; }, "NEXT_WITHOUT_ROADMAP", "capabilities[17]"],
    ["a roadmap id with a suffix", (s) => { cap(s, "verdict-return-host").roadmap = "P-1x"; }, "NEXT_WITHOUT_ROADMAP", "capabilities[17]"],
  ];
  it.each(cases)("%s", (_name, breakIt, code, where) => {
    const slice = copy();
    breakIt(slice);
    expect(validateSlice(slice, REPO)).toContainEqual({ code, where });
  });

  it("reports every reason, not the first", () => {
    const slice = copy();
    slice.version = 2;
    cap(slice, "plan-review").page = 99;
    expect(codes(slice)).toEqual(["SLICE_BAD_VERSION", "SLICE_PAGE_OUTSIDE_PRACTICE"]);
  });

  it("refuses a slice that is not an object, and nothing else", () => {
    expect(validateSlice(null, REPO)).toEqual([{ code: "SLICE_NOT_OBJECT", where: "slice" }]);
    expect(validateSlice([], REPO)).toEqual([{ code: "SLICE_NOT_OBJECT", where: "slice" }]);
  });

  it("accepts the first and last pages of the PDF, and a page at either end of its practice", () => {
    const slice = copy();
    slice.practices[2].pages = [1, 1];
    slice.practices[3].pages = [54, 54];
    cap(slice, "plan-review").page = 21;
    cap(slice, "plan-proposal").page = 19;
    slice.edges[0].offset = 20;
    slice.edges[2].offset = -20;
    expect(codes(slice)).toEqual([]);
  });
});

describe("a lie in the slice is refused", () => {
  const ready = (s) => cap(s, "plan-review");
  const syntheticGap = (s) => {
    const c = {
      id: "synthetic-gap", stage: "verify", title: "Synthetic missing capability", status: "gap",
      practice: "evals", page: 34, gap: "missing",
      absent: [{ path: "ci.json", symbol: "never_written_here" }],
    };
    s.capabilities.push(c);
    return c;
  };
  const GAP_AT = `capabilities[${SLICE.capabilities.length}]`;
  const lies = [
    ["a gap drawn ready with no evidence", (s) => { const c = syntheticGap(s); c.status = "ready"; delete c.gap; delete c.absent; }, "READY_WITHOUT_EVIDENCE", GAP_AT],
    ["a ready capability with code but no test", (s) => { ready(s).tests = []; }, "READY_WITHOUT_EVIDENCE", "capabilities[12]"],
    ["a ready capability with no code", (s) => { ready(s).code = []; }, "READY_WITHOUT_EVIDENCE", "capabilities[12]"],
    ["a ready capability with tests that are not a list", (s) => { ready(s).tests = {}; }, "READY_WITHOUT_EVIDENCE", "capabilities[12]"],
    ["a ready capability with a test but no code", (s) => { delete ready(s).code; }, "READY_WITHOUT_EVIDENCE", "capabilities[12]"],
    ["a ready capability that keeps a gap reason", (s) => { ready(s).gap = "still open"; }, "READY_WITH_OPEN_ITEM", "capabilities[12]"],
    ["a ready capability that keeps a roadmap entry", (s) => { ready(s).roadmap = "P-1"; }, "READY_WITH_OPEN_ITEM", "capabilities[12]"],
    ["a ready capability that keeps an absence probe", (s) => { ready(s).absent = []; }, "READY_WITH_OPEN_ITEM", "capabilities[12]"],
    ["code that does not exist", (s) => { ready(s).code[0].path = "packages/orchestration/src/nowhere.ts"; }, "EVIDENCE_MISSING_FILE", "capabilities[12].code[0]:packages/orchestration/src/nowhere.ts"],
    ["a symbol the code lacks", (s) => { ready(s).code[0].symbol = "reviewPlanNowhere"; }, "EVIDENCE_SYMBOL_ABSENT", "capabilities[12].code[0]:reviewPlanNowhere"],
    ["a blank symbol", (s) => { ready(s).code[0].symbol = " "; }, "EVIDENCE_SYMBOL_ABSENT", "capabilities[12].code[0]: "],
    ["a test that does not exist", (s) => { ready(s).tests[0].path = "packages/orchestration/src/__tests__/nowhere.test.ts"; }, "EVIDENCE_MISSING_FILE", "capabilities[12].tests[0]:packages/orchestration/src/__tests__/nowhere.test.ts"],
    ["a test title the file lacks", (s) => { ready(s).tests[0].title = "proves everything"; }, "EVIDENCE_TEST_TITLE_ABSENT", "capabilities[12].tests[0]:proves everything"],
    ["a test that names nothing the code holds", (s) => { ready(s).tests[0].mentions = "describe"; }, "EVIDENCE_TEST_UNLINKED", "capabilities[12].tests[0]:describe"],
    ["a test that does not name the code's symbol", (s) => { ready(s).tests[0].mentions = "export function"; }, "EVIDENCE_TEST_UNLINKED", "capabilities[12].tests[0]:export function"],
    ["a test with no link named", (s) => { ready(s).tests[0].mentions = ""; }, "EVIDENCE_TEST_UNLINKED", "capabilities[12].tests[0]:"],
    ["a package file that is not a test", (s) => { ready(s).tests[0].path = "packages/orchestration/vitest.config.ts"; }, "EVIDENCE_TEST_NOT_RUN", "capabilities[12].tests[0]:packages/orchestration/vitest.config.ts"],
    ["a source file under src that is not a test", (s) => { ready(s).tests[0].path = "packages/orchestration/src/reviewed-plan.ts"; }, "EVIDENCE_TEST_NOT_RUN", "capabilities[12].tests[0]:packages/orchestration/src/reviewed-plan.ts"],
    ["a script test of a project the config does not list", (s) => { ready(s).tests[0].path = "scripts/plugin-launcher.test.mjs"; }, "EVIDENCE_TEST_NOT_RUN", "capabilities[12].tests[0]:scripts/plugin-launcher.test.mjs"],
    ["a script of a listed project that is not a test", (s) => { ready(s).tests[0].path = "scripts/gate/gate-lib.mjs"; }, "EVIDENCE_TEST_NOT_RUN", "capabilities[12].tests[0]:scripts/gate/gate-lib.mjs"],
    ["a next item with no roadmap id", (s) => { delete cap(s, "verdict-return-host").roadmap; }, "NEXT_WITHOUT_ROADMAP", "capabilities[17]"],
    ["a next item the roadmap does not hold", (s) => { cap(s, "verdict-return-host").roadmap = "P-99"; }, "NEXT_WITHOUT_ROADMAP", "capabilities[17]"],
    ["a next item with a gap reason", (s) => { cap(s, "verdict-return-host").gap = "open"; }, "NEXT_WITH_GAP", "capabilities[17]"],
    ["a next item with an absence probe", (s) => { cap(s, "verdict-return-host").absent = []; }, "NEXT_WITH_GAP", "capabilities[17]"],
    ["a next item with code", (s) => { cap(s, "verdict-return-host").code = []; }, "OPEN_WITH_EVIDENCE", "capabilities[17]"],
    ["a gap with tests", (s) => { syntheticGap(s).tests = []; }, "OPEN_WITH_EVIDENCE", GAP_AT],
    ["a gap without a reason", (s) => { syntheticGap(s).gap = " "; }, "GAP_WITHOUT_REASON", GAP_AT],
    ["a gap with a roadmap entry", (s) => { syntheticGap(s).roadmap = "P-1"; }, "GAP_WITH_ROADMAP", GAP_AT],
    ["a gap with no absence probe", (s) => { delete syntheticGap(s).absent; }, "GAP_WITHOUT_PROBE", GAP_AT],
    ["a gap with an empty absence probe", (s) => { syntheticGap(s).absent = []; }, "GAP_WITHOUT_PROBE", GAP_AT],
    ["a gap whose probe names nothing", (s) => { syntheticGap(s).absent[0].symbol = ""; }, "SLICE_MISSING_TEXT", `${GAP_AT}.absent[0]`],
    ["a gap whose probe has no path", (s) => { syntheticGap(s).absent[0].path = ""; }, "SLICE_MISSING_TEXT", `${GAP_AT}.absent[0]`],
    ["a gap whose probe has an unknown key", (s) => { syntheticGap(s).absent[0].glob = "*"; }, "SLICE_UNKNOWN_KEY", `${GAP_AT}.absent[0].glob`],
    ["a gap that is built", (s) => { syntheticGap(s).absent.push({ path: "packages/orchestration/src/reviewed-plan.ts", symbol: "reviewPlan" }); }, "GAP_BUILT", `${GAP_AT}.absent[1]:reviewPlan`],
    ["a practice neither cited nor set outside", (s) => { delete s.practices[2].outside; }, "PRACTICE_UNACCOUNTED", "skills"],
    ["a practice without an id, uncited", (s) => { delete s.practices[2].id; delete s.practices[2].outside; }, "PRACTICE_UNACCOUNTED", undefined],
    ["a cited practice set outside", (s) => { s.practices[0].outside = "not ours"; }, "PRACTICE_CITED_AND_OUTSIDE", "capture-intent"],
    ["a capability on an architect-os stage", (s) => { ready(s).stage = "deliver"; }, "CAPABILITY_OUTSIDE_SPEC", "capabilities[12]"],
    ["a page past its practice", (s) => { ready(s).page = 22; }, "SLICE_PAGE_OUTSIDE_PRACTICE", "capabilities[12]"],
    ["a page below its practice", (s) => { ready(s).page = 18; }, "SLICE_PAGE_OUTSIDE_PRACTICE", "capabilities[12]"],
    ["a practice without a page", (s) => { delete ready(s).page; }, "SLICE_PAGE_OUTSIDE_PRACTICE", "capabilities[12]"],
    ["a page without a practice", (s) => { delete ready(s).practice; }, "SLICE_UNKNOWN_PRACTICE", "capabilities[12]"],
    ["a practice the figure lacks", (s) => { ready(s).practice = "ship-it"; }, "SLICE_UNKNOWN_PRACTICE", "capabilities[12]"],
    ["a live run that exercised a gap", (s) => { syntheticGap(s); s.live_runs[0].exercised.push("synthetic-gap"); }, "LIVE_RUN_NOT_READY", "live_runs[0]:synthetic-gap"],
    ["a live run whose exercised is not a list", (s) => { s.live_runs[0].exercised = "plan-review"; }, "SLICE_NOT_LIST", "live_runs[0].exercised"],
    ["a live run with a short record commit", (s) => { s.live_runs[0].record.commit = "35ea1edd"; }, "SLICE_BAD_COMMIT", "live_runs[0].record.commit"],
    ["a live record commit with a prefix", (s) => { s.live_runs[0].record.commit = `x${HEX40}`; }, "SLICE_BAD_COMMIT", "live_runs[0].record.commit"],
    ["a live record commit with a suffix", (s) => { s.live_runs[0].record.commit = `${HEX40}x`; }, "SLICE_BAD_COMMIT", "live_runs[0].record.commit"],
    ["a live run with a short Spec commit", (s) => { s.live_runs[0].spec_commit = "013204a3"; }, "SLICE_BAD_COMMIT", "live_runs[0].spec_commit"],
    ["a Spec commit with a prefix", (s) => { s.live_runs[0].spec_commit = `x${HEX40}`; }, "SLICE_BAD_COMMIT", "live_runs[0].spec_commit"],
    ["a Spec commit with a suffix", (s) => { s.live_runs[0].spec_commit = `${HEX40}x`; }, "SLICE_BAD_COMMIT", "live_runs[0].spec_commit"],
    ["a live run that does not say what it left out", (s) => { s.live_runs[0].not_exercised = ""; }, "SLICE_MISSING_TEXT", "live_runs[0].not_exercised"],
    ["a live run record with an unknown key", (s) => { s.live_runs[0].record.url = "x"; }, "SLICE_UNKNOWN_KEY", "live_runs[0].record.url"],
    ["a status word in a title", (s) => { ready(s).title = "Plan review, Ready"; }, "TYPOGRAPHY_STATUS_WORD", "capabilities[12]"],
  ];
  it.each(lies)("%s", (_name, lie, code, where) => {
    const slice = copy();
    lie(slice);
    expect(validateSlice(slice, REPO)).toContainEqual({ code, where });
  });

  it("refuses a ready capability turned into a gap while its test still proves it", () => {
    const slice = copy();
    const demoted = cap(slice, "write-receipts");
    const test = demoted.tests[0].path;
    Object.assign(demoted, { status: "gap", gap: "said missing", absent: [{ path: "packages/core/src/index.ts", symbol: "never_written_here" }] });
    delete demoted.code;
    delete demoted.tests;
    expect(validateSlice(slice, REPO)).toEqual([{ code: "OPEN_STILL_PROVEN", where: `capabilities[14]:${mark("write-receipts")}` }]);
    Object.assign(demoted, { status: "next", roadmap: "P-1" });
    delete demoted.gap;
    delete demoted.absent;
    expect(codes(slice)).toEqual(["OPEN_STILL_PROVEN"]);
    const unmarked = REPO.read(test).replace(mark("write-receipts"), "no marker");
    expect(codes(slice, overlay({ [test]: unmarked }))).toEqual([]);
  });

  it("refuses a ready capability whose test does not carry its marker", () => {
    const test = cap(SLICE, "write-receipts").tests[0].path;
    const unmarked = REPO.read(test).replace(mark("write-receipts"), "no marker");
    expect(validateSlice(SLICE, overlay({ [test]: unmarked }))).toEqual([
      { code: "EVIDENCE_TEST_UNMARKED", where: `capabilities[14].tests[0]:write-receipts` },
    ]);
  });

  it("reads markers only in the tests the suite runs", () => {
    const files = {
      "vitest.config.mts": '"./scripts/x/vitest.config.mts" "./packages/p/vitest.config.ts"',
      "scripts/x/a.test.mjs": vitestImports + `// ${mark("one")} ${mark("two")}\nit("case", () => {});`,
      "scripts/x/b.mjs": vitestImports + `// ${mark("three")}\nit("case", () => {});`,
      "packages/p/src/c.test.ts": vitestImports + `// ${mark("four")}\nit("case", () => {});`,
      "packages/p/d.test.ts": vitestImports + `// ${mark("five")}\nit("case", () => {});`,
      "scripts/y/e.test.mjs": vitestImports + `// ${mark("six")}\nit("case", () => {});`,
    };
    const repo = { read: (path) => files[path], list: (dir) => Object.keys(files).filter((path) => path.startsWith(`${dir}/`)) };
    expect([...markedCapabilities(repo, vitestProjects(repo))].sort()).toEqual(["four", "one", "two"]);
  });

  it("accepts a gap whose probe names a file that does not exist yet", () => {
    const slice = copy();
    slice.capabilities.push({
      id: "synthetic-gap", stage: "verify", title: "Synthetic missing capability", status: "gap",
      practice: "evals", page: 34, gap: "missing",
      absent: [{ path: ".github/workflows/not-yet.yml", symbol: "claude" }],
    });
    expect(codes(slice)).toEqual([]);
  });

  it("refuses a gap once its probe's name lands in the repository", () => {
    const slice = copy();
    const probe = { path: "ci.json", symbol: "never_written_here" };
    slice.capabilities.push({
      id: "synthetic-gap", stage: "verify", title: "Synthetic missing capability", status: "gap",
      practice: "evals", page: 34, gap: "missing", absent: [probe],
    });
    const landed = `${REPO.read(probe.path)}\nexport const ${probe.symbol} = {};\n`;
    expect(validateSlice(slice, overlay({ [probe.path]: landed }))).toEqual([
      { code: "GAP_BUILT", where: `capabilities[${SLICE.capabilities.length}].absent[0]:${probe.symbol}` },
    ]);
  });

  it("accepts a test in a listed scripts project, and one whose code has two files", () => {
    const slice = copy();
    const entry = ready(slice).tests[0];
    const fake = vitestImports + `// ${mark("plan-review")}\nit("${entry.title}", () => ${entry.mentions});`;
    entry.path = "scripts/gate/fake.test.mjs";
    ready(slice).code.unshift({ path: "packages/orchestration/src/verified-plan.ts", symbol: "buildVerifiedPlan" });
    expect(codes(slice, overlay({ "scripts/gate/fake.test.mjs": fake }))).toEqual([]);
    entry.path = "packages/orchestration/fake.test.ts";
    expect(codes(slice, overlay({ "packages/orchestration/fake.test.ts": fake }))).toEqual(["EVIDENCE_TEST_NOT_RUN"]);
  });

  it("refuses a ready capability whose test was renamed in the repository", () => {
    const path = cap(SLICE, "plan-review").tests[0].path;
    const renamed = REPO.read(path).replace(cap(SLICE, "plan-review").tests[0].title, "something else");
    expect(codes(SLICE, overlay({ [path]: renamed }))).toEqual(["EVIDENCE_TEST_TITLE_ABSENT"]);
  });

  it("matches the collector's Windows and POSIX file identities without conflating neighbours", () => {
    const witness = "src/witness.test.ts";
    expect(collectionId("X:\\work\\spec", witness, win32)).toBe("X:/work/spec/src/witness.test.ts");
    expect(collectionId("X:\\work\\spec", "other/witness.test.ts", win32)).not.toBe("X:/work/spec/src/witness.test.ts");
    expect(collectionId("/work/spec", witness, posix)).toBe("/work/spec/src/witness.test.ts");
    expect(collectionId("/work/spec", "src\\witness.test.ts", posix)).not.toBe("/work/spec/src/witness.test.ts");
  });

  it("binds every ready witness to the exact file and line Vitest statically collects", () => {
    const witnesses = SLICE.capabilities.flatMap(c => c.tests ?? []);
    const paths = [...new Set(witnesses.map(t => t.path))];
    const cli = join(dirname(fileURLToPath(import.meta.resolve("vitest/package.json"))), "vitest.mjs");
    // list with staticParse does not execute the cited test files.
    const rows = JSON.parse(execFileSync(process.execPath, [cli, "list", ...paths, "--staticParse", "--json"],
      { cwd: ROOT, encoding: "utf8" }));
    for (const { path, title } of witnesses) {
      const line = witnessLine(path, REPO.read(path), title);
      expect(uniquelyCollected(rows, collectionId(ROOT, path), title, line), path + ":" + title).toBe(true);
    }
  });

  it("will not bind markers in prose, inactive suites or sibling test bodies", () => {
    const entry = cap(SLICE, "plan-review").tests[0];
    const title = JSON.stringify(entry.title);
    const marker = "// " + mark("plan-review");
    const witness = `it(${title}, () => expect(${entry.mentions}).toBeDefined());`;
    const cases = [
      [`${witness}\n${marker}`, "EVIDENCE_TEST_UNMARKED"],
      [`describe.skip("later", () => {\n${marker}\n${witness} });`, "EVIDENCE_TEST_TITLE_ABSENT"],
      [`${marker}\n${witness}\n${witness}`, "EVIDENCE_TEST_TITLE_ABSENT"],
      [`${marker}\nit(${title}, () => { /* ${entry.mentions} */ });\nit("other", () => ${entry.mentions});`, "EVIDENCE_TEST_UNLINKED"],
    ];
    for (const [source, error] of cases) expect(codes(SLICE, overlay({ [entry.path]: vitestImports + source }))).toContain(error);
  });

  it("recognizes only real named value imports, not type-only, default or namespace imports", () => {
    const title = "nominal";
    function line(imports, registrar = "proof") {
      const source = `${imports}\n${registrar}("nominal", () => {});`;
      return witnessLine("nominal.test.ts", source, title);
    }
    expect(line('import { it as proof } from "vitest";')).toBe(2);
    expect(line('import { type it as proof } from "vitest";')).toBeUndefined();
    expect(line('import type { it as proof } from "vitest";')).toBeUndefined();
    expect(line('import proof from "vitest";')).toBeUndefined();
    expect(line('import * as proof from "vitest";')).toBeUndefined();
    expect(line('import { expect as proof } from "vitest";')).toBeUndefined();
  });

  it("distinguishes a same-named local helper from a case actually registered with Vitest", () => {
    const entry = cap(SLICE, "plan-review").tests[0];
    const local = 'import {test, expect} from "vitest";\nconst it = () => {};\n' +
      `// ${mark("plan-review")}\nit(${JSON.stringify(entry.title)}, () => expect(${entry.mentions}).toBeDefined());\n` +
      'test("genuine registration", () => expect(1).toBe(1));\n' +
      'test.concurrent("genuine registration", () => expect(2).toBe(2));';
    expect(codes(SLICE, overlay({ [entry.path]: local }))).toContain("EVIDENCE_TEST_TITLE_ABSENT");
    const dir = mkdtempSync(join(tmpdir(), "spec-registration-"));
    try {
      symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "junction");
      const file = join(dir, "registration.test.mjs");
      writeFileSync(file, local);
      const cli = join(dirname(fileURLToPath(import.meta.resolve("vitest/package.json"))), "vitest.mjs");
      // Runtime collection of this single synthetic file only (no repository tests or application code).
      const rows = JSON.parse(execFileSync(process.execPath, [cli, "list", "registration.test.mjs", "--no-staticParse", "--includeTaskLocation", "--json"],
        { cwd: dir, encoding: "utf8" }));
      expect(rows.map(row => row.name)).toEqual(["genuine registration", "genuine registration"]);
      expect(uniquelyCollected(rows, rows[0].file, rows[0].name, rows[0].location.line)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    const test = `// ${mark("plan-review")}\nit(${JSON.stringify(entry.title)}, () => ${entry.mentions});`;
    const shadowed = vitestImports + `describe("suite", () => { const { it } = { it: () => {} };\n${test} });`;
    expect(codes(SLICE, overlay({ [entry.path]: shadowed }))).toContain("EVIDENCE_TEST_TITLE_ABSENT");
  });

  it("accepts a test title in single quotes, and refuses one that only appears as prose", () => {
    const entry = cap(SLICE, "plan-review").tests[0];
    const text = REPO.read(entry.path);
    const single = text.replace(`("${entry.title}"`, `('${entry.title}'`);
    expect(codes(SLICE, overlay({ [entry.path]: single }))).toEqual([]);
    const prose = text.replace(`("${entry.title}"`, `(\`${entry.title}\``);
    expect(codes(SLICE, overlay({ [entry.path]: prose }))).toEqual(["EVIDENCE_TEST_TITLE_ABSENT"]);
    const described = text.replace(`it("${entry.title}"`, `describe("${entry.title}"`);
    expect(codes(SLICE, overlay({ [entry.path]: described }))).toEqual(["EVIDENCE_TEST_TITLE_ABSENT"]);
    const tested = 'import { test } from "vitest";\n' + text.replace(`it("${entry.title}"`, `test('${entry.title}'`);
    expect(codes(SLICE, overlay({ [entry.path]: tested }))).toEqual([]);
  });

  it("refuses a ready capability whose code file was removed, and a next item the roadmap dropped", () => {
    const code = cap(SLICE, "plan-review").code[0].path;
    expect(codes(SLICE, overlay({ [code]: undefined }))).toContain("EVIDENCE_MISSING_FILE");
    const roadmap = REPO.read("docs/ROADMAP.md").replace("**P-1**", "P-1");
    expect(codes(SLICE, overlay({ "docs/ROADMAP.md": roadmap }))).toEqual(["NEXT_WITHOUT_ROADMAP"]);
    expect(codes(SLICE, overlay({ "docs/ROADMAP.md": undefined }))).toContain("NEXT_WITHOUT_ROADMAP");
  });
});

const groupOf = (svg, id) => svg.slice(svg.indexOf(`<g id="${id}"`), svg.indexOf("</g>", svg.indexOf(`<g id="${id}"`) + 1));
const badgeIn = (svg, id) => groupOf(svg, id).match(/data-status="(\w+)"/)?.[1];
const coverageIn = (svg, id) => svg.match(new RegExp(`<g id="practice-${id}" data-coverage="(\\w+)"`))?.[1];

describe("the views follow the slice in both directions", () => {
  it("draws a gap turned ready as ready, and its practice covered", async () => {
    const withGap = copy();
    withGap.capabilities = withGap.capabilities.filter((c) => c.id !== "model-evals-live");
    const open = cap(withGap, "model-evals");
    Object.assign(open, {
      status: "gap", gap: "missing", absent: [{ path: "ci.json", symbol: "never_written_here" }],
    });
    delete open.code;
    delete open.tests;

    const slice = copy();
    slice.capabilities = slice.capabilities.filter((c) => c.id !== "model-evals-live");
    const turned = cap(slice, "model-evals");
    Object.assign(turned, { status: "ready", code: cap(slice, "clarify-request").code, tests: cap(slice, "clarify-request").tests });
    const test = turned.tests[0].path;
    expect(codes(slice, overlay({ [test]: `${REPO.read(test)}\n// ${mark("model-evals")}\n` }))).toContain("EVIDENCE_TEST_UNMARKED");
    // Positive synthetic landing: assert the eval runner result, not an unrelated test.
    const code = "packages/orchestration/src/model-eval-runner.ts";
    const witness = "packages/orchestration/src/__tests__/model-eval-runner.test.ts";
    turned.code = [{ path: code, symbol: "runModelEval" }];
    turned.tests = [{ path: witness, title: "runs the prompt eval gate", mentions: "runModelEval" }];
    const implementation = 'export function runModelEval(score) { return score >= 0.8; }';
    const synthetic = vitestImports + `// ${mark("model-evals")}\nit("runs the prompt eval gate", () => { expect(runModelEval(0.9)).toBe(true); });`;
    expect(codes(slice, overlay({ [code]: implementation, [witness]: synthetic }))).toEqual([]);
    const { runModelEval } = await import("data:text/javascript," + encodeURIComponent(implementation));
    expect(runModelEval(0.9)).toBe(true);
    expect(badgeIn(renderFlow(withGap), "cap-model-evals")).toBe("gap");
    expect(badgeIn(renderFlow(slice), "cap-model-evals")).toBe("ready");
    expect(coverageIn(renderPlaybook(withGap), "evals")).toBe("partial");
    expect(coverageIn(renderPlaybook(slice), "evals")).toBe("covered");
  });

  it("draws a ready capability turned gap as a gap, and its practice partial", () => {
    const slice = copy();
    const turned = cap(slice, "review-dossier");
    Object.assign(turned, { status: "gap", gap: "not built" });
    delete turned.code;
    delete turned.tests;
    expect(badgeIn(renderFlow(slice), "cap-review-dossier")).toBe("gap");
    expect(coverageIn(renderPlaybook(SLICE), "pr-review")).toBe("planned");
    expect(coverageIn(renderPlaybook(slice), "pr-review")).toBe("partial");
    expect(renderReadmeBlock(slice)).toContain("| Implementation review dossier | 3 · Define and Plan | `gap` | PR review, p. 38 | not built |");
  });

  it("draws one badge per capability with its status, and the legend's three", () => {
    const svg = renderFlow(SLICE);
    for (const word of ["ready", "gap", "next"]) {
      const drawn = svg.match(new RegExp(`data-status="${word}"`, "g")).length;
      expect(drawn).toBe(SLICE.capabilities.filter((c) => c.status === word).length + 1);
    }
    for (const c of SLICE.capabilities) expect(badgeIn(svg, `cap-${c.id}`)).toBe(c.status);
  });

  it("computes coverage from the capabilities alone, counting ready of all", () => {
    const coverage = practiceCoverage(SLICE);
    expect([...coverage.keys()].sort()).toEqual(["capture-intent", "evals", "feedback-loop", "plan-mode", "pr-review", "requirements-design"]);
    expect(coverage.get("pr-review")).toEqual({ state: "planned", gaps: [], ready: 2, total: 3 });
    expect(coverage.get("feedback-loop")).toEqual({ state: "covered", gaps: [], ready: 2, total: 2 });
    expect(coverage.get("plan-mode")).toEqual({ state: "covered", gaps: [], ready: 3, total: 3 });
    expect(coverage.get("requirements-design")).toEqual({ state: "covered", gaps: [], ready: 5, total: 5 });
    expect(coverage.get("evals")).toEqual({ state: "planned", gaps: [], ready: 1, total: 2 });
    expect(coverage.get("capture-intent")).toEqual({ state: "planned", gaps: [], ready: 2, total: 3 });
    const svg = renderPlaybook(SLICE);
    expect(groupOf(svg, "practice-plan-mode")).toContain("p. 19–21 · 3 of 3 built");
    expect(groupOf(svg, "practice-skills")).toContain("outside Spec");
    expect(groupOf(svg, "practice-skills")).not.toContain("data-status");
    const two = copy();
    Object.assign(cap(two, "plan-review"), { status: "gap", gap: "x" });
    Object.assign(cap(two, "plan-files-risks"), { status: "gap", gap: "y" });
    expect(groupOf(renderPlaybook(two), "practice-plan-mode")).toContain("open: plan-review, plan-files-risks");
  });

  it("marks the entry points of the figure, computed from its required edges", () => {
    const svg = renderPlaybook(SLICE);
    expect(groupOf(svg, "practice-hooks")).toContain('width="4"');
    expect(groupOf(svg, "practice-evals")).not.toContain('width="4"');
  });

  it("keeps all dependency routes of the committed figure disjoint", () => {
    const svg = renderPlaybook(SLICE);
    // Pin the marker geometry used below: markerUnits defaults to strokeWidth,
    // with its (9,5) anchored to the last point and x pointing along the leg.
    expect(svg.match(/<marker id="(?:a|m)" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z"/g)).toHaveLength(2);
    const lines = [...svg.matchAll(/<polyline data-edge="([^"]+)" points="([^"]+)"[^>]*stroke-width="([\d.]+)"/g)];
    expect(lines).toHaveLength(SLICE.edges.length);
    const drawn = [];
    for (const [, edge, points, width] of lines) {
      // Bound the stroke including square corners, and the actual arrowhead.
      // Centre lines alone miss a point touching the bend of another route.
      const vertices = points.split(" ").map(pair => pair.split(",").map(Number));
      const boxes = vertices.slice(1).map((b, i) => b.map((v, k) =>
        [Math.min(vertices[i][k], v) - width / 2, Math.max(vertices[i][k], v) + width / 2]));
      const scale = 7 * Number(width) / 10;
      boxes.push(vertices.at(-1).map((end, k) => {
        const direction = Math.sign(end - vertices.at(-2)[k]);
        const [lo, hi] = direction === 0 ? [-5, 5] : direction > 0 ? [-9, 1] : [-1, 9];
        return [end + lo * scale, end + hi * scale];
      }));
      for (const box of boxes) {
        for (const prior of drawn) {
          const apart = box.some(([lo, hi], k) => lo > prior.box[k][1] || hi < prior.box[k][0]);
          expect(apart, edge + " meets " + prior.edge).toBe(true);
        }
      }
      drawn.push(...boxes.map(box => ({ box, edge })));
    }
  });

  it("keeps outside labels, entry bars and dependency arrows legible on white", () => {
    // WCAG 2.2, 1.4.3 and 1.4.11, with the sRGB relative luminance definition:
    // https://www.w3.org/TR/WCAG22/#dfn-relative-luminance
    function onWhite(hex) {
      const [r, g, b] = hex.slice(1).match(/../g).map(pair => {
        const c = parseInt(pair, 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
    }
    const svg = renderPlaybook(SLICE);
    const markers = new Map([...svg.matchAll(/<marker id="(\w+)"[^>]*><path [^>]*fill="(#[0-9a-f]{6})"/g)]
      .map(([, id, fill]) => [id, fill]));
    const lines = [...svg.matchAll(/<polyline [^>]*stroke="(#[0-9a-f]{6})"[^>]*marker-end="url\(#(\w+)\)"/g)];
    expect(lines).toHaveLength(SLICE.edges.length);
    for (const [, stroke, id] of lines) {
      expect(markers.get(id)).toBe(stroke);
      expect(onWhite(stroke)).toBeGreaterThanOrEqual(3);
    }
    const entries = entryPractices(SLICE);
    for (const practice of SLICE.practices.filter(p => p.outside)) {
      const group = groupOf(svg, "practice-" + practice.id);
      const labels = [...group.matchAll(/<text [^>]*fill="(#[0-9a-f]{6})"/g)];
      expect(labels).toHaveLength(2);
      for (const [, fill] of labels) expect(onWhite(fill)).toBeGreaterThanOrEqual(4.5);
      if (entries.has(practice.id)) {
        const bar = group.match(/<rect [^>]*width="4"[^>]*fill="(#[0-9a-f]{6})"/);
        expect(onWhite(bar[1])).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("keeps a status word inside its badge only", () => {
    for (const svg of [REPO.read(FLOW_PATH), REPO.read(PLAYBOOK_PATH)]) {
      const outside = svg.replace(/<g class="badge"[^>]*>.*?<\/g>/g, "");
      const texts = [...outside.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
      expect(texts.length).toBeGreaterThan(20);
      expect(texts.filter((t) => /\b(ready|gap|next|covered|planned|partial)\b/i.test(t))).toEqual([]);
    }
  });

  it("gives the README the status the file gives each capability", () => {
    const readme = REPO.read(README_PATH);
    const block = readme.slice(readme.indexOf(BEGIN), readme.indexOf(END));
    for (const c of SLICE.capabilities) {
      const line = block.split("\n").find((each) => each.startsWith(`| ${c.title} |`));
      expect(line.split(" | ")[2]).toBe(`\`${c.status}\``);
    }
  });
});

describe("a view edited by hand is refused", () => {
  const edits = [
    ["a next item redrawn ready", FLOW_PATH, (svg) => svg.replace(groupOf(svg, "cap-model-evals-live"), groupOf(svg, "cap-model-evals-live").replace(/>next</, ">ready<"))],
    ["a planned practice redrawn covered", PLAYBOOK_PATH, (svg) => svg.replace('id="practice-evals" data-coverage="planned"', 'id="practice-evals" data-coverage="covered"')],
    ["a README row turned ready", README_PATH, (md) => md.replace("| Live model eval run in CI with API key | Paired loop | `next`", "| Live model eval run in CI with API key | Paired loop | `ready`")],
  ];
  it.each(edits)("%s", (_name, path, edit) => {
    const { views } = generate(REPO);
    const edited = edit(REPO.read(path));
    expect(edited).not.toBe(REPO.read(path));
    expect(staleViews(overlay({ [path]: edited }), views)).toEqual([path]);
  });
});

describe("the command", () => {
  it("checks, writes, and refuses a broken slice with every reason", () => {
    const written = [];
    const lines = [];
    expect(main([], REPO, () => written.push("x"), (l) => lines.push(l))).toBe(0);
    expect(written).toEqual([]);
    expect(main(["--write"], REPO, (p, c) => written.push([p, c === REPO.read(p)]), (l) => lines.push(l))).toBe(0);
    expect(written).toEqual([[FLOW_PATH, true], [PLAYBOOK_PATH, true], [README_PATH, true]]);
    expect(lines).toEqual([]);
    const stale = overlay({ [FLOW_PATH]: "<svg/>" });
    expect(main([], stale, () => {}, (l) => lines.push(l))).toBe(1);
    expect(lines).toEqual([`VIEW_STALE ${FLOW_PATH}: run \`pnpm diagrams\``]);
    const broken = copy();
    broken.version = 2;
    const refused = [];
    const brokenRepo = overlay({ [SLICE_PATH]: JSON.stringify(broken) });
    expect(main(["--write"], brokenRepo, () => refused.push("w"), (l) => refused.push(l))).toBe(2);
    expect(refused).toEqual(["SLICE_BAD_VERSION version"]);
    expect(generate(brokenRepo).views.size).toBe(0);
  });

  it("refuses to render without a README", () => {
    expect(() => generate(overlay({ [README_PATH]: undefined }))).toThrow("README_BLOCK_MISSING");
  });

  it("reads each file and lists each directory once, leaving node_modules out", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-diagrams-repo-"));
    try {
      mkdirSync(join(dir, "d/node_modules/m"), { recursive: true });
      mkdirSync(join(dir, "d/e"), { recursive: true });
      writeFileSync(join(dir, "d/e/b.txt"), "first");
      writeFileSync(join(dir, "d/a.txt"), "a");
      writeFileSync(join(dir, "d/node_modules/m/x.txt"), "x");
      const repo = fileRepo(dir);
      expect(repo.read("d/e/b.txt")).toBe("first");
      expect(repo.list("d")).toEqual(["d/a.txt", "d/e/b.txt"]);
      writeFileSync(join(dir, "d/e/b.txt"), "second");
      writeFileSync(join(dir, "d/c.txt"), "c");
      mkdirSync(join(dir, "d/b"));
      writeFileSync(join(dir, "d/b/z.txt"), "z");
      expect(repo.read("d/e/b.txt")).toBe("first");
      expect(repo.list("d")).toEqual(["d/a.txt", "d/e/b.txt"]);
      expect(repo.list("nowhere")).toEqual([]);
      expect(fileRepo(dir).list("d")).toEqual(["d/a.txt", "d/b/z.txt", "d/c.txt", "d/e/b.txt"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prunes dependency trees before enumeration but keeps unindexed project markers", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-discovery-"));
    try {
      const project = "packages/p";
      const paths = [
        ["packages/p/src/nested", "kept"],
        ["fixtures", "linked"],
        ["packages/p/node_modules/pkg", "dependency"],
        ["packages/p/src/node_modules/pkg", "nested-dependency"],
      ];
      for (const [folder, id] of paths) {
        mkdirSync(join(dir, folder), { recursive: true });
        writeFileSync(join(dir, folder, "proof.test.ts"), vitestImports + "// " + mark(id) + '\nit("proof", () => {});');
      }
      symlinkSync(join(dir, "fixtures"), join(dir, project, "src/alias"), "junction");
      const visited = [];
      const repo = fileRepo(dir, (folder, options) => {
        expect(options.recursive).not.toBe(true);
        visited.push(path.relative(dir, folder).split(path.sep).join("/"));
        // Force discovery order to differ from the promised path order.
        return readdirSync(folder, options).sort((a, b) => b.name.localeCompare(a.name));
      });
      const markers = markedCapabilities(repo, [project]);
      expect(repo.list(project)).toEqual(["packages/p/src/alias/proof.test.ts", "packages/p/src/nested/proof.test.ts"]);
      expect(visited.sort()).toEqual(["packages/p", "packages/p/src", "packages/p/src/alias", "packages/p/src/nested"]);
      expect([...markers].sort()).toEqual(["kept", "linked"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("prunes an excluded junction before stat but surfaces the same error on a source alias", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-alias-"));
    try {
      mkdirSync(join(dir, "project"));
      mkdirSync(join(dir, "target"));
      symlinkSync(join(dir, "target"), join(dir, "project/node_modules"), "junction");
      writeFileSync(join(dir, "project/node_modules.test.mjs"), "ordinary file");
      const failure = Object.assign(new Error("alias unavailable"), { code: "EACCES" });
      const inspected = [];
      const denied = file => { inspected.push(file); throw failure; };
      expect(fileRepo(dir, readdirSync, denied).list("project")).toEqual(["project/node_modules.test.mjs"]);
      expect(inspected).toEqual([]);
      const alias = join(dir, "project/source");
      symlinkSync(join(dir, "target"), alias, "junction");
      expect(() => fileRepo(dir, readdirSync, denied).list("project")).toThrow(failure);
      expect(inspected).toEqual([alias]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("keeps other witnesses when a source junction loses its target or a path component becomes a file", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-dangling-"));
    try {
      const project = "packages/p";
      mkdirSync(join(dir, project, "src"), { recursive: true });
      const parent = join(dir, "removed");
      const target = join(parent, "formerly-a-folder");
      mkdirSync(target, { recursive: true });
      symlinkSync(target, join(dir, project, "src/alias"), "junction");
      writeFileSync(join(dir, project, "src/live.test.ts"), vitestImports + "// " + mark("kept") + '\nit("proof", () => {});');
      const expected = ["packages/p/src/live.test.ts"];
      rmSync(parent, { recursive: true });
      expect(fileRepo(dir).list(project)).toEqual(expected);
      writeFileSync(parent, "now a file");
      const repo = fileRepo(dir);
      expect(repo.list(project)).toEqual(expected);
      expect([...markedCapabilities(repo, [project])]).toEqual(["kept"]);
      // Native junction errors vary by platform; require both mappings on each.
      for (const code of ["ENOENT", "ENOTDIR"]) {
        const missing = () => { throw Object.assign(new Error("unresolved alias"), { code }); };
        expect(fileRepo(dir, readdirSync, missing).list(project)).toEqual(expected);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("does not enumerate a link to a file as a directory", () => {
    // Creating file links can require elevation on Windows. Model only the
    // Dirent; stat still resolves an actual file, as it would through a link.
    const link = { name: "README.md", isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true };
    const repo = fileRepo(ROOT, (folder) => {
      expect(folder).toBe(ROOT);
      return [link, { ...link, name: "untyped", isSymbolicLink: () => false }];
    }, file => {
      expect(file).toBe(join(ROOT, "README.md"));
      return statSync(file);
    });
    expect(repo.list(".")).toEqual([]);
  });

  it("propagates a source directory read error instead of caching an incomplete list", () => {
    const failure = Object.assign(new Error("source directory unavailable"), { code: "EACCES" });
    const repo = fileRepo(ROOT, (folder, options) => {
      if (folder === join(ROOT, "packages/core/src")) throw failure;
      return readdirSync(folder, options);
    });
    expect(() => repo.list("packages/core")).toThrow(failure);
  });

  it("reads a missing file as undefined", () => {
    expect(fileRepo(ROOT).read("no/such/file")).toBeUndefined();
    expect(fileRepo(join(ROOT, "docs")).read("ROADMAP.md")).toContain("**P-1**");
  });

  it("knows when it runs as the command", () => {
    const self = join(ROOT, "scripts/diagrams/spec-diagrams.mjs");
    const url = pathToFileURL(self).href;
    expect(isEntry(self, url)).toBe(true);
    expect(isEntry(join(ROOT, "scripts/diagrams/../diagrams/spec-diagrams.mjs"), url)).toBe(true);
    expect(isEntry(join(ROOT, "README.md"), url)).toBe(false);
    expect(isEntry(undefined, url)).toBe(false);
  });

  it("dispatches a command through a directory alias but keeps an import inert", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-entry-alias-"));
    try {
      // A Windows junction needs no elevated symlink privilege.
      const alias = join(dir, "repo");
      symlinkSync(ROOT, alias, "junction");
      const script = join(alias, "scripts/diagrams/spec-diagrams.mjs");
      let observed;
      try { execFileSync(process.execPath, [script, "--ordinary-unknown"], { stdio: "pipe" }); }
      catch (error) { observed = [error.status, String(error.stderr).trim()]; }
      expect(observed).toEqual([2, "USAGE: node scripts/diagrams/spec-diagrams.mjs [--write]"]);
      const imported = execFileSync(process.execPath, ["--input-type=module", "-e",
        `await import(${JSON.stringify(pathToFileURL(script).href)}); console.log("imported")`], { encoding: "utf8" });
      expect(imported.trim()).toBe("imported");
      expect(isEntry(join(dir, "not-an-entry"), pathToFileURL(script).href)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("refuses any other arguments", () => {
    for (const argv of [["--check"], ["--write", "--write"], ["node", "--write"]]) {
      const lines = [];
      expect(main(argv, REPO, () => lines.push("w"), (l) => lines.push(l))).toBe(2);
      expect(lines).toEqual(["USAGE: node scripts/diagrams/spec-diagrams.mjs [--write]"]);
    }
  });

  it("runs as a command: writes every view of a copy whose views are stale", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-diagrams-"));
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "junction");
    const files = [SLICE_PATH, "docs/ROADMAP.md", "vitest.config.mts", README_PATH,
      ...SLICE.capabilities.flatMap((c) => [...(c.code ?? []), ...(c.tests ?? [])].map((e) => e.path)),
      ...readdirSync(join(ROOT, "scripts/diagrams")).filter((n) => n.endsWith(".mjs")).map((n) => `scripts/diagrams/${n}`)];
    try {
      for (const path of files) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        copyFileSync(join(ROOT, path), join(dir, path));
      }
      const readme = REPO.read(README_PATH);
      writeFileSync(join(dir, README_PATH), `${readme.slice(0, readme.indexOf(BEGIN))}${BEGIN}${END}${readme.slice(readme.indexOf(END) + END.length)}`);
      const script = join(dir, "scripts/diagrams/spec-diagrams.mjs");
      const run = (args) => {
        try {
          execFileSync(process.execPath, [script, ...args], { stdio: "pipe" });
          return { status: 0, stderr: "" };
        } catch (error) {
          return { status: error.status, stderr: String(error.stderr) };
        }
      };
      expect(run([])).toEqual({ status: 1, stderr: `VIEW_STALE ${FLOW_PATH}: run \`pnpm diagrams\`\nVIEW_STALE ${PLAYBOOK_PATH}: run \`pnpm diagrams\`\nVIEW_STALE ${README_PATH}: run \`pnpm diagrams\`\n` });
      expect(run(["--write"])).toEqual({ status: 0, stderr: "" });
      const copied = fileRepo(dir);
      for (const path of [FLOW_PATH, PLAYBOOK_PATH, README_PATH]) expect(copied.read(path)).toBe(REPO.read(path));
      expect(run([])).toEqual({ status: 0, stderr: "" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs as a command: exit 2 and every reason for a refused slice", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-diagrams-"));
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "junction");
    try {
      mkdirSync(join(dir, "scripts/diagrams"), { recursive: true });
      mkdirSync(join(dir, "docs/diagrams"), { recursive: true });
      for (const name of readdirSync(join(ROOT, "scripts/diagrams")).filter((n) => n.endsWith(".mjs"))) {
        copyFileSync(join(ROOT, "scripts/diagrams", name), join(dir, "scripts/diagrams", name));
      }
      const broken = copy();
      broken.version = 2;
      writeFileSync(join(dir, SLICE_PATH), JSON.stringify(broken));
      let status = 0;
      let stderr = "";
      try {
        execFileSync(process.execPath, [join(dir, "scripts/diagrams/spec-diagrams.mjs")], { stdio: "pipe" });
      } catch (error) {
        status = error.status;
        stderr = String(error.stderr);
      }
      expect(status).toBe(2);
      expect(stderr).toContain("SLICE_BAD_VERSION version");
      expect(stderr).toContain("EVIDENCE_MISSING_FILE");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a README without exactly one block, END after BEGIN", () => {
    expect(() => withReadmeBlock(undefined, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock("no block", SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock(`${BEGIN} only`, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock(`${END}\n${BEGIN}`, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock(`${BEGIN}${END}${BEGIN}`, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock(`${BEGIN}${END}${END}`, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(withReadmeBlock(`a ${BEGIN} old ${END} b`, SLICE)).toBe(`a ${renderReadmeBlock(SLICE)} b`);
    expect(withReadmeBlock(`${BEGIN}${END}`, SLICE)).toBe(renderReadmeBlock(SLICE));
  });

  // The cells of one GitHub table row: a backslash escapes the next character, an unescaped | ends a cell.
  const cells = (line) => {
    const out = [""];
    for (let i = 0; i < line.length; i += 1) {
      if (line[i] === "\\") { out[out.length - 1] += line[i] + (line[i + 1] ?? ""); i += 1; }
      else if (line[i] === "|") out.push("");
      else out[out.length - 1] += line[i];
    }
    return out.slice(1, -1).map((c) => c.trim());
  };
  const unescape = (text) => text.replace(/\\(.)/g, "$1");

  it("keeps every hostile value inside its README cell, read back as written", () => {
    const hostile = ["a\\|b", "a\\\\|b", "ends with \\", "a | b", "a\r\nb", "a\rb", "a\u2028b\u2029c", "use `code`", "<script>x</script> & [l](u) *e* _e_ ~s~ $m$ #h"];
    for (const value of hostile) {
      const slice = copy();
      cap(slice, "model-evals").status = "gap";
      cap(slice, "model-evals").gap = value;
      cap(slice, "model-evals").title = value.replace(/\s+/g, " ").slice(0, 40) || "t";
      const line = renderReadmeBlock(slice).split("\n").find((l) => l.includes("| 2 · Verify the PRD | `gap` | Evals, p. 34 |"));
      expect(line).toBeDefined();
      const row = cells(line);
      expect(row).toHaveLength(5);
      expect(unescape(row[4])).toBe(value.replace(/\r\n|[\r\n\u2028\u2029]/g, " "));
      expect(row[4]).not.toMatch(/(^|[^\\])(\\\\)*[|`*_~[\]<>&$#]/);
    }
  });

  it("escapes each active character once, the backslash first", () => {
    expect(markdownText("a\\|b")).toBe("a\\\\\\|b");
    expect(markdownText("x\\")).toBe("x\\\\");
    expect(markdownText("\\|`*_~[]<>&$#")).toBe("\\\\\\|\\`\\*\\_\\~\\[\\]\\<\\>\\&\\$\\#");
    expect(markdownText("a\r\nb\nc\rd\u2028e\u2029f")).toBe("a b c d e f");
    expect(markdownText("plain words, p. 12 (D5)")).toBe("plain words, p. 12 (D5)");
  });

  it("escapes a pipe or a line break of a cell", () => {
    const slice = copy();
    cap(slice, "model-evals").status = "gap";
    cap(slice, "model-evals").gap = "a | b\nc";
    expect(renderReadmeBlock(slice)).toContain("| a \\| b c |");
  });
});

describe("layout refusals", () => {
  const nodes = layout(SLICE);
  const box = new Map([["b", { x: 100, y: 100, w: 50, h: 20 }]]);
  const h = (x1, x2, y) => [{ x: x1, y }, { x: x2, y }];
  const v = (x, y1, y2) => [{ x, y: y1 }, { x, y: y2 }];

  it("refuses an arrow that enters a practice's margin, and not one that stops at it", () => {
    expect(pathConflict(h(0, 98, 110), [], box, [])).toBeNull();
    expect(pathConflict(h(0, 99, 110), [], box, [])).toBe("PLAYBOOK_EDGE_CROSSES_NODE b");
    expect(pathConflict(h(152, 300, 110), [], box, [])).toBeNull();
    expect(pathConflict(h(151, 300, 110), [], box, [])).toBe("PLAYBOOK_EDGE_CROSSES_NODE b");
    expect(pathConflict(v(120, 0, 98), [], box, [])).toBeNull();
    expect(pathConflict(v(120, 0, 99), [], box, [])).toBe("PLAYBOOK_EDGE_CROSSES_NODE b");
    expect(pathConflict(v(120, 122, 300), [], box, [])).toBeNull();
    expect(pathConflict(v(120, 121, 300), [], box, [])).toBe("PLAYBOOK_EDGE_CROSSES_NODE b");
    expect(pathConflict(h(0, 300, 98), [], box, [])).toBeNull();
    expect(pathConflict(h(0, 300, 122), [], box, [])).toBeNull();
    expect(pathConflict(h(0, 300, 110), ["b"], box, [])).toBeNull();
    expect(pathConflict(h(0, 300, 110), ["a"], box, [])).toBe("PLAYBOOK_EDGE_CROSSES_NODE b");
  });

  it("refuses an arrow along another, not one that meets or crosses it", () => {
    const empty = new Map();
    expect(pathConflict(h(10, 60, 20), [], empty, [h(50, 90, 23)])).toBe("PLAYBOOK_EDGES_OVERLAP");
    expect(pathConflict(h(10, 60, 20), [], empty, [h(50, 90, 24)])).toBeNull();
    expect(pathConflict(h(10, 60, 20), [], empty, [h(60, 90, 20)])).toBeNull();
    expect(pathConflict(h(10, 60, 20), [], empty, [h(-30, 10, 20)])).toBeNull();
    expect(pathConflict(h(10, 60, 20), [], empty, [v(30, 20, 60)])).toBeNull();
    expect(pathConflict(v(30, 10, 50), [], empty, [v(32, 40, 90)])).toBe("PLAYBOOK_EDGES_OVERLAP");
    expect(pathConflict([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 9, y: 4 }], [], empty, [])).toBe("PLAYBOOK_EDGE_NOT_STRAIGHT");
    expect(pathConflict(h(70, 80, 20), [], empty, [h(50, 90, 20)])).toBe("PLAYBOOK_EDGES_OVERLAP");
    expect(pathConflict(h(70, 80, 20), [], empty, [h(90, 50, 20)])).toBe("PLAYBOOK_EDGES_OVERLAP");
    expect(pathConflict([...h(0, 5, 0), { x: 5, y: 40 }], [], empty, [v(5, 30, 60)])).toBe("PLAYBOOK_EDGES_OVERLAP");
    expect(pathConflict([...h(0, 98, 110), { x: 98, y: 300 }, { x: 120, y: 300 }, { x: 120, y: 110 }], [], box, [])).toBe("PLAYBOOK_EDGE_CROSSES_NODE b");
  });

  it("knows the outline of a box", () => {
    const b = box.get("b");
    expect(onBoundary({ x: 100, y: 110 }, b)).toBe(true);
    expect(onBoundary({ x: 150, y: 100 }, b)).toBe(true);
    expect(onBoundary({ x: 150, y: 120 }, b)).toBe(true);
    expect(onBoundary({ x: 125, y: 120 }, b)).toBe(true);
    expect(onBoundary({ x: 125, y: 110 }, b)).toBe(false);
    expect(onBoundary({ x: 100, y: 121 }, b)).toBe(false);
    expect(onBoundary({ x: 100, y: 99 }, b)).toBe(false);
    expect(onBoundary({ x: 151, y: 100 }, b)).toBe(false);
    expect(onBoundary({ x: 99, y: 120 }, b)).toBe(false);
    expect(onBoundary({ x: 125, y: 100 }, b)).toBe(true);
    expect(onBoundary({ x: 100, y: 100 }, b)).toBe(true);
    expect(onBoundary({ x: 125, y: 99 }, b)).toBe(false);
    expect(onBoundary({ x: 125, y: 121 }, b)).toBe(false);
  });

  it("draws each shape with its offset", () => {
    const only = (edge) => routeEdges({ ...SLICE, edges: [edge] }, nodes)[0].points;
    const at = (id) => nodes.get(id);
    const [capture, closing] = [at("capture-intent"), at("closing-the-loop")];
    expect(only({ from: "capture-intent", to: "closing-the-loop", route: "lane", offset: 10 })).toEqual([
      { x: capture.cx + 10, y: capture.y }, { x: capture.cx + 10, y: 116 }, { x: closing.cx + 10, y: 116 }, { x: closing.cx + 10, y: closing.y },
    ]);
    const [hooks] = [at("hooks")];
    expect(only({ from: "hooks", to: "closing-the-loop", route: "elbow-hv", offset: 10 })).toEqual([
      { x: hooks.x + hooks.w, y: hooks.cy + 10 }, { x: closing.cx + 10, y: hooks.cy + 10 }, { x: closing.cx + 10, y: closing.y + closing.h },
    ]);
    const [req, plan] = [at("requirements-design"), at("plan-mode")];
    expect(only({ from: "requirements-design", to: "plan-mode", route: "elbow-vh", offset: 10 })).toEqual([
      { x: req.cx + 10, y: req.y + req.h }, { x: req.cx + 10, y: plan.cy + 10 }, { x: plan.x, y: plan.cy + 10 },
    ]);
    const [claude, subagents] = [at("claude-md"), at("subagents")];
    expect(only({ from: "claude-md", to: "subagents", route: "gutter-right", offset: 10 })).toEqual([
      { x: claude.x + claude.w, y: claude.cy + 10 }, { x: claude.x + claude.w + 9, y: claude.cy + 10 },
      { x: claude.x + claude.w + 9, y: subagents.cy + 10 }, { x: subagents.x + subagents.w, y: subagents.cy + 10 },
    ]);
    expect(only({ from: "claude-md", to: "subagents", route: "gutter-left", offset: -10 })).toEqual([
      { x: claude.x, y: claude.cy - 10 }, { x: claude.x - 9, y: claude.cy - 10 }, { x: claude.x - 9, y: subagents.cy - 10 }, { x: subagents.x, y: subagents.cy - 10 },
    ]);
  });

  it("routes every edge of the figure, and refuses a shape that collides or misses its end", () => {
    expect(routeEdges(SLICE, nodes)).toHaveLength(SLICE.edges.length);
    const crossing = copy();
    crossing.edges.find((e) => e.from === "claude-md" && e.to === "plan-mode").route = "line";
    expect(() => routeEdges(crossing, nodes)).toThrow("PLAYBOOK_EDGE_CROSSES_NODE subagents: claude-md -> plan-mode");
    const missing = copy();
    missing.edges.find((e) => e.from === "capture-intent" && e.to === "closing-the-loop").route = "line";
    expect(() => routeEdges(missing, nodes)).toThrow("PLAYBOOK_EDGE_OFF_NODE: capture-intent -> closing-the-loop");
    const along = copy();
    along.edges.find((e) => e.from === "ci-cd" && e.to === "closing-the-loop").offset = 0;
    expect(() => routeEdges(along, nodes)).toThrow("PLAYBOOK_EDGES_OVERLAP: ci-cd -> closing-the-loop");
  });

  it("refuses a text wider than its place, and wraps prose under its width", () => {
    expect(() => fit("x".repeat(40), 10, 100, "here")).toThrow("LAYOUT_TEXT_OVERFLOW: here: \"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\" needs 220.0 of 100");
    const exact = textWidth("x".repeat(10), 10);
    expect(exact).toBeCloseTo(55);
    expect(fit("x".repeat(10), 10, exact, "here")).toBe("x".repeat(10));
    expect(() => fit("x".repeat(10), 10, exact - 0.01, "here")).toThrow("LAYOUT_TEXT_OVERFLOW");
    expect(wrap("aa bb cc", 10, 20)).toEqual(["aa", "bb", "cc"]);
    expect(wrap("aa bb cc", 10, 30)).toEqual(["aa bb", "cc"]);
    expect(wrap("aa bb", 10, textWidth("aa bb", 10))).toEqual(["aa bb"]);
    expect(wrap("", 10, 30)).toEqual([]);
    expect(() => wrap("ok toolongword", 10, 20)).toThrow("LAYOUT_TEXT_OVERFLOW: wrap line 1");
  });

  it("refuses a stage, capability or practice title too wide for its place", () => {
    const stage = copy();
    stage.stages[0].text[0] = "x".repeat(22);
    expect(() => renderFlow(stage)).toThrow("LAYOUT_TEXT_OVERFLOW: analyse");
    stage.stages[0].text[0] = "x".repeat(21);
    expect(() => renderFlow(stage)).not.toThrow();
    const title = copy();
    title.stages[0].title = "x".repeat(17);
    expect(() => renderFlow(title)).toThrow("LAYOUT_TEXT_OVERFLOW: analyse");
    const row = copy();
    cap(row, "plan-review").title = "x".repeat(44);
    expect(() => renderFlow(row)).toThrow("LAYOUT_TEXT_OVERFLOW: plan-review");
    cap(row, "plan-review").title = "x".repeat(43);
    expect(() => renderFlow(row)).not.toThrow();
    const practice = copy();
    practice.practices[0].title = "x".repeat(23);
    expect(() => renderPlaybook(practice)).toThrow("LAYOUT_TEXT_OVERFLOW: capture-intent");
    practice.practices[0].title = "x".repeat(22);
    expect(() => renderPlaybook(practice)).not.toThrow();
  });

  it("splits the owners after Spec's stages, and sizes the paired band by its rows", () => {
    const four = copy();
    four.stages[3].owner = "spec";
    expect(renderFlow(four)).toContain('<text x="696" y="194" font-size="12.5" fill="#1f2328" font-weight="600">architect-os</text>');
    expect(renderFlow(SLICE)).toContain('<text x="528" y="194" font-size="12.5" fill="#1f2328" font-weight="600">architect-os</text>');
    const height = (svg) => Number(svg.match(/height="(\d+(?:\.\d+)?)" role/)[1]);
    const none = copy();
    none.capabilities = none.capabilities.filter((c) => c.stage !== "paired");
    const paired = SLICE.capabilities.filter((c) => c.stage === "paired");
    expect(height(renderFlow(SLICE)) - height(renderFlow(none))).toBe(Math.ceil(paired.length / 3) * 22);
    const flow = renderFlow(SLICE);
    for (const item of paired) {
      const x = Number(groupOf(flow, `cap-${item.id}`).match(/<rect x="(\d+)"/)[1]);
      expect(x).toBeGreaterThanOrEqual(24);
      expect(x + 328).toBeLessThanOrEqual(1048);
    }
  });

  it("escapes the five characters SVG reserves", () => {
    expect(esc(`<a href="x" t='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; t=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
    expect(esc("&amp;")).toBe("&amp;amp;");
  });

  // A strict reading of the subset of XML these views use: balanced elements,
  // attribute values in double quotes, and no raw < or & outside an entity.
  const wellFormed = (xml) => {
    const stack = [];
    const entity = /&(amp|lt|gt|quot|#39);/g;
    const tokens = xml.split(/(<[^>]*>)/);
    for (const token of tokens) {
      if (!token.startsWith("<")) {
        if (token.includes(">") || token.replace(entity, "").includes("&")) return `text: ${token}`;
        continue;
      }
      if (token.startsWith("<!--")) continue;
      const tag = token.match(/^<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>$/);
      if (!tag) return `tag: ${token}`;
      if (tag[3].replace(entity, "").includes("&")) return `attribute: ${token}`;
      if (tag[1]) { if (stack.pop() !== tag[2]) return `close: ${token}`; }
      else if (!tag[4]) stack.push(tag[2]);
    }
    return stack.length === 0 ? null : `open: ${stack.join(",")}`;
  };

  it("keeps a hostile title inside its SVG element", () => {
    expect(wellFormed(REPO.read(FLOW_PATH))).toBeNull();
    expect(wellFormed(REPO.read(PLAYBOOK_PATH))).toBeNull();
    const slice = copy();
    cap(slice, "plan-review").title = `<script>&"x'</script>`;
    slice.practices[0].title = `<b>&'"</b>`;
    slice.practices[2].outside = `</title><script>alert(1)</script>&`;
    slice.architect_os.note = `<desc>&amp; "q" 'a'</desc>`;
    const flow = renderFlow(slice);
    const playbook = renderPlaybook(slice);
    expect(wellFormed(flow)).toBeNull();
    expect(wellFormed(playbook)).toBeNull();
    expect(flow).toContain("&lt;script&gt;&amp;&quot;x&#39;&lt;/script&gt;");
    expect(playbook).toContain("&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;");
    expect(wellFormed("<a><b></a>")).toBe("close: </a>");
    expect(wellFormed("<a>x & y</a>")).toBe("text: x & y");
    expect(wellFormed('<a t="&x"/>')).toBe('attribute: <a t="&x"/>');
  });

  it("draws a badge as one group that carries its word", () => {
    expect(badge("next", 10, 20)).toBe('<g class="badge" data-status="next"><rect x="10" y="20" width="36" height="17" rx="8.5" fill="#ddf4ff" stroke="#0969da" stroke-dasharray="4 3"/><text x="28" y="32.5" font-size="10.5" fill="#0969da" font-weight="600" text-anchor="middle">next</text></g>');
  });

  it("renders the same bytes twice, with LF line ends", () => {
    expect(renderFlow(SLICE)).toBe(renderFlow(copy()));
    expect(renderPlaybook(SLICE)).not.toContain("\r");
  });
});
