/**
 * How much of a document a judge reads with a claim, read from a table.
 *
 * `claim-evidence.table.ts` is the output of `rattle/claim_evidence`, a
 * program that is proved to print its decisions and nothing else. This module
 * holds no rule of its own: it gives the facts, and the one reader of the
 * proved tables gives the answer. That an item is given whole, however many
 * lines it takes, is proved in `proofs/Item.antt`
 * (docs/design/proved-limits.md).
 */
import { provedTable } from "@prd-gen/core";
import { CLAIM_EVIDENCE_TABLE } from "./claim-evidence.table.js";

const { decide } = provedTable("the evidence of a claim", CLAIM_EVIDENCE_TABLE);

/** A line after the first one of an item. */
export interface NextLine {
  readonly blank: boolean;
  readonly heading: boolean;
  /** It is further in than the first line of the item. */
  readonly deeper: boolean;
  /** It is the first line of another claim. */
  readonly beginsClaim: boolean;
}

export const belongsToItem = ({ blank, heading, deeper, beginsClaim }: NextLine): boolean =>
  decide("line", [blank, heading, deeper, beginsClaim]) === "belongs";

/**
 * How many of the lines after its first one are given with a claim whose item
 * has `itemLines` of them: two place the claim, and its own text is there
 * whole, however many lines it takes.
 */
export const linesGiven = ({ isRow, itemLines }: { readonly isRow: boolean; readonly itemLines: number }): number =>
  // Stryker disable next-line EqualityOperator: equivalent: an item of two lines gives two either way.
  decide("context", [isRow, itemLines > 2]) === "item" ? itemLines : 2;
