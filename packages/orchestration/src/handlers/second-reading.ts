/**
 * The second reading of a claim that two reviews of the same words disagree
 * on.
 *
 * A planning run judges its whole Define again after each revision, and a
 * revision keeps word for word what the review before accepted
 * (define-findings.ts acceptedSpans). When the next review refuses such a
 * claim, the same judges, on the same models, have contradicted themselves on
 * the same words. One reading is noisy: in architect-os run 52637433064 two
 * claims passed twice and were INCONCLUSIVE the third time, which left the
 * Define refused; replayed on that same document, both passed 12 times out of
 * 12, and another claim was INCONCLUSIVE once.
 *
 * Neither reading can be preferred from the text alone, so the judges are
 * asked again, on the document under review, before the review is concluded.
 * That reading decides the claim, whatever it says: what changed around the
 * claim may be a good reason to refuse it. A claim is never accepted here on
 * what an earlier review said, and it is read twice at most in one review.
 */
import type { JudgeRequest, JudgeVerdict } from "@prd-gen/core";
import { extractClaimSpansFromDocument } from "@prd-gen/verification";
import { documentSections } from "../section-plan.js";
import type { VerificationSummary } from "../types/actions.js";
import type { PipelineState, VerifyBudgetConfig } from "../types/state.js";
import type { VerificationPlanSnapshot } from "../types/state/verification-plan.js";
import { askAgain } from "./self-check-dispatch.js";
import { judgeSlots } from "./self-check-verdicts.js";
import { evaluatePolicy, resolveVerificationPolicy } from "./verification-policy.js";

/** The claims the policy of the run refuses: blocking verdicts, then the cross-model disagreements it asks about. */
export function refusedClaims(state: PipelineState, verification: VerificationSummary): ReadonlySet<string> {
  const config = resolveVerificationPolicy(state.verification_policy);
  const policy = evaluatePolicy(verification, config);
  return new Set([...policy.blocking_claims, ...(config.on_cross_model_disagreement === "ask" ? policy.disagreements : [])]);
}

/**
 * The claims whose every source span in the document of `state` is one the
 * review before accepted for that claim. None on a first document, nor
 * outside a planning run: only it records its reviews (withReviewRound), and
 * only it names its batches, so that another may be asked (verifyIds).
 */
function acceptedBefore(state: PipelineState): ReadonlySet<string> {
  const frozen = new Set(state.define_revision?.rounds.at(-1)?.frozen
    .flatMap(({ section, span, claims = [] }) => claims.map((claim) => JSON.stringify([claim, section, span]))));
  const spans = extractClaimSpansFromDocument(documentSections(state.sections));
  const changed = new Set(spans.filter(({ claim_id, section_type, span }) => !frozen.has(JSON.stringify([claim_id, section_type, span])))
    .map(({ claim_id }) => claim_id));
  return new Set(spans.map(({ claim_id }) => claim_id).filter((claim) => !changed.has(claim)));
}

/**
 * The batch that reads again the claims this review refuses and the review
 * before accepted word for word; undefined when there is none, or when `plan`
 * is itself a second reading.
 *
 * Every judge of such a claim is asked again, not only one that refused it:
 * when two models disagree, nothing says which of them changed. The question
 * is the one of a first reading: no word of it names an earlier verdict.
 *
 * precondition:  `verdicts` is the whole reading of the batch `plan` names,
 *                in slot order; `requests` are derived as that batch's were;
 *                `verification` is what the review concludes from them.
 * postcondition: the batch has ids of its own (planIds), and the snapshot
 *                holds the first readings and every verdict not asked again.
 */
export function askSecondReading(state: PipelineState, plan: VerificationPlanSnapshot, requests: readonly JudgeRequest[],
  config: VerifyBudgetConfig, verdicts: readonly JudgeVerdict[], verification: VerificationSummary) {
  if (plan.first_readings) return undefined;
  const refused = refusedClaims(state, verification);
  const accepted = acceptedBefore(state);
  const contradicts = ({ claim_id }: JudgeVerdict) => refused.has(claim_id) && accepted.has(claim_id);
  const first_readings = verdicts.filter(contradicts);
  if (first_readings.length === 0) return undefined;
  const kept = verdicts.map((verdict) => contradicts(verdict) ? null : verdict);
  return askAgain(state, { ...plan, retry: { count: 0, verdicts: kept }, first_readings }, judgeSlots(requests, config), config);
}
