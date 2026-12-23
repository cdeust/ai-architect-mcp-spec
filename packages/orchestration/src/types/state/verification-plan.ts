import { z } from "zod";


const SemanticReviewCitationsSchema = z.array(z.strictObject({ source_id: z.string(), quote: z.string() }));
const axisSchema = (citations: typeof SemanticReviewCitationsSchema) => z.strictObject({
  status: z.enum(["clear", "finding", "inconclusive"]),
  // One citation per finding, or one pair of citations per finding: see the review protocol (semantic-review.ts).
  citations,
});

export const SemanticReviewAxisNameSchema = z.enum(["scope_creep", "missing_edge_case"]);
/** The axes a run keeps: every finding the reviewer gave. */
export const SemanticReviewAxesSchema = z.record(SemanticReviewAxisNameSchema, axisSchema(SemanticReviewCitationsSchema));
/** The axes of a reviewer's reply. */
// Explicit properties export the same closed reply as an object schema to model hosts.
export const SemanticReviewReplySchema = z.strictObject({
  scope_creep: axisSchema(SemanticReviewCitationsSchema),
  missing_edge_case: axisSchema(SemanticReviewCitationsSchema),
});

/** Why a review of the current digest holds no axes (semantic-review.ts). */
export const SemanticReviewRefusalSchema = z.enum(["incomplete_evidence", "reply_refused"]);
/** Why the reviewer's last reply was refused. */
export const SemanticReplyRefusalSchema = z.enum([
  "reply_unmatched", "reply_error", "route_unanswered", "reply_unreadable", "citations_invalid",
]);

export const SemanticReviewStateFields = {
  semantic_review_requested: z.literal(true).optional(),
  semantic_review_model: z.string().min(1).optional(),
  // Every field after operator_decisions is optional: a checkpoint written before them reads as it did.
  semantic_review: z.strictObject({
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    axes: SemanticReviewAxesSchema.optional(),
    operator_decisions: z.partialRecord(SemanticReviewAxisNameSchema, z.enum(["confirmed", "unresolved"])).optional(),
    // The attempt this record refers to (its invocation id: scopeReviewId, semantic-review.ts), awaiting its reply,
    // or whose reply gave the axes or the final refusal; absent, attempt 0.
    attempt: z.number().int().min(1).optional(),
    // The attempt is asked and awaits its reply; the value holds why each earlier reply of its ask was refused, oldest
    // first, none twice: a reason that comes back ends the ask, so an ask holds at most one attempt per reason and one more.
    pending: z.array(SemanticReplyRefusalSchema).refine(reasons => new Set(reasons).size === reasons.length).optional(),
    refusal: SemanticReviewRefusalSchema.optional(),
    reply_refusal: SemanticReplyRefusalSchema.optional(),
  }).optional(),
};
import { AgentIdentitySchema, JudgeVerdictSchema } from "@prd-gen/core";

/**
 * Snapshot of the verification plan dispatched in self-check Phase A.
 * Persisted so Phase B can map invocation_id → claim/judge without re-running
 * planDocumentVerification (which would corrupt attribution if state.sections
 * mutated between phases).
 *
 * `judges[i]` is the AgentIdentity that received `claim_ids[i]`. Storing both
 * preserves judge attribution in `ConsensusVerdict.judges` even on the
 * plan-mismatch fallback path — Bayesian reliability lookups remain correct.
 *
 * INVARIANT (load-bearing): `claim_ids.length === judges.length`. The
 * fallback path in self-check-replies.ts:mismatchedVerdicts uses positional
 * lookups (`snapshot.judges[idx]` with `idx < snapshot.claim_ids.length`).
 * If lengths diverge, an out-of-bounds read returns `undefined`, which
 * later fails `agentKey()` in consensus.ts. Enforced via Zod refinement.
 *
 * source: dijkstra cross-audit H1 (Phase 3+4, 2026-04).
 */
export const VerificationPlanSnapshotSchema = z
  .object({
    batch_id: z.string(),
    /** Claim IDs in dispatch order — index = request slot (buildJudgeIndex maps slots to invocations). */
    claim_ids: z.array(z.string()),
    /** Judge identities, parallel to claim_ids by index. */
    judges: z.array(AgentIdentitySchema),
    /**
     * True when the dispatched set was produced by
     * `sampleWithinCap` (handlers/self-check-verify-budget.ts) rather than
     * the plain per-claim reduction. Phase B's rederivation
     * (self-check.ts handleSelfCheckPhaseB) MUST apply the same
     * transform the snapshot was built with, or the rederived plan will
     * never match and every claim falls back to INCONCLUSIVE via the
     * plan-mismatch path. Defaults false for backward compatibility with
     * snapshots predating the budget gate.
     *
     * source: self-check budget gate (2026-07-15) — see verify-budget.ts.
     */
    sampled: z.boolean().default(false),
    /**
     * The batch was split so that each of its actions fits one model action
     * (self-check-dispatch.ts judgeIndex). Absent for a batch an earlier
     * version dispatched: one invocation then carries every claim of a judge
     * and a model.
     */
    fitted: z.literal(true).optional(),
    /**
     * Set while a planning run asks its judges again: `count` retries were
     * asked, and `verdicts`, parallel to claim_ids, holds what was read so
     * far, null for each slot `batch_id` asks again. Each retry after the
     * first follows a reply that read a slot (self-check-replies.ts), so
     * there are at most as many retries as slots.
     */
    retry: z.strictObject({
      count: z.number().int().min(1),
      verdicts: z.array(JudgeVerdictSchema.nullable()),
    }).optional(),
  })
  .refine((s) => s.claim_ids.length === s.judges.length, {
    message:
      "VerificationPlanSnapshot: claim_ids and judges must have the same length (positional invariant — see self-check-replies.ts:mismatchedVerdicts).",
    path: ["judges"],
  })
  .refine(({ claim_ids, retry }) => retry === undefined || retry.verdicts.length === claim_ids.length, {
    message: "VerificationPlanSnapshot: retry.verdicts must have one entry per claim_ids slot.",
    path: ["retry"],
  });
export type VerificationPlanSnapshot = z.infer<
  typeof VerificationPlanSnapshotSchema
>;
