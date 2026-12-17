import { isDeepStrictEqual } from "node:util";
import type { DefinePairCase } from "./plan-file.js";
import type { RunRecord } from "./types.js";

export interface ObservedPairArm {
  readonly record: RunRecord | null;
  readonly fullBudget: boolean;
}

// Validate an observed pair before it can enter a matched comparison. Refused
// retries remain in the individual cost ledgers even if this check fails.
export function assessDefinePair(cohort: DefinePairCase, arms: readonly ObservedPairArm[]): string | null {
  const [a, b] = arms;
  if (arms.length !== 2 || !a.record || !b.record) return "an arm was not attempted";
  if (!a.fullBudget || !b.fullBudget) return "the plan cap reduced a configured arm budget";
  const first = a.record;
  const second = b.record;
  if (!hasUsageEvidence(first) || !hasUsageEvidence(second) || first.benchmark_run_id === second.benchmark_run_id) {
    return "distinct per-attempt run attribution and metered usage are required";
  }
  const firstModels = observedRoleModels(first);
  const secondModels = observedRoleModels(second);
  if (!firstModels || !isDeepStrictEqual(firstModels, secondModels)) {
    return "reported models differ by role or are missing";
  }
  const left = first.define_revision_trace;
  const right = second.define_revision_trace;
  if (!first.planning_eval?.define_review_invoked || !second.planning_eval?.define_review_invoked || !left || !right) {
    return "Define review or revision evidence is missing";
  }
  if (cohort === "clean-first-pass") {
    return left.length === 0 && right.length === 0 &&
      first.planning_eval.define_review_clear && second.planning_eval.define_review_clear
      ? null : "both arms must clear Define without a revision";
  }
  const initialLeft = left[0];
  const initialRight = right[0];
  if (!initialLeft?.fully_anchored || !initialRight?.fully_anchored) {
    return "both first refusals must identify affected sections";
  }
  const affected = initialLeft.affected_sections;
  if (!isDeepStrictEqual(affected, initialRight.affected_sections)) {
    return "the first refusals affected different sections";
  }
  const matched = cohort === "local-revision" ? affected.length === 1 : affected.length > 1;
  return matched ? null : "the first refusal does not fit the declared case";
}

function hasUsageEvidence(record: RunRecord): boolean {
  const id = record.benchmark_run_id;
  if (!id) return false;
  return record.rows.length > 0 && record.rows.every((row, i) =>
    row.attribution_v1?.benchmark_run_id === id &&
    row.attribution_v1.attempt === i + 1 &&
    row.usage?.cost_usd != null);
}

// The planned model pair is not proof of what the host actually used. Compare
// model sets by role, not the number of receipts, which should vary by strategy.
function observedRoleModels(record: RunRecord): Map<string, Set<string>> | null {
  const groups = new Map<string, Set<string>>();
  for (const row of record.rows) {
    // The caller first validates metered usage on every row.
    const models = row.usage!.model_reported.split(", ").filter(Boolean);
    if (!models.length) return null;
    const role = JSON.stringify([row.purpose, row.agent_type]);
    const reported = groups.get(role) ?? new Set<string>();
    for (const model of models) reported.add(model);
    groups.set(role, reported);
  }
  return groups;
}
