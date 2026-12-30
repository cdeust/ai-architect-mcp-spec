/**
 * Fenced code blocks, shared by the document rules that skip them
 * (`sp_arithmetic` prose total, `dependency_targets_defined`).
 */

import { fenceReader } from "@prd-gen/core";

/** Lines of a section, with CRLF and LF endings alike. */
export const LINE_BREAK = /\r?\n/;

/**
 * The width of a run of spaces and tabs, measured as if it started at column
 * 0. A tab moves to the next tab stop, a multiple of four columns (CommonMark
 * 0.31.2 §2.2), so two spaces and a tab are four columns, not six (PR #292
 * review, note 3).
 */
export function indentWidth(indent: string): number {
  let width = 0;
  for (const ch of indent) width = ch === "\t" ? width + 4 - (width % 4) : width + 1;
  return width;
}

/** The indentation width of a line (`indentWidth`). */
function fenceIndent(line: string): number {
  return indentWidth(/^[ \t]*/.exec(line)![0]);
}

/** The lines of a section outside its fenced blocks, and where each block was. */
export interface LinesOutsideFences {
  readonly lines: string[];
  /**
   * The index in `lines` of each line that follows a removed block (or a run
   * of blocks), with the least indentation width of the run's opening fences.
   */
  readonly afterBlock: ReadonlyMap<number, number>;
}

/**
 * The lines of a section outside its fenced blocks (`fenceReader`), which show
 * proposed code.
 * `afterBlock` names the kept lines a removed block came right before, so a
 * reader that follows paragraphs can end one there (CommonMark 0.31.2 §4.5: a
 * fenced block interrupts a paragraph; PR #288 review, note 1). The
 * least indentation of the opening fences of the run comes with it: a fence 4
 * or more columns right of its container interrupts nothing, which only that
 * reader can tell (§4.5; PR #289 review, note 3), and one fence of the run
 * that does interrupt ends the paragraph, wherever it is in the run (PR #292
 * review, Codex P2). A tab moves to the next tab stop (`indentWidth`).
 */
export function splitOutsideFences(content: string): LinesOutsideFences {
  const lines: string[] = [];
  const afterBlock = new Map<number, number>();
  const read = fenceReader();
  /** The least indentation of the opening fences of the run of blocks just removed, or null. */
  let removed: number | null = null;
  for (const line of content.split(LINE_BREAK)) {
    const place = read(line);
    if (place === "opens") removed = Math.min(removed ?? Infinity, fenceIndent(line));
    if (place !== "outside") continue;
    if (removed !== null) afterBlock.set(lines.length, removed);
    removed = null;
    lines.push(line);
  }
  return { lines, afterBlock };
}

/** The lines of a section outside its fenced blocks (`splitOutsideFences`). */
export function linesOutsideFences(content: string): string[] {
  return splitOutsideFences(content).lines;
}
