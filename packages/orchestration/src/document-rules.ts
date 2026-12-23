/**
 * The rules that read a whole document (@prd-gen/validation), as a run holds
 * them: on each section when it is drafted, and on the finished document.
 *
 * They were read once, after every section and every judge were paid for,
 * where nothing repairs them: the run ended refused
 * (docs/design/document-rules-at-the-draft.md). A violation is now fed back
 * to the drafter of the section that brings it, like those of its own rules.
 */
import { isBlockingViolation, type SectionType } from "@prd-gen/core";
import { applicableDocumentRules, checkDocumentRule, validateDocument } from "@prd-gen/validation";
import { definedIds } from "./define-draft.js";
import { documentSections } from "./section-plan.js";
import type { PipelineState } from "./types/state.js";

/** Identifiers of nine digits, the longest a definition is read with (requirement-definitions.ts), so that none is shorter than the text's. */
// source: `\d{1,9}` in definitionIds, @prd-gen/validation requirement-definitions.ts.
const NOWHERE_DEFINED = 900_000_000;

const typesOf = (sections: PipelineState["sections"]): SectionType[] => sections.map(({ section_type }) => section_type);

/** The document check of a run: a rule that only a section outside its plan can satisfy is not held against it. */
export function runDocumentReport(sections: PipelineState["sections"]): ReturnType<typeof validateDocument> {
  return validateDocument(documentSections(sections), applicableDocumentRules(typesOf(sections)));
}

/**
 * postcondition: the blocking violations of the document-level rules in
 *                `draft`, as that of `section`, beside the sections that
 *                passed before it; none outside a planning run. The sections
 *                after it are not read: in a revision they still hold the
 *                text to draft again. Nor is one that failed: the run is
 *                refused for it, and no later draft can write it.
 */
export function documentRuleViolations(state: PipelineState, section: SectionType, draft: string): string[] {
  if (!state.planning_request) return [];
  const own = state.sections.findIndex(({ section_type }) => section_type === section);
  const before = documentSections(state.sections.slice(0, own).filter(({ status }) => status === "passed"));
  const written = [...before, { type: section, content: draft }];
  // Stryker disable next-line MethodExpression: equivalent: no rule of the whole document is advisory today, so the filter drops none.
  return applicableDocumentRules(written.map(({ type }) => type)).flatMap((rule) => checkDocumentRule(rule, written))
    .filter(isBlockingViolation).map(({ rule, message }) => `[${rule}] ${message}`);
}

/**
 * The draft of `section` that breaks the most of these rules with the items
 * `text` defines: each states an unbounded quality, a feeling, a control no
 * requirement names, a dependency nothing defines and a quantity the item
 * before it states differently, and covers nothing. A section that defines
 * no item covers nothing either.
 */
export function unruledDefinitions(section: SectionType, text: string): string {
  return definedIds(section, text).flatMap((id, at) => [
    // Stryker disable next-line ArithmeticOperator: equivalent: either sign gives each item a number of nine digits that nothing defines, and a rule counts them.
    `- ${id}: must be fast, so that readers love the Unnamed button; depends on FR-${NOWHERE_DEFINED + at}.`,
    `- ${id}: ends within ${at} seconds.`,
  ]).join("\n");
}
