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

/**
 * The host's receipt for one reply: the route that served it and the host
 * session it answered in. The provider may be shared by two roles; the
 * served model and the session may not (owner decision of 2026-11-30).
 * The session is an opaque identifier compared byte for byte, so it is held
 * to printable ASCII without spaces: no control or invisible character, no
 * Unicode form that two hosts could normalize differently, and a bounded
 * length.
 */
// source: provisional heuristic. A UUID session id is 36 characters; 128 leaves room for a host prefix.
const SESSION_ID_MAX = 128;
export const PlanReceiptSchema = PlanModelSchema.extend({
  session_id: z.string().regex(new RegExp(`^[\\x21-\\x7e]{1,${SESSION_ID_MAX}}$`)),
});
export type PlanReceipt = z.infer<typeof PlanReceiptSchema>;

/** One entry of a run's receipt ledger: the invocation a receipt answered, and the receipt. */
export const PlanLedgerEntrySchema = PlanReceiptSchema.extend({ invocation_id: z.string().min(1) });
export type PlanLedgerEntry = z.infer<typeof PlanLedgerEntrySchema>;

/** A parsed receipt names the route that answered; it matches only the same provider and model. */
export function matchesPlanModel(receipt: PlanModel, route: PlanModel): boolean {
  return receipt.provider === route.provider && receipt.model === route.model;
}

/**
 * Whether two receipts of a run come from one session under two models. A
 * session serves one model: the drafter and a reviewer must answer in
 * separate sessions, not only under separate model names.
 */
export function sharesSession(receipts: readonly PlanReceipt[]): boolean {
  return receipts.some((first) => receipts.some((second) =>
    first.session_id === second.session_id && first.model !== second.model));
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
 * judges architecture claims beside it, must each use another model than the
 * drafter, and the panel reviewer another model than the reviewer. The
 * provider may be the same: independence is a separate model in a separate
 * session, and the session is observed on each receipt (sharesSession).
 */
export const PlanningRequestSchema = z.strictObject({
  step: PlanStepNameSchema,
  drafter: PlanModelSchema,
  reviewer: PlanModelSchema,
  panel_reviewer: PlanModelSchema.optional(),
  /**
   * How many judge verdicts the run's self-check may ask for, the operator's
   * bound: a positive whole number, required, with no default. An automatic
   * review judges every claim, so it never samples: more claims than this
   * stop the run (review_budget_exceeded). Without it the run had the
   * pipeline's default of 20, which no host could change, and a correct
   * Define of a small feature already has 30 claims (architect-os
   * end-to-end run of 2026-12-01).
   */
  verdict_cap: z.number().int().positive().safe(),
}).refine(({ drafter, reviewer, panel_reviewer }) =>
  drafter.model !== reviewer.model &&
  (!panel_reviewer || (panel_reviewer.model !== drafter.model && panel_reviewer.model !== reviewer.model)));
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
  /**
   * Every receipt the run accepted, by invocation, in order: the ledger the
   * session rule reads and from which the receipt of a section draft, the
   * scope review, the Plan draft and the Plan review is derived
   * (plan-routing.ts). Nothing else keeps a receipt.
   */
  model_receipts: z.array(PlanLedgerEntrySchema).optional(),
  planning: z.strictObject({
    input_sha256: Digest,
    proposal: PlanProposalSchema.optional(),
    verdict: PlanVerdictSchema.optional(),
    error: z.string().optional(),
  }).optional(),
};
