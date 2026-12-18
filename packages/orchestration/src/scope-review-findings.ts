/**
 * The findings of a planning run's scope review on the content of its Define,
 * each with its axis, the citations it rests on and its message
 * (semantic-review.ts reads the review; handlers/define-findings.ts asks the
 * operator about each finding, as it does for a judge's refusal).
 */
import { clipChars, ERROR_MESSAGE_CHARS } from "./types/state/bounded-io.js";
import type { SemanticReviewAxisNameSchema } from "./types/state/verification-plan.js";

export type ReviewCitation = { source_id: string; quote: string };
export type AxisName = (typeof SemanticReviewAxisNameSchema.options)[number];

/** One finding of the scope review on the content: an uncovered condition, or a conflicting pair. */
export interface ScopeFinding {
  readonly axis: AxisName;
  readonly citations: readonly ReviewCitation[];
  readonly message: string;
}

/** The citations as consecutive pairs, in order; undefined when their count is odd. */
export function pairsOf<T>(citations: readonly T[]): (readonly [T, T])[] | undefined {
  if (citations.length % 2 !== 0) return undefined;
  return Array.from({ length: citations.length / 2 }, (_, i) => [citations[2 * i]!, citations[2 * i + 1]!] as const);
}

/**
 * The most characters of one quote a finding message shows. A pair message is
 * a 40-character prefix, a 16-character joint and two quoted citations, each
 * its quote and at most 28 more (two quote marks, an ellipsis, and
 * " (source_id)" with the longest source id, "plan-revision-question"):
 * 56 + 2 × (160 + 28) = 432, within ERROR_MESSAGE_CHARS (500).
 * source: derived from ERROR_MESSAGE_CHARS (bounded-io.ts); each message is
 * clipped to it as well, whatever source id a handed-back state names.
 */
export const QUOTE_MESSAGE_CHARS = 160;

/** A citation as a message shows it: its quote on one line, clipped deterministically, then its source. */
function quoted({ source_id, quote }: ReviewCitation): string {
  // The host may publish a finding. Keep the actual evidence in the
  // private review; the name identifies it within this bound snapshot.
  if (source_id.startsWith("policy:")) return source_id;
  const text = quote.replace(/\s+/g, " ");
  const clipped = clipChars(text, QUOTE_MESSAGE_CHARS);
  return "\"" + clipped + (clipped === text ? "" : "…") + "\" (" + source_id + ")";
}

/** One finding per uncovered condition and per conflicting pair, each with its message. */
export function scopeFindings(axis: AxisName, citations: readonly ReviewCitation[]): ScopeFinding[] {
  const found = axis === "missing_edge_case"
    ? citations.map(citation => ({ cited: [citation], message: "semantic_review: missing_edge_case (finding): " +
      "no requirement or acceptance criterion defines the behavior for " + quoted(citation) }))
    : (pairsOf(citations) ?? []).map(([exclusion, requirement]) => ({ cited: [exclusion, requirement],
      message: "semantic_review: scope_creep (finding): " + quoted(exclusion) + " conflicts with " + quoted(requirement) }));
  return found.map(({ cited, message }) => ({ axis, citations: cited, message: clipChars(message, ERROR_MESSAGE_CHARS) }));
}
