/**
 * The size of one MCP response, measured: what the server splits its answers
 * by. Nothing a run holds is bounded by it: a state, an action or a reply
 * larger than one response is read by pages (mcp-server), and the work of the
 * judges is split into as many invocations as it needs
 * (handlers/self-check-dispatch.ts judgeIndex).
 *
 * Budget derivation (measured, not invented):
 *   Claude Code rejects MCP tool results over 25,000 tokens = 100,000 chars
 *   of compact JSON.
 *   source: Claude Code 2.1.170 binary, extracted 2026-06-10 — default
 *   MAX_MCP_OUTPUT_TOKENS d4O=25000, estimator chars/4 → 100,000 char cap.
 *   Verified char-exact against a rejected 324,429-char response. Mirrors the
 *   Cortex sibling repo's MAX_RESPONSE_CHARS = 100_000.
 *   Claude Code also saves a text result over 50,000 characters to a file,
 *   unless its tool declares `_meta["anthropic/maxResultSizeChars"]`; a
 *   declared limit then holds for text in place of the token limit. Each tool
 *   held to MAX_RESPONSE_CHARS declares it (mcp-server bounded-result.ts).
 *   source: https://code.claude.com/docs/en/mcp, "Character limit for text
 *   results" and "Raise the limit for a specific tool", read 2026-12-22.
 */
// source: Claude Code 2.1.170 binary cap (see block comment above).
// Exported so every response of the server derives its budget from the SAME
// measured constant — no second, drifting copy of it (Phase 1d).
export const MAX_RESPONSE_CHARS = 100_000;

/**
 * The most characters the page of an action holds beside that action's
 * compact JSON: its run id, its `__page` marker, and the indentation of an
 * action of one invocation with every field of its contract.
 * source: the page of get_pipeline_state format:"action" (mcp-server
 * page-action-response.ts), counted under the longest run id and the largest
 * numbers by mcp-server largest-action.test.ts, which fails when the page or
 * the contract gains a field.
 */
export const ACTION_PAGE_CHARS = 491;

/**
 * The most characters an action takes when its page holds it whole: what
 * the size of a judge batch is split by. An action larger than it by itself
 * (one invocation whose document is longer) is read by pages of its prompt
 * (get_pipeline_state, `prompt_offset`).
 */
export const MODEL_ACTION_MAX_CHARS = MAX_RESPONSE_CHARS - ACTION_PAGE_CHARS;

/**
 * The characters of a batch's largest action: one invocation with the batch's
 * own fields around it, the least one page of the action can hold.
 */
export const largestActionChars = (batch: { readonly invocations: readonly object[] }): number =>
  Math.max(...batch.invocations.map((invocation) => JSON.stringify({ ...batch, invocations: [invocation] }).length));
