import { z } from "zod";

/**
 * The most citations one axis of a scope review may carry: eight declared
 * conditions without behaviour, or four pairs (a scope conflict, a covered
 * condition). Each finding becomes one message of at most ERROR_MESSAGE_CHARS
 * (bounded-io.ts), so the findings of one review, at most 8 + 4, stay within
 * 6,000 characters of a reply budget of MAX_RESPONSE_CHARS.
 * source: provisional heuristic. Before 2026-12-08 an axis carried at most 2
 * citations, one finding, and a Define declaring two uncovered conditions
 * could not be reviewed at all; past eight, the Define is reworked rather
 * than listed. The prompt states the bound (semantic-review.ts).
 */
export const MAX_AXIS_CITATIONS = 8;

/**
 * How often an independent reviewer is asked again after a reply that cannot
 * be used, each time under an invocation id of its own; then the refusal is
 * final. The scope review asks again after a reply that is unreadable, breaks
 * the citation rules, errs or answers another invocation
 * (semantic-review.ts); a judge of a planning run, after a reply that gives
 * no readable verdict on a claim it was asked about
 * (handlers/self-check-replies.ts), counted for each reading of the claim
 * (handlers/refusal-confirmation.ts). source: provisional heuristic; one retry
 * absorbs a malformed reply without letting a reviewer that keeps failing
 * loop the run.
 */
export const REVIEW_REPLY_RETRIES = 1;

/**
 * Invocation ids one digest's scope review may use in one run, retries
 * included: `self_check_scope_coverage_<digest>` (attempt 0), then
 * `_retry_<n>` for n from 1. A run asks a digest again when its content
 * comes back to it (A, then B, then A again) or when a checkpoint of before
 * refusal reasons is recovered; each ask takes the next id its ledger has not
 * used, so the ledger holds one entry per id (soleReceipt, plan-routing.ts).
 * Past this bound the review of the digest is refused for good
 * (`attempts_exhausted`), so content that keeps coming back cannot grow the
 * run's asks without limit. source: provisional heuristic; three asks of a
 * digest, each with its retry.
 */
export const MAX_SCOPE_REVIEW_ATTEMPTS = 3 * (REVIEW_REPLY_RETRIES + 1);

const SemanticReviewCitationsSchema = z.array(z.strictObject({ source_id: z.string(), quote: z.string() }));
const axisSchema = (citations: typeof SemanticReviewCitationsSchema) => z.strictObject({
  status: z.enum(["clear", "finding", "inconclusive"]),
  // One citation per finding, or one pair of citations per finding: see the review protocol (semantic-review.ts).
  citations,
});

export const SemanticReviewAxisNameSchema = z.enum(["scope_creep", "missing_edge_case"]);
/** The axes a run keeps: at most MAX_AXIS_CITATIONS citations per axis. */
export const SemanticReviewAxesSchema = z.record(
  SemanticReviewAxisNameSchema, axisSchema(SemanticReviewCitationsSchema.max(MAX_AXIS_CITATIONS)),
);
/** The axes of a reviewer's reply, read before the bound so that a reply past it is refused by name. */
// Explicit properties export the same closed reply as an object schema to model hosts.
export const SemanticReviewReplySchema = z.strictObject({
  scope_creep: axisSchema(SemanticReviewCitationsSchema),
  missing_edge_case: axisSchema(SemanticReviewCitationsSchema),
});

/** Why a review of the current digest holds no axes (semantic-review.ts). */
export const SemanticReviewRefusalSchema = z.enum([
  "incomplete_evidence", "prompt_too_large", "reply_refused", "attempts_exhausted",
]);
/** Why the reviewer's last reply was refused. */
export const SemanticReplyRefusalSchema = z.enum([
  "reply_unmatched", "reply_error", "route_unanswered", "reply_unreadable", "citations_over_bound", "citations_invalid",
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
    attempt: z.number().int().min(1).max(MAX_SCOPE_REVIEW_ATTEMPTS - 1).optional(),
    // The attempt is asked and awaits its reply; the value counts the retries of its ask before it (0, the first).
    pending: z.number().int().min(0).max(REVIEW_REPLY_RETRIES).optional(),
    refusal: SemanticReviewRefusalSchema.optional(),
    reply_refusal: SemanticReplyRefusalSchema.optional(),
  }).optional(),
};
import { AgentIdentitySchema, JudgeVerdictSchema } from "@prd-gen/core";

/**
 * How many readings of a document settle the refusal of a claim: the smallest
 * odd number with a majority that is not one reading alone, so a refusal, or
 * the acceptance that sets it aside, always has two
 * (handlers/refusal-confirmation.ts).
 */
export const REFUSAL_READINGS = 3;

/** The readings of the claims whose refusal is being confirmed, in the order they were taken: the verdicts of each, in slot order. */
export const RefusalReadingsSchema = z.array(z.array(JudgeVerdictSchema).min(1));
export type RefusalReadings = z.infer<typeof RefusalReadingsSchema>;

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
     * (self-check-dispatch.ts judgeIndex). Absent for a run without a
     * planning request, and for a batch an earlier version dispatched: one
     * invocation then carries every claim of a judge and a model.
     */
    fitted: z.literal(true).optional(),
    /**
     * Set while a planning run asks its judges again: `count` retries were
     * asked of this reading, and `verdicts`, parallel to claim_ids, holds
     * what was read so far, null for each slot `batch_id` asks again. A
     * reading that confirms a refusal starts at 0: its first ask retries
     * nothing.
     */
    retry: z.strictObject({
      count: z.number().int().min(0).max(REVIEW_REPLY_RETRIES),
      verdicts: z.array(JudgeVerdictSchema.nullable()),
    }).optional(),
    /**
     * Set while a planning run confirms the refusals of its first reading
     * (handlers/refusal-confirmation.ts): the claims `batch_id` reads again,
     * and the readings taken before it.
     */
    confirming: z.strictObject({ claims: z.array(z.string()).min(1), readings: RefusalReadingsSchema.min(1) }).optional(),
  })
  .refine((s) => s.claim_ids.length === s.judges.length, {
    message:
      "VerificationPlanSnapshot: claim_ids and judges must have the same length (positional invariant — see self-check-replies.ts:mismatchedVerdicts).",
    path: ["judges"],
  })
  .refine(({ claim_ids, retry }) => retry === undefined || retry.verdicts.length === claim_ids.length, {
    message: "VerificationPlanSnapshot: retry.verdicts must have one entry per claim_ids slot.",
    path: ["retry"],
  })
  .refine(({ confirming, retry }) => confirming ? retry !== undefined : retry?.count !== 0, {
    message: "VerificationPlanSnapshot: a reading that confirms a refusal holds the slots it asks in retry, and only it starts at 0 retries.",
    path: ["confirming"],
  });
export type VerificationPlanSnapshot = z.infer<
  typeof VerificationPlanSnapshotSchema
>;
