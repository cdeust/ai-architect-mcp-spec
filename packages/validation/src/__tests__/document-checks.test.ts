/**
 * Which document-level rules apply to a document that lacks a section: one
 * still being written, or of a kind that has none
 * (docs/design/document-rules-at-the-draft.md).
 */
import { describe, expect, it } from "vitest";
import { isBlockingViolation, SectionTypeSchema } from "@prd-gen/core";
import { applicableDocumentRules, checkDocumentRule, validateDocument, validateSection } from "../index.js";
import { DOCUMENT_LEVEL_RULES } from "../hard-output-rules/rule-mapping.js";

const REQUIREMENTS = { type: "requirements" as const, content: "| ID | Requirement | Source |\n|---|---|---|\n| FR-001 | The button copies the text. | user-request |" };
const CRITERIA = { type: "acceptance_criteria" as const, content: "- AC-001: Given a text, when the user copies it, then the clipboard holds it (FR-001)." };
const TESTING = { type: "testing" as const, content: "Replay AC-001." };
const without = (...rules: string[]) => DOCUMENT_LEVEL_RULES.filter((rule) => !rules.includes(rule));

/** A timeline of two phases, 8 and 5, whose total row says `total`. */
const timeline = (total: number) =>
  ({ type: "timeline" as const, content: `| Phase | SP |\n|---|---|\n| Phase 1 | 8 |\n| Phase 2 | 5 |\n| Total | ${total} |` });
const spTotals = (sections: Parameters<typeof validateDocument>[0]) =>
  validateDocument(sections).violations.filter(({ rule }) => rule === "sp_arithmetic").map(({ sectionType, message }) => `${sectionType}: ${message}`);

describe("the document-level rules, on what one section writes and another does not mean (review 1 of #510)", () => {
  // The numbers of the review: `P1` and `FR-001` end two rows, the wait of a rollout step a third.
  const PRIORITISED = { type: "requirements" as const, content: [
    "| ID | Requirement | Priority | Depends On | Source |", "|---|---|---|---|---|",
    "| FR-001 | Shows a button. | P0 | — | user-request |", "| FR-002 | Copies the text. | P1 | FR-001 | user-request |",
  ].join("\n") };
  const ROLLOUT = { type: "deployment" as const, content: "| Step | Wait |\n|---|---|\n| Canary | 10 minutes |" };

  it("the total of a timeline is that of its own rows, whatever the tables before it count", () => {
    expect(spTotals([PRIORITISED, ROLLOUT, timeline(13)])).toEqual([]);
    expect(checkDocumentRule("sp_arithmetic", [PRIORITISED, ROLLOUT, timeline(13)])).toEqual([]);
    expect(spTotals([PRIORITISED, ROLLOUT, timeline(14)])).toEqual(["timeline: SP total row shows 14 but individual rows sum to 13"]);
  });

  it("the total of a deployment is still read, in its own section", () => {
    const steps = (total: number) => ({ type: "deployment" as const, content: `| Story | SP |\n|---|---|\n| Canary | 3 |\n| Rollback | 2 |\n| Total | ${total} |` });
    expect(spTotals([PRIORITISED, steps(5), timeline(13)])).toEqual([]);
    expect(spTotals([PRIORITISED, steps(6), timeline(13)])).toEqual(["deployment: SP total row shows 6 but individual rows sum to 5"]);
  });

  it("an `AC-17` cited outside the criteria and their tests numbers no criterion", () => {
    const criteria = { ...CRITERIA, content: `${CRITERIA.content}\n- AC-002: Given a page, when it opens, then it shows the count (FR-001).` };
    const control = { type: "security_considerations" as const, content: "Remote access follows NIST AC-17." };
    expect(checkDocumentRule("ac_numbering", [control, criteria])).toEqual([]);
    expect(checkDocumentRule("ac_numbering", [criteria, { ...TESTING, content: "Replay AC-001, AC-002 and AC-004." }]).map(({ message }) => message))
      .toEqual(["Document-level AC numbering has gaps: missing AC-3"]);
    // A deployment cites the criteria its rollout watches: it numbers none.
    const cited = validateSection("Canary: watch AC-001 and AC-004, then roll back on a failure.", "deployment");
    expect(cited.violations.filter(({ rule }) => rule === "ac_numbering")).toEqual([]);
  });
});

describe("the document-level rules of a document that lacks a section", () => {
  it("leave out what only that section can satisfy, and keep every other rule in its order", () => {
    expect(applicableDocumentRules([])).toEqual(without("ac_numbering", "fr_to_ac_coverage", "ac_to_test_coverage"));
    expect(applicableDocumentRules(["requirements", "testing"])).toEqual(without("ac_numbering", "fr_to_ac_coverage"));
    expect(applicableDocumentRules(["requirements", "acceptance_criteria"])).toEqual(without("ac_to_test_coverage"));
    expect(applicableDocumentRules(SectionTypeSchema.options)).toEqual([...DOCUMENT_LEVEL_RULES]);
  });

  it("are the ones the document is checked with, and the ones its report counts", () => {
    const sections = [REQUIREMENTS, CRITERIA];
    const every = validateDocument(sections);
    expect(every.violations.map(({ rule }) => rule)).toEqual(["ac_to_test_coverage"]);
    expect(validateDocument([...sections, TESTING]).violations.filter(isBlockingViolation)).toEqual([]);
    const applicable = validateDocument(sections, applicableDocumentRules(sections.map(({ type }) => type)));
    expect(applicable.violations).toEqual([]);
    expect(every.rulesChecked.filter((rule) => !applicable.rulesChecked.includes(rule))).toEqual(["ac_to_test_coverage"]);
    expect(applicable.totalScore).toBeGreaterThan(every.totalScore);
  });

  it("each read the whole document: a requirement no criterion covers, criteria numbered twice", () => {
    expect(checkDocumentRule("fr_to_ac_coverage", [REQUIREMENTS]).map(({ message }) => message)).toEqual(["1 FR(s) have no acceptance criteria: FR-001"]);
    expect(checkDocumentRule("fr_to_ac_coverage", [REQUIREMENTS, CRITERIA])).toEqual([]);
    expect(checkDocumentRule("ac_numbering", [CRITERIA])).toEqual([]);
    const gap = { ...CRITERIA, content: `${CRITERIA.content}\n- AC-003: Given a page, when it opens, then it shows the count (FR-001).` };
    expect(checkDocumentRule("ac_numbering", [REQUIREMENTS, gap])).toHaveLength(1);
    // An identifier ends with its section: the digit the next one opens with is not a part of it.
    expect(checkDocumentRule("ac_numbering", [{ ...TESTING, content: "Replay AC-002, then AC-001" }, { ...TESTING, content: "2 replays." }])).toEqual([]);
  });
});
