/**
 * What a planning run keeps of a Define its independent review refused, and
 * of the operator's answers to the review's findings (define-revision.ts,
 * handlers/define-findings.ts).
 */
import { SectionTypeSchema } from "@prd-gen/core";
import { z } from "zod";

const Digest = z.string().regex(/^[a-f0-9]{64}$/);

/** One verbatim source span in a section of the Define, identified without claim IDs. */
export const SourceSpanSchema = z.strictObject({
  section: SectionTypeSchema,
  span: z.string().min(1),
});
export type SourceSpan = z.infer<typeof SourceSpanSchema>;

/**
 * A span the review accepted, and for which judged claims: another claim may
 * be read from the same words later, and this review said nothing of it.
 * Absent in a round an earlier version saved: whose claim it was is unknown.
 */
const AcceptedSpanSchema = SourceSpanSchema.extend({ claims: z.array(z.string()).optional() });
export type AcceptedSpan = z.infer<typeof AcceptedSpanSchema>;

/**
 * How one finding was settled before the Define was drafted again: by the
 * operator's own words, kept as the clarification turn of that index (an
 * operator source of every later draft and review), or by the operator's
 * choice to let the drafter repair it from the reviewer's reason alone.
 */
const FindingResolutionSchema = z.union([
  z.strictObject({ by: z.literal("operator"), clarification: z.number().int().nonnegative() }),
  z.strictObject({ by: z.literal("drafter") }),
]);

/**
 * One finding of a refused review, whatever part of the review gave it: what
 * it is about, the text it refuses, each verdict with who gave it and why,
 * and the judged claims it refuses (they must change in the revision).
 */
export const ReviewFindingSchema = z.strictObject({
  /**
   * What the finding is about: the judged claim, or, for a finding of the
   * scope review, its axis (missing_edge_case, scope_creep). Shown, never
   * read as a claim id: the claims it refuses are `claims`.
   */
  subject: z.string().min(1),
  /** That claim as the review read it, or the scope review's message with its citations. */
  text: z.string(),
  /**
   * Every verdict that decides the subject: of a claim read twice, the
   * second reading's (handlers/second-reading.ts). `reason` is the judge's
   * rationale as the self-check keeps it on the run
   * (truncateJudgeVerdictRationale, handlers/self-check-verdicts.ts): no
   * other bound is set here.
   */
  verdicts: z.array(z.strictObject({ reviewer: z.string(), verdict: z.string(), reason: z.string() })).min(1),
  claims: z.array(z.string()),
  /** Verbatim source spans refused by this finding: no later revision may reproduce them. */
  spans: z.array(SourceSpanSchema),
  resolution: FindingResolutionSchema.optional(),
});
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;

/**
 * One refused review: the digest of what it read (the scope review's digest
 * of the run, its routes, the operator's sources and the sections), its
 * findings, and the verbatim source spans it accepted, which the next
 * revision must reproduce unchanged.
 */
export const ReviewRoundSchema = z.strictObject({
  reviewed_sha256: Digest,
  findings: z.array(ReviewFindingSchema).min(1),
  frozen: z.array(AcceptedSpanSchema),
  reused_prefix: z.array(z.strictObject({ section: SectionTypeSchema, content_sha256: Digest })).optional(),
});
export type ReviewRound = z.infer<typeof ReviewRoundSchema>;

/** Optional field of PipelineStateSchema. Only a planning run whose review was refused has it. */
export const DefineRevisionStateFields = {
  /** Explicit internal benchmark arm; the normal planning entry point never sets this. */
  define_revision_experiment: z.literal("reuse-reviewed-prefix-v1").optional(),
  define_revision: z.strictObject({
    /** One round per refused review, in order. A round whose findings are all settled was drafted again. */
    rounds: z.array(ReviewRoundSchema),
    /** The operator ended the run on a finding: the Define stays refused. */
    stopped: z.literal(true).optional(),
  }).optional(),
};
