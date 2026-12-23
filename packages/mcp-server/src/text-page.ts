/**
 * A reply longer than one MCP response, read by pages of its text.
 *
 * The other pagers cut at whole items (invocations, Plan review replies,
 * claims) or at one field (the content of a file). What is left is one JSON
 * document that is large by itself: a Define of a thousand criteria, a
 * reviewed plan of three hundred files, the whole state of a long run, a
 * prompt that holds a long document. Until 2026-12-23 the server refused
 * most of them by name (`define_response_too_large`, `plan_response_too_large`,
 * `review_response_too_large`, `policy_state_too_large`), so the work that
 * made them was done and could not be read.
 *
 * A page holds a slice of the reply's own text. The host joins the slices
 * along `next_offset`, checks the digest and parses the result: what it reads
 * is byte for byte what one response would have held.
 */

import { createHash } from "node:crypto";
import { MAX_RESPONSE_CHARS } from "@prd-gen/orchestration";
import { largestFittingPage, selfMeasuredChars } from "./fit-page.js";
import { contentEnd } from "./page-action-response.js";
import { isGivenInOne, nextOffset, offsetRefusal } from "./reply-pages.js";

export interface TextPage {
  readonly run_id: string;
  /** The slice [offset, offset + count) of the reply's text. */
  readonly text: string;
  readonly __page: {
    /** Index, in UTF-16 code units, of the first code unit of the slice. */
    readonly offset: number;
    readonly count: number;
    readonly total: number;
    /** `text_offset` of the next page, or `null` on the last one. */
    readonly next_offset: number | null;
    /**
     * SHA-256 of the UTF-8 bytes of the whole text. A host that sees it
     * change between two pages was reading a reply that the run has since
     * replaced, and restarts from 0.
     */
    readonly text_sha256: string;
    /** Serialized size of this response, `__page` included. */
    readonly final_chars: number;
    readonly budget_chars: number;
  };
}

/**
 * precondition:  `text` is not empty; `offset` is an integer >= 0, not
 *                between the halves of a surrogate pair (a `next_offset`
 *                never is).
 * postcondition: the largest page from `offset` whose compact JSON is within
 *                `budgetChars`, at least one character long. The slices
 *                along `next_offset` from 0, joined, are `text`. An offset at
 *                or past the end is an error that gives the length.
 */
export function pageText(
  runId: string, text: string, offset: number, budgetChars: number = MAX_RESPONSE_CHARS,
): TextPage | { readonly error: string } {
  const total = text.length;
  const refused = offsetRefusal({ name: "text_offset", offset, total, holds: `the reply has ${total} UTF-16 code units` });
  if (refused) return refused;
  const text_sha256 = createHash("sha256").update(text).digest("hex");
  const build = (count: number): TextPage => {
    const end = contentEnd(text, offset, count);
    const page: TextPage = {
      run_id: runId,
      text: text.slice(offset, end),
      __page: {
        offset, count: end - offset, total, next_offset: nextOffset(offset, end - offset, total), text_sha256,
        final_chars: 0, budget_chars: budgetChars,
      },
    };
    return { ...page, __page: { ...page.__page, final_chars: selfMeasuredChars(JSON.stringify(page).length) } };
  };
  return largestFittingPage(build, total - offset, budgetChars);
}

/** The text of a reply, and what the host asked of it. */
export interface Reply {
  readonly text: string;
  readonly isError?: boolean;
  /** Served whole over the budget unless the host asks for its pages (format:"action"). */
  readonly whole?: boolean;
}

/**
 * postcondition: the tool result that carries `reply`: its text when it fits
 *                one response and the host asked for no page, else the page
 *                from `textOffset` (0 when none was asked). A refusal is
 *                always answered as it is.
 */
export function pagedReply(runId: string, reply: Reply, textOffset: number | undefined) {
  const { text, isError = false, whole = false } = reply;
  if (isGivenInOne({ refusal: isError, pageAsked: textOffset !== undefined, servedWhole: whole, fits: text.length <= MAX_RESPONSE_CHARS })) {
    return { content: [{ type: "text" as const, text }], isError };
  }
  const page = pageText(runId, text, textOffset ?? 0);
  return { content: [{ type: "text" as const, text: JSON.stringify(page) }], isError: "error" in page };
}
