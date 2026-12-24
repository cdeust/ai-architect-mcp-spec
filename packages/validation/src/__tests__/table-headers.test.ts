/**
 * What a rule reads as the header of a table is the header of a table: the
 * row above a Markdown delimiter row, outside a fenced block. A data row or a
 * fenced example that holds the same words is refused by none of them
 * (docs/design/document-rules-at-the-draft.md, issue #512).
 */
import { describe, expect, it } from "vitest";
import type { SectionType } from "@prd-gen/core";
import { validateDocument, validateSection } from "../index.js";
import { sectionTables } from "../hard-output-rules/rules/section-tables.js";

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

describe("sp_not_in_fr_table reads the header of a table", () => {
  it.each([
    ["a data row under unrelated headings", "| Field | Meaning |\n|---|---|\n| ID | SP |\n| 1 | 5 |"],
    ["a data row that a longer table follows", "| Field | Unit | Weight |\n|---|---|---|\n| ID | SP | 3 |\n| FR-001 | SP | 5 |"],
    ["rows without a delimiter row", "| ID | SP |\n| FR-001 | 5 |"],
    ["a delimiter row of another width", "| ID | Requirement | SP |\n|---|---|\n| FR-001 | Sign in | 5 |"],
    ["a table that is no requirements table", "| Region | SP |\n|---|---|\n| Europe | 5 |"],
    ["a table of services with their priority", "| ID | Service | SP |\n|---|---|---|\n| 1 | Billing | 5 |\n| 2 | Search | 3 |"],
    ["a requirement that speaks of story points", "| ID | Requirement |\n|---|---|\n| FR-002 | The board shows the Story Points of a sprint. |"],
    ["rows of story points without a delimiter row", "| ID | Story Points |\n| FR-001 | 5 |"],
  ])("passes %s", (_, table) => expect(refusals("sp_not_in_fr_table", `${REQUIREMENTS}\n\n${table}`)).toEqual([]));

  it.each(fenced(POINTS))("passes an example fenced with %s", (_, block) =>
    expect(refusals("sp_not_in_fr_table", `${REQUIREMENTS}\n\n${block}`)).toEqual([]));

  it.each(fenced("| ID | Story Points |\n|---|---|\n| FR-001 | 5 |"))("passes an example that spells the unit out, fenced with %s", (_, block) =>
    expect(refusals("sp_not_in_fr_table", `${REQUIREMENTS}\n\n${block}`)).toEqual([]));

  // Review of pull request 519: a quoted table is what the document cites, not what it states.
  it.each(["SP", "Story Points"])("passes a quoted example, and refuses the table under it: %s", (name) => {
    const rows = [`| ID | Requirement | ${name} |`, "|---|---|---|", "| FR-001 | Sign in | 5 |"];
    const quoted = rows.map((row) => `> ${row}`).join("\n");
    expect(refusals("sp_not_in_fr_table", `${REQUIREMENTS}\n\n${quoted}`)).toEqual([]);
    expect(evidence("sp_not_in_fr_table", `${quoted}\n\n${rows.join("\n")}`)).toEqual([rows[0]]);
  });

  // Review of pull request 519: an HTML quotation cites as a Markdown one does, whatever stands between its tags and the table.
  it.each([
    ["on the lines beside the table", (table: string) => `<blockquote>\n${table}\n</blockquote>`],
    ["with blank lines", (table: string) => `<blockquote>\n\n${table}\n\n</blockquote>`],
    ["in a wrapper", (table: string) => `<div>\n<blockquote cite="x">\n\n${table}\n\n</blockquote>\n</div>`],
    ["around a wrapper", (table: string) => `<BLOCKQUOTE>\n<div>\n\n${table}\n\n</div>\n</BLOCKQUOTE>`],
    ["that holds another", (table: string) => `<blockquote>\n<blockquote>\n\nIt says:\n\n</blockquote>\n\n${table}\n\n</blockquote>`],
    ["around a Markdown one", (table: string) => `<blockquote>\n\n${table.replace(/^/gm, "> ")}\n\n</blockquote>`],
  ])("passes an example in an HTML quotation %s, and refuses the table under it", (_, quotation) => {
    for (const name of ["SP", "Story Points"]) {
      const rows = [`| ID | Requirement | ${name} |`, "|---|---|---|", "| FR-001 | Sign in | 5 |"];
      const quoted = quotation(rows.join("\n"));
      expect(sectionTables(quoted)).toEqual([]);
      expect(refusals("sp_not_in_fr_table", `${REQUIREMENTS}\n\n${quoted}`)).toEqual([]);
      expect(evidence("sp_not_in_fr_table", `${quoted}\n\n${rows.join("\n")}`)).toEqual([rows[0]]);
    }
  });

  it.each([
    ["in a wrapper that is no quotation", `<div>\n${POINTS}\n</div>`],
    ["under a tag that nothing closes", `<blockquote>\n\n${POINTS}`],
    ["with a quotation in a cell of its header", POINTS.replace("Requirement", "<blockquote>Requirement</blockquote>")],
    ["with a cell of its header left empty", POINTS.replace("| ID |", "| |")],
    ["with a quotation in a cell of its body", POINTS.replace("Sign in", "<blockquote>Sign in</blockquote>")],
  ])("refuses a table %s", (_, content) => expect(refusals("sp_not_in_fr_table", content)).toHaveLength(1));

  it.each(["Requirement", "**Requirements**", "FR ID", "nfr id", "FR", "NFR", "Requirement ID"])("refuses the unit alone beside the header %s", (name) => {
    const header = `| ID | ${name} | SP |`;
    expect(evidence("sp_not_in_fr_table", `${header}\n|---|---|---|\n| R1 | Sign in | 5 |`)).toEqual([header]);
  });

  // Review of pull request 518: the outer bars of a row are optional, and four spaces make an example.
  it.each(["SP", "Story Points"])("reads the same table, with outer bars or without, and not an indented example of it: %s", (name) => {
    const rows = [`ID | Requirement | ${name}`, "---|---|---", "FR-001 | Sign in | 5"];
    const barred = rows.map((row) => `| ${row} |`);
    for (const table of [rows, barred]) expect(evidence("sp_not_in_fr_table", table.join("\n"))).toEqual([table[0]]);
    expect(refusals("sp_not_in_fr_table", `${REQUIREMENTS}\n\nAn example:\n\n${barred.map((row) => `    ${row}`).join("\n")}`)).toEqual([]);
  });

  // Review of pull request 518: the label is whole words, wherever it stands in the header.
  it.each([
    ["History pointer", 0], ["History Points", 0], ["Story pointer", 0], ["User story", 0],
    ["Estimated Story Points (SP)", 1], ["StoryPoints", 1], ["story point", 1], ["**Story Points**", 1],
  ] as const)("reads the header %s as the unit in words: %i", (name, count) => {
    expect(refusals("sp_not_in_fr_table", `| ID | Requirement | ${name} |\n|---|---|---|\n| FR-001 | Sign in | 5 |`)).toHaveLength(count);
  });

  it("quotes a header whole, however long", () => {
    const header = `| Requirement ${"x".repeat(2_000)} | Story Points |`;
    expect(evidence("sp_not_in_fr_table", `${header}\n|---|---|\n| FR-001 | 5 |`)).toEqual([header]);
  });

  it("refuses it when the header has emphasis, with spaces inside the marks", () => {
    for (const unit of ["** SP **", "_ SP _"])
      expect(refusals("sp_not_in_fr_table", `| ** ID ** | Requirement | ${unit} |\n|---|---|---|\n| FR-001 | Sign in | 5 |`), unit).toHaveLength(1);
  });

  it("refuses it under any name of the identifier column when a row defines a requirement", () => {
    const table = (id: string) => `| Exigence | Description | SP |\n|---|---|---|\n| ${id} | Sign in | 5 |`;
    for (const id of ["FR-001", "`NFR-002`", "**FR-003**", "** FR-004 **", "NFR-LATENCY-01", "`NFR-API-V2-10`"]) expect(refusals("sp_not_in_fr_table", table(id)), id).toHaveLength(1);
    for (const id of ["Europe", "AC-001", "FR-001 to FR-009", "FR-PARIS-01", "NFR-LATENCY", "NFRLATENCY-01", "NFR--01"]) expect(refusals("sp_not_in_fr_table", table(id)), id).toEqual([]);
  });

  it.each([
    ["after a closed fence", `\`\`\`\n${POINTS}\n\`\`\`\n\n${POINTS}`],
    ["in a list item", `- The table:\n\n  ${POINTS.replaceAll("\n", "\n  ")}`],
    ["with CRLF line ends", `Intro\r\n\r\n${POINTS.replaceAll("\n", "\r\n")}`],
    ["after lone carriage returns", `Intro\r\r${POINTS}`],
  ])("refuses the header of a real table %s, with its own row as evidence", (_, content) =>
    expect(evidence("sp_not_in_fr_table", content).map((line) => line!.trim())).toEqual(["| ID | Requirement | SP |"]));

  it.each(["5", "13", "1.25", "~8", "5 SP", "5 SPs", "1 pt", "8 pts", "1 point", "~8 points", "5 story points", "1 Story Point", "5 storypoints", "3-5", "3 - 13", "3–5.25 points", "*5*"])(
    "reads %s as an amount of points", (amount) => {
      expect(refusals("sp_not_in_fr_table", `| FR | SP |\n|---|---|\n| R1 | ${amount} |`)).toHaveLength(1);
    });

  it.each(["Okta", "v5", "5 days", "5 stories", "5 story", "5 SP per sprint", "3-", ""])("reads %j as another value", (value) => {
    expect(refusals("sp_not_in_fr_table", `| FR | SP |\n|---|---|\n| R1 | ${value} |`)).toEqual([]);
  });

  it.each([["SPs", 1], ["_SP_", 1], ["MSP", 0], ["SP id", 0]] as const)("reads the header %s as the unit: %i", (name, count) => {
    expect(refusals("sp_not_in_fr_table", `| FR | ${name} |\n|---|---|\n| R1 | 5 |`)).toHaveLength(count);
  });

  it("refuses a table one row of which defines a requirement, or one column of which holds the points", () => {
    const table = "| Item | SP | SPs |\n|---|---|---|\n| Group A | - | - |\n| FR-001 | - | 5 |";
    expect(refusals("sp_not_in_fr_table", table).map(({ message }) => message)).toEqual([
      "FR table contains Story Points column — SP belongs only in Implementation Roadmap"]);
  });

  it("passes a sentence with a bar that speaks of story points", () => {
    expect(refusals("sp_not_in_fr_table", `${REQUIREMENTS}\n\nEstimates | Story Points | are in the roadmap.`)).toEqual([]);
  });

  it("refuses a header that names the unit both ways once", () => {
    const header = "| ID | Story Points | SP |";
    expect(evidence("sp_not_in_fr_table", `${header}\n|---|---|---|\n| FR-001 | 5 | 5 |`)).toEqual([header]);
  });
});

describe("the other rules that read a table", () => {
  const untraced = REQUIREMENTS.replaceAll(" Source |", " Priority |").replace("user request", "P0");

  it("fr_traceability reads the headers of the tables", () => {
    expect(refusals("fr_traceability", untraced)).toHaveLength(1);
    expect(refusals("fr_traceability", REQUIREMENTS)).toEqual([]);
    // A data row that speaks of an ID and of a description is no header, nor is one that speaks of a source.
    const row = "| Term | Meaning |\n|---|---|\n| Session | The ID and the description of a visit |";
    expect(refusals("fr_traceability", `- FR-001: Sign in.\n\n${row}`)).toEqual([]);
    // A table of identifiers that holds no requirement is asked for no source.
    expect(refusals("fr_traceability", "| ID | Owner |\n|---|---|\n| FR-001 | Ann |")).toEqual([]);
    // A table without identifiers is asked for no source; one of owners beside the requirements excuses none.
    expect(refusals("fr_traceability", "| Term | Description |\n|---|---|\n| Session | A visit |")).toEqual([]);
    expect(refusals("fr_traceability", `${untraced}\n\n| ID | Owner |\n|---|---|\n| FR-001 | Ann |`)).toHaveLength(1);
    expect(refusals("fr_traceability", `${untraced}\n| FR-002 | The ID of the source is shown. | P1 |`)).toHaveLength(1);
  });

  it.each(fenced(untraced))("fr_traceability passes an example fenced with %s", (_, block) =>
    expect(refusals("fr_traceability", `- FR-001: Sign in.\n\n${block}`)).toEqual([]));

  it("risk_mitigation_completeness reads the mitigation of the risks, by its column", () => {
    const risks = "| Risk | Mitigation | Owner |\n|---|---|---|\n";
    const rule = (content: string) => refusals("risk_mitigation_completeness", content, "risks").map(({ message }) => message);
    expect(evidence("risk_mitigation_completeness", `${risks}| Loss | TBD | Ann |\n| Theft |  | Bob |`, "risks")).toEqual([
      "Mitigation: TBD", "Mitigation: (empty)"]);
    expect(rule(`${risks}| Loss | Back up daily. | - |`)).toEqual([]);
    expect(rule(`${risks}| Loss | TBD | Ann |\n| Theft |  | Bob |`)).toEqual([
      "Risk 'Loss' has empty or placeholder mitigation", "Risk 'Theft' has empty or placeholder mitigation"]);
    // Another table of the section, a row before the risks, and a row that only speaks of a risk.
    expect(rule(`| Owner | Phone |\n|---|---|\n| Ann | - |\n\n${risks}| Loss | Back up daily. | Ann |`)).toEqual([]);
    expect(rule("| Incident | Action |\n|---|---|\n| Outage | - |")).toEqual([]);
    expect(rule("| Risk | Owner |\n|---|---|\n| Loss | - |")).toEqual([]);
    expect(rule("| Term | Meaning |\n|---|---|\n| Risk response | What is done |\n| Owner | - |")).toEqual([]);
    // Two columns that say what is done: one that is filled is enough.
    expect(rule("| Threat | Response | Action |\n|---|---|---|\n| Loss | - | Back up. |\n| Theft | - | n/a |")).toEqual([
      "Risk 'Theft' has empty or placeholder mitigation"]);
    for (const [name, block] of fenced(`${risks}| Loss | TBD | Ann |`)) expect(rule(block), name).toEqual([]);
  });

  it.each([
    ["duplicate_requirement_ids", "requirements", "| FR-001 | Sign in |", "| FR-001 | Sign out |"],
    ["no_self_referencing_deps", "requirements", "", "| FR-001 | Sign in | FR-001 |"],
    ["sp_arithmetic", "timeline", "| Story | SP |\n|---|---|\n| US-1 | 3 |\n| Total | 3 |", "| US-1 | 2 |\n| Total | 9 |"],
    ["uneven_sp_distribution", "timeline", "", "| Sprint 1 | 5 SP |\n| Sprint 2 | 5 SP |\n| Sprint 3 | 5 SP |"],
    ["test_traceability_integrity", "testing", "", "| test_sign_in | AC-001 |"],
  ] as const)("%s passes in a fenced example what it refuses in the text", (rule, section, text, example) => {
    expect(refusals(rule, `${text}\n${example}`, section).length).toBeGreaterThan(0);
    for (const [name, block] of fenced(example)) expect(refusals(rule, `${text}\n\n${block}`, section), name).toEqual([]);
  });

  it("test_traceability_integrity still reads the code of the tests in its fenced block", () => {
    const code = "```bash\ntest_sign_in() {\n  true\n}\n```";
    expect(refusals("test_traceability_integrity", `| test_sign_in | AC-001 |\n\n${code}`, "testing")).toEqual([]);
  });

  it("fr_to_ac_coverage asks no criterion for a requirement of a fenced example", () => {
    const covered = (content: string) => validateDocument([
      { type: "requirements", content }, { type: "acceptance_criteria", content: "```gherkin\nAC-001: Sign in (FR-001).\n```" },
    ]).violations.filter(({ rule }) => rule === "fr_to_ac_coverage").map(({ message }) => message);
    expect(covered(`${REQUIREMENTS}\n| FR-009 | Sign out. | user request |`)).toEqual(["1 FR(s) have no acceptance criteria: FR-009"]);
    for (const [name, block] of fenced("| FR-009 | Sign out. | user request |")) expect(covered(`${REQUIREMENTS}\n\n${block}`), name).toEqual([]);
  });
});
