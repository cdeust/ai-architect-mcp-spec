import { createHash } from "node:crypto";
import { z } from "zod";
import type { buildVerifiedPlan } from "./verified-plan.js";

export type VerifiedPlan = Extract<ReturnType<typeof buildVerifiedPlan>, { verified_plan: unknown }>["verified_plan"];

const sha256 = () => z.string().regex(/^[0-9a-f]{64}$/);
const commit = () => z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const ReviewIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

// Source: architect-os fcf9d2c6, tools/plan/src/infrastructure/step-inputs.ts.
// Zod drops an own __proto__ record key, so check it before parsing.
const inputMap = <T extends z.ZodType>(value: T) =>
  z.unknown().refine(input => !Object.hasOwn(Object(input), "__proto__"))
    .pipe(z.record(z.string().regex(/^(?:brief\.md|step\.json|scout\.[a-z][a-z0-9-]*\.md)$/), value));

// Source: architect-os d87ad7fb, packages/sandbox/src/step-record.ts (`step`, `tree.commit`, `inputs`, `reviews`, `outcome`),
// tools/plan/src/application/prepare.ts (`acceptance_ids` order), and packages/sandbox/src/review-verdict.ts (exact criteria list).
function stepRecordSchema() {
  const review = z.strictObject({
    name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
    verdict: z.enum(["accept", "request_changes", "invalid"]),
    criteria: z
      .array(
        z.strictObject({
          id: z.string(),
          status: z.enum(["met", "unmet", "not_established"]),
        }),
      )
      .min(1)
      .optional(),
  });
  return z.strictObject({
    step: z.string(),
    tree: z.strictObject({ commit: commit() }),
    inputs: inputMap(sha256()),
    outcome: z.enum(["passed", "refused"]),
    reviews: z.array(review).min(1),
  });
}
export type StepReviewRecord = z.infer<ReturnType<typeof stepRecordSchema>>;
export type AcceptanceReviewStatus = "met" | "unmet" | "not_established" | "evidence_required";

function manifestSchema() {
  return z.strictObject({
    version: z.literal(1),
    run_id: z.string(),
    step: z.string(),
    source_sha256: z.strictObject({ define: sha256(), proposal: sha256(), policy: sha256() }),
    files_sha256: inputMap(sha256()),
  });
}

function authoritySchema() {
  return z.strictObject({
    version: z.literal(1),
    review_id: ReviewIdSchema,
    repository_id: z.string().min(1),
    base_revision: commit(),
    reviewed_revision: commit(),
    manifest: z.unknown(),
    decision: z.strictObject({
      version: z.literal(1),
      decision: z.literal("approve"),
      approval_sha256: sha256(),
    }),
    policy: z.string(),
    files: inputMap(z.string()),
    step_record: stepRecordSchema().optional(),
  });
}

export function reviewDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function stepRecordMatchesAuthority(
  record: StepReviewRecord,
  baseRevision: string,
  manifest: z.infer<ReturnType<typeof manifestSchema>>,
  acceptanceIds: readonly string[],
): boolean {
  if (record.step !== manifest.step || record.tree.commit !== baseRevision) return false;
  const expectedNames = Object.keys(manifest.files_sha256);
  if (
    expectedNames.length !== Object.keys(record.inputs).length ||
    expectedNames.some(
      name => !Object.hasOwn(record.inputs, name) || record.inputs[name] !== manifest.files_sha256[name],
    )
  ) return false;

  const reviewNames = new Set<string>();
  for (const review of record.reviews) {
    if (reviewNames.has(review.name)) return false;
    reviewNames.add(review.name);
    if (record.outcome === "passed" && review.verdict !== "accept") return false;
    if (review.verdict === "invalid") {
      if (review.criteria !== undefined) return false;
      continue;
    }
    if (!review.criteria) {
      if (acceptanceIds.length > 0) return false;
      continue;
    }
    if (
      review.criteria.length !== acceptanceIds.length ||
      review.criteria.some(({ id }, index) => id !== acceptanceIds[index])
    ) return false;
    if (record.outcome === "passed" && review.criteria.some(({ status }) => status !== "met")) return false;
  }
  return true;
}

/**
 * Project a host-supplied `step_record` projection onto Define acceptance criteria.
 * `readReviewAuthority` refuses any `step_record` whose valid reviews do not evaluate
 * `plan.proposal.acceptance_ids` in exact order. Once validated, Define criteria outside
 * `plan.proposal.acceptance_ids` — or any criterion when all reviews are `invalid` — stay
 * `evidence_required`. Across multiple reviews, `unmet` overrides `not_established`, which
 * overrides `met`. A refused Step never projects `met`.
 */
export function projectAcceptanceVerdicts<T extends { readonly id: string }>(
  acceptance: readonly T[],
  planAcceptanceIds: readonly string[],
  stepRecord?: StepReviewRecord,
): Array<T & { status: AcceptanceReviewStatus }> {
  const scoped = new Set(planAcceptanceIds);
  return acceptance.map(criterion => {
    if (!stepRecord || !scoped.has(criterion.id)) {
      return { ...criterion, status: "evidence_required" as const };
    }
    const statuses: Array<"met" | "unmet" | "not_established"> = [];
    for (const review of stepRecord.reviews) {
      const match = review.criteria?.find(entry => entry.id === criterion.id);
      if (match) statuses.push(match.status);
    }
    if (statuses.length === 0) return { ...criterion, status: "evidence_required" as const };
    if (statuses.includes("unmet")) return { ...criterion, status: "unmet" as const };
    if (statuses.includes("not_established") || stepRecord.outcome !== "passed") {
      return { ...criterion, status: "not_established" as const };
    }
    return { ...criterion, status: "met" as const };
  });
}

/** The caller must obtain value from the operator's out-of-checkout authority. */
export function readReviewAuthority(value: unknown, reviewId: string, plan: VerifiedPlan) {
  const record = authoritySchema().safeParse(value);
  if (!record.success || record.data.review_id !== reviewId) return undefined;
  const authority = record.data;
  const result = manifestSchema().safeParse(authority.manifest);
  if (!result.success) return undefined;
  const manifest = result.data;
  const { source_sha256: sources, files_sha256: expected } = manifest;
  const names = Object.keys(expected);

  if (manifest.run_id !== plan.run_id || manifest.step !== plan.proposal.step ||
      sources.define !== plan.define_sha256 || sources.proposal !== plan.proposal_sha256 ||
      sources.policy !== reviewDigest(authority.policy) ||
      // Source: architect-os fcf9d2c6, tools/plan/src/application/prepare.ts.
      authority.decision.approval_sha256 !== reviewDigest(JSON.stringify(authority.manifest))) return undefined;
  if (!Object.hasOwn(expected, "brief.md") || !Object.hasOwn(expected, "step.json") ||
      names.length !== Object.keys(authority.files).length ||
      names.some(name => !Object.hasOwn(authority.files, name) ||
        expected[name] !== reviewDigest(authority.files[name]!))) return undefined;
  if (
    authority.step_record &&
    !stepRecordMatchesAuthority(authority.step_record, authority.base_revision, manifest, plan.proposal.acceptance_ids)
  ) return undefined;

  return authority;
}
