/**
 * The rules that read a whole document, each with its checker, and which of
 * them a document still being written has settled.
 *
 * source: replay of Intent `launcher-root-cucumber-proof` on 2026-12-22
 * (docs/design/document-rules-at-the-draft.md): the 31 claims of a Define
 * were accepted, then one of these rules refused it, after every paid step.
 */
import type { HardOutputRuleViolation, SectionType } from "@prd-gen/core";
import { DOCUMENT_LEVEL_RULES, type DocumentLevelRule } from "./rule-mapping.js";
import { checkDocumentACToTestCoverage, checkDocumentFRToACCoverage } from "./rules/coverage-rules.js";
import { checkDocumentConsistentControlNames } from "./rules/control-name-rules.js";
import { checkDocumentContradictoryRequirements } from "./rules/contradictory-requirement-rules.js";
import { checkPrdDefinitions, checkPublicationPolicy } from "./rules/define-readiness.js";
import { checkDocumentDependencyTargetsDefined } from "./rules/dependency-target-rules.js";
import { checkDocumentMeasurableRequirements } from "./rules/measurable-requirement-rules.js";
import { checkDocumentACConsistency } from "./rules/numbering-rules.js";
import { checkDocumentVerificationVerdicts } from "./rules/quality-rules.js";
import { checkDocumentSPArithmetic } from "./rules/sp-rules.js";
import { checkDocumentTestTraceability } from "./rules/test-rules.js";
import { checkDocumentTestableAcceptanceCriteria } from "./rules/testable-acceptance-criteria-rules.js";

export type DocumentSections = ReadonlyArray<{ readonly type: SectionType; readonly content: string }>;

/**
 * Cross-section checker for every rule in DOCUMENT_LEVEL_RULES.
 *
 * Total by construction: `Record<DocumentLevelRule, …>` makes a rule declared
 * document-level without a checker a compile error, which is the drift this
 * table was added to close — DOCUMENT_LEVEL_RULES previously listed 7 rules
 * while validateDocument hand-called 6, and nothing detected the gap because
 * the constant had no consumer.
 *
 * source: coding-standards §1.2 OCP — new document rule = one list entry +
 *   one table entry, zero edits to the dispatch loop.
 */
const DOCUMENT_LEVEL_CHECKS: Readonly<Record<DocumentLevelRule, (sections: DocumentSections) => HardOutputRuleViolation[]>> = {
  sp_arithmetic: checkDocumentSPArithmetic,
  ac_numbering: (sections) => checkDocumentACConsistency(sections.map(({ content }) => content).join("\n\n")),
  honest_verification_verdicts: checkDocumentVerificationVerdicts,
  test_traceability_integrity: checkDocumentTestTraceability,
  fr_to_ac_coverage: checkDocumentFRToACCoverage,
  ac_to_test_coverage: checkDocumentACToTestCoverage,
  dependency_targets_defined: checkDocumentDependencyTargetsDefined,
  measurable_requirements: checkDocumentMeasurableRequirements,
  testable_acceptance_criteria: checkDocumentTestableAcceptanceCriteria,
  contradictory_requirements: checkDocumentContradictoryRequirements,
  missing_prd_definitions: checkPrdDefinitions,
  contradictory_publication_policy: checkPublicationPolicy,
  consistent_control_names: checkDocumentConsistentControlNames,
};

/** What `rule` finds in `sections`. */
export function checkDocumentRule(rule: DocumentLevelRule, sections: DocumentSections): HardOutputRuleViolation[] {
  return DOCUMENT_LEVEL_CHECKS[rule](sections);
}

/**
 * The section that satisfies a rule asking for something further in the
 * document. Before it is written, a violation only says what is still to
 * come; in a kind of PRD that has no such section, it says nothing. A rule
 * without an entry reads what is written: a section cites only itself and
 * the sections drafted before it.
 */
const SATISFIED_BY: Partial<Record<DocumentLevelRule, SectionType>> = {
  ac_numbering: "acceptance_criteria",
  fr_to_ac_coverage: "acceptance_criteria",
  ac_to_test_coverage: "testing",
};

/**
 * The document-level rules that apply to a document of `types`: all but those
 * only a section it does not hold can satisfy. For a document still being
 * written, `types` are those written so far.
 */
export function applicableDocumentRules(types: readonly SectionType[]): DocumentLevelRule[] {
  return DOCUMENT_LEVEL_RULES.filter((rule) => {
    const satisfier = SATISFIED_BY[rule];
    return satisfier === undefined || types.includes(satisfier);
  });
}
