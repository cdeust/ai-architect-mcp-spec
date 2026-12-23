/**
 * How an answer that is longer than one response is given, read from a table.
 *
 * `reply-pages.table.ts` is the output of `rattle/reply_pages`, a program
 * that is proved to print its decisions and nothing else. This module holds
 * no rule of its own: it gives the facts, and the one reader of the proved
 * tables gives the answer. That the pages along the next offset are the whole
 * text, for any text and any size of each page, is proved in
 * `proofs/Walk.antt` (docs/design/proved-limits.md).
 */
import { provedTable } from "@prd-gen/core";
import { REPLY_PAGES_TABLE } from "./reply-pages.table.js";
const { decide } = provedTable("the pages of a reply", REPLY_PAGES_TABLE);
export const isGivenInOne = ({ refusal, pageAsked, servedWhole, fits }) => decide("reply", [refusal, pageAsked, servedWhole, fits]) === "one";
/**
 * Why no page starts at `offset`, or undefined when one does: the empty page
 * is that of a total of zero. zod refuses an offset that is no whole number
 * over MCP; a call in the process does not go through zod, and a slice from
 * NaN or from a negative number drops items while the walk looks complete.
 */
export function offsetRefusal({ name, offset, total, holds }) {
    const start = decide("page", [Number.isSafeInteger(offset) && offset >= 0, offset < total, offset === 0, total === 0]);
    if (start === "no_number")
        return { error: `${name} ${offset} is not a non-negative integer` };
    if (start === "past_the_end")
        return { error: `${name} ${offset} out of range: ${holds}` };
    return undefined;
}
/** The end of a page: whether it holds an item, and whether one follows its last. */
export const isAnotherPage = ({ holdsItems, moreLeft }) => decide("next", [holdsItems, moreLeft]) === "another";
/** The offset of the page after that of `count` items from `offset`, or null when it is the last one. */
export function nextOffset(offset, count, total) {
    const end = offset + count;
    return isAnotherPage({ holdsItems: count > 0, moreLeft: end < total }) ? end : null;
}
export const leftOut = ({ fits, isFile, isBatch, fitsBare, fitsWithOne }) => decide("envelope", [fits, isFile, isBatch, fitsBare, fitsWithOne]);
//# sourceMappingURL=reply-pages.js.map