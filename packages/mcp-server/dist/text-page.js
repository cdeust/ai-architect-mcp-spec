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
/**
 * precondition:  `text` is not empty; `offset` is an integer >= 0, not
 *                between the halves of a surrogate pair (a `next_offset`
 *                never is).
 * postcondition: the largest page from `offset` whose compact JSON is within
 *                `budgetChars`, at least one character long. The slices
 *                along `next_offset` from 0, joined, are `text`. An offset at
 *                or past the end is an error that gives the length.
 */
export function pageText(runId, text, offset, budgetChars = MAX_RESPONSE_CHARS) {
    const total = text.length;
    const refused = offsetRefusal({ name: "text_offset", offset, total, holds: `the reply has ${total} UTF-16 code units` });
    if (refused)
        return refused;
    const text_sha256 = createHash("sha256").update(text).digest("hex");
    const build = (count) => {
        const end = contentEnd(text, offset, count);
        const page = {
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
/**
 * postcondition: the tool result that carries `reply`: its text when it fits
 *                one response and the host asked for no page, else the page
 *                from `textOffset` (0 when none was asked). A refusal is
 *                always answered as it is.
 */
export function pagedReply(runId, reply, textOffset) {
    const { text, isError = false, whole = false } = reply;
    if (isGivenInOne({ refusal: isError, pageAsked: textOffset !== undefined, servedWhole: whole, fits: text.length <= MAX_RESPONSE_CHARS })) {
        return { content: [{ type: "text", text }], isError };
    }
    const page = pageText(runId, text, textOffset ?? 0);
    return { content: [{ type: "text", text: JSON.stringify(page) }], isError: "error" in page };
}
//# sourceMappingURL=text-page.js.map