/**
 * Which item a dependency is written for, and when it is on itself, read from
 * a table.
 *
 * `stated-dependencies.table.ts` is the output of
 * `rattle/stated_dependencies`, a program that is proved to print its
 * decisions and nothing else. This module holds no rule of its own: it gives
 * the facts, and the one reader of the proved tables gives the answer. That
 * no length of a text loses a dependency is proved in `proofs/Items.antt` and
 * `proofs/Sentences.antt` (docs/design/proved-limits.md).
 */
import { provedTable } from "@prd-gen/core";
import { STATED_DEPENDENCIES_TABLE } from "./stated-dependencies.table.js";

const { decide } = provedTable("the dependencies of a text", STATED_DEPENDENCIES_TABLE);

/** The item that a text stands under from a line on: that of the line, none, or the same as before. */
export type Under = "this" | "none" | "same";

export const standsUnder = ({ heading, opensItem }: { readonly heading: boolean; readonly opensItem: boolean }): Under =>
  decide("line", [heading, opensItem]) as Under;

/** Where a dependency is written. */
export interface Written {
  /** An identifier stands before it on its line. */
  readonly onLine: boolean;
  /** The text stands under an item. */
  readonly opened: boolean;
  /** An item was named since the last heading. */
  readonly named: boolean;
}

export type Owner = "on_line" | "opened" | "named" | "nobody";

export const ownerOf = ({ onLine, opened, named }: Written): Owner => decide("owner", [onLine, opened, named]) as Owner;

/** A dependency word of a sentence ("depends on", "blocked by", "requires"), as one item reads it. */
export interface Clause {
  /** It follows `and`, `or`, `but` or a comma, and another dependency word of the sentence. */
  readonly shares: boolean;
  /** It follows `which` or `that`. */
  readonly relative: boolean;
  /** The item was named last. */
  readonly nearest: boolean;
  /** The dependency word before it was said of the item. */
  readonly before: boolean;
}

/** Whether the word is said of the item. */
export const isSaidOf = ({ shares, relative, nearest, before }: Clause): boolean =>
  decide("word", [shares, relative, nearest, before]) === "of_it";

/** An identifier of a sentence. */
export interface Mention {
  /** The last dependency word was said of this item. */
  readonly needs: boolean;
  /** No item was named since that word. */
  readonly first: boolean;
  /** Another dependency word is said of it, and begins a clause. */
  readonly opens: boolean;
}

/** Whether it makes its item depend on itself. */
export const isOnItself = ({ needs, first, opens }: Mention): boolean => decide("mention", [needs, first, opens]) === "on_itself";
