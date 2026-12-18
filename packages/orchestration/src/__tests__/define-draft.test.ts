/**
 * The Define a drafted section projects is checked where the section is
 * drafted, not at the gate after every paid step (#485).
 *
 * source: architect-os rehearsal of 2026-12-18, run run_mxsas2x9_3116kp: a
 * standard Define passed its 11 sections and 55 judged claims, then the gate
 * refused it ("Define identifiers must be unique", "acceptance[34]
 * .requirement_ids" empty). A table that repeats identifiers in its first
 * column is read as second definitions, the criteria ones without the
 * requirement references their list item carried.
 */
import { describe, expect, it } from "vitest";
import { defineDraftViolations } from "../define-draft.js";
import { validateAndAdvance } from "../handlers/section-generation/validate-and-advance.js";
import { newPipelineState, SectionStatusSchema, type PipelineState, type SectionStatus } from "../index.js";

const REQUIREMENTS = "- **FR-1**: clsx adds the key of each truthy Map entry.\n- **FR-2**: a falsy Map entry adds nothing.\n";
const CRITERIA = "- **AC-1**: a Map with a truthy entry adds its key (FR-1).\n- **AC-2**: a falsy entry adds nothing (FR-2).\n";
const COVERAGE = "\n## Coverage\n\n| AC | Requirement |\n|---|---|\n| AC-1 | FR-1 |\n| AC-2 | FR-2 |\n";
const TRACE = "\n## Traceability\n\n| ID | Covered by |\n|---|---|\n| FR-1 | AC-1 |\n";

const route = (model: string) => ({ provider: "anthropic", model });

function run(sections: Partial<Record<"requirements" | "acceptance_criteria", string>>, planning = true): PipelineState {
  const seed = newPipelineState({
    run_id: "run_define_draft",
    feature_description: "Let clsx accept a Map.",
    ...(planning && {
      planning_request: { step: "map", drafter: route("claude-fable-5-2"), reviewer: route("claude-opus-5-5"), verdict_cap: 60 },
    }),
  });
  return {
    ...seed,
    current_step: "section_generation",
    prd_context: "feature",
    sections: (["overview", "requirements", "acceptance_criteria", "testing"] as const).map((section_type) =>
      SectionStatusSchema.parse({
        section_type,
        status: sections[section_type as "requirements"] === undefined ? "pending" : "passed",
        attempt: 1,
        violation_count: 0,
        ...(sections[section_type as "requirements"] !== undefined && { content: sections[section_type as "requirements"] }),
      })),
  };
}

describe("defineDraftViolations", () => {
  it("names every criterion a coverage table defines a second time, and its missing references", () => {
    expect(defineDraftViolations(run({ requirements: REQUIREMENTS }), "acceptance_criteria", CRITERIA + COVERAGE)).toEqual([
      "acceptance AC-1 (definition 2) text: The definition states nothing in prose.",
      "acceptance AC-1 (definition 2) requirement_ids: Too small: expected array to have >=1 items",
      "acceptance AC-2 (definition 2) text: The definition states nothing in prose.",
      "acceptance AC-2 (definition 2) requirement_ids: Too small: expected array to have >=1 items",
      "acceptance: Define identifiers must be unique: AC-1, AC-2.",
    ]);
  });

  it("names a requirement a traceability table defines a second time, before any criterion is drafted", () => {
    expect(defineDraftViolations(run({}), "requirements", REQUIREMENTS + TRACE))
      .toEqual(["requirements: Define identifiers must be unique: FR-1."]);
  });

  it("names a requirement no criterion covers, and a reference to a requirement never defined", () => {
    expect(defineDraftViolations(run({ requirements: REQUIREMENTS }), "acceptance_criteria",
      "- **AC-1**: a Map with a truthy entry adds its key (FR-3).\n")).toEqual([
      "AC-1 references unknown requirement FR-3.",
      "FR-1 has no acceptance criterion.",
      "FR-2 has no acceptance criterion.",
    ]);
  });

  it("names a requirement whose definition states nothing", () => {
    expect(defineDraftViolations(run({}), "requirements", REQUIREMENTS + "- **FR-3**: `Map`\n"))
      .toEqual(["requirements FR-3 text: The definition states nothing in prose."]);
  });

  it("refuses a requirements draft that defines no requirement", () => {
    expect(defineDraftViolations(run({}), "requirements", "The change needs no requirement.\n"))
      .toEqual(["requirements: Too small: expected array to have >=1 items"]);
  });

  it("checks the criteria against the requirements already drafted, not an earlier draft of them", () => {
    // In a revision every section is pending again and keeps its earlier text until it is drafted.
    const state = run({ requirements: REQUIREMENTS });
    const revising = { ...state, sections: state.sections.map((section) =>
      section.section_type === "acceptance_criteria" ? { ...section, status: "pending" as const, content: CRITERIA + COVERAGE } : section) };
    expect(defineDraftViolations(revising, "acceptance_criteria", CRITERIA)).toEqual([]);
    expect(defineDraftViolations(revising, "requirements", REQUIREMENTS)).toEqual([]);
  });

  it("checks no criteria against requirements that failed or are not drafted", () => {
    const failed = run({ requirements: REQUIREMENTS });
    const requirementsFailed = { ...failed, sections: failed.sections.map((section) =>
      section.section_type === "requirements" ? { ...section, status: "failed" as const } : section) };
    expect(defineDraftViolations(requirementsFailed, "acceptance_criteria", CRITERIA + COVERAGE)).toEqual([]);
    expect(defineDraftViolations(run({}), "acceptance_criteria", CRITERIA + COVERAGE)).toEqual([]);
    // Another section passed is not the requirements passed; a run that plans no requirements section has none.
    const drafted = run({});
    const overviewPassed = { ...drafted, sections: drafted.sections.map((section) =>
      section.section_type === "overview" ? { ...section, status: "passed" as const, content: "Clsx accepts a Map." } : section) };
    expect(defineDraftViolations(overviewPassed, "acceptance_criteria", CRITERIA + COVERAGE)).toEqual([]);
    const unplanned = { ...overviewPassed, sections: overviewPassed.sections.filter(({ section_type }) => section_type !== "requirements") };
    expect(defineDraftViolations(unplanned, "acceptance_criteria", CRITERIA + COVERAGE)).toEqual([]);
  });

  it.each(["overview", "testing"] as const)("reads no Define in a %s draft", (section) => {
    expect(defineDraftViolations(run({ requirements: REQUIREMENTS }), section, CRITERIA + COVERAGE)).toEqual([]);
  });

  it("holds only a planning run, whose Define is what the run delivers", () => {
    expect(defineDraftViolations(run({ requirements: REQUIREMENTS }, false), "acceptance_criteria", CRITERIA + COVERAGE)).toEqual([]);
  });
});

describe("a planning run drafts its criteria again when they project an invalid Define", () => {
  const draftAction = (_state: PipelineState, section: SectionStatus, _recall: string, prior: readonly string[]) =>
    ({ kind: "emit_message" as const, message: `${section.section_type} again: ${prior.join(" | ")}` });

  function drafting(state: PipelineState): { state: PipelineState; active: SectionStatus } {
    const active = { ...state.sections.find(({ section_type }) => section_type === "acceptance_criteria")!, status: "generating" as const };
    return { state: { ...state, sections: state.sections.map((s) => s.section_type === active.section_type ? active : s) }, active };
  }

  it("retries with each violation as feedback, then passes the repaired draft", () => {
    const { state, active } = drafting(run({ requirements: REQUIREMENTS }));
    const retried = validateAndAdvance(state, active, CRITERIA + COVERAGE, draftAction);
    const section = retried.state.sections.find(({ section_type }) => section_type === "acceptance_criteria")!;
    expect(section.status).toBe("generating");
    expect(section.attempt).toBe(2);
    expect(section.last_violations).toContain("[define_projection] acceptance: Define identifiers must be unique: AC-1, AC-2. " +
      "Each identifier opens one definition: a line or a table row that starts with an identifier defines it again.");
    expect(retried.action).toMatchObject({ kind: "emit_message" });
    const passed = validateAndAdvance(retried.state, section, CRITERIA, draftAction);
    expect(passed.state.sections.find(({ section_type }) => section_type === "acceptance_criteria")!.status).toBe("passed");
  });
});
