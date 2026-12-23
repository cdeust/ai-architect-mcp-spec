/** When the independent Plan review (reviewed-plan.ts) sends a plan back to its drafter, and when it stops. */
import type { DefineHandoffV1 } from "@prd-gen/core";
import { bringsProgress } from "./progress.js";
import type { PlanAttempt, PlanProposal, PlanVerdict } from "./types/plan-review.js";

/**
 * Whether a verdict given after the attempts `sentBack` goes back to the
 * drafter: it needs attention and brings progress (progress.ts). Two verdicts
 * hold the same finding when it is on the same criterion, whatever the
 * reviewer's words. A verdict names criteria of the Define alone, so each
 * redraft lowers the number of criteria left open or takes a criterion never
 * refused before: at most twice as many redrafts as the Define has criteria.
 */
export function sentForRepair(define: DefineHandoffV1, sentBack: readonly PlanAttempt[], verdict: PlanVerdict): boolean {
  return verdict.status === "needs_attention" && bringsProgress(
    [...sentBack.map((attempt) => attempt.verdict), verdict].map(({ findings }) => findings.map(({ acceptance_id }) => acceptance_id)),
    define.acceptance.length);
}

/** Whether a drafted proposal is one the review already sent back: its reviewer would read the same bytes again. */
export const repeats = (sentBack: readonly PlanAttempt[], proposal: PlanProposal): boolean =>
  sentBack.some((attempt) => JSON.stringify(attempt.proposal) === JSON.stringify(proposal));
