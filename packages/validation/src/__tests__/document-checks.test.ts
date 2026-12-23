/**
 * Which document-level rules apply to a document that lacks a section: one
 * still being written, or of a kind that has none
 * (docs/design/document-rules-at-the-draft.md).
 */
import { describe, expect, it } from "vitest";
import { isBlockingViolation, SectionTypeSchema } from "@prd-gen/core";
import { applicableDocumentRules, checkDocumentRule, validateDocument } from "../index.js";
import { DOCUMENT_LEVEL_RULES } from "../hard-output-rules/rule-mapping.js";

const REQUIREMENTS = { type: "requirements" as const, content: "| ID | Requirement | Source |\n|---|---|---|\n| FR-001 | The button copies the text. | user-request |" };
const CRITERIA = { type: "acceptance_criteria" as const, content: "- AC-001: Given a text, when the user copies it, then the clipboard holds it (FR-001)." };
const TESTING = { type: "testing" as const, content: "Replay AC-001." };
const without = (...rules: string[]) => DOCUMENT_LEVEL_RULES.filter((rule) => !rules.includes(rule));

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
