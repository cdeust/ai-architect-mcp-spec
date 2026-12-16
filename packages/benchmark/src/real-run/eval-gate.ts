import { renderedSectionBody } from "@prd-gen/orchestration";
import type { RunRecord } from "./types.js";

/**
 * Deterministic pass criteria and pass-rate gate for prompt-eval runs
 * (AI-Native SDLC Playbook p. 34, steps 2 and 4).
 */
export interface PassCriteria {
  readonly expected_outcome?: "passed" | "needs_attention";
  readonly min_hard_output_score?: number;
  readonly require_non_empty_sections?: boolean;
  readonly require_no_duplicate_sections?: boolean;
  readonly require_define_review?: boolean;
  readonly require_reviewed_plan?: boolean;
}

export interface ArmEvaluation {
  readonly passed: boolean;
  readonly failures: readonly string[];
}

export interface SuiteEvaluation {
  readonly passed: number;
  readonly total: number;
  readonly pass_rate: number;
  readonly min_pass_rate: number;
  readonly gate_passed: boolean;
  readonly arms: readonly { readonly name: string; readonly evaluation: ArmEvaluation }[];
}

export function evaluateArm(record: RunRecord, criteria: PassCriteria): ArmEvaluation {
  const failures: string[] = [];

  if (record.terminal.kind !== "done") {
    failures.push(`terminal kind is ${record.terminal.kind}, expected done`);
  }
  if (record.totals.errors > 0) {
    failures.push(`${record.totals.errors} invocation error(s)`);
  }
  if (criteria.expected_outcome !== undefined) {
    const actualOutcome = record.quality.outcome?.status ?? "none";
    if (actualOutcome !== criteria.expected_outcome) {
      failures.push(`outcome is ${actualOutcome}, expected ${criteria.expected_outcome}`);
    }
  }
  if (criteria.min_hard_output_score !== undefined) {
    const score = record.quality.hard_output_score;
    if (score === null || score < criteria.min_hard_output_score) {
      failures.push(`hard_output_score is ${score ?? "null"}, below ${criteria.min_hard_output_score}`);
    }
  }
  if (
    criteria.require_non_empty_sections &&
    (record.sections.length === 0 ||
      record.sections.some(section => renderedSectionBody(section).length === 0))
  ) {
    failures.push("exported sections are missing or empty");
  }
  if (criteria.require_no_duplicate_sections && record.section_content.has_duplicates) {
    failures.push("exported sections contain duplicate content");
  }
  if (criteria.require_define_review) {
    if (!record.planning_eval?.define_review_invoked) {
      failures.push("Define scope/edge-case review was not invoked");
    } else if (!record.planning_eval.define_review_clear) {
      failures.push("Define scope/edge-case review was not clear");
    }
  }
  if (criteria.require_reviewed_plan) {
    if (!record.planning_eval?.plan_draft_invoked || !record.planning_eval.plan_review_invoked) {
      failures.push("Plan drafter and reviewer were not both invoked");
    } else if (!record.planning_eval.plan_review_clear) {
      failures.push("Independent Plan review did not yield a clear reviewed plan");
    }
  }

  return { passed: failures.length === 0, failures };
}

export function evaluateSuite(
  arms: readonly { readonly name: string; readonly evaluation: ArmEvaluation }[],
  minPassRate: number,
): SuiteEvaluation {
  const total = arms.length;
  const passed = arms.filter(({ evaluation }) => evaluation.passed).length;
  const pass_rate = total > 0 ? passed / total : 0;
  return {
    passed,
    total,
    pass_rate,
    min_pass_rate: minPassRate,
    gate_passed: total > 0 && pass_rate >= minPassRate,
    arms,
  };
}
