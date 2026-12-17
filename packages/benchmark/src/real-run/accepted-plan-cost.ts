import { addCost, reportedDollars } from "./cli-budget.js";
import { evaluateArm, type PassCriteria } from "./eval-gate.js";
import type { RunRecord } from "./types.js";

export interface PlanningArmRecord {
  readonly record: RunRecord | null;
  readonly criteria?: PassCriteria;
}

export function acceptedPlanCost(arms: readonly PlanningArmRecord[], label = "pooled planning arms"): string[] {
  const reported = { cost_usd: reportedDollars(0), unmetered_calls: 0 };
  let accepted = 0;
  let skipped = 0;
  for (const { record, criteria } of arms) {
    if (record === null) {
      skipped++;
      continue;
    }
    for (const row of record.rows) addCost(reported, row.usage);
    if (evaluateArm(record, {
      ...criteria,
      expected_outcome: "passed",
      require_define_review: true,
      require_reviewed_plan: true,
    }).passed && criteria?.expected_outcome !== "needs_attention") accepted++;
  }
  const ratio = accepted === 0 || reported.unmetered_calls > 0 || skipped > 0
    ? "unavailable"
    : reported.cost_usd.div(accepted).toSignificantDigits(6).toString();
  return [
    `## Cost per accepted Plan (${label})`,
    "",
    `Accepted: ${accepted}/${arms.length}; skipped: ${skipped}; calls without cost: ${reported.unmetered_calls}.`,
    `Reported API-equivalent USD across attempted planning arms: ${reported.cost_usd}.`,
    `API-equivalent USD per accepted Plan: ${ratio}.`,
    "",
    "Includes all calls in attempted planning arms, even refused attempts and retries. This is not subscription spend.",
    "Acceptance means passed outcome, clear Define and independent Plan review, and the arm’s other eval criteria. It is not operator approval.",
    "Use separate suites for different strategies with matched inputs, models and criteria. The pooled figure is not a paired comparison.",
  ];
}
