/**
 * How an answer that is longer than one response is given, read from a table.
 *
 * `reply-pages.table.ts` is the output of `rattle/reply_pages`, a program
 * that is proved to print its decisions and nothing else. This module holds
 * no rule of its own: it gives the facts, and the one reader of the proved
 * tables gives the answer. That the pages along the next offset are the whole
 * text, for any text and any size of each page, is proved in
 * `proofs/Walk.antt`, and that a page holds the most items that fit in
 * `proofs/Fitting.antt` (docs/design/proved-limits.md).
 */
import { provedTable } from "@prd-gen/core";
import { REPLY_PAGES_TABLE } from "./reply-pages.table.js";

const { decide } = provedTable("the pages of a reply", REPLY_PAGES_TABLE);

/** An answer of the server. */
export interface Answered {
  /** It says why there is no answer. */
  readonly refusal: boolean;
  /** The host asked for a page of its text. */
  readonly pageAsked: boolean;
  /** It is a page already, of whole items. */
  readonly servedWhole: boolean;
  /** It is within one response. */
  readonly fits: boolean;
}

export const isGivenInOne = ({ refusal, pageAsked, servedWhole, fits }: Answered): boolean =>
  decide("reply", [refusal, pageAsked, servedWhole, fits]) === "one";

/** What the host asks for with `name`, an offset among `total` items. */
export interface Asked {
  readonly name: string;
  readonly offset: number;
  readonly total: number;
  /** What the refusal of an offset past the end says of the items. */
  readonly holds: string;
}

/**
 * Why no page starts at `offset`, or undefined when one does: the empty page
 * is that of a total of zero. zod refuses an offset that is no whole number
 * over MCP; a call in the process does not go through zod, and a slice from
 * NaN or from a negative number drops items while the walk looks complete.
 */
export function offsetRefusal({ name, offset, total, holds }: Asked): { readonly error: string } | undefined {
  const start = decide("page", [Number.isSafeInteger(offset) && offset >= 0, offset < total, offset === 0, total === 0]);
  if (start === "no_number") return { error: `${name} ${offset} is not a non-negative integer` };
  if (start === "past_the_end") return { error: `${name} ${offset} out of range: ${holds}` };
  return undefined;
}

/** The end of a page: whether it holds an item, and whether one follows its last. */
export const isAnotherPage = ({ holdsItems, moreLeft }: { readonly holdsItems: boolean; readonly moreLeft: boolean }): boolean =>
  decide("next", [holdsItems, moreLeft]) === "another";

/** The offset of the page after that of `count` items from `offset`, or null when it is the last one. */
export function nextOffset(offset: number, count: number, total: number): number | null {
  const end = offset + count;
  return isAnotherPage({ holdsItems: count > 0, moreLeft: end < total }) ? end : null;
}

/** Where the search for the count of a page goes on, between the longest that fits and the shortest that does not. */
export type Search = "found" | "longer" | "shorter";

/** `between`: a count lies between the two. `fits`: the one that was measured fits. */
export const searchOn = ({ between, fits }: { readonly between: boolean; readonly fits: boolean }): Search =>
  decide("count", [between, fits]) as Search;

/** Whether a line stands for a part of an answer that is too long: one that is to go, and is longer than that line. */
export const isReplaced = ({ stays, longer }: { readonly stays: boolean; readonly longer: boolean }): boolean =>
  decide("stub", [stays, longer]) === "stub";

/** An answer that holds the action of a run. */
export interface Envelope {
  readonly fits: boolean;
  /** Its action writes a text. */
  readonly isFile: boolean;
  /** Its action is a batch of prompts. */
  readonly isBatch: boolean;
  /** Without any prompt it is within one response. */
  readonly fitsBare: boolean;
  /** With the first prompt alone it is within one response. */
  readonly fitsWithOne: boolean;
}

/** What is left out of it and read by pages. `later_prompts`: as many of the first prompts stay as fit. */
export type LeftOut = "nothing" | "content" | "action" | "later_prompts" | "prompts";

export const leftOut = ({ fits, isFile, isBatch, fitsBare, fitsWithOne }: Envelope): LeftOut =>
  decide("envelope", [fits, isFile, isBatch, fitsBare, fitsWithOne]) as LeftOut;
