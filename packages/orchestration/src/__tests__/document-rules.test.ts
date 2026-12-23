/**
 * A rule that reads the whole document is held to the section that breaks it,
 * when that section is drafted, and to no kind of PRD that cannot satisfy it
 * (docs/design/document-rules-at-the-draft.md).
 */
import { describe, expect, it } from "vitest";
import type { PRDContext, SectionType } from "@prd-gen/core";
import { projectJudgedDefine } from "../define-handoff.js";
import { documentRuleViolations, runDocumentReport, unruledDefinitions } from "../document-rules.js";
import { validateAndAdvance } from "../handlers/section-generation/validate-and-advance.js";
import { newPipelineState, plannedSections, SectionStatusSchema, type PipelineState, type SectionStatus } from "../index.js";

const route = (model: string) => ({ provider: "anthropic", model });
const requirements = (...rows: string[]) =>
  ["| ID | Requirement | Depends On | Source |", "|---|---|---|---|", ...rows.map((row) => `${row} user-request |`)].join("\n");
const FR_1 = "| FR-001 | The page shows a \"Copy\" button. | — |";
const FR_2 = "| FR-002 | The button copies the text. | FR-001 |";
const AC_1 = "- AC-001: Given a text, when the user presses the \"Copy\" button, then the clipboard holds the text (FR-001, FR-002).";

type Contents = Partial<Record<SectionType, string>>;

/** A run of a kind whose sections in `contents` passed; the others are to be drafted. */
function run(contents: Contents, kind: PRDContext = "feature", planning = true): PipelineState {
  const seed = newPipelineState({
    run_id: "run_document_rules", feature_description: "Copy a text.",
    ...(planning && { planning_request: { step: "copy", drafter: route("claude-fable-5-2"), reviewer: route("claude-opus-5-5"), verdict_cap: 60 } }),
  });
  return {
    ...seed, current_step: "section_generation", prd_context: kind,
    sections: plannedSections(kind, "standard").map((section_type) => SectionStatusSchema.parse({
      section_type, attempt: 1, violation_count: 0, status: contents[section_type] === undefined ? "pending" : "passed", content: contents[section_type],
    })),
  };
}

describe("the document-level rules, on a draft", () => {
  it("name what the draft breaks, with what the sections before it state", () => {
    const state = run({ requirements: requirements(FR_1, FR_2) });
    expect(documentRuleViolations(state, "requirements", requirements(FR_1, "| FR-002 | Copying must be fast. | FR-009 |"))).toEqual([
      "[dependency_targets_defined] 1 dependency target(s) are defined nowhere in the document: FR-009",
      '[measurable_requirements] 1 requirement(s) state an unbounded quality with no number: FR-002 ("fast")',
    ]);
    expect(documentRuleViolations(state, "acceptance_criteria", AC_1.replace(", FR-002", ""))).toEqual([
      "[fr_to_ac_coverage] 1 FR(s) have no acceptance criteria: FR-002",
    ]);
    expect(documentRuleViolations(state, "acceptance_criteria", AC_1)).toEqual([]);
    expect(documentRuleViolations(run({ acceptance_criteria: AC_1 }), "testing", "Replay the copy.")).toEqual([
      "[ac_to_test_coverage] 1 AC(s) have no test coverage: AC-001",
    ]);
  });

  it("ask nothing a section still to write brings, and nothing advisory", () => {
    expect(documentRuleViolations(run({}), "requirements", requirements(FR_1, FR_2))).toEqual([]);
    expect(documentRuleViolations(run({ requirements: requirements(FR_1, FR_2) }), "user_stories", "As a reader, I want to copy (FR-001).")).toEqual([]);
  });

  it("read the draft in the place of its section, not the text it had nor the sections after it", () => {
    // A revision keeps the text of each section until it is drafted again.
    const state = run({ requirements: requirements(FR_1), acceptance_criteria: AC_1, testing: "Replay AC-009." });
    const revising = { ...state, sections: state.sections.map((section) => ({ ...section, status: "pending" as const })) };
    const redrafted = requirements(FR_1, "| FR-003 | The page shows the count. | — |");
    expect(documentRuleViolations(revising, "requirements", redrafted)).toEqual([]);
    expect(documentRuleViolations(state, "requirements", redrafted)).toEqual([]);
  });

  it("leave out a section before it that did not pass: no later draft can write it", () => {
    const state = run({ requirements: requirements(FR_1, FR_2) });
    const failed = { ...state, sections: state.sections.map((section) => ({ ...section, status: section.section_type === "requirements" ? "failed" as const : section.status })) };
    expect(documentRuleViolations(failed, "acceptance_criteria", AC_1)).toEqual([]);
  });

  it("charge a section with nothing the sections before it wrote (review 1 of #510)", () => {
    const prioritised = [
      "| ID | Requirement | Priority | Depends On | Source |", "|---|---|---|---|---|",
      "| FR-001 | The page shows a \"Copy\" button. | P0 | — | user-request |", "| FR-002 | The button copies the text. | P1 | FR-001 | user-request |",
    ].join("\n");
    const total = (sum: number) => `| Phase | SP |\n|---|---|\n| Phase 1 | 8 |\n| Phase 2 | 5 |\n| Total | ${sum} |`;
    const release = run({ requirements: prioritised, acceptance_criteria: AC_1, testing: "Replay AC-001.", deployment: "| Step | Wait |\n|---|---|\n| Canary | 10 minutes |" }, "release");
    expect(documentRuleViolations(release, "timeline", total(13))).toEqual([]);
    const cited = run({ requirements: prioritised, technical_specification: "Remote access follows NIST AC-17." });
    expect(documentRuleViolations(cited, "acceptance_criteria", AC_1)).toEqual([]);
  });

  it("are checked in a planning run alone: an interactive run shows them to its operator", () => {
    const fast = requirements("| FR-001 | Copying must be fast. | — |");
    expect(documentRuleViolations(run({}), "requirements", fast)).toHaveLength(1);
    expect(documentRuleViolations(run({}, "feature", false), "requirements", fast)).toEqual([]);
  });
});

describe("a planning run whose draft breaks a rule of the document", () => {
  const draftAction = (_state: PipelineState, section: SectionStatus) => ({ kind: "emit_message" as const, message: `${section.section_type} again` });
  const drafted = (state: PipelineState, type: SectionType, draft: string) => {
    const active = { ...state.sections.find(({ section_type }) => section_type === type)!, status: "generating" as const };
    const drafting = { ...state, sections: state.sections.map((section) => section.section_type === type ? active : section) };
    return validateAndAdvance(drafting, active, draft, draftAction).state.sections.find(({ section_type }) => section_type === type)!;
  };

  it("drafts that section again, told of the rule, and passes the repaired draft", () => {
    expect(drafted(run({}), "requirements", requirements(FR_1, "| FR-002 | Copying must be fast. | — |"))).toMatchObject({
      status: "generating", attempt: 2,
      last_violations: ['[measurable_requirements] 1 requirement(s) state an unbounded quality with no number: FR-002 ("fast")'],
    });
    expect(drafted(run({}), "requirements", requirements(FR_1, FR_2)).status).toBe("passed");
  });

  it("is told once of what the section and the document both refuse", () => {
    const { last_violations } = drafted(run({}), "performance_requirements", "NFR-001: p95 <= 200 ms, measured with k6. Verdict: PASS");
    expect(last_violations.filter((violation) => violation.startsWith("[honest_verification_verdicts]"))).toHaveLength(1);
  });
});

describe("the document-level rules, on the finished document", () => {
  const contents: Contents = { requirements: requirements(FR_1, FR_2), acceptance_criteria: AC_1 };
  const rules = (state: PipelineState) => runDocumentReport(state.sections).violations.filter(({ isAdvisory }) => !isAdvisory).map(({ rule }) => rule);

  it("ask a kind of PRD without a testing section for no test, and every other kind for one", () => {
    expect(rules(run(contents, "proposal"))).toEqual([]);
    expect(rules(run(contents, "poc"))).toEqual([]);
    expect(rules(run(contents, "bug"))).toEqual(["ac_to_test_coverage"]);
  });

  it("are still held against a section of the plan that failed", () => {
    const state = run({ ...contents, testing: "Replay AC-001." }, "bug");
    const failed = { ...state, sections: state.sections.map((section) => ({ ...section, status: section.section_type === "testing" ? "failed" as const : section.status })) };
    expect(rules(state)).toEqual([]);
    expect(rules(failed)).toEqual(["ac_to_test_coverage"]);
  });

  it("do not refuse the document of a proposal, which then waits for its review alone", () => {
    const refusalOf = (kind: PRDContext) => projectJudgedDefine(run(contents, kind));
    expect(refusalOf("bug")).toEqual({ error: { code: "define_document_invalid", message: "ac_to_test_coverage: 1 AC(s) have no test coverage: AC-001" } });
    expect(refusalOf("proposal")).toMatchObject({ error: { code: "define_not_ready" } });
  });
});

describe("the draft that breaks the most of these rules", () => {
  it("names each item the section defines in every rule that can name it, beside those before it", () => {
    const state = run({ requirements: requirements(FR_1, FR_2) });
    const named = (type: SectionType, text: string) => documentRuleViolations(state, type, unruledDefinitions(type, text)).map((violation) => violation.split(":")[0]);
    expect(named("requirements", requirements(FR_1, FR_2))).toEqual([
      "[dependency_targets_defined] 2 dependency target(s) are defined nowhere in the document",
      "[measurable_requirements] 2 requirement(s) state an unbounded quality with no number",
      "[contradictory_requirements] 1 requirement(s) state a quantity an earlier requirement states differently",
    ]);
    expect(named("acceptance_criteria", `${AC_1}\n${AC_1.replace("001", "002")}`)).toEqual([
      "[fr_to_ac_coverage] 2 FR(s) have no acceptance criteria",
      "[dependency_targets_defined] 2 dependency target(s) are defined nowhere in the document",
      "[testable_acceptance_criteria] 2 acceptance criterion(s) state how a person feels, which no test can observe",
      "[consistent_control_names] 2 acceptance criterion(s) name a control no requirement names",
    ]);
    expect(unruledDefinitions("testing", "Replay AC-001.")).toBe("");
  });
});
