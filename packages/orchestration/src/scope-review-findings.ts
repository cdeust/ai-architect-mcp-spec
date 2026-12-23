/**
 * The findings of a planning run's scope review on the content of its Define,
 * each with its axis, the citations it rests on and its message
 * (semantic-review.ts reads the review; handlers/define-findings.ts asks the
 * operator about each finding, as it does for a judge's refusal).
 */

import type { SemanticReviewAxisNameSchema } from "./types/state/verification-plan.js";

export type ReviewCitation = { source_id: string; quote: string };
export type AxisName = (typeof SemanticReviewAxisNameSchema.options)[number];

/** One finding of the scope review on the content: an uncovered condition, or a conflicting pair. */
export interface ScopeFinding {
  readonly axis: AxisName;
  readonly citations: readonly ReviewCitation[];
  /** What it says, every quote whole: a reason of the outcome, the question to the operator, and what the drafter repairs from. */
  readonly message: string;
}

/** The citations as consecutive pairs, in order; undefined when their count is odd. */
export function pairsOf<T>(citations: readonly T[]): (readonly [T, T])[] | undefined {
  if (citations.length % 2 !== 0) return undefined;
  return Array.from({ length: citations.length / 2 }, (_, i) => [citations[2 * i]!, citations[2 * i + 1]!] as const);
}


/** A citation as a sentence shows it: its quote on one line, then its source. */
function quoted({ source_id, quote }: ReviewCitation): string {
  // The host may publish a finding. Keep the actual evidence in the
  // private review; the name identifies it within this bound snapshot.
  if (source_id.startsWith("policy:")) return source_id;
  return "\"" + quote.replace(/\s+/g, " ") + "\" (" + source_id + ")";
}

/** What a finding on `axis` says of its citations. */
function sentence(axis: AxisName, cited: readonly ReviewCitation[]): string {
  const quotes = cited.map(quoted);
  return axis === "missing_edge_case"
    ? "semantic_review: missing_edge_case (finding): no requirement or acceptance criterion defines the behavior for " + quotes[0]
    : "semantic_review: scope_creep (finding): " + quotes.join(" conflicts with ");
}

/** One finding per uncovered condition and per conflicting pair, however many the review gave. */
export function scopeFindings(axis: AxisName, citations: readonly ReviewCitation[]): ScopeFinding[] {
  const found: readonly (readonly ReviewCitation[])[] = axis === "missing_edge_case"
    ? citations.map(citation => [citation]) : pairsOf(citations) ?? [];
  return found.map(cited => ({ axis, citations: cited, message: sentence(axis, cited) }));
}
