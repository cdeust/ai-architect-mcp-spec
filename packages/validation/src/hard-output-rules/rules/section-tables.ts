/**
 * The tables of a section, for the rules that read a header. A header is the
 * row above a Markdown delimiter row of the same width, in a block that is no
 * code (GFM 0.29 §4.10, CommonMark 0.31.2 §4.5) and no quotation, in Markdown
 * (§5.1) or between HTML tags (§4.6): a data row, a fenced example or a quoted
 * table that holds the same words is none. The tables come from the block tree
 * of requirement-definitions.ts, the one reader of tables here; a rule that
 * reads rows alone takes its lines from fenced-blocks.ts.
 * source: issue #512, a row `| ID | SP |` under other headings, or in a
 * fenced example, was refused as a column of story points.
 */
import { cellTexts, sectionLeaves } from "./requirement-definitions.js";

export interface SectionTable {
  /** The header row as the section writes it. */
  readonly headerLine: string;
  /** The cells of the header, their bold markers removed. */
  readonly header: readonly string[];
  /** The cells of each row under it, as many as the header has. */
  readonly rows: readonly (readonly string[])[];
}

/** The line ends the block tree counts its lines by (CommonMark 0.31.2 §2.1). */
const LINE_END = /\r\n?|\n/;

/**
 * postcondition: every table of `content` whose header has a text, in order;
 *                none that a fenced block, a code block, a quotation or a
 *                comment holds. A quotation leaves no text of its own, so the
 *                header of a table inside one has none.
 */
export function sectionTables(content: string): SectionTable[] {
  const lines = content.split(LINE_END);
  return sectionLeaves(content, true).filter(({ type }) => type === "table").map((table) => {
    const [header, ...rows] = table.rows.map(cellTexts);
    return { headerLine: lines[table.map[0]]!, header: header!, rows };
  }).filter(({ header }) => header.some(Boolean));
}
