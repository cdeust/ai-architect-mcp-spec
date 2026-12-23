/**
 * The blocks of a section, and the text that speaks of each one: what a rule
 * reads "beside" a statement. The bounds are those the author wrote (a blank
 * line, a list item, a table row, a heading), not a count of characters.
 */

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
    if (line.trim() === "") open = false;
    else if (open && !ENTRY.test(line) && !HEADING.test(line)) blocks.push(`${blocks.pop()}\n${line}`);
    else {
      blocks.push(line);
      open = !HEADING.test(line);
    }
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
  if (HEADING.test(blocks[at])) {
    while (!HEADING.test(blocks[end])) end++;
    return end;
  }
  if (!LEAD.test(blocks[at]) || HEADING.test(blocks[end])) return end;
  if (!ENTRY.test(blocks[end])) return end + 1;
  while (ENTRY.test(blocks[end])) end++;
  return end;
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
    over = over.filter((block) => at < block.until);
    const scope = [...over.map((block) => block.text), ...blocks.slice(at, until)].join("\n");
    over.push({ text, until });
    return { text, scope };
  });
}
