/**
 * What a rule reads as the header of a table is the header of a table: the
 * row above a Markdown delimiter row, outside a fenced block. A data row or a
 * fenced example that holds the same words is refused by none of them
 * (docs/design/work-follows-its-input.md, issue #512).
 */
import { describe, expect, it } from "vitest";
import type { SectionType } from "@prd-gen/core";
import { validateDocument, validateSection } from "../index.js";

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

  it("refuses each row that spells the unit out, the same row twice included", () => {
    const row = "| FR-002 | Story Points |";
    expect(evidence("sp_not_in_fr_table", `| ID | Unit |\n|---|---|\n${row}\n${row}`)).toEqual([row, row]);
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
    expect(refusals("fr_traceability", `${untraced}\n| FR-002 | The ID of the source is shown. | P1 |`)).toHaveLength(1);
  });

  it.each(fenced(untraced))("fr_traceability passes an example fenced with %s", (_, block) =>
    expect(refusals("fr_traceability", `- FR-001: Sign in.\n\n${block}`)).toEqual([]));

  it("risk_mitigation_completeness reads the mitigation of the risks, by its column", () => {
    const risks = "| Risk | Mitigation | Owner |\n|---|---|---|\n";
    const rule = (content: string) => refusals("risk_mitigation_completeness", content, "risks").map(({ message }) => message);
    expect(rule(`${risks}| Loss | Back up daily. | - |`)).toEqual([]);
    expect(rule(`${risks}| Loss | TBD | Ann |\n| Theft |  | Bob |`)).toEqual([
      "Risk 'Loss' has empty or placeholder mitigation", "Risk 'Theft' has empty or placeholder mitigation"]);
    // Another table of the section, a row before the risks, and a row that only speaks of a risk.
    expect(rule(`| Owner | Phone |\n|---|---|\n| Ann | - |\n\n${risks}| Loss | Back up daily. | Ann |`)).toEqual([]);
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
