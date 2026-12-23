/**
 * `rattle/story_points` is proved to print when a table has a column of story
 * points. What is checked here is the TypeScript around it: that the constant
 * is the printed text and that each fact goes in the right cell. The rule is
 * written a second way for that. What the patterns read in a cell has its own
 * cases (table-headers.test.ts).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { STORY_POINTS_TABLE } from "../hard-output-rules/rules/story-points.table.js";
import { validateSection } from "../index.js";

const refused = (header: readonly string[], rows: readonly (readonly string[])[]) => {
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  const table = [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
  return validateSection(table, "requirements").violations.some(({ rule }) => rule === "sp_not_in_fr_table");
};

describe("the table", () => {
  it("is the text between the quotes, with no escape in it", () => {
    const printed = readFileSync(new URL("../hard-output-rules/rules/story-points.table.ts", import.meta.url), "utf8");
    expect(printed.split("`")).toContain(STORY_POINTS_TABLE);
  });

  it("has one line for each combination of each decision, and a title", () => {
    const lines = STORY_POINTS_TABLE.split("\n");
    const count = (name: string) => lines.filter((line) => line.startsWith(`${name}\t`)).length;
    expect([count("held"), count("amount"), count("story_points")]).toEqual([1 + 2 ** 2, 1 + 2 ** 2, 1 + 2 ** 4]);
    expect(new Set(lines).size).toBe(lines.length);
  });
});

describe("hasStoryPoints", () => {
  const headers = ["Story Points", "Requirement", "SP", "Note"];
  const firsts = ["FR-001", "one"];
  const seconds = ["5", "text"];

  it("says of every table of two columns and up to two rows what the rule says", () => {
    const rows = firsts.flatMap((first) => seconds.map((second) => [first, second]));
    const bodies = [[], ...rows.map((row) => [row]), ...rows.flatMap((one) => rows.map((other) => [one, other]))];
    const wrong = headers.flatMap((one) => headers.flatMap((other) => bodies.filter((body) => {
      const isOfRequirements = [one, other].includes("Requirement") || body.some(([first]) => first === "FR-001");
      // `one` and `FR-001` are no amount, so the unit counts over the second column alone.
      const hasAmount = other === "SP" && body.some(([, second]) => second === "5");
      const expected = [one, other].includes("Story Points") || (isOfRequirements && hasAmount);
      return refused([one, other], body) !== expected;
    }).map((body) => ({ header: [one, other], body }))));
    expect(wrong).toEqual([]);
  });

  it("holds no rule of its own: another table gives another answer, and a missing line is an error", async () => {
    const withTable = async (text: string) => {
      vi.resetModules();
      vi.doMock("../hard-output-rules/rules/story-points.table.js", () => ({ STORY_POINTS_TABLE: text }));
      const { checkSPNotInFRTable } = await import("../hard-output-rules/rules/sp-column-rule.js");
      vi.doUnmock("../hard-output-rules/rules/story-points.table.js");
      return () => checkSPNotInFRTable("| FR ID | SP |\n|---|---|\n| FR-001 | 5 |", "requirements").length;
    };
    const row = "story_points\t0\t1\t1\t1\tpresent\n";
    expect((await withTable(STORY_POINTS_TABLE))()).toBe(1);
    expect((await withTable(STORY_POINTS_TABLE.replace(row, row.replace("present", "absent"))))()).toBe(0);
    expect(await withTable(STORY_POINTS_TABLE.replace(row, "")))
      .toThrow('the table of the column of story points has no line that begins with "story_points\t0\t1\t1\t1\t"');
    expect(await withTable(STORY_POINTS_TABLE.replace("amount\t1\t1\t1\n", "")))
      .toThrow('has no line that begins with "amount\t1\t1\t"');
  });
});
