import type {
  HardOutputRule,
  HardOutputRuleViolation,
  ValidationReport,
  SectionType,
} from "@prd-gen/core";
// isCriticalRule / scorePenalty are applied in rules/helpers.ts's makeViolation
// factory; this module reads the resulting `isCritical` / `scorePenalty` FIELDS
// off each violation, never the functions.

import {
  rulesForSection,
  DOCUMENT_LEVEL_RULES,
  type DocumentLevelRule,
} from "./rule-mapping.js";

import { checkDocumentRule, type DocumentSections } from "./document-checks.js";

// SP Rules
import { checkSPNotInFRTable } from "./rules/sp-column-rule.js";
import { checkSPArithmetic, checkUnevenSPDistribution } from "./rules/sp-rules.js";

// Quality Rules
import {
  checkNoSelfReferencingDeps,
  checkMetricsDisclaimer,
  checkHonestVerificationVerdicts,
  checkRiskMitigationCompleteness,
  checkDeploymentRollbackPlan,
} from "./rules/quality-rules.js";

// Numbering Rules
import {
  checkACNumbering,
  checkFRTraceability,
  checkDuplicateRequirementIds,
  checkFRNumberingGaps,
} from "./rules/numbering-rules.js";

// Database Rules
import {
  checkNoAnyCodable,
  checkNoNowInPartialIndexes,
  checkNoOrphanDDL,
  checkFKReferencesExist,
} from "./rules/database-rules.js";

// Test Rules
import {
  checkNoPlaceholderTests,
  checkTestTraceabilityIntegrity,
} from "./rules/test-rules.js";

// Architecture Rules
import {
  checkCleanArchitecture,
  checkCodeExamplePortCompliance,
  checkGenericOverSpecific,
} from "./rules/architecture-rules.js";

// Code Quality Rules
import {
  checkNoNestedTypes,
  checkSingleResponsibility,
  checkExplicitAccessControl,
  checkFactoryBasedInjection,
  checkSolidCompliance,
  checkCodeReusability,
} from "./rules/code-quality-rules.js";

// Security Rules
import {
  checkNoHardcodedSecrets,
  checkInputValidationRequired,
  checkOutputEncodingInjectionPrevention,
  checkAuthOnEveryEndpoint,
  checkSecuritySafeErrorHandling,
  checkCryptographicStandards,
  checkRateLimitingRequired,
  checkSecureCommunication,
} from "./rules/security-rules.js";

// Data Protection Rules
import {
  checkDataClassificationRequired,
  checkSensitiveDataProtection,
  checkNoSensitiveDataInLogs,
  checkDataMinimization,
  checkAuditTrailRequired,
  checkConsentAndErasureSupport,
} from "./rules/data-protection-rules.js";

// Resilience Rules
import {
  checkStructuredErrorHandling,
  checkResiliencePatterns,
  checkGracefulDegradation,
  checkTransactionBoundaries,
  checkConsistentErrorFormat,
} from "./rules/resilience-rules.js";

// Concurrency Rules
import {
  checkConcurrencySafety,
  checkImmutabilityByDefault,
  checkAtomicOperations,
} from "./rules/concurrency-rules.js";

// Senior Quality Rules
import {
  checkNoMagicNumbers,
  checkDefensiveCoding,
  checkMethodSizeLimits,
  checkConsistentNaming,
  checkAPIContractDocumentation,
  checkDeprecationStrategy,
} from "./rules/senior-quality-rules.js";

// Testing Rules
import {
  checkMandatoryTestCoverage,
  checkSecurityTestingRequired,
  checkPerformanceTestingRequired,
  checkNoProductionDataInTests,
  checkEdgeCaseNegativeTests,
  checkTestIsolation,
} from "./rules/testing-rules.js";

// Observability Rules
import {
  checkStructuredLogging,
  checkDistributedTracing,
  checkNoPIIInObservability,
  checkAlertingThresholds,
} from "./rules/observability-rules.js";

// Dependency Rules
import {
  checkDependencyVulnerabilityScanning,
  checkMinimalDependencyPrinciple,
} from "./rules/dependency-rules.js";

/**
 * Dispatch a single rule check against section content.
 * Ported from HardOutputRulesValidator.swift checkRule().
 */
function checkRule(
  rule: HardOutputRule,
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  switch (rule) {
    // Core PRD Rules
    case "sp_arithmetic":
      return checkSPArithmetic(content, sectionType);
    case "no_self_referencing_deps":
      return checkNoSelfReferencingDeps(content, sectionType);
    case "ac_numbering":
      return checkACNumbering(content, sectionType);
    case "no_orphan_ddl":
      return checkNoOrphanDDL(content, sectionType);
    case "no_now_in_partial_indexes":
      return checkNoNowInPartialIndexes(content, sectionType);
    case "no_any_codable":
      return checkNoAnyCodable(content, sectionType);
    case "no_placeholder_tests":
      return checkNoPlaceholderTests(content, sectionType);
    case "sp_not_in_fr_table":
      return checkSPNotInFRTable(content, sectionType);
    case "uneven_sp_distribution":
      return checkUnevenSPDistribution(content, sectionType);
    case "metrics_disclaimer":
      return checkMetricsDisclaimer(content, sectionType);
    case "fr_traceability":
      return checkFRTraceability(content, sectionType);
    case "clean_architecture":
      return checkCleanArchitecture(content, sectionType);
    case "honest_verification_verdicts":
      return checkHonestVerificationVerdicts(content, sectionType);
    case "code_example_port_compliance":
      return checkCodeExamplePortCompliance(content, sectionType);
    case "test_traceability_integrity":
      return checkTestTraceabilityIntegrity(content, sectionType);
    case "duplicate_requirement_ids":
      return checkDuplicateRequirementIds(content, sectionType);
    case "fk_references_exist":
      return checkFKReferencesExist(content, sectionType);
    case "fr_numbering_gaps":
      return checkFRNumberingGaps(content, sectionType);
    case "risk_mitigation_completeness":
      return checkRiskMitigationCompleteness(content, sectionType);
    case "deployment_rollback_plan":
      return checkDeploymentRollbackPlan(content, sectionType);

    // Architecture & Code Quality
    case "generic_over_specific":
      return checkGenericOverSpecific(content, sectionType);
    case "no_nested_types":
      return checkNoNestedTypes(content, sectionType);
    case "single_responsibility":
      return checkSingleResponsibility(content, sectionType);
    case "explicit_access_control":
      return checkExplicitAccessControl(content, sectionType);
    case "factory_based_injection":
      return checkFactoryBasedInjection(content, sectionType);
    case "solid_compliance":
      return checkSolidCompliance(content, sectionType);
    case "code_reusability":
      return checkCodeReusability(content, sectionType);

    // Security
    case "no_hardcoded_secrets":
      return checkNoHardcodedSecrets(content, sectionType);
    case "input_validation_required":
      return checkInputValidationRequired(content, sectionType);
    case "output_encoding_injection_prevention":
      return checkOutputEncodingInjectionPrevention(content, sectionType);
    case "auth_on_every_endpoint":
      return checkAuthOnEveryEndpoint(content, sectionType);
    case "security_safe_error_handling":
      return checkSecuritySafeErrorHandling(content, sectionType);
    case "cryptographic_standards":
      return checkCryptographicStandards(content, sectionType);
    case "rate_limiting_required":
      return checkRateLimitingRequired(content, sectionType);
    case "secure_communication":
      return checkSecureCommunication(content, sectionType);

    // Data Protection
    case "data_classification_required":
      return checkDataClassificationRequired(content, sectionType);
    case "sensitive_data_protection":
      return checkSensitiveDataProtection(content, sectionType);
    case "no_sensitive_data_in_logs":
      return checkNoSensitiveDataInLogs(content, sectionType);
    case "data_minimization":
      return checkDataMinimization(content, sectionType);
    case "audit_trail_required":
      return checkAuditTrailRequired(content, sectionType);
    case "consent_and_erasure_support":
      return checkConsentAndErasureSupport(content, sectionType);

    // Error Handling & Resilience
    case "structured_error_handling":
      return checkStructuredErrorHandling(content, sectionType);
    case "resilience_patterns":
      return checkResiliencePatterns(content, sectionType);
    case "graceful_degradation":
      return checkGracefulDegradation(content, sectionType);
    case "transaction_boundaries":
      return checkTransactionBoundaries(content, sectionType);
    case "consistent_error_format":
      return checkConsistentErrorFormat(content, sectionType);

    // Concurrency
    case "concurrency_safety":
      return checkConcurrencySafety(content, sectionType);
    case "immutability_by_default":
      return checkImmutabilityByDefault(content, sectionType);
    case "atomic_operations":
      return checkAtomicOperations(content, sectionType);

    // Senior Quality
    case "no_magic_numbers":
      return checkNoMagicNumbers(content, sectionType);
    case "defensive_coding":
      return checkDefensiveCoding(content, sectionType);
    case "method_size_limits":
      return checkMethodSizeLimits(content, sectionType);
    case "consistent_naming":
      return checkConsistentNaming(content, sectionType);
    case "api_contract_documentation":
      return checkAPIContractDocumentation(content, sectionType);
    case "deprecation_strategy":
      return checkDeprecationStrategy(content, sectionType);

    // Testing
    case "mandatory_test_coverage":
      return checkMandatoryTestCoverage(content, sectionType);
    case "security_testing_required":
      return checkSecurityTestingRequired(content, sectionType);
    case "performance_testing_required":
      return checkPerformanceTestingRequired(content, sectionType);
    case "no_production_data_in_tests":
      return checkNoProductionDataInTests(content, sectionType);
    case "edge_case_negative_tests":
      return checkEdgeCaseNegativeTests(content, sectionType);
    case "test_isolation":
      return checkTestIsolation(content, sectionType);

    // Observability
    case "structured_logging":
      return checkStructuredLogging(content, sectionType);
    case "distributed_tracing":
      return checkDistributedTracing(content, sectionType);
    case "no_pii_in_observability":
      return checkNoPIIInObservability(content, sectionType);
    case "alerting_thresholds":
      return checkAlertingThresholds(content, sectionType);

    // Dependencies
    case "dependency_vulnerability_scanning":
      return checkDependencyVulnerabilityScanning(content, sectionType);
    case "minimal_dependency_principle":
      return checkMinimalDependencyPrinciple(content, sectionType);

    // Document-level / process-level rules — checked in validateDocument()
    case "fr_to_ac_coverage":
    case "ac_to_test_coverage":
    case "dependency_targets_defined":
    case "measurable_requirements":
    case "testable_acceptance_criteria":
    case "contradictory_requirements":
    // Stryker disable next-line StringLiteral: equivalent: rulesForSection never returns this document-only rule.
    case "missing_prd_definitions":
    // Stryker disable next-line StringLiteral: equivalent: rulesForSection never returns this document-only rule.
    case "contradictory_publication_policy":
    case "consistent_control_names":
    case "post_generation_self_check":
    case "mandatory_codebase_analysis":
      return [];
  }
}

/**
 * Validate a single PRD section against applicable Hard Output Rules.
 * Returns violations found. Zero LLM calls — pure regex/parsing.
 */
export function validateSection(
  content: string,
  sectionType: SectionType,
): ValidationReport {
  const applicableRules = rulesForSection(sectionType);
  const violations: HardOutputRuleViolation[] = [];
  const rulesPassed: HardOutputRule[] = [];

  for (const rule of applicableRules) {
    const ruleViolations = checkRule(rule, content, sectionType);
    if (ruleViolations.length === 0) {
      rulesPassed.push(rule);
    } else {
      violations.push(...ruleViolations);
    }
  }

  const hasCriticalViolations = violations.some((v) => v.isCritical);
  const totalPenalty = violations.reduce((sum, v) => sum + v.scorePenalty, 0);
  const totalScore = Math.max(0, 1 - totalPenalty);

  return {
    violations,
    rulesChecked: applicableRules,
    rulesPassed,
    sectionType,
    hasCriticalViolations,
    totalScore,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Validate an entire PRD document with cross-section rules.
 * Runs section-level validation on each section, then document-level checks
 * (SP arithmetic across all stories, cross-file AC numbering, etc.): every
 * one of them, or the `rules` given (applicableDocumentRules, for a document
 * whose kind or progress leaves a section out).
 */
export function validateDocument(
  sections: DocumentSections,
  rules: readonly DocumentLevelRule[] = DOCUMENT_LEVEL_RULES,
): ValidationReport {
  const allViolations: HardOutputRuleViolation[] = [];
  const allRulesChecked = new Set<HardOutputRule>();
  const allRulesPassed = new Set<HardOutputRule>();

  // Section-level validation
  for (const section of sections) {
    const report = validateSection(section.content, section.type);
    allViolations.push(...report.violations);
    for (const r of report.rulesChecked) allRulesChecked.add(r);
    for (const r of report.rulesPassed) allRulesPassed.add(r);
  }

  // Document-level cross-section checks
  const addDocCheck = (
    rule: HardOutputRule,
    violations: HardOutputRuleViolation[],
  ) => {
    allRulesChecked.add(rule);
    if (violations.length === 0) {
      allRulesPassed.add(rule);
    } else {
      allRulesPassed.delete(rule);
      allViolations.push(...violations);
    }
  };

  for (const rule of rules) {
    addDocCheck(rule, checkDocumentRule(rule, sections));
  }

  // Remove violated rules from passed set
  const violatedRules = new Set(allViolations.map((v) => v.rule));
  for (const rule of violatedRules) {
    allRulesPassed.delete(rule);
  }

  const hasCriticalViolations = allViolations.some((v) => v.isCritical);
  const totalPenalty = allViolations.reduce((sum, v) => sum + v.scorePenalty, 0);
  const totalScore = Math.max(0, 1 - totalPenalty);

  return {
    violations: allViolations,
    rulesChecked: [...allRulesChecked].sort(),
    rulesPassed: [...allRulesPassed].sort(),
    sectionType: null,
    hasCriticalViolations,
    totalScore,
    checkedAt: new Date().toISOString(),
  };
}

// Re-export for consumers
export {
  rulesForSection,
  DOCUMENT_LEVEL_RULES,
  type DocumentLevelRule,
} from "./rule-mapping.js";
