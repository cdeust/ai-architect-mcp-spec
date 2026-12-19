/**
 * Two files from a previous hosted Define. Only the host sees Git and can
 * establish that these are the files the operator merged. The public receipt
 * cannot recreate that run's private ledger or the inputs of its scope judge.
 * Carry its digest verbatim and bind both files to the new Plan's request.
 */
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { DefineHandoffV1Schema } from "@prd-gen/core";
import { defineEnvelopeText } from "./define-envelope.js";
import { PolicyProofSchema, policyProof } from "./policy-skills.js";
import { AcceptedIntentV1Schema, PlanDigestSchema as digest, PlanModelSchema, type PlanningRequest } from "./types/plan-review.js";
import { SemanticReviewAxesSchema } from "./types/state/verification-plan.js";
import { contentSha256 } from "./write-integrity.js";

const envelope = z.strictObject({ handoff: DefineHandoffV1Schema });
const receipt = z.strictObject({
  run_id: z.string(), step: z.string(), accepted_intent_v1: AcceptedIntentV1Schema,
  define_review: z.strictObject({
    version: z.literal(1), define_sha256: digest, input_sha256: digest,
    drafter: PlanModelSchema, reviewer: PlanModelSchema, axes: SemanticReviewAxesSchema,
  }),
  policy_skills: PolicyProofSchema.optional(), define_grounding_sha256: digest.optional(),
});

/** Files are exactly the compact MCP replies followed by LF (define-envelope.ts). */
function readFile(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    if (JSON.stringify(value) + "\n" === text) return value;
  } catch {
    // Invalid JSON supplies no review.
  }
  return undefined;
}

/** Public clear axes omit private policy pairs (semantic-review.ts, clearScopeReview). */
function clear({ scope_creep, missing_edge_case }: z.infer<typeof SemanticReviewAxesSchema>) {
  return scope_creep.status === "clear" && scope_creep.citations.length === 0 &&
    missing_edge_case.status === "clear" && missing_edge_case.citations.length % 2 === 0 &&
    missing_edge_case.citations.every(({ source_id, quote }) =>
      source_id.trim() && quote.trim() && !source_id.startsWith("policy:"));
}

export function readReviewedDefine(request: PlanningRequest) {
  const files = request.reviewed_define_v1;
  if (!files || request.planning_stage || request.define_grounding_v1) return undefined;
  const parsed = envelope.safeParse(readFile(files.define_handoff_v1));
  const review = receipt.safeParse(readFile(files.define_review_v1));
  if (!parsed.success || !review.success) return undefined;
  const { handoff } = parsed.data;
  const { define_review, run_id, step, accepted_intent_v1, policy_skills } = review.data;
  if (run_id !== handoff.run_id || step !== request.step ||
      !isDeepStrictEqual(accepted_intent_v1, request.accepted_intent_v1) ||
      !isDeepStrictEqual(policy_skills, request.policy_skills && policyProof(request.policy_skills)) ||
      !isDeepStrictEqual(define_review.drafter, request.drafter) ||
      !isDeepStrictEqual(define_review.reviewer, request.reviewer) ||
      !clear(define_review.axes) || defineEnvelopeText(handoff) + "\n" !== files.define_handoff_v1 ||
      define_review.define_sha256 !== contentSha256(files.define_handoff_v1)) return undefined;
  return { handoff, define_review };
}
