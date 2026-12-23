/**
 * What the rule of the story-point column reads as the header of a table is
 * the header of a table: the row above a Markdown delimiter row, outside a
 * fenced block. A data row or a fenced example that holds the same words is
 * not refused (docs/design/document-rules-at-the-draft.md, issue #512).
 */
import { describe, expect, it } from "vitest";
import type { SectionType } from "@prd-gen/core";
import { validateSection } from "../index.js";

const refusals = (rule: string, content: string, section: SectionType = "requirements") =>
  validateSection(content, section).violations.filter((violation) => violation.rule === rule);
const evidence = (rule: string, content: string, section?: SectionType) =>
  refusals(rule, content, section).map(({ offendingContent }) => offendingContent);

const REQUIREMENTS = "| ID | Requirement | Source |\n|---|---|---|\n| FR-001 | The page signs the user in. | user request |";
const POINTS = "| ID | Requirement | SP |\n|---|---|---|\n| FR-001 | Sign in | 5 |";
/** `text` as an example in a fenced block, in each way a fence is written, closed or not. */
const fenced = (text: string): [string, string][] => [
  ["backticks", `\`\`\`markdown\n${text}\n\`\`\``],
  ["tildes", `~~~\n${text}\n~~~`],
  ["tildes around backticks", `~~~~ md\n\`\`\`\n${text}\n~~~~`],
  ["an unclosed fence", `\`\`\`\n${text}`],
  ["an unclosed tilde fence", `~~~\n${text}`],
];

describe("sp_not_in_fr_table reads the unit alone in the header of a requirements table", () => {
  it.each([
    ["a data row under unrelated headings", "| Field | Meaning |\n|---|---|\n| ID | SP |\n| 1 | 5 |"],
    ["a data row that a longer table follows", "| Field | Unit | Weight |\n|---|---|---|\n| ID | SP | 3 |\n| FR-001 | SP | 5 |"],
    ["rows without a delimiter row", "| ID | SP |\n| FR-001 | 5 |"],
    ["a delimiter row of another width", "| ID | Requirement | SP |\n|---|---|\n| FR-001 | Sign in | 5 |"],
    ["a table that is no requirements table", "| Region | SP |\n|---|---|\n| Europe | 5 |"],
  ])("passes %s", (_, table) => expect(refusals("sp_not_in_fr_table", `${REQUIREMENTS}\n\n${table}`)).toEqual([]));

  it.each(fenced(POINTS))("passes an example fenced with %s", (_, block) =>
    expect(refusals("sp_not_in_fr_table", `${REQUIREMENTS}\n\n${block}`)).toEqual([]));

  it.each(fenced("| ID | Story Points |\n|---|---|\n| FR-001 | 5 |"))("passes an example that spells the unit out, fenced with %s", (_, block) =>
    expect(refusals("sp_not_in_fr_table", `${REQUIREMENTS}\n\n${block}`)).toEqual([]));

  it.each(["ID", "**ID**", "FR ID", "nfr id", "FR", "NFR", "Requirement ID"])("refuses it beside the identifier column %s", (name) => {
    const header = `| ${name} | Requirement | SP |`;
    expect(evidence("sp_not_in_fr_table", `${header}\n|---|---|---|\n| R1 | Sign in | 5 |`)).toEqual([header]);
  });

  it("refuses it when the header is bold, with spaces inside the marks", () =>
    expect(refusals("sp_not_in_fr_table", "| ** ID ** | Requirement | ** SP ** |\n|---|---|---|\n| FR-001 | Sign in | 5 |")).toHaveLength(1));

  it("refuses it under any name of the identifier column when a row defines a requirement", () => {
    const table = (id: string) => `| Exigence | Description | SP |\n|---|---|---|\n| ${id} | Sign in | 5 |`;
    for (const id of ["FR-001", "`NFR-002`", "**FR-003**"]) expect(refusals("sp_not_in_fr_table", table(id)), id).toHaveLength(1);
    for (const id of ["Europe", "AC-001", "FR-001 to FR-009"]) expect(refusals("sp_not_in_fr_table", table(id)), id).toEqual([]);
  });

  it.each([
    ["after a closed fence", `\`\`\`\n${POINTS}\n\`\`\`\n\n${POINTS}`],
    ["in a list item", `- The table:\n\n  ${POINTS.replaceAll("\n", "\n  ")}`],
    ["with CRLF line ends", `Intro\r\n\r\n${POINTS.replaceAll("\n", "\r\n")}`],
    ["after lone carriage returns", `Intro\r\r${POINTS}`],
  ])("refuses the header of a real table %s, with its own row as evidence", (_, content) =>
    expect(evidence("sp_not_in_fr_table", content).map((line) => line!.trim())).toEqual(["| ID | Requirement | SP |"]));

  it.each(["5", "13", "1.25", "~8", "5 SP", "5 SPs", "1 pt", "8 pts", "1 point", "~8 points", "3-5", "3 - 13", "3–5.25 points", "*5*"])(
    "reads %s as an amount of points", (amount) => {
      expect(refusals("sp_not_in_fr_table", `| ID | SP |\n|---|---|\n| R1 | ${amount} |`)).toHaveLength(1);
    });

  it.each(["Okta", "v5", "5 days", "5 SP per sprint", "3-", ""])("reads %j as another value", (value) => {
    expect(refusals("sp_not_in_fr_table", `| ID | SP |\n|---|---|\n| R1 | ${value} |`)).toEqual([]);
  });

  it.each([["SPs", 1], ["_SP_", 1], ["MSP", 0], ["SP id", 0]] as const)("reads the header %s as the unit: %i", (name, count) => {
    expect(refusals("sp_not_in_fr_table", `| ID | ${name} |\n|---|---|\n| R1 | 5 |`)).toHaveLength(count);
  });

  it("refuses a table one row of which defines a requirement, or one column of which holds the points", () => {
    const table = "| Item | SP | SPs |\n|---|---|---|\n| Group A | - | - |\n| FR-001 | - | 5 |";
    expect(refusals("sp_not_in_fr_table", table).map(({ message }) => message)).toEqual([
      "FR table contains Story Points column — SP belongs only in Implementation Roadmap"]);
  });

  it("passes a sentence with a bar that speaks of story points", () => {
    expect(refusals("sp_not_in_fr_table", `${REQUIREMENTS}\n\nEstimates | Story Points | are in the roadmap.`)).toEqual([]);
  });

  it("refuses each row that spells the unit out, the same row twice included", () => {
    const row = "| FR-002 | Story Points |";
    expect(evidence("sp_not_in_fr_table", `| ID | Unit |\n|---|---|\n${row}\n${row}`)).toEqual([row, row]);
  });

  it("refuses a header that names the unit both ways once", () => {
    const header = "| ID | Story Points | SP |";
    expect(evidence("sp_not_in_fr_table", `${header}\n|---|---|---|\n| FR-001 | 5 | 5 |`)).toEqual([header]);
  });
});
