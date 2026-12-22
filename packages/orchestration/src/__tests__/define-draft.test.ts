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
import { defineDraftViolations, defineUnseenCharacters, emptiedDefinitions, unseenDefinitions, unseenViolation } from "../define-draft.js";
import { MAX_ATTEMPTS } from "../handlers/section-generation-constants.js";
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
  it("names every criterion a coverage table defines a second time, once: what the table leaves out goes with it", () => {
    expect(defineDraftViolations(run({ requirements: REQUIREMENTS }), "acceptance_criteria", CRITERIA + COVERAGE)).toEqual([
      "acceptance: Define identifiers must be unique: AC-1, AC-2.",
    ]);
  });

  it("names a requirement defined a second time without a statement for the repetition alone", () => {
    expect(defineDraftViolations(run({}), "requirements", REQUIREMENTS + "- **FR-1**:\n"))
      .toEqual(["requirements: Define identifiers must be unique: FR-1."]);
  });

  it("names together the criteria that break one rule, beside one defined twice", () => {
    expect(defineDraftViolations(run({ requirements: REQUIREMENTS }), "acceptance_criteria",
      "- AC-1: a truthy entry adds its key (FR-1).\n- AC-2:\n- AC-3: adds nothing.\n- AC-1: again (FR-2).")).toEqual([
      "acceptance AC-2 text: The definition states nothing in prose.",
      "acceptance AC-2, AC-3 requirement_ids: names no requirement; end the criterion with a reference, e.g. (FR-001) or (NFR-001)",
      "acceptance: Define identifiers must be unique: AC-1.",
    ]);
  });

  it("names a requirement a traceability table defines a second time, before any criterion is drafted", () => {
    expect(defineDraftViolations(run({}), "requirements", REQUIREMENTS + TRACE))
      .toEqual(["requirements: Define identifiers must be unique: FR-1."]);
  });

  it("names a requirement no criterion covers, and a reference to a requirement never defined", () => {
    expect(defineDraftViolations(run({ requirements: REQUIREMENTS }), "acceptance_criteria",
      "- **AC-1**: a Map with a truthy entry adds its key (FR-3).\n")).toEqual([
      "These requirements are referenced and never defined: FR-3.",
      "These requirements have no acceptance criterion: FR-1, FR-2.",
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

describe("emptiedDefinitions", () => {
  it("keeps every identifier a section defines and nothing of what it says, so that each breaks every rule on its own", () => {
    expect(emptiedDefinitions("requirements", REQUIREMENTS)).toBe("- FR-1:\n- FR-2:");
    expect(emptiedDefinitions("acceptance_criteria", CRITERIA)).toBe("- AC-1:\n- AC-2:");
    expect(emptiedDefinitions("overview", REQUIREMENTS + CRITERIA)).toBe("");
    expect(defineDraftViolations(run({}), "requirements", emptiedDefinitions("requirements", REQUIREMENTS)))
      .toEqual(["requirements FR-1, FR-2 text: The definition states nothing in prose."]);
  });
});

describe("unseenDefinitions", () => {
  it("has every identifier a section defines refused in one violation, with the longest name of the class, and the carriage return", () => {
    const rule = "Write plain text: no invisible character, no tab, no carriage return alone, and no emoji presentation selector U+FE0F after an emoji.";
    expect(unseenViolation(run({}), "requirements", unseenDefinitions("requirements", REQUIREMENTS)))
      .toEqual([`[unseen_character] TEXT_UNSEEN_CHARACTER: requirements U+000D, FR-1 U+10FFFF, FR-2 U+10FFFF. ${rule}`]);
    expect(unseenViolation(run({ requirements: REQUIREMENTS }), "acceptance_criteria", unseenDefinitions("acceptance_criteria", CRITERIA)))
      .toEqual([`[unseen_character] TEXT_UNSEEN_CHARACTER: acceptance_criteria U+000D, AC-1 U+10FFFF, AC-2 U+10FFFF. ${rule}`]);
    expect(unseenViolation(run({}), "requirements", REQUIREMENTS)).toEqual([]);
    const third = "- **FR-3**: a WeakMap is refused.\n";
    expect(unseenViolation(run({}), "requirements", unseenDefinitions("requirements", REQUIREMENTS + third)))
      .toEqual([`[unseen_character] TEXT_UNSEEN_CHARACTER: requirements U+000D, FR-1 U+10FFFF, FR-2 U+10FFFF and 1 more. ${rule}`]);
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
    const broken = "- **AC-3**: it adds nothing.\n" + CRITERIA + COVERAGE;
    const { state, active } = drafting(run({ requirements: REQUIREMENTS }));
    const retried = validateAndAdvance(state, active, broken, draftAction);
    const section = retried.state.sections.find(({ section_type }) => section_type === "acceptance_criteria")!;
    expect(section.status).toBe("generating");
    expect(section.attempt).toBe(2);
    // All of them in one violation, which says once what an identifier opens.
    const found = defineDraftViolations(state, "acceptance_criteria", broken);
    expect(found.length).toBeGreaterThan(1);
    expect(section.last_violations).toEqual([`[define_projection] ${found.join(" ")} ` +
      "Each identifier opens one definition: a line or a table row that starts with an identifier defines it again."]);
    expect(retried.action).toMatchObject({ kind: "emit_message" });
    const passed = validateAndAdvance(retried.state, section, CRITERIA, draftAction);
    expect(passed.state.sections.find(({ section_type }) => section_type === "acceptance_criteria")!.status).toBe("passed");
  });
});

describe("defineUnseenCharacters (architect-os §282)", () => {
  it("names each requirement and criterion that holds a character of the class, by identifier and code point", () => {
    const requirements = "- **FR-1**: clsx adds the key\tof each truthy Map entry.\n- **FR-2**: a falsy Map entry adds \u00adnothing.\n";
    expect(defineUnseenCharacters(run({}), "requirements", requirements)).toEqual([
      "FR-1 U+0009",
      "FR-2 U+00AD",
    ]);
    // The class is not a violation of the projection: each is named once, by its own rule.
    expect(defineDraftViolations(run({}), "requirements", requirements)).toEqual([]);
    const criteria = "- **AC-1**: a Map with a truthy entry adds its key \u26a0\ufe0f (FR-1).\n- **AC-2**: a falsy entry adds nothing (FR-2).\n";
    expect(defineUnseenCharacters(run({ requirements: REQUIREMENTS }), "acceptance_criteria", criteria))
      .toEqual(["AC-1 U+FE0F"]);
  });

  it("names only the characters of the class, beside the projection's other violations, which it leaves to them", () => {
    const repeated = REQUIREMENTS + "- **FR-1**: clsx adds \u00adno key twice.\n";
    expect(defineUnseenCharacters(run({}), "requirements", repeated)).toEqual(["FR-1 U+00AD"]);
    expect(defineDraftViolations(run({}), "requirements", repeated)).toEqual(["requirements: Define identifiers must be unique: FR-1."]);
    expect(defineUnseenCharacters(run({}), "requirements", REQUIREMENTS + "- **FR-1**: clsx adds no key twice.\n")).toEqual([]);
  });

  it("refuses a carriage return in the section, which the Markdown would read as a line end", () => {
    expect(defineUnseenCharacters(run({}), "requirements", REQUIREMENTS.replace(" adds", "\radds")))
      .toEqual(["requirements U+000D"]);
    expect(defineUnseenCharacters(run({ requirements: REQUIREMENTS }), "acceptance_criteria", CRITERIA.replace(" adds", "\radds")))
      .toEqual(["acceptance_criteria U+000D"]);
  });

  it("names the run when its name holds a character of the class, with no identifier", () => {
    const state = { ...run({ requirements: REQUIREMENTS }), run_id: "run\u200bdefine" };
    expect(defineUnseenCharacters(state, "acceptance_criteria", CRITERIA)).toEqual(["run_id U+200B"]);
  });

  it("keeps the line feed and legitimate text, and reads no Define where the projection reads none", () => {
    const legit = "- **FR-1**: clsx adds \u00ab la cl\u00e9 \u00bb \u2014 a\u00a0b \u2192 \u4e2d\u6587 \u2705 \u{1f44d}\u{1f3fd} \u{1f1eb}\u{1f1f7}.\n" +
      "- **FR-2**: a falsy Map entry adds nothing.\n";
    expect(defineUnseenCharacters(run({}), "requirements", legit)).toEqual([]);
    expect(defineUnseenCharacters(run({}), "overview", "a\u200db\r")).toEqual([]);
    expect(defineUnseenCharacters(run({}, false), "requirements", "- **FR-1**: a\u200db\r\n")).toEqual([]);
  });
});

describe("a planning run drafts its section again when a Define text holds a character of the class", () => {
  const draftAction = (_state: PipelineState, section: SectionStatus, _recall: string, prior: readonly string[]) =>
    ({ kind: "emit_message" as const, message: `${section.section_type} again: ${prior.join(" | ")}` });

  it("feeds the named refusal back, then passes the plain draft", () => {
    const state = run({});
    const active = { ...state.sections.find(({ section_type }) => section_type === "requirements")!, status: "generating" as const };
    const drafting = { ...state, sections: state.sections.map((s) => s.section_type === "requirements" ? active : s) };
    const retried = validateAndAdvance(drafting, active, REQUIREMENTS.replace("truthy", "truthy\u200d"), draftAction);
    const section = retried.state.sections.find(({ section_type }) => section_type === "requirements")!;
    expect(section).toMatchObject({ status: "generating", attempt: 2 });
    expect(section.last_violations).toEqual(["[unseen_character] TEXT_UNSEEN_CHARACTER: FR-1 U+200D. " +
      "Write plain text: no invisible character, no tab, no carriage return alone, and no emoji presentation selector U+FE0F after an emoji."]);
    const passed = validateAndAdvance(retried.state, section, REQUIREMENTS, draftAction);
    expect(passed.state.sections.find(({ section_type }) => section_type === "requirements")!.status).toBe("passed");
  });

  it("fails the section, and serves no Define, when its last draft still holds one", () => {
    const state = run({});
    const last = { ...state.sections.find(({ section_type }) => section_type === "requirements")!, status: "generating" as const,
      attempt: MAX_ATTEMPTS };
    const drafting = { ...state, sections: state.sections.map((s) => s.section_type === "requirements" ? last : s) };
    const failed = validateAndAdvance(drafting, last, REQUIREMENTS.replace("truthy", "truthy\u00ad"), draftAction);
    expect(failed.state.sections.find(({ section_type }) => section_type === "requirements")).toMatchObject({
      status: "failed", last_violations: [expect.stringMatching(/^\[unseen_character\] TEXT_UNSEEN_CHARACTER: FR-1 U\+00AD\. /)],
    });
    expect(failed.state.error_kinds.at(-1)).toBe("section_failure");
  });
});
