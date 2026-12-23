/**
 * Independent Plan review: the drafting and reviewing model routes of a
 * planning run, the proposal the drafter returns, the verdict the reviewer
 * binds to the exact drafted bytes, and the state the reducer keeps of them.
 */
import { z } from "zod";
import { readableLine, readableText, UNSEEN_CHARACTER_REFUSAL } from "@prd-gen/core";
import { DefineGroundingSchema, ImpactEvidenceInputSchema } from "../impact-evidence.js";
import { PolicySkillsSchema } from "../policy-skills.js";

/**
 * Why the review stopped, or why a revision was refused: the reducer's own
 * messages, the only words it writes there. The review's draft or its
 * review was not valid evidence, the redraft was a proposal the review had
 * already sent back, the saved record was not the one the reducer wrote, or
 * the verdict it saved cannot be served (readReviewedPlan's two errors). A
 * state handed back with other words there does not parse, so the diagnosis
 * riding on every plan_review page is one of these and short.
 */
export const PLAN_DRAFT_REFUSED = "plan_review: the draft did not provide a complete proposal from the configured model";
export const PLAN_REVIEW_REFUSED = "plan_review: valid independent review evidence is required for the drafted plan";
export const PLAN_DRAFT_REPEATED = "plan_review: the redraft is a proposal this review already sent back";
export const PLAN_RECORD_UNBOUND = "plan_review: the saved review record is not bound to the receipts of this run";
export const PLAN_REVIEW_REQUIRED = "The requested plan lacks a current independent clear review.";
export const PLAN_REVIEW_STALE = "The saved review does not cover the current plan.";
/** What refuses a revision: its draft, its review, or a draft that changed nothing. */
const RevisionError = z.enum([PLAN_DRAFT_REFUSED, PLAN_REVIEW_REFUSED, PLAN_DRAFT_REPEATED]);
const PlanError = z.enum([...RevisionError.options, PLAN_RECORD_UNBOUND, PLAN_REVIEW_REQUIRED, PLAN_REVIEW_STALE]);
export type PlanRevisionError = z.infer<typeof RevisionError>;
export type PlanError = z.infer<typeof PlanError>;

const Digest = z.string().regex(/^[a-f0-9]{64}$/);
export { Digest as PlanDigestSchema };
/** Host-declared intent acceptance. Spec verifies the feature bytes, not the identity of the human. */
export const AcceptedIntentV1Schema = z.strictObject({ source_sha256: Digest, feature_sha256: Digest });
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

/**
 * One entry of a run's receipt ledger: the invocation a receipt answered, the
 * receipt, and the digest of the reply's JSON value (replyDigest,
 * plan-routing.ts), or of no value for a reply no JSON value is read from
 * (unreadReplyDigest); absent only in a ledger written before digests. The
 * digest binds what the run keeps of a reply (a Plan proposal, a verdict,
 * the axes of a scope review) to the reply that receipt came with.
 */
export const PlanLedgerEntrySchema = PlanReceiptSchema.extend({
  invocation_id: z.string().min(1),
  reply_sha256: Digest.optional(),
});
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
  const served = new Map<string, string>();
  return receipts.some(({ session_id, model }) => {
    const before = served.get(session_id);
    served.set(session_id, model);
    return before !== undefined && before !== model;
  });
}

// Source: architect-os fcf9d2c6, packages/sandbox/src/step-record.ts (isStepName).
export const PlanStepNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

/**
 * What a file system holds of a path: no file can exist under a longer one,
 * so a longer one names nothing. How many files and risks a Plan names, and
 * how long a risk is, have no bound: a Step touches the files it touches
 * (docs/design/work-follows-its-input.md).
 * source: Linux include/uapi/linux/limits.h, PATH_MAX 4096 with its final
 * NUL, NAME_MAX 255; a path here is ASCII, so its characters are its bytes.
 */
export const PLAN_FILE_PATH_MAX = 4_095;
export const PLAN_FILE_NAME_MAX = 255;

/**
 * The rules of what a proposal names, as data, in one place: architect-os's
 * reader of the reviewed plan holds the same rules (packages/contracts there),
 * so the producer and the consumer refuse the same entries.
 *
 * A path of `files` is a repository path as a model wrote it: relative to the
 * root of the repository, `/` between segments, in printable ASCII (no control,
 * invisible or non-ASCII look-alike character), that a file system can hold, and none of:
 * a refused character anywhere (`\` a Windows separator; `:` git pathspec magic
 * such as `:(top)x` or `:!x`, a drive letter, a URL-like prefix); a refused
 * prefix (`~`, a home directory); a leading or trailing blank; a refused
 * segment (empty, so no absolute path nor `//`; `.`; `..`, so nothing outside
 * the repository); a segment that is an alias of the repository's own
 * directory, `.git` in any case, followed by any run of dots and spaces (which
 * Windows drops) or in the short-name form `.git~<digits>` (NTFS, HFS), so
 * `.git.`, `.git ` and `.GIT~1` are refused while `.gitignore`, `.github` and
 * `a.git` are not; a segment that begins with `-` (read as an option by a program
 * that takes it as an argument). Two paths that differ only by case are the
 * same file on a case-insensitive filesystem, so they are a duplicate.
 * Glob characters (`*`, `?`, `[`, `]`) stay allowed: real file names hold
 * them (`[id].tsx`). So every consumer treats a path as data, never as a
 * pathspec, a glob or an argument of a program.
 *
 * A risk is one line that holds at least one letter or
 * number (\p{L}, \p{N}), so a risk of blanks, combining marks or punctuation
 * alone, which draws as nothing on an approval screen, is refused; and no
 * character of the unseen class (@prd-gen/core readable-text.ts: control,
 * line breaks and the tab included, format, lone surrogate, private use,
 * unassigned, line and paragraph separators, default-ignorable code points,
 * the emoji presentation selector U+FE0F among them, and U+2800 BRAILLE
 * PATTERN BLANK), the one class the objective and the verification are held
 * to as well. Everything else is accepted as text, markdown and HTML
 * included, combining marks and letters that look like others included: a
 * consumer renders it as data and never executes it.
 */
export const PLAN_NAMING_RULES = {
  path: {
    allowedCharacters: /^[\x20-\x7e]+$/,
    refusedCharacters: ["\\", ":"],
    refusedPrefix: "~",
    refusedSegments: ["", ".", ".."],
    refusedSegmentPattern: /^\.git(?:~\d+)?[. ]*$/i,
    refusedSegmentPrefix: "-",
  },
  risk: {
    requiredCharacters: /[\p{L}\p{N}]/u,
  },
} as const;

/** Whether a path of `files` keeps every rule of PLAN_NAMING_RULES.path. */
export function isRepositoryPath(path: string): boolean {
  const rules = PLAN_NAMING_RULES.path;
  if (path.length > PLAN_FILE_PATH_MAX || !rules.allowedCharacters.test(path) || path.trim() !== path ||
      rules.refusedCharacters.some((character) => path.includes(character)) ||
      path.startsWith(rules.refusedPrefix)) return false;
  return path.split("/").every((segment) => segment.length <= PLAN_FILE_NAME_MAX &&
    !(rules.refusedSegments as readonly string[]).includes(segment) &&
    !rules.refusedSegmentPattern.test(segment) &&
    !segment.startsWith(rules.refusedSegmentPrefix));
}

/**
 * Whether no two paths of `files` name the same file, case ignored: compared
 * lower-cased, as a case-insensitive filesystem of the default kind folds them.
 */
export function hasNoDuplicatePath(files: readonly string[]): boolean {
  return new Set(files.map((path) => path.toLowerCase())).size === files.length;
}

/**
 * Whether a risk keeps PLAN_NAMING_RULES.risk. Its characters
 * are held to the unseen class, with nothing kept, by PlanRisksSchema
 * (@prd-gen/core readable-text.ts), so a refusal names the code point.
 */
export function isPlanRisk(risk: string): boolean {
  return PLAN_NAMING_RULES.risk.requiredCharacters.test(risk);
}

const PlanFilesSchema = z.array(z.string().refine(isRepositoryPath)).refine(hasNoDuplicatePath);
/** A risk is one line: no character of the unseen class, the line feed included. */
const PlanRisksSchema = z.array(readableLine(z.string().refine(isPlanRisk)));

/**
 * The shape of a one-Step proposal, whoever wrote it: it grows with the
 * Define it plans. `files` and `risks` are optional, and last, so a proposal
 * written before them keeps its bytes and its plan_sha256.
 */
export const PlanProposalSchema = z.strictObject({
  step: PlanStepNameSchema,
  // What the operator approves is what the model that builds reads (architect-os §282): no character either could miss.
  objective: readableText(z.string()),
  verification: readableText(z.string()),
  acceptance_ids: z.array(z.string()),
  files: PlanFilesSchema.optional(),
  risks: PlanRisksSchema.optional(),
});
export type PlanProposal = z.infer<typeof PlanProposalSchema>;

/** The two files of a reviewed Define as the host kept them in Git, each with the host's final line feed. */
export const ReviewedDefineFilesSchema = z.strictObject({
  define_handoff_v1: z.string(), define_review_v1: z.string(),
});

/**
 * The planning request of a run. The reviewer, and the panel reviewer that
 * judges architecture claims beside it, must each use another model than the
 * drafter, and the panel reviewer another model than the reviewer. The
 * provider may be the same: independence is a separate model in a separate
 * session, and the session is observed on each receipt (sharesSession).
 */
export const PlanningRequestSchema = z.strictObject({
  planning_stage: z.literal("define").optional(),
  reviewed_define_v1: ReviewedDefineFilesSchema.optional(),
  define_grounding_v1: DefineGroundingSchema.optional(),
  accepted_intent_v1: AcceptedIntentV1Schema.optional(),
  policy_skills: PolicySkillsSchema.optional(),
  impact_evidence_v1: ImpactEvidenceInputSchema.optional(),
  step: PlanStepNameSchema,
  drafter: PlanModelSchema,
  reviewer: PlanModelSchema,
  panel_reviewer: PlanModelSchema.optional(),
  /**
   * How many judge verdicts the run's self-check may ask for, when the
   * operator sets a budget: a positive whole number. An automatic review
   * judges every claim, so it never samples: more verdicts than this stop
   * the run by name (review_budget_exceeded). Absent, every claim is judged,
   * in as many invocations as the claims need (self-check-dispatch.ts).
   */
  verdict_cap: z.number().int().positive().safe().optional(),
})
// A Plan drawn from a reviewed Define takes its observations from that Define's receipt, never a second set.
.refine(request => !request.define_grounding_v1 || !request.reviewed_define_v1)
.refine(({ drafter, reviewer, panel_reviewer }) =>
  drafter.model !== reviewer.model &&
  (!panel_reviewer || (panel_reviewer.model !== drafter.model && panel_reviewer.model !== reviewer.model)));
export type PlanningRequest = z.infer<typeof PlanningRequestSchema>;

/** An operator's answer to one open finding of a saved plan that needs attention. */
export const PlanRevisionSchema = z.strictObject({
  run_id: z.string(),
  plan_sha256: Digest,
  acceptance_id: z.string(),
  clarification: z.string().trim().min(1),
});
export type PlanRevision = z.infer<typeof PlanRevisionSchema>;

/**
 * A finding of a verdict. Its detail is kept as the reviewer wrote it (not
 * trimmed), so the verdict the run keeps is the reply its receipt's digest
 * names (PlanLedgerEntrySchema); it must hold more than whitespace.
 */
const ReviewFinding = z.strictObject({
  acceptance_id: z.string(), detail: z.string().refine((detail) => detail.trim().length > 0),
});
/** A clear verdict has no finding; any other has at least one, and at most one per acceptance criterion. */
export const PlanVerdictSchema = z.strictObject({
  plan_sha256: Digest,
  status: z.enum(["clear", "needs_attention", "blocked"]),
  findings: z.array(ReviewFinding),
}).refine(({ status, findings }) => status === "clear" ? findings.length === 0 : findings.length > 0)
  .refine(({ findings }) => new Set(findings.map(({ acceptance_id }) => acceptance_id)).size === findings.length);
export type PlanVerdict = z.infer<typeof PlanVerdictSchema>;

/**
 * The context of an operator's clarification, from the parent run: the
 * criterion (Define text), the reviewer's finding on it and the drafted
 * proposal it was on.
 */
export const PlanRevisionContextSchema = z.strictObject({
  acceptance: z.strictObject({ id: z.string(), text: z.string(), requirement_ids: z.array(z.string()) }),
  question: z.string(),
  parent_proposal: PlanProposalSchema,
});
export type PlanRevisionContext = z.infer<typeof PlanRevisionContextSchema>;

/**
 * Why a Plan draft was drafted again: the first character of the unseen class
 * its proposal held, by code point and field (unseenTextRefusal), the only
 * words of a refused draft the run keeps. The drafter of the next draft reads
 * them, so a state handed back can name nothing else. A code point has at
 * most six hex digits (U+10FFFF).
 */
export const DraftRefusalSchema = z.string().regex(
  new RegExp(`^${UNSEEN_CHARACTER_REFUSAL}: U\\+[0-9A-F]{4,6} at (?:objective|verification|risks\\.\\d+)$`));
/** The refusals of the drafts of one revision that were drafted again, oldest first, none twice (reviewed-plan.ts). */
const DraftRefusals = z.array(DraftRefusalSchema).min(1)
  .refine((refusals) => new Set(refusals).size === refusals.length);

/**
 * One reviewed attempt that the reviewer sent back: its proposal, its
 * `needs_attention` verdict, and why its earlier drafts were drafted again.
 */
export const PlanAttemptSchema = z.strictObject({
  proposal: PlanProposalSchema,
  verdict: PlanVerdictSchema,
  draft_refusals: DraftRefusals.optional(),
}).refine(({ verdict }) => verdict.status === "needs_attention");
export type PlanAttempt = z.infer<typeof PlanAttemptSchema>;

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
    /**
     * The attempts the reviewer sent back, oldest first: the current revision
     * is their count, and the last one is the redraft's prior_review.
     */
    revisions: z.array(PlanAttemptSchema).optional(),
    /**
     * Why a revision was refused after an earlier attempt was reviewed: the
     * saved verdict is then that earlier attempt's, open to clarification.
     * When the refused revision had a valid drafted proposal (its review was
     * refused, or it repeats one sent back), that proposal is kept: it is a
     * reply the drafter gave, and plan_review serves every reply kept.
     */
    revision_refused: z.strictObject({
      revision: z.number().int().positive(), error: RevisionError,
      proposal: PlanProposalSchema.optional(),
      draft_refusals: DraftRefusals.optional(),
    }).optional(),
    /** Why the drafts of the current revision were drafted again, oldest first. */
    draft_refusals: DraftRefusals.optional(),
    proposal: PlanProposalSchema.optional(),
    verdict: PlanVerdictSchema.optional(),
    error: PlanError.optional(),
  }).refine(({ revisions, revision_refused, verdict, error }) => !revision_refused ||
    (verdict?.status === "needs_attention" && error === undefined &&
      revision_refused.revision === (revisions?.length ?? 0) + 1)).optional(),
};
