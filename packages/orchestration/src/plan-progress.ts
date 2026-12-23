/** When the independent Plan review (reviewed-plan.ts) sends a plan back to its drafter, and when it stops. */
import type { DefineHandoffV1 } from "@prd-gen/core";
import { afterPlanDraft, type AfterPlanDraft } from "./decisions/asked-again.js";
import { bringsProgress, sentRounds } from "./progress.js";
import type { PlanAttempt, PlanProposal, PlanVerdict } from "./types/plan-review.js";

/** The criteria a verdict leaves open. */
const openCriteria = ({ findings }: PlanVerdict): string[] => findings.map(({ acceptance_id }) => acceptance_id);

/**
 * Whether a verdict given after the attempts `sentBack` goes back to the
 * drafter: it needs attention and brings progress (progress.ts). Two verdicts
 * hold the same finding when it is on the same criterion, whatever the
 * reviewer's words. A verdict names criteria of the Define alone, so each
 * redraft lowers the number of criteria left open or takes a criterion never
 * refused before: at most twice as many redrafts as the Define has criteria.
 */
export function sentForRepair(define: DefineHandoffV1, sentBack: readonly PlanAttempt[], verdict: PlanVerdict): boolean {
  return verdict.status === "needs_attention" &&
    bringsProgress([...sentBack.map((attempt) => attempt.verdict), verdict].map(openCriteria), define.acceptance.length);
}

/** Whether the verdict of each attempt went back to the drafter after the attempts before it (sentForRepair), in one pass. */
export function allSentForRepair(define: DefineHandoffV1, attempts: readonly PlanAttempt[]): boolean {
  const sent = sentRounds(attempts.map(({ verdict }) => openCriteria(verdict)), define.acceptance.length);
  return attempts.every(({ verdict }, revision) => verdict.status === "needs_attention" && sent[revision]);
}

/** Whether a drafted proposal is one the review already sent back: its reviewer would read the same bytes again. */
const repeats = (sentBack: readonly PlanAttempt[], proposal: PlanProposal): boolean =>
  sentBack.some((attempt) => JSON.stringify(attempt.proposal) === JSON.stringify(proposal));

/**
 * What follows a draft made after the attempts `sentBack` and the drafts
 * refused with `refusals` (decisions/asked-again.ts). `proposal` is the plan
 * it holds, when that covers the Define; `refusal`, why it holds none, when
 * that can be named to its drafter.
 */
export const afterDraft = (sentBack: readonly PlanAttempt[], refusals: readonly string[], proposal: PlanProposal | undefined,
  refusal?: string): AfterPlanDraft => afterPlanDraft({
  covered: proposal !== undefined,
  // Stryker disable next-line ConditionalExpression: equivalent: no attempt holds an undefined proposal, so no proposal repeats none.
  sentBack: proposal !== undefined && repeats(sentBack, proposal),
  namesRefusal: refusal !== undefined,
  // Stryker disable next-line ConditionalExpression: equivalent: `refusals` holds strings alone, so it never includes undefined.
  heardBefore: refusal !== undefined && refusals.includes(refusal),
});
