/**
 * `get_pipeline_state(run_id, format:"plan_review")`: the independent Plan
 * review's record, read back whole at any point of the run.
 *
 * WHY IT EXISTS
 * -------------
 * format:"full" sheds the model text of the review (`planning.revisions`,
 * `planning.revision_refused.proposal`, `planning.proposal`,
 * `planning.verdict`, and the question and parent proposal of
 * `plan_revision_context`) when the state overshoots the response budget
 * (bound-full-state.ts). Nothing else served them while the review was in
 * flight: 10-verification-report.md is written once the review has settled,
 * and format:"reviewed_plan_v1" serves a clear plan only. This format is the
 * re-fetch path those sheds point to.
 *
 * WHAT A PAGE HOLDS
 * -----------------
 * The record is the list of model replies the run keeps, oldest first: the
 * clarification this run answers (the parent run's question, then its
 * proposal), when there is one; for each attempt sent back, its proposal then
 * its verdict; the current proposal (marked not reviewed while it has no
 * verdict) and verdict; then the proposal of a
 * refused revision, drafted but never reviewed. A reply the reducer refused
 * as evidence (a draft that does not cover the Define, a verdict that does not
 * parse) is not kept, so it is not in the record. A reply is never cut, so
 * the unit of a page is one reply. Each one fits MODEL_REPLY_MAX_CHARS, half
 * the budget, and the diagnosis that rides on every page is bounded by
 * PlanError (types/plan-review.ts): one of the reducer's own short messages, so
 * every page fits the budget.
 *
 * A record can grow between two calls while the run advances.
 * `__page.record_sha256` is the digest of the whole record a page was cut
 * from: a client that sees it change restarts from entry_offset 0.
 *
 * Like format:"full", a page serves the record as the state keeps it: it is
 * a view of the state, not a claim of the run. What the run claims of its
 * review (its outcome, its verification report, the reviewed plan, an
 * operator's clarification) reads the record only when the reducer wrote it
 * (readPlanReviewRecord, readReviewedPlan, acceptPlanClarification).
 *
 * The response is compact JSON, as the other planning formats ship, and is
 * measured as shipped.
 */

import { createHash } from "node:crypto";
import { MAX_RESPONSE_CHARS } from "@prd-gen/orchestration";
import type { PipelineState } from "@prd-gen/orchestration";
import { largestFittingPage, selfMeasuredChars } from "./page-action-response.js";

type Planning = NonNullable<PipelineState["planning"]>;
type Proposal = NonNullable<Planning["proposal"]>;
type Verdict = NonNullable<Planning["verdict"]>;

/** One model reply the run keeps. */
export type PlanReviewEntry =
  /** The parent run's finding this run's clarification answers, on its acceptance criterion. */
  | { readonly kind: "parent_question"; readonly acceptance_id: string; readonly value: string }
  /** The parent run's proposal that finding was on. */
  | { readonly kind: "parent_proposal"; readonly value: Proposal }
  /**
   * A reply of this run's review, by attempt: 0 for the first draft, then one
   * per redraft. `refused` marks the proposal of a refused revision, which
   * was never reviewed. `not_reviewed` marks the current proposal while it
   * has no verdict: its review is in flight, or was stopped
   * (`planning.error`, a refusal at revision 0).
   */
  | {
    readonly revision: number; readonly kind: "proposal"; readonly value: Proposal;
    readonly refused?: true; readonly not_reviewed?: true;
  }
  | { readonly revision: number; readonly kind: "verdict"; readonly value: Verdict };

export interface PlanReviewPage {
  readonly run_id: string;
  /** The review's diagnosis, on every page; null for a run with no Plan review. */
  readonly planning: {
    readonly input_sha256: string;
    readonly revision_refused?: { readonly revision: number; readonly error: string };
    readonly error?: string;
  } | null;
  readonly entries: readonly PlanReviewEntry[];
  readonly __page: {
    /** Index in the whole record of the first entry on this page. */
    readonly offset: number;
    readonly count: number;
    readonly total: number;
    /** `entry_offset` of the next page, or `null` on the last page. */
    readonly next_offset: number | null;
    /** Digest of the whole record (diagnosis and every entry) this page was cut from. */
    readonly record_sha256: string;
    /** Serialized size of this response, `__page` included. */
    readonly final_chars: number;
    readonly budget_chars: number;
  };
}

export interface PlanReviewPageError {
  readonly error: string;
}

/** The replies the run keeps, oldest first. */
export function planReviewEntries(state: Pick<PipelineState, "planning" | "plan_revision_context">): PlanReviewEntry[] {
  const context = state.plan_revision_context;
  const parent: PlanReviewEntry[] = context ? [
    { kind: "parent_question", acceptance_id: context.acceptance.id, value: context.question },
    { kind: "parent_proposal", value: context.parent_proposal },
  ] : [];
  const planning = state.planning;
  if (!planning) return parent;
  const revisions = planning.revisions ?? [];
  const current = revisions.length;
  const refused = planning.revision_refused;
  return [
    ...parent,
    ...revisions.flatMap(({ proposal, verdict }, revision): PlanReviewEntry[] => [
      { revision, kind: "proposal", value: proposal },
      { revision, kind: "verdict", value: verdict },
    ]),
    ...planning.proposal ? [{
      revision: current, kind: "proposal" as const, value: planning.proposal,
      ...planning.verdict ? {} : { not_reviewed: true as const },
    }] : [],
    ...planning.verdict ? [{ revision: current, kind: "verdict" as const, value: planning.verdict }] : [],
    ...refused?.proposal
      ? [{ revision: refused.revision, kind: "proposal" as const, value: refused.proposal, refused: true as const }]
      : [],
  ];
}

function diagnosis(planning: Planning | undefined): PlanReviewPage["planning"] {
  if (!planning) return null;
  const refused = planning.revision_refused;
  return {
    input_sha256: planning.input_sha256,
    ...refused ? { revision_refused: { revision: refused.revision, error: refused.error } } : {},
    ...planning.error !== undefined ? { error: planning.error } : {},
  };
}

/**
 * precondition:  `offset` is an integer >= 0; `budgetChars` is the response
 *                budget, MAX_RESPONSE_CHARS unless a test states another.
 * postcondition: the page holding the entries [offset, offset + count) of
 *                planReviewEntries(state), with `__page.final_chars` its
 *                exact compact size, at most `budgetChars` (for a valid state
 *                and the default budget, count >= 1 always fits: each entry
 *                and the diagnosis are bounded by the schema). Following
 *                `next_offset` from 0 while `record_sha256` stays the same
 *                visits every entry exactly once. A run with no entry has one
 *                empty page at offset 0; an offset past the end is an error.
 */
export function pagePlanReview(
  state: PipelineState,
  offset: number,
  budgetChars: number = MAX_RESPONSE_CHARS,
): PlanReviewPage | PlanReviewPageError {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    return { error: `entry_offset ${offset} is not a non-negative integer` };
  }
  const planning = state.planning;
  const all = planReviewEntries(state);
  const total = all.length;
  const record_sha256 = createHash("sha256")
    .update(JSON.stringify({ planning: diagnosis(planning), entries: all })).digest("hex");
  // Offset 0 of a run with no entry is its one empty page.
  if (offset > 0 && offset >= total) {
    return { error: `entry_offset ${offset} out of range: the Plan review has ${total} entries` };
  }
  const build = (count: number): PlanReviewPage => {
    const end = offset + count;
    const draft: PlanReviewPage = {
      run_id: state.run_id,
      planning: diagnosis(planning),
      entries: all.slice(offset, end),
      __page: {
        offset, count, total, next_offset: end < total ? end : null, record_sha256, final_chars: 0, budget_chars: budgetChars,
      },
    };
    // final_chars is part of the payload it measures (page-action-response.ts, selfMeasuredChars).
    return { ...draft, __page: { ...draft.__page, final_chars: selfMeasuredChars(JSON.stringify(draft).length) } };
  };
  return total === 0 ? build(0) : largestFittingPage(build, total - offset, budgetChars);
}
