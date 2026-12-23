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

/** An identifier of a sentence: whether the sentence named its item before, and a dependency word stands between. */
export type Meaning = "first" | "again" | "on_itself";

export const meaningOf = ({ named, wordSince }: { readonly named: boolean; readonly wordSince: boolean }): Meaning =>
  decide("mention", [named, wordSince]) as Meaning;
