import type { HardOutputRuleViolation, SectionType } from "@prd-gen/core";
import { linesOutsideFences } from "./fenced-blocks.js";
import { makeViolation } from "./helpers.js";
import { sectionTables } from "./section-tables.js";

/** A line is a table row when its first non-indent character is `|`. */
const TABLE_ROW_START = /^[ \t]*\|/;
/** A cell names the SP column. Horizontal space only — a cell cannot wrap. */
const SP_CELL = /Story[ \t]*Points?/i;

/** A cell of a table as it reads, without its emphasis and its outer space. */
const plainCell = (cell: string) => cell.replace(/[*_]/g, "").trim();
/** A cell that holds an amount of story points: `5`, `5 SP`, `3-5`, `~8 points`. */
const POINTS = /^~?\d+(?:\.\d+)?(?:[ \t]*[-–][ \t]*\d+(?:\.\d+)?)?[ \t]*(?:SPs?|pts?|points?)?$/i;
/** The unit alone, singular or plural. */
const SP_ALONE = /^SPs?$/i;

/**
 * The names of the identifier column of a requirements table.
 * source: `ID` is the header the drafter is asked for (section-prompts.ts of
 * @prd-gen/meta-prompting); `FR ID`, `NFR ID` and `FR` head the requirements
 * of the PRDs this pipeline wrote before (ai-architect-prd-builder,
 * ai-prd-generator-plugin, examples/), counted on 2026-12-23 over every
 * table of these repositories whose first row defines a requirement; `NFR`
 * and `Requirement ID` complete the two pairs. A table that names the column
 * otherwise is known by its rows (REQUIREMENT_CELL).
 */
const IDENTIFIER_HEADERS: ReadonlySet<string> = new Set(["ID", "FR ID", "NFR ID", "REQUIREMENT ID", "FR", "NFR"]);
/** A first cell that defines a requirement. */
const REQUIREMENT_CELL = /^`?(?:FR|NFR)-\d+`?$/;

/**
 * The header lines of the requirements tables that hold a column of story
 * points headed by the unit alone. `SP` also abbreviates other words (the
 * service provider of SAML), in a table that may have an `ID` as well. The
 * values tell them apart: a column of points holds amounts, a column of
 * service providers holds names.
 */
function headersOfPoints(content: string): string[] {
  return sectionTables(content).filter(({ header, rows }) => {
    const points = [...header.keys()].filter((at) => SP_ALONE.test(plainCell(header[at]!)));
    if (points.length === 0) return false;
    const ofRequirements = header.some((cell) => IDENTIFIER_HEADERS.has(plainCell(cell).toUpperCase())) ||
      rows.some(([first]) => REQUIREMENT_CELL.test(first!));
    return ofRequirements && rows.some((row) => points.some((at) => POINTS.test(plainCell(row[at]!))));
  }).map(({ headerLine }) => headerLine);
}

// Rule 8: SP Not In FR Table
export function checkSPNotInFRTable(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  // Was one regex: `^\s*\|(?:[^|]*\|)*[^|]*(?:Story\s*Points?)[^|]*\|`.
  //
  // It was quadratic (js/polynomial-redos). On a single row whose cell holds
  // many near-misses of the literal, `[^|]*(?:Story\s*Points?)` offers a
  // candidate at each one and the trailing `[^|]*\|` rescans to end-of-input
  // for every candidate. Measured 3.94x, 3.99x, 4.02x per doubling
  // (41 ms at 22 KB, 2.6 s at 176 KB) — textbook O(n²).
  //
  // No line-scoped regex fixes it: the rescan is WITHIN one row, so narrowing
  // the classes to `[^|\n]` still measured 3.86x–4.07x per doubling. The
  // rescan has to go, which means the cell boundary must be found once rather
  // than re-derived per candidate — hence the split, exactly the restructure
  // `checkUnevenSPDistribution` (sp-rules.ts) already carries for the same reason.
  //
  // BEHAVIOUR CHANGE, deliberate — the old pattern was never row-scoped:
  // `\s` and `[^|]` both match `\n`, so the greedy cell loop ran to the LAST
  // SP cell in the whole section and reported ONE violation spanning every
  // row in between (an offendingContent of "| ID | Story Points |\n|---|---|\n
  // | FR-001 | Login | 5 |\n\n## Roadmap\n\n| Sprint | Story Points |" for a
  // two-table document). Two offending rows now yield two violations, each
  // carrying its own row as evidence. Pinned by the tests in
  // __tests__/regex-hardening.test.ts, which fail on the pre-fix code.
  //
  // The unit written out names the column in any row; the unit alone, only in
  // the header of a requirements table (`headersOfPoints`). What a fenced
  // block shows is no table of the section (issue #512).
  const spelled = linesOutsideFences(content)
    .filter((line) => TABLE_ROW_START.test(line) && line.split("|").some((cell) => SP_CELL.test(cell)));
  const named = new Set(spelled);
  return [...spelled, ...headersOfPoints(content).filter((line) => !named.has(line))].map((line) => makeViolation(
    "sp_not_in_fr_table",
    sectionType,
    "FR table contains Story Points column — SP belongs only in Implementation Roadmap",
    line,
  ));
}
