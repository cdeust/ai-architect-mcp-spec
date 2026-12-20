import { policyProof, type PolicySkills } from "./policy-skills.js";
import { createHash } from "node:crypto";
import type { DefineHandoffV1 } from "@prd-gen/core";
import { defineEnvelopeText } from "./define-envelope.js";
import { PlanProposalSchema, PlanStepNameSchema, type PlanProposal } from "./types/plan-review.js";

function objectiveFor(define: DefineHandoffV1, intent: string): string {
  return [intent.trim(), ...define.requirements.map(({ id, text }) => `${id}: ${text}`)].join("\n").trimEnd();
}

function verificationFor(define: DefineHandoffV1): string {
  return define.acceptance.map(({ id, text, requirement_ids }) =>
    `${id} [${requirement_ids.join(", ")}]: ${text}`,
  ).join("\n").trimEnd();
}

/**
 * DefineHandoffV1Schema guarantees unique identifiers. Both proposal paths must retain
 * their exact sequence for architect-os (tools/plan/src/application/prepare.ts).
 */
export function matchesAcceptanceOrder(define: DefineHandoffV1, ids: readonly string[]): boolean {
  return ids.length === define.acceptance.length &&
    define.acceptance.every(({ id }, index) => ids[index] === id);
}

/**
 * A strict proposal must match the saved source, including order, wording and
 * requirement links. The Define names no file and no risk, so a proposal that
 * does is not derived from it: only a drafting model's proposal, reviewed
 * (reviewed-plan.ts), carries them.
 */
export function verifyPlanProposal(
  define: DefineHandoffV1, intent: string, value: unknown,
): PlanProposal | undefined {
  const parsed = PlanProposalSchema.safeParse(value);
  if (!parsed.success || intent.trim().length === 0 ||
      parsed.data.files !== undefined || parsed.data.risks !== undefined) return undefined;

  const proposal = parsed.data;
  if (!matchesAcceptanceOrder(define, proposal.acceptance_ids) ||
      proposal.objective !== objectiveFor(define, intent) ||
      proposal.verification !== verificationFor(define)) return undefined;
  return proposal;
}

/** Both consumers hash the same compact UTF-8 JSON file including its terminating LF. */
export function fileSha256(text: string): string {
  return createHash("sha256").update(text + "\n").digest("hex");
}

/** Derive a one-step traceability plan. The caller supplies a validated Define projection. */
export function buildVerifiedPlan(define: DefineHandoffV1, intent: string, step: string | undefined) {
  const name = PlanStepNameSchema.safeParse(step);
  if (!name.success) {
    return { error: { code: "plan_step_invalid", message: "Supply a valid architect-os Step name in plan_step." } };
  }

  const proposal = verifyPlanProposal(define, intent, {
    step: name.data,
    objective: objectiveFor(define, intent),
    verification: verificationFor(define),
    acceptance_ids: define.acceptance.map(({ id }) => id),
  });
  if (!proposal) {
    return { error: { code: "plan_source_invalid", message: "The saved intent and Define criteria must yield a complete plan." } };
  }

  return { verified_plan: bindPlanProposal(define, proposal) };
}

/**
 * Bind a proposal to the Define it plans: `plan_sha256` is the digest of the
 * binding of the exact Define and proposal bytes, so a verdict on it covers
 * only that proposal for that Define.
 */
export function bindPlanProposal(define: DefineHandoffV1, proposal: PlanProposal, policies?: PolicySkills) {
  const binding = {
    version: 1 as const,
    run_id: define.run_id,
    define_sha256: fileSha256(defineEnvelopeText(define)),
    proposal_sha256: fileSha256(JSON.stringify(proposal)),
    ...(policies && { policy_skills: policyProof(policies) }),
  };
  return { ...binding, plan_sha256: fileSha256(JSON.stringify(binding)), proposal };
}
