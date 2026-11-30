/**
 * What the independent Plan review adds to a run's outcome. Kept apart from
 * reviewed-plan.ts so the Define read, the completion and the report depend
 * on the outcome alone, not on the review's dispatch.
 */
import type { DoneOutcome } from "./types/actions.js";
import type { PipelineState } from "./types/state.js";

/** One reason per review error or per finding of a verdict that is not clear; none otherwise. */
export function planReviewReasons(planning: PipelineState["planning"]): readonly string[] {
  if (!planning) return [];
  if (planning.error) return [planning.error];
  const verdict = planning.verdict;
  return verdict?.findings.map(({ acceptance_id, detail }) => `plan_review: ${verdict.status} ${acceptance_id}: ${detail}`) ?? [];
}

/**
 * The run's outcome: the Define outcome, which keeps its own evidence, with
 * the Plan review's reasons after its own. A run with no reason from the
 * review keeps the Define outcome unchanged.
 */
export function withPlanReview(define: DoneOutcome | undefined, planning: PipelineState["planning"]): DoneOutcome | undefined {
  const reasons = planReviewReasons(planning);
  return reasons.length > 0 ? { status: "needs_attention", reasons: [...(define?.reasons ?? []), ...reasons] } : define;
}
