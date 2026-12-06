// The optional marker owns its trailing whitespace. Without a marker only
// the leading group consumes it, keeping the prefix scan linear.
export const FR_LINE_RE = /^\s*(?:[-*|]\s*)?(FR-\d{3,})\s*([|:\-–—])/i;
export const AC_LINE_RE = /^\s*(?:[-*|]\s*)?(AC-\d{3,})\s*([|:\-–—])/i;

// Same cell boundary as the project's Markdown table reader: a pipe
// immediately preceded by a backslash belongs to the cell, even inside code.
const TABLE_CELL_END = /(?<!\\)\|/;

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
