/**
 * docs/diagrams/spec-slice.json draws the playbook's figure as the PDF does,
 * and a broken copy of it is refused by name and place.
 */

import { describe, expect, it } from "vitest";
import { ARCHITECTURE_PATH, CHANGE_VIEW_PATH, FLOW_PATH, HERO_VIEW_PATH, RUN_PATH, generate, staleViews } from "./spec-diagrams.mjs";
import { entryPractices, validateSlice, vitestProjects } from "./slice-model.mjs";
import { PAGE_PATHS, REPO, SLICE, at, cap, codes, copy, overlay } from "./test-support.mjs";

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
    expect([...views.keys()]).toEqual([HERO_VIEW_PATH, FLOW_PATH, ARCHITECTURE_PATH, RUN_PATH, CHANGE_VIEW_PATH, ...PAGE_PATHS]);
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
    ["a coverage typed by hand", (s) => { cap(s, "plan-review").coverage = "covered"; }, "SLICE_UNKNOWN_KEY", `${at("plan-review")}.coverage`],
    ["a status outside the list", (s) => { cap(s, "plan-review").status = "done"; }, "SLICE_BAD_STATUS", at("plan-review")],
    ["another version", (s) => { s.version = 2; }, "SLICE_BAD_VERSION", "version"],
    ["practices that are not a list", (s) => { s.practices = {}; }, "SLICE_NOT_LIST", "practices"],
    ["live runs that are not a list", (s) => { s.live_runs = null; }, "SLICE_NOT_LIST", "live_runs"],
    ["a null playbook", (s) => { s.playbook = null; }, "SLICE_NOT_OBJECT", "playbook"],
    ["a playbook that is a string", (s) => { s.playbook = "x"; }, "SLICE_NOT_OBJECT", "playbook"],
    ["a null practice", (s) => { s.practices.push(null); }, "SLICE_NOT_OBJECT", "practices[12]"],
    ["a null edge", (s) => { s.edges.push(null); }, "SLICE_NOT_OBJECT", "edges[17]"],
    ["a null stage", (s) => { s.stages.push(null); }, "SLICE_NOT_OBJECT", "stages[3]"],
    ["a null architect-os", (s) => { s.architect_os = null; }, "SLICE_NOT_OBJECT", "architect_os"],
    ["a null capability", (s) => { s.capabilities.push(null); }, "SLICE_NOT_OBJECT", `capabilities[${SLICE.capabilities.length}]`],
    ["a capability that is a list", (s) => { s.capabilities.push([]); }, "SLICE_NOT_OBJECT", `capabilities[${SLICE.capabilities.length}]`],
    ["a null code entry", (s) => { cap(s, "plan-review").code.push(null); }, "SLICE_NOT_OBJECT", `${at("plan-review")}.code[1]`],
    ["a null test entry", (s) => { cap(s, "plan-review").tests.push(null); }, "SLICE_NOT_OBJECT", `${at("plan-review")}.tests[1]`],
    ["a null absence probe", (s) => { s.capabilities.push({ id: "synthetic-gap", stage: "verify", title: "Synthetic missing capability", status: "gap", practice: "evals", page: 34, gap: "missing", absent: [null] }); }, "SLICE_NOT_OBJECT", `capabilities[${SLICE.capabilities.length}].absent[0]`],
    ["a null live run", (s) => { s.live_runs.push(null); }, "SLICE_NOT_OBJECT", `live_runs[${SLICE.live_runs.length}]`],
    ["a null live record", (s) => { s.live_runs[0].record = null; }, "SLICE_NOT_OBJECT", "live_runs[0].record"],
    ["a playbook hash that is not SHA-256", (s) => { s.playbook.sha256 = "af28"; }, "SLICE_BAD_SHA256", "playbook.sha256"],
    ["a playbook hash with a prefix", (s) => { s.playbook.sha256 = `x${HEX64}`; }, "SLICE_BAD_SHA256", "playbook.sha256"],
    ["a playbook hash with a suffix", (s) => { s.playbook.sha256 = `${HEX64}x`; }, "SLICE_BAD_SHA256", "playbook.sha256"],
    ["a playbook without its title", (s) => { s.playbook.title = " "; }, "SLICE_MISSING_TEXT", "playbook.title"],
    ["a column the figure lacks", (s) => { s.practices[0].column = "Ops"; }, "SLICE_BAD_COLUMN", "practices[0]"],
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
    ["a shape left from the arrows this file no longer places", (s) => { s.edges[0].route = "line"; }, "SLICE_UNKNOWN_KEY", "edges[0].route"],
    ["an edge drawn twice", (s) => { s.edges.push({ ...s.edges[0] }); }, "SLICE_DUPLICATE_EDGE", "edges[17]"],
    ["a capability listed twice", (s) => { s.capabilities.push({ ...cap(s, "intent-artifact") }); }, "SLICE_DUPLICATE_ID", "capabilities:intent-artifact"],
    ["a practice listed twice", (s) => { s.practices.push({ ...s.practices[2] }); }, "SLICE_DUPLICATE_ID", "practices:skills"],
    ["a stage listed twice", (s) => { s.stages[2].id = "verify"; }, "SLICE_DUPLICATE_ID", "stages:verify"],
    ["a stage of architect-os, whose stations the shared picture holds", (s) => { s.stages[2].owner = "architect-os"; }, "SLICE_BAD_OWNER", "stages[2]"],
    ["stages out of order", (s) => { s.stages[1].number = 3; }, "SLICE_STAGE_ORDER", "stages[1]"],
    ["a stage of a third owner", (s) => { s.stages[0].owner = "other"; }, "SLICE_BAD_OWNER", "stages[0]"],
    ["a stage with a blank text", (s) => { s.stages[0].text = " "; }, "SLICE_MISSING_TEXT", "stages[0]"],
    ["a stage without an example", (s) => { delete s.stages[0].example; }, "SLICE_NOT_OBJECT", "stages[0].example"],
    ["an example without words", (s) => { s.stages[0].example.says = []; }, "SLICE_MISSING_TEXT", "stages[0].example.says"],
    ["an example whose row lacks its words", (s) => { s.stages[0].example.says = [["You ask"]]; }, "SLICE_MISSING_TEXT", "stages[0].example.says"],
    ["an example with a blank title", (s) => { s.stages[0].example.title = ""; }, "SLICE_MISSING_TEXT", "stages[0].example.title"],
    ["an example from a file that does not exist", (s) => { s.stages[0].example.path = "nowhere.json"; }, "EXAMPLE_FILE_MISSING", "stages[0].example:nowhere.json"],
    ["an example written for the image", (s) => { s.stages[0].example.says[1][1] = "Shall we ship it?"; }, "EXAMPLE_NOT_HELD", "stages[0].example:Shall we ship it?"],
    ["a stage without a title", (s) => { s.stages[0].title = ""; }, "SLICE_MISSING_TEXT", "stages[0]"],
    ["a stage whose text is a list", (s) => { s.stages[0].text = ["one", "two"]; }, "SLICE_MISSING_TEXT", "stages[0]"],
    ["a short architect-os commit", (s) => { s.architect_os.commit = "35ea1edd"; }, "SLICE_BAD_COMMIT", "architect_os.commit"],
    ["an architect-os commit with a prefix", (s) => { s.architect_os.commit = `x${HEX40}`; }, "SLICE_BAD_COMMIT", "architect_os.commit"],
    ["an architect-os commit with a suffix", (s) => { s.architect_os.commit = `${HEX40}x`; }, "SLICE_BAD_COMMIT", "architect_os.commit"],
    ["architect-os without its note", (s) => { s.architect_os.note = ""; }, "SLICE_MISSING_TEXT", "architect_os"],
    ["architect-os without its repository", (s) => { s.architect_os.repository = ""; }, "SLICE_MISSING_TEXT", "architect_os"],
    ["a capability without a title", (s) => { cap(s, "plan-review").title = ""; }, "SLICE_MISSING_TEXT", at("plan-review")],
    ["a capability without an id", (s) => { cap(s, "plan-review").id = ""; }, "SLICE_MISSING_TEXT", at("plan-review")],
    ["a capability id with a quote", (s) => { cap(s, "plan-review").id = 'plan"review'; }, "SLICE_BAD_ID", at("plan-review")],
    ["a capability id with a trailing dash", (s) => { cap(s, "plan-review").id = "plan-"; }, "SLICE_BAD_ID", at("plan-review")],
    ["a capability id in capitals", (s) => { cap(s, "plan-review").id = "Plan-review"; }, "SLICE_BAD_ID", at("plan-review")],
    ["a code path with a parenthesis", (s) => { cap(s, "plan-review").code[0].path = "a)b.ts"; }, "SLICE_BAD_PATH", `${at("plan-review")}.code[0]`],
    ["a test path with a space", (s) => { cap(s, "plan-review").tests[0].path = "a b.test.ts"; }, "SLICE_BAD_PATH", `${at("plan-review")}.tests[0]`],
    ["a code path with a prefix outside the set", (s) => { cap(s, "plan-review").code[0].path = " packages/x.ts"; }, "SLICE_BAD_PATH", `${at("plan-review")}.code[0]`],
    ["a code path with a suffix outside the set", (s) => { cap(s, "plan-review").code[0].path = "packages/x.ts)"; }, "SLICE_BAD_PATH", `${at("plan-review")}.code[0]`],
    ["a live record path that leaves its link", (s) => { s.live_runs[0].record.path = "a) b"; }, "SLICE_BAD_PATH", "live_runs[0].record"],
    ["a live record repository that leaves its link", (s) => { s.live_runs[0].record.repository = "x)"; }, "SLICE_BAD_PATH", "live_runs[0].record"],
    ["a roadmap id that is not an id", (s) => { cap(s, "verdict-return-host").roadmap = "**P-1**"; }, "NEXT_WITHOUT_ROADMAP", at("verdict-return-host")],
    ["a roadmap id with a suffix", (s) => { cap(s, "verdict-return-host").roadmap = "P-1x"; }, "NEXT_WITHOUT_ROADMAP", at("verdict-return-host")],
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
    expect(codes(slice)).toEqual([]);
  });
});
