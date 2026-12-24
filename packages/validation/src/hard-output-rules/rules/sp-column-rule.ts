import { cell, provedTable, type HardOutputRuleViolation, type SectionType } from "@prd-gen/core";
import { makeViolation } from "./helpers.js";
import { sectionTables, type SectionTable } from "./section-tables.js";
import { STORY_POINTS_TABLE } from "./story-points.table.js";

/** A cell of a table as it reads, without its emphasis. */
const plainCell = (text: string) => text.replace(/[*_]/g, "").trim();
/** A header that names the column in words, whole ones: a `History pointer` is none. A cell does not wrap: horizontal space only. */
const STORY_POINTS = /\bStory[ \t]*Points?\b/i;
/** A header that names the column by its unit alone, singular or plural. */
const SP_ALONE = /^SPs?$/i;
/** A cell that holds an amount of story points: `5`, `5 SP`, `3-5`, `~8 points`, `5 story points`. */
const POINTS = /^~?\d+(?:\.\d+)?(?:[ \t]*[-–][ \t]*\d+(?:\.\d+)?)?[ \t]*(?:SPs?|pts?|(?:story[ \t]*)?points?)?$/i;

/**
 * The headers that only a table of requirements has: the identifier of a
 * requirement, or the requirement itself. A column `ID` alone is no evidence:
 * a table of services has one too, beside a numeric `SP` that may be a
 * priority (review of pull request 518).
 * source: `Requirement` is the header the drafter is asked for
 * (section-prompts.ts of @prd-gen/meta-prompting); `FR ID`, `NFR ID` and
 * `FR` head the requirements of the PRDs this pipeline wrote before
 * (ai-architect-prd-builder, ai-prd-generator-plugin, examples/), counted on
 * 2026-12-23 over every table of these repositories whose first row defines a
 * requirement; the others complete the pairs. A table that names its columns
 * otherwise is known by its rows (REQUIREMENT_CELL).
 */
const REQUIREMENT_HEADERS: ReadonlySet<string> = new Set([
  "FR", "NFR", "FR ID", "NFR ID", "REQUIREMENT ID", "REQUIREMENT", "REQUIREMENTS",
]);
/**
 * A first cell that names a requirement: `FR-001`, `NFR-002`, or `NFR-LATENCY-01`,
 * the form the audit log knows (PRIVACY.md). `FR` with a word is no evidence: it is
 * also the code of France, in `FR-PARIS-01`. `REQ-001` is none either: a Define has no such
 * requirement (`RequirementId` of @prd-gen/core takes `FR` and `NFR` alone).
 */
const REQUIREMENT_CELL = /^`?(?:FR|NFR(?:-[A-Z0-9]+)*)-\d+`?$/;

const proved = provedTable("the column of story points", STORY_POINTS_TABLE);
const some = <Row>(rows: Iterable<Row>, counts: (row: Row) => boolean) => proved.select(rows, counts).found;

/**
 * Whether a table has a column of story points. In words, the header says it.
 * `SP` also abbreviates other words (the service provider of SAML, a service
 * priority): it is read in a table of requirements, over a column that holds
 * amounts, where a column of service providers holds names.
 *
 * The patterns above read the cells; what follows from what they read is the
 * table's, which `rattle/story_points` proves for any number of columns and
 * rows (`proofs/Columns.antt`, docs/design/proved-ci-decisions.md).
 */
function hasStoryPoints({ header, rows }: SectionTable): boolean {
  const names = header.map(plainCell);
  const isAmount = (row: readonly string[], at: number) =>
    proved.answer(`amount\t${cell(SP_ALONE.test(names[at]!))}${cell(POINTS.test(plainCell(row[at]!)))}`) === "1";
  const facts = [
    some(names, (name) => STORY_POINTS.test(name)),
    some(names, (name) => REQUIREMENT_HEADERS.has(name.toUpperCase())),
    some(rows, ([first]) => REQUIREMENT_CELL.test(first!)),
    some(rows, (row) => some(names.keys(), (at) => isAmount(row, at))),
  ];
  return proved.answer(`story_points\t${facts.map(cell).join("")}`) === "present";
}

/**
 * Rule 8: no story-point column in the requirements.
 *
 * Reads headers alone, those of the tables of the section (section-tables.ts):
 * a requirement that speaks of story points, a fenced, indented or quoted example
 * and a line that only looks like a row name no column. One violation for each
 * table, with its header as the evidence.
 */
export function checkSPNotInFRTable(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  return sectionTables(content).filter(hasStoryPoints).map(({ headerLine }) => makeViolation(
    "sp_not_in_fr_table",
    sectionType,
    "FR table contains Story Points column — SP belongs only in Implementation Roadmap",
    headerLine,
  ));
}
