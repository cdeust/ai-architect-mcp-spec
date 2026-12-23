/**
 * The blocks of a section, and the text that speaks of each one: what a rule
 * reads "beside" a statement. The bounds are those the author wrote (a blank
 * line, a list item, a table row, a heading), not a count of characters.
 *
 * Which line begins a block, which blocks a block speaks of and whether one
 * says that a topic does not apply are read from `text-blocks.table.ts`, the
 * output of the proved program `rattle/text_blocks`. That no length splits a
 * block, cuts what a heading or a lead speaks of, or hides an opt-out is
 * proved in its `proofs/` (docs/design/proved-limits.md). This module reads
 * the marks of the text, and nothing else.
 */
import { provedTable } from "@prd-gen/core";
import { TEXT_BLOCKS_TABLE } from "./text-blocks.table.js";

const { decide } = provedTable("the blocks of a text", TEXT_BLOCKS_TABLE);

export interface TextBlock {
  readonly text: string;
  /** The text that speaks of this block: itself, what introduces it, and what it introduces. */
  readonly scope: string;
}

const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
/** A line that starts a block of its own inside a run of lines: a list item or a table row. */
const ENTRY = /^[ \t]*(?:[-*+][ \t]|\d+[.)][ \t]|\|)/;
/** A block that introduces the next one: it ends with a colon, or it is bold and nothing else. */
const LEAD = /:(?:\*\*|__)?[ \t]*$|^[ \t]*(?:\*\*|__)[^*_]+(?:\*\*|__)[ \t]*$/;
/** What follows the last block: the end of a text closes what stands open, as a heading does. */
const END_OF_TEXT = "#";

/** The lines of `content` as blocks: a heading, a list item, a table row, or a run of other lines. */
function blocksOf(content: string): string[] {
  const blocks: string[] = [];
  let open = false;
  for (const line of content.split(/\r?\n/)) {
    const heading = HEADING.test(line);
    const joining = decide("line", [line.trim() === "", open, heading || ENTRY.test(line)]);
    if (joining === "joins") blocks.push(`${blocks.pop()}\n${line}`);
    if (joining === "begins") blocks.push(line);
    open = joining !== "gap" && !heading;
  }
  return blocks;
}

/**
 * The end of what the block at `at` introduces: for a heading, all up to the
 * next one; for a lead, the list or table that follows, or the one block.
 * precondition: `blocks` ends with END_OF_TEXT, and `at` is before it.
 */
function introducedUntil(blocks: readonly string[], at: number): number {
  let end = at + 1;
  const extent = decide("introduces", [
    HEADING.test(blocks[at]), LEAD.test(blocks[at]), HEADING.test(blocks[end]), ENTRY.test(blocks[end]),
  ]);
  if (extent === "part") while (!HEADING.test(blocks[end])) end++;
  if (extent === "list") while (ENTRY.test(blocks[end])) end++;
  return extent === "next" ? end + 1 : end;
}

/**
 * postcondition: every block of `content` in order, each with its scope: the
 *                heading it stands under, the leads that introduce it, the
 *                block, and what it introduces.
 */
export function textBlocks(content: string): TextBlock[] {
  const blocks = blocksOf(content);
  const closed = [...blocks, END_OF_TEXT];
  let over: { text: string; until: number }[] = [];
  return blocks.map((text, at) => {
    const until = introducedUntil(closed, at);
    const scope = [...over.map((block) => block.text), ...blocks.slice(at, until)].join("\n");
    over = [...over, { text, until }].filter((block) => at + 1 < block.until);
    return { text, scope };
  });
}

/** Whether a block that names the topic is said, by what speaks of it, not to apply. */
export const isOptOut = ({ namesTopic, saysNo }: { readonly namesTopic: boolean; readonly saysNo: boolean }): boolean =>
  decide("opt_out", [namesTopic, saysNo]) === "opts_out";
