/**
 * The views of docs/diagrams/spec-slice.json tell the truth in both directions:
 * nothing is drawn ready that the repository does not show built and tested,
 * nothing built is drawn as a gap, and no view is edited by hand.
 */

import { describe, expect, it } from "vitest";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FLOW_PATH, PLAYBOOK_PATH, README_PATH, SLICE_PATH, fileRepo, generate, main, staleViews,
} from "./spec-diagrams.mjs";
import { entryPractices, practiceCoverage, validateSlice, vitestProjects } from "./slice-model.mjs";
import { renderFlow } from "./flow-view.mjs";
import { layout, pathConflict, renderPlaybook, routeEdges } from "./playbook-view.mjs";
import { BEGIN, END, renderReadmeBlock, withReadmeBlock } from "./readme-block.mjs";
import { badge, fit, textWidth, wrap } from "./svg-kit.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = fileRepo(ROOT);
const SLICE = JSON.parse(REPO.read(SLICE_PATH));

const copy = () => structuredClone(SLICE);
const cap = (slice, id) => slice.capabilities.find((each) => each.id === id);
/** The repository with some files replaced (a string) or removed (undefined). */
const overlay = (files) => ({ read: (path) => (path in files ? files[path] : REPO.read(path)) });
const codes = (slice, repo = REPO) => validateSlice(slice, repo).map((error) => error.code);

// Figure 3 of the playbook (p. 9, "The play dependency graph"), read from the PDF
// whose SHA-256 the slice records, and cross-checked against each play's
// "Prerequisites" (p. 12, 15, 19, 23, 25, 28, 31, 34, 37, 40, 44, 49). Written
// here, independently of the file, so a file that redraws the figure is refused.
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

describe("a broken copy of the slice is refused by name", () => {
  const cases = [
    ["an unknown top key", (s) => { s.extra = 1; }, "SLICE_UNKNOWN_KEY"],
    ["a coverage typed by hand", (s) => { cap(s, "plan-review").coverage = "covered"; }, "SLICE_UNKNOWN_KEY"],
    ["a status outside the list", (s) => { cap(s, "plan-review").status = "done"; }, "SLICE_BAD_STATUS"],
    ["another version", (s) => { s.version = 2; }, "SLICE_BAD_VERSION"],
    ["practices that are not a list", (s) => { s.practices = {}; }, "SLICE_NOT_LIST"],
    ["a slice that is not an object", (s) => s.practices && [], "SLICE_NOT_OBJECT"],
    ["a capability that is not an object", (s) => { s.capabilities.push([]); }, "SLICE_NOT_OBJECT"],
    ["a playbook hash that is not SHA-256", (s) => { s.playbook.sha256 = "af28"; }, "SLICE_BAD_SHA256"],
    ["a playbook without its title", (s) => { s.playbook.title = " "; }, "SLICE_MISSING_TEXT"],
    ["a column the figure lacks", (s) => { s.practices[0].column = "Ops"; }, "SLICE_BAD_COLUMN"],
    ["a row below the figure", (s) => { s.practices[0].row = 4; }, "SLICE_BAD_ROW"],
    ["a negative row", (s) => { s.practices[0].row = -1; }, "SLICE_BAD_ROW"],
    ["a row that is not whole", (s) => { s.practices[0].row = 0.5; }, "SLICE_BAD_ROW"],
    ["pages in reverse", (s) => { s.practices[0].pages = [13, 11]; }, "SLICE_BAD_PAGES"],
    ["a page past the PDF", (s) => { s.practices[0].pages = [50, 55]; }, "SLICE_BAD_PAGES"],
    ["a page zero", (s) => { s.practices[0].pages = [0, 3]; }, "SLICE_BAD_PAGES"],
    ["three pages", (s) => { s.practices[0].pages = [11, 12, 13]; }, "SLICE_BAD_PAGES"],
    ["a page that is not whole", (s) => { s.practices[0].pages = [11, 12.5]; }, "SLICE_BAD_PAGES"],
    ["a first page that is not whole", (s) => { s.practices[0].pages = [10.5, 12]; }, "SLICE_BAD_PAGES"],
    ["a practice without a title", (s) => { s.practices[0].title = ""; }, "SLICE_MISSING_TEXT"],
    ["an empty outside reason", (s) => { s.practices[2].outside = ""; }, "SLICE_MISSING_TEXT"],
    ["an edge to an unknown practice", (s) => { s.edges[0].to = "ship-it"; }, "SLICE_UNKNOWN_PRACTICE"],
    ["an edge from an unknown practice", (s) => { s.edges[0].from = "ship-it"; }, "SLICE_UNKNOWN_PRACTICE"],
    ["an edge to itself", (s) => { s.edges[0].to = s.edges[0].from; }, "SLICE_SELF_EDGE"],
    ["an edge of another kind", (s) => { s.edges[0].kind = "maybe"; }, "SLICE_BAD_EDGE_KIND"],
    ["an edge drawn twice", (s) => { s.edges.push({ ...s.edges[0] }); }, "SLICE_DUPLICATE_EDGE"],
    ["a capability listed twice", (s) => { s.capabilities.push({ ...cap(s, "intent-artifact") }); }, "SLICE_DUPLICATE_ID"],
    ["a practice listed twice", (s) => { s.practices.push({ ...s.practices[2] }); }, "SLICE_DUPLICATE_ID"],
    ["stages out of order", (s) => { s.stages[1].number = 3; }, "SLICE_STAGE_ORDER"],
    ["a stage of a third owner", (s) => { s.stages[0].owner = "other"; }, "SLICE_BAD_OWNER"],
    ["a stage with one line", (s) => { s.stages[0].text = ["one"]; }, "SLICE_MISSING_TEXT"],
    ["a stage with a blank line", (s) => { s.stages[0].text = ["one", ""]; }, "SLICE_MISSING_TEXT"],
    ["a stage without a title", (s) => { s.stages[0].title = ""; }, "SLICE_MISSING_TEXT"],
    ["a short architect-os commit", (s) => { s.architect_os.commit = "35ea1edd"; }, "SLICE_BAD_COMMIT"],
    ["architect-os without its note", (s) => { s.architect_os.note = ""; }, "SLICE_MISSING_TEXT"],
    ["architect-os without its repository", (s) => { s.architect_os.repository = ""; }, "SLICE_MISSING_TEXT"],
    ["a capability without a title", (s) => { cap(s, "plan-review").title = ""; }, "SLICE_MISSING_TEXT"],
    ["a capability without an id", (s) => { cap(s, "plan-review").id = ""; }, "SLICE_MISSING_TEXT"],
  ];
  it.each(cases)("%s", (_name, breakIt, code) => {
    const slice = copy();
    const replaced = breakIt(slice);
    expect(codes(Array.isArray(replaced) ? replaced : slice)).toContain(code);
  });

  it("names where each refusal is", () => {
    const slice = copy();
    cap(slice, "plan-review").coverage = "covered";
    expect(validateSlice(slice, REPO)).toContainEqual({ code: "SLICE_UNKNOWN_KEY", where: "capabilities[12].coverage" });
  });
});

describe("a lie in the slice is refused", () => {
  const ready = (s) => cap(s, "plan-review");
  const lies = [
    ["a gap drawn ready with no evidence", (s) => { const c = cap(s, "intent-artifact"); c.status = "ready"; delete c.gap; }, "READY_WITHOUT_EVIDENCE"],
    ["a ready capability with code but no test", (s) => { ready(s).tests = []; }, "READY_WITHOUT_EVIDENCE"],
    ["a ready capability with a test but no code", (s) => { delete ready(s).code; }, "READY_WITHOUT_EVIDENCE"],
    ["a ready capability that keeps a gap reason", (s) => { ready(s).gap = "still open"; }, "READY_WITH_OPEN_ITEM"],
    ["a ready capability that keeps a roadmap entry", (s) => { ready(s).roadmap = "P-1"; }, "READY_WITH_OPEN_ITEM"],
    ["code that does not exist", (s) => { ready(s).code[0].path = "packages/orchestration/src/nowhere.ts"; }, "EVIDENCE_MISSING_FILE"],
    ["a symbol the code lacks", (s) => { ready(s).code[0].symbol = "reviewPlanNowhere"; }, "EVIDENCE_SYMBOL_ABSENT"],
    ["a test that does not exist", (s) => { ready(s).tests[0].path = "packages/orchestration/src/__tests__/nowhere.test.ts"; }, "EVIDENCE_MISSING_FILE"],
    ["a test title the file lacks", (s) => { ready(s).tests[0].title = "proves everything"; }, "EVIDENCE_TEST_TITLE_ABSENT"],
    ["a test that names nothing the code holds", (s) => { ready(s).tests[0].mentions = "describe"; }, "EVIDENCE_TEST_UNLINKED"],
    ["a test that does not name the code's symbol", (s) => { ready(s).tests[0].mentions = "export function"; }, "EVIDENCE_TEST_UNLINKED"],
    ["a test the suite does not run", (s) => { ready(s).tests[0].path = "packages/orchestration/vitest.config.ts"; }, "EVIDENCE_TEST_NOT_RUN"],
    ["a script test of a project the config does not list", (s) => { ready(s).tests[0].path = "scripts/plugin-launcher.test.mjs"; }, "EVIDENCE_TEST_NOT_RUN"],
    ["a package file outside src", (s) => { ready(s).tests[0].path = "packages/orchestration/package.json"; }, "EVIDENCE_TEST_NOT_RUN"],
    ["a next item with no roadmap id", (s) => { delete cap(s, "verdict-return").roadmap; }, "NEXT_WITHOUT_ROADMAP"],
    ["a next item the roadmap does not hold", (s) => { cap(s, "verdict-return").roadmap = "P-99"; }, "NEXT_WITHOUT_ROADMAP"],
    ["a next item with a gap reason", (s) => { cap(s, "verdict-return").gap = "open"; }, "NEXT_WITH_GAP"],
    ["a next item with evidence", (s) => { cap(s, "verdict-return").code = []; }, "OPEN_WITH_EVIDENCE"],
    ["a gap with tests", (s) => { cap(s, "model-evals").tests = []; }, "OPEN_WITH_EVIDENCE"],
    ["a gap without a reason", (s) => { cap(s, "model-evals").gap = " "; }, "GAP_WITHOUT_REASON"],
    ["a gap with a roadmap entry", (s) => { cap(s, "model-evals").roadmap = "P-1"; }, "GAP_WITH_ROADMAP"],
    ["a practice neither cited nor set outside", (s) => { delete s.practices[2].outside; }, "PRACTICE_UNACCOUNTED"],
    ["a cited practice set outside", (s) => { s.practices[0].outside = "not ours"; }, "PRACTICE_CITED_AND_OUTSIDE"],
    ["a capability on an architect-os stage", (s) => { ready(s).stage = "deliver"; }, "CAPABILITY_OUTSIDE_SPEC"],
    ["a page outside its practice", (s) => { ready(s).page = 34; }, "SLICE_PAGE_OUTSIDE_PRACTICE"],
    ["a page below its practice", (s) => { ready(s).page = 18; }, "SLICE_PAGE_OUTSIDE_PRACTICE"],
    ["a practice without a page", (s) => { delete ready(s).page; }, "SLICE_PAGE_OUTSIDE_PRACTICE"],
    ["a page without a practice", (s) => { delete ready(s).practice; }, "SLICE_UNKNOWN_PRACTICE"],
    ["a practice the figure lacks", (s) => { ready(s).practice = "ship-it"; }, "SLICE_UNKNOWN_PRACTICE"],
    ["a live run that exercised a gap", (s) => { s.live_runs[0].exercised.push("model-evals"); }, "LIVE_RUN_NOT_READY"],
    ["a live run with a short record commit", (s) => { s.live_runs[0].record.commit = "35ea1edd"; }, "SLICE_BAD_COMMIT"],
    ["a live run with a short Spec commit", (s) => { s.live_runs[0].spec_commit = "013204a3"; }, "SLICE_BAD_COMMIT"],
    ["a live run that does not say what it left out", (s) => { s.live_runs[0].not_exercised = ""; }, "SLICE_MISSING_TEXT"],
    ["a live run record with an unknown key", (s) => { s.live_runs[0].record.url = "x"; }, "SLICE_UNKNOWN_KEY"],
    ["a status word in a title", (s) => { ready(s).title = "Plan review, Ready"; }, "TYPOGRAPHY_STATUS_WORD"],
  ];
  it.each(lies)("%s", (_name, lie, code) => {
    const slice = copy();
    lie(slice);
    expect(codes(slice)).toContain(code);
  });

  it("refuses a ready capability whose test was renamed in the repository", () => {
    const path = cap(SLICE, "plan-review").tests[0].path;
    const renamed = REPO.read(path).replace(cap(SLICE, "plan-review").tests[0].title, "something else");
    expect(codes(SLICE, overlay({ [path]: renamed }))).toEqual(["EVIDENCE_TEST_TITLE_ABSENT"]);
  });

  it("accepts a test title in single quotes, and refuses one that only appears as prose", () => {
    const entry = cap(SLICE, "plan-review").tests[0];
    const text = REPO.read(entry.path);
    const single = text.replace(`("${entry.title}"`, `('${entry.title}'`);
    expect(codes(SLICE, overlay({ [entry.path]: single }))).toEqual([]);
    const prose = text.replace(`("${entry.title}"`, `(\`${entry.title}\``);
    expect(codes(SLICE, overlay({ [entry.path]: prose }))).toEqual(["EVIDENCE_TEST_TITLE_ABSENT"]);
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
  it("draws a gap turned ready as ready, and its practice covered", () => {
    const slice = copy();
    const turned = cap(slice, "intent-artifact");
    Object.assign(turned, { status: "ready", code: cap(slice, "clarify-request").code, tests: cap(slice, "clarify-request").tests });
    delete turned.gap;
    expect(badgeIn(renderFlow(SLICE), "cap-intent-artifact")).toBe("gap");
    expect(badgeIn(renderFlow(slice), "cap-intent-artifact")).toBe("ready");
    expect(coverageIn(renderPlaybook(SLICE), "capture-intent")).toBe("partial");
    expect(coverageIn(renderPlaybook(slice), "capture-intent")).toBe("covered");
  });

  it("draws a ready capability turned gap as a gap, and its practice partial", () => {
    const slice = copy();
    const turned = cap(slice, "review-dossier");
    Object.assign(turned, { status: "gap", gap: "not built" });
    delete turned.code;
    delete turned.tests;
    expect(badgeIn(renderFlow(slice), "cap-review-dossier")).toBe("gap");
    expect(coverageIn(renderPlaybook(SLICE), "pr-review")).toBe("covered");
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
    expect(coverage.get("pr-review")).toEqual({ state: "covered", gaps: [], ready: 1, total: 2 });
    expect(coverage.get("plan-mode")).toEqual({ state: "partial", gaps: ["plan-files-risks"], ready: 2, total: 3 });
    expect(coverage.get("evals")).toEqual({ state: "partial", gaps: ["model-evals"], ready: 0, total: 1 });
    const svg = renderPlaybook(SLICE);
    expect(groupOf(svg, "practice-plan-mode")).toContain("p. 19–21 · 2 of 3 built");
    expect(groupOf(svg, "practice-skills")).toContain("outside Spec");
    expect(groupOf(svg, "practice-skills")).not.toContain("data-status");
  });

  it("marks the entry points of the figure, computed from its required edges", () => {
    const svg = renderPlaybook(SLICE);
    expect(groupOf(svg, "practice-hooks")).toContain('width="4"');
    expect(groupOf(svg, "practice-evals")).not.toContain('width="4"');
  });

  it("keeps a status word inside its badge only", () => {
    for (const svg of [REPO.read(FLOW_PATH), REPO.read(PLAYBOOK_PATH)]) {
      const outside = svg.replace(/<g class="badge"[^>]*>.*?<\/g>/g, "");
      const texts = [...outside.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
      expect(texts.length).toBeGreaterThan(20);
      expect(texts.filter((t) => /\b(ready|gap|next|covered|partial)\b/i.test(t))).toEqual([]);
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
  const { views } = generate(REPO);
  const edits = [
    ["a gap redrawn ready", FLOW_PATH, (svg) => svg.replace(groupOf(svg, "cap-policy-skills"), groupOf(svg, "cap-policy-skills").replace(/>gap</, ">ready<"))],
    ["a partial practice redrawn covered", PLAYBOOK_PATH, (svg) => svg.replace('id="practice-evals" data-coverage="partial"', 'id="practice-evals" data-coverage="covered"')],
    ["a README row turned ready", README_PATH, (md) => md.replace("| Evals of the prompts with a real model | 2 · Verify the PRD | `gap`", "| Evals of the prompts with a real model | 2 · Verify the PRD | `ready`")],
  ];
  it.each(edits)("%s", (_name, path, edit) => {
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
    expect(main(["--write"], overlay({ [SLICE_PATH]: JSON.stringify(broken) }), () => refused.push("w"), (l) => refused.push(l))).toBe(2);
    expect(refused).toEqual(["SLICE_BAD_VERSION version"]);
  });

  it("reads a missing file as undefined", () => {
    expect(fileRepo(ROOT).read("no/such/file")).toBeUndefined();
    expect(fileRepo(join(ROOT, "docs")).read("ROADMAP.md")).toContain("**P-1**");
  });

  it("refuses a README without exactly one block", () => {
    expect(() => withReadmeBlock("no block", SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock(`${END}\n${BEGIN}`, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock(`${BEGIN}${END}${BEGIN}`, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock(`${BEGIN}${END}${END}`, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(withReadmeBlock(`a ${BEGIN} old ${END} b`, SLICE)).toBe(`a ${renderReadmeBlock(SLICE)} b`);
  });

  it("escapes a pipe or a line break of a cell", () => {
    const slice = copy();
    cap(slice, "model-evals").gap = "a | b\nc";
    expect(renderReadmeBlock(slice)).toContain("| a \\| b c |");
  });
});

describe("layout refusals", () => {
  const nodes = layout(SLICE);
  it("refuses an arrow across a practice, along another arrow, or not straight", () => {
    const evals = nodes.get("evals");
    const across = [{ x: evals.x - 10, y: evals.cy }, { x: evals.x + 10, y: evals.cy }];
    expect(pathConflict(across, [], nodes, [])).toBe("PLAYBOOK_EDGE_CROSSES_NODE evals");
    const below = [{ x: evals.x - 10, y: evals.y + evals.h + 1 }, { x: evals.x + 10, y: evals.y + evals.h + 1 }];
    expect(pathConflict(below, [], nodes, [])).toBe("PLAYBOOK_EDGE_CROSSES_NODE evals");
    expect(pathConflict(across, ["evals"], nodes, [])).toBeNull();
    const lane = [{ x: 10, y: 20 }, { x: 60, y: 20 }];
    expect(pathConflict(lane, [], nodes, [[{ x: 50, y: 23 }, { x: 90, y: 23 }]])).toBe("PLAYBOOK_EDGES_OVERLAP");
    expect(pathConflict(lane, [], nodes, [[{ x: 50, y: 24 }, { x: 90, y: 24 }]])).toBeNull();
    expect(pathConflict(lane, [], nodes, [[{ x: 60, y: 20 }, { x: 90, y: 20 }]])).toBeNull();
    expect(pathConflict(lane, [], nodes, [[{ x: 30, y: 0 }, { x: 30, y: 40 }]])).toBeNull();
    const up = [{ x: 30, y: 10 }, { x: 30, y: 50 }];
    expect(pathConflict(up, [], nodes, [[{ x: 32, y: 40 }, { x: 32, y: 90 }]])).toBe("PLAYBOOK_EDGES_OVERLAP");
    expect(pathConflict([{ x: 0, y: 0 }, { x: 5, y: 5 }], [], nodes, [])).toBe("PLAYBOOK_EDGE_NOT_STRAIGHT");
  });

  it("routes every edge of the figure, and refuses one no shape can draw", () => {
    expect(routeEdges(SLICE, nodes)).toHaveLength(SLICE.edges.length);
    const walled = new Map(nodes);
    walled.set("wall", { x: -1000, y: -1000, w: 4000, h: 4000 });
    expect(() => routeEdges(SLICE, walled)).toThrow("LAYOUT_NO_ROUTE: capture-intent -> requirements-design");
  });

  it("refuses a text wider than its place, and wraps prose under its width", () => {
    expect(() => fit("x".repeat(40), 10, 100, "here")).toThrow("LAYOUT_TEXT_OVERFLOW: here");
    const exact = textWidth("x".repeat(10), 10);
    expect(exact).toBeCloseTo(55);
    expect(fit("x".repeat(10), 10, exact, "here")).toBe("x".repeat(10));
    expect(() => fit("x".repeat(10), 10, exact - 0.01, "here")).toThrow("LAYOUT_TEXT_OVERFLOW");
    expect(wrap("aa bb cc", 10, 20)).toEqual(["aa", "bb", "cc"]);
    expect(wrap("aa bb cc", 10, 30)).toEqual(["aa bb", "cc"]);
    expect(wrap("aa bb", 10, textWidth("aa bb", 10))).toEqual(["aa bb"]);
    expect(() => wrap("toolongword", 10, 20)).toThrow("LAYOUT_TEXT_OVERFLOW");
  });

  it("draws a badge as one group that carries its word", () => {
    expect(badge("next", 10, 20)).toBe('<g class="badge" data-status="next"><rect x="10" y="20" width="36" height="17" rx="8.5" fill="#ddf4ff" stroke="#0969da" stroke-dasharray="4 3"/><text x="28" y="32.5" font-size="10.5" fill="#0969da" font-weight="600" text-anchor="middle">next</text></g>');
  });

  it("renders the same bytes twice, with LF line ends", () => {
    expect(renderFlow(SLICE)).toBe(renderFlow(copy()));
    expect(renderPlaybook(SLICE)).not.toContain("\r");
  });
});
