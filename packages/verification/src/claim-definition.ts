import { belongsToItem } from "./claim-evidence.js";

// The optional marker owns its trailing whitespace. Without a marker only
// the leading group consumes it, keeping the prefix scan linear.
export const FR_LINE_RE = /^\s*(?:[-*|]\s*)?(FR-\d{3,})\s*([|:\-–—])/i;
export const AC_LINE_RE = /^\s*(?:[-*|]\s*)?(AC-\d{3,})\s*([|:\-–—])/i;

// Same cell boundary as the project's Markdown table reader: a pipe
// immediately preceded by a backslash belongs to the cell, even inside code.
const TABLE_CELL_END = /(?<!\\)\|/;

/** A markdown heading always starts a new unit of content: no claim's evidence crosses one. */
export const HEADING_RE = /^\s{0,3}#{1,6}\s/;

const leadingIndent = (line: string): number => line.length - line.trimStart().length;

/** The end (exclusive) of the prose or list item that starts at line `index`: the item and its indented continuations; callers bound table rows first. */
export function itemEnd(lines: readonly string[], index: number, boundary?: RegExp): number {
  const baseIndent = leadingIndent(lines[index]);
  const isOwn = (line: string) => belongsToItem({
    blank: line.trim() === "", heading: HEADING_RE.test(line), deeper: leadingIndent(line) > baseIndent, beginsClaim: boundary?.test(line) ?? false,
  });
  let end = index + 1;
  while (end < lines.length && isOwn(lines[end])) end++;
  return end;
}

/** Read a definition once for both extracted claims and their revision spans. */
export function parseClaimDefinition(line: string, boundary: RegExp) {
  const prefix = boundary.exec(line);
  if (!prefix) return undefined;
  const tail = line.slice(prefix[0].length);
  const table = prefix[2] === "|";
  const text = (table ? tail.split(TABLE_CELL_END, 1)[0].replaceAll("\\|", "|") : tail).trim();
  if (!text) return undefined;
  return { id: prefix[1].toUpperCase(), text, table };
}
