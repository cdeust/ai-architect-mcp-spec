/**
 * Independent Plan review: the drafting and reviewing model routes of a
 * planning run, the proposal the drafter returns, the verdict the reviewer
 * binds to the exact drafted bytes, and the state the reducer keeps of them.
 */
import { z } from "zod";

const Provider = z.enum(["anthropic", "openai", "google"]);
/** One model route: the provider that serves it and the model name it answers under. */
export const PlanModelSchema = z.strictObject({
  provider: Provider,
  model: z.string().regex(/^[a-z0-9][a-z0-9._:-]*$/),
});
export type PlanModel = z.infer<typeof PlanModelSchema>;

/** A host's receipt names the route that answered; it matches only the same provider and model. */
export function matchesPlanModel(receipt: PlanModel | undefined, route: PlanModel): boolean {
  return receipt?.provider === route.provider && receipt.model === route.model;
}

/** Two routes are independent only when they differ in provider and in model. */
function independent(first: PlanModel, second: PlanModel): boolean {
  return first.provider !== second.provider && first.model !== second.model;
}

// Source: architect-os fcf9d2c6, packages/sandbox/src/step-record.ts (isStepName).
export const PlanStepNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
export const PlanProposalSchema = z.strictObject({
  step: PlanStepNameSchema,
  objective: z.string(),
  verification: z.string(),
  acceptance_ids: z.array(z.string()),
});
export type PlanProposal = z.infer<typeof PlanProposalSchema>;

/**
 * The planning request of a run. The reviewer, and the panel reviewer that
 * judges architecture claims beside it, must each be independent of the
 * drafter; the panel reviewer must also use another model than the reviewer.
 */
export const PlanningRequestSchema = z.strictObject({
  step: PlanStepNameSchema,
  drafter: PlanModelSchema,
  reviewer: PlanModelSchema,
  panel_reviewer: PlanModelSchema.optional(),
}).refine(({ drafter, reviewer, panel_reviewer }) =>
  independent(drafter, reviewer) &&
  (!panel_reviewer || (independent(drafter, panel_reviewer) && panel_reviewer.model !== reviewer.model)));
export type PlanningRequest = z.infer<typeof PlanningRequestSchema>;

const Digest = z.string().regex(/^[a-f0-9]{64}$/);
/** An operator's answer to one open finding of a saved plan that needs attention. */
export const PlanRevisionSchema = z.strictObject({
  run_id: z.string(),
  plan_sha256: Digest,
  acceptance_id: z.string(),
  clarification: z.string().trim().min(1),
});
export type PlanRevision = z.infer<typeof PlanRevisionSchema>;

const ReviewFinding = z.strictObject({ acceptance_id: z.string(), detail: z.string().trim().min(1) });
/** A clear verdict has no finding; any other has at least one, and at most one per acceptance criterion. */
export const PlanVerdictSchema = z.strictObject({
  plan_sha256: Digest,
  status: z.enum(["clear", "needs_attention", "blocked"]),
  findings: z.array(ReviewFinding),
}).refine(({ status, findings }) => status === "clear" ? findings.length === 0 : findings.length > 0)
  .refine(({ findings }) => new Set(findings.map(({ acceptance_id }) => acceptance_id)).size === findings.length);
export type PlanVerdict = z.infer<typeof PlanVerdictSchema>;

export const PlanRevisionContextSchema = z.strictObject({
  acceptance: z.strictObject({ id: z.string(), text: z.string(), requirement_ids: z.array(z.string()) }),
  question: z.string(),
  parent_proposal: PlanProposalSchema,
});
export type PlanRevisionContext = z.infer<typeof PlanRevisionContextSchema>;

/** Optional fields of PipelineStateSchema. A run without a planning request has none of them. */
export const PlanningStateFields = {
  planning_request: PlanningRequestSchema.optional(),
  plan_revision: PlanRevisionSchema.optional(),
  plan_revision_context: PlanRevisionContextSchema.optional(),
  planning: z.strictObject({
    input_sha256: Digest,
    proposal: PlanProposalSchema.optional(),
    draft_model: PlanModelSchema.optional(),
    review_model: PlanModelSchema.optional(),
    verdict: PlanVerdictSchema.optional(),
    error: z.string().optional(),
  }).optional(),
};
