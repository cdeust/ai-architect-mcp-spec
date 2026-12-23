/**
 * Shared parser for Cortex `recall` tool_result payloads.
 *
 * Extracted so both the per-section recall (section-generation.ts) and the
 * run-level global recall (input-analysis.ts, Phase 1a) read a Cortex
 * `recall` response in the same way: the same payload always summarizes the
 * same way regardless of which handler asked for it.
 *
 * How many memories answer a query, and how much of each fits one response,
 * is Cortex's to decide: it ranks them and holds its answer to its own
 * response budget. Nothing it answered is dropped or cut here. Until
 * 2026-12-23 this kept 8 results of 800 characters, two numbers without a
 * measure, so a decision written past its 800th character never reached the
 * drafter. source: docs/design/work-follows-its-input.md.
 */

/**
 * precondition:  `data` is the `tool_result.data` payload of a Cortex
 *                `recall` call (or undefined/malformed, tolerated).
 * postcondition: returns the recalled contents whole, joined, or "" when
 *                `data` carries no usable `results[].content` entries —
 *                the caller treats "" as "recall returned nothing" (the
 *                Curie A4 silent-suppression signal).
 */
export function summarizeCortexRecall(data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const results = (data as { results?: unknown }).results;
  if (!Array.isArray(results)) return "";
  return (results as Array<{ content?: string } | null>)
    .map((r) => r?.content)
    .filter((c): c is string => typeof c === "string" && c.length > 0)
    .join("\n---\n");
}
