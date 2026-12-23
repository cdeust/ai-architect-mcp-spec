/**
 * What a rule reads does not depend on how long the author wrote. Until
 * 2026-12-23 an opt-out counted when its reason stood within 240 characters, a
 * dependency when its item stood within 200, and a code span up to 200. Each
 * case here was decided wrongly past its number.
 */
import { describe, expect, it } from "vitest";
import { hasExplicitOptOut } from "../hard-output-rules/rules/lexicon.js";
import { textBlocks } from "../hard-output-rules/rules/text-blocks.js";
import { checkSymbolExistence, symbolFromSpan, validateCrossReferences, validateSection } from "../index.js";

const LONG = "it is called by the operator, on one machine, with one account, ".repeat(20);
const selfReferences = (content: string) =>
  validateSection(content, "requirements").violations.filter(({ rule }) => rule === "no_self_referencing_deps").map(({ message }) => message);

describe("an opt-out and its reason", () => {
  const optsOut = (content: string) => hasExplicitOptOut(content, ["rateLimitTopic"]);

  it.each([
    ["in one sentence", `Rate limiting is, since ${LONG}not applicable.`],
    ["under a heading, in another paragraph", `## Rate limiting\n\nThe command is local: ${LONG}\n\nNot applicable.`],
    ["in the list a lead introduces", `Rate limiting:\n- ${LONG}\n- not applicable`],
    ["in the block a bold line introduces", `**Rate limiting**\n\n${LONG} Not applicable.`],
    ["in the row of a table", `| Concern | Decision |\n|---|---|\n| Rate limiting | ${LONG} not applicable |`],
  ])("are read together %s, however long", (_where, content) => {
    expect(optsOut(content)).toBe(true);
  });

  it.each([
    ["of another heading", "## Rate limiting\n\nTen requests per second.\n\n## Encryption\n\nNot applicable."],
    ["of the next item", "- Rate limiting: ten per second.\n- Encryption: not applicable."],
    ["of the next row", "| Rate limiting | ten per second |\n| Encryption | not applicable |"],
    ["of the next paragraph", "Rate limiting is ten per second.\n\nEncryption is not applicable."],
  ])("are not joined with those %s", (_where, content) => {
    expect(optsOut(content)).toBe(false);
  });
});

describe("textBlocks", () => {
  it("gives each block the heading over it, its lead and what it introduces", () => {
    const scopes = textBlocks("intro\nsame run\n\n## H\nLead:\n1. one\n  more\n2) two\nafter\n\nlast\n# I\nend");
    expect(scopes).toEqual([
      { text: "intro\nsame run", scope: "intro\nsame run" },
      { text: "## H", scope: "## H\nLead:\n1. one\n  more\n2) two\nafter\nlast" },
      { text: "Lead:", scope: "## H\nLead:\n1. one\n  more\n2) two\nafter" },
      { text: "1. one\n  more", scope: "## H\nLead:\n1. one\n  more" },
      { text: "2) two\nafter", scope: "## H\nLead:\n2) two\nafter" },
      { text: "last", scope: "## H\nlast" },
      { text: "# I", scope: "# I\nend" },
      { text: "end", scope: "# I\nend" },
    ]);
  });

  it("ends what a lead introduces at the block, the list or the heading that follows it", () => {
    expect(textBlocks("Lead:\n\none\n\ntwo").map(({ scope }) => scope)).toEqual(["Lead:\none", "Lead:\none", "two"]);
    expect(textBlocks("Lead:\n\n# H").map(({ scope }) => scope)).toEqual(["Lead:", "# H"]);
    expect(textBlocks("Lead:").map(({ scope }) => scope)).toEqual(["Lead:"]);
    expect(textBlocks("__Lead__\n\n| a |\n| b |\n\nafter").map(({ scope }) => scope))
      .toEqual(["__Lead__\n| a |\n| b |", "__Lead__\n| a |", "__Lead__\n| b |", "after"]);
    expect(textBlocks("  \n\n")).toEqual([]);
  });
});

describe("a dependency and the item it belongs to", () => {
  it("is the item it stands under, however long its description is", () => {
    const report = validateCrossReferences([{ name: "req", content:
      `### FR-1\n${LONG}\n${LONG}\nDepends on: FR-2\n\n### FR-2\n${LONG}\n${LONG}\nDepends on: FR-1` }]);
    expect(report.cycles.length).toBeGreaterThan(0);
  });

  it.each([
    ["the last item named before it on its line", "FR-1 a\n| FR-2 | Depends on: FR-3 |\nFR-3 Depends on: FR-2"],
    ["the item that opened a line, not one its text names", "- FR-1: a\n  see FR-9\n  Depends on: FR-2\n- FR-2: b\n  Depends on: FR-1"],
    ["the last one named, when none opened a line", "The item FR-1 is first\nDepends on: FR-2\nThe item FR-2 is next\nDepends on: FR-1"],
  ])("is %s", (_which, content) => {
    expect(validateCrossReferences([{ name: "req", content }]).cycles.length).toBeGreaterThan(0);
  });

  it("is none past a heading that names no item, nor across two sections", () => {
    const cycle = (...contents: string[]) => validateCrossReferences(contents.map((content, i) => ({ name: `s${i}`, content }))).cycles;
    expect(cycle("- FR-1: a\n## Notes\nDepends on: FR-2\n- FR-2: b\n  Depends on: FR-1")).toEqual([]);
    expect(cycle("- FR-1: a", "Depends on: FR-2\n- FR-2: b\n  Depends on: FR-1")).toEqual([]);
  });

  it("is itself when the two names stand far apart in one sentence", () => {
    expect(selfReferences(`FR-1, for ${LONG}, depends on ${LONG}, and FR-1.`)).toEqual(["FR-1 references itself in dependencies"]);
    expect(selfReferences("STORY-2 saves. Blocked by: story-2.")).toEqual(["STORY-2 references itself in dependencies"]);
    expect(selfReferences(`| FR-3 | ${LONG} | FR-3 |`)).toEqual(["FR-3 appears to reference itself in table row"]);
  });

  it.each([
    "FR-1 depends on FR-10.",
    "| FR-1 | Save | FR-10, FR-11 |",
    "FR-1 requires FR-2. FR-1 is saved.",
    "FR-1 and FR-1 are one; FR-2 requires FR-3.",
    "| Item | FR-1 | FR-1 |",
    "FR-1 | FR-1",
  ])("is not itself in %s", (content) => {
    expect(selfReferences(content)).toEqual([]);
  });
});

it("reads a code span of any length as the symbol it names", () => {
  const call = `OrderService.create(${Array.from({ length: 2_000 }, (_, i) => `field${i}`).join(", ")})`;
  expect(symbolFromSpan(call)).toBe("OrderService.create");
  expect(checkSymbolExistence(`Calls \`${call}\`.`, ["OrderService.update"]).unresolvedSymbols).toEqual([{ symbol: "OrderService.create", occurrences: 1 }]);
  expect(symbolFromSpan(`${"A".repeat(100_000)}#setup`)).toBeNull();
});
