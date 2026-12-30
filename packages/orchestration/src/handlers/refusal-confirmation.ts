/**
 * A refusal counts when two readings of the document give it.
 *
 * A planning run acts on its verdicts: a refused claim is a finding, which
 * drafts the Define again and spends one of its revisions (define-findings.ts),
 * or leaves the Define refused. One reading is noisy, whatever the claim: in
 * architect-os run 52649132430, replayed on the same document with the same
 * model and effort, a claim that no revision had touched was refused 1 time
 * out of 20, and one that the last revision had rewritten 2 times out of 10.
 * A refusal that is only noise has a sound text rewritten, or ends the run.
 *
 * So the judges of each claim a review refuses are asked again, on the same
 * document, before the review is concluded, and the majority of three
 * readings decides. The first reading refused the claim, so a second refusal
 * settles it; after an acceptance, the third reading does. Two readings of
 * the document must therefore accept a claim to set its refusal aside, and
 * the last reading taken always gives the majority: its verdicts are those of
 * the review, and those a finding quotes. A claim the first reading accepts
 * is not read again, and no verdict on another document has a voice.
 */
import type { JudgeRequest, JudgeVerdict } from "@prd-gen/core";
import type { VerificationSummary } from "../types/actions.js";
import type { PipelineState, VerifyBudgetConfig } from "../types/state.js";
import { REFUSAL_READINGS, type RefusalReadings, type VerificationPlanSnapshot } from "../types/state/verification-plan.js";
import { askAgain } from "./self-check-dispatch.js";
import { judgeSlots } from "./self-check-verdicts.js";
import { refusedClaims } from "./verification-policy.js";

/**
 * What a planning run does with a reading of its document: asks its judges
 * again for the claims whose refusal is not settled, or gives every reading
 * of the claims it refused (none when the first reading refused nothing).
 *
 * Both judges of an architecture claim are asked again, not only one that
 * refused it: a reading of it is what the two say. The question is the one of
 * a first reading: no word of it names an earlier verdict.
 *
 * precondition:  `verdicts` holds the reading of the batch `plan` names, and
 *                for each slot it did not ask, the verdict that settled it, in
 *                slot order; `requests` are derived as that batch's were;
 *                `verification` is what the review concludes from them.
 * postcondition: a batch asked has ids of its own (planIds), and its snapshot
 *                holds the readings before it and the verdict of every slot it
 *                does not ask.
 */
export function confirmRefusals(state: PipelineState, plan: VerificationPlanSnapshot, requests: readonly JudgeRequest[],
  config: VerifyBudgetConfig, verdicts: readonly JudgeVerdict[], verification: VerificationSummary) {
  // Any other run judges its document once, for its operator (verifyIds).
  if (!state.planning_request) return { readings: [] };
  const refused = refusedClaims(state, verification);
  const { confirming } = plan;
  const read = verdicts.filter(({ claim_id }) => confirming ? confirming.claims.includes(claim_id) : refused.has(claim_id));
  if (read.length === 0) return { readings: [] };
  const readings: RefusalReadings = [...(confirming?.readings ?? []), read];
  // The first reading leaves each claim it refuses unsettled; the second, each it accepts; the third, none.
  const unsettled = readings.length === REFUSAL_READINGS ? []
    : read.map(({ claim_id }) => claim_id).filter((claim) => !confirming || !refused.has(claim));
  if (unsettled.length === 0) return { readings };
  const claims = [...new Set(unsettled)];
  const settled = verdicts.map((verdict) => claims.includes(verdict.claim_id) ? null : verdict);
  return askAgain(state, { ...plan, retry: { count: 0, verdicts: settled }, confirming: { claims, readings } }, judgeSlots(requests, config), config);
}
