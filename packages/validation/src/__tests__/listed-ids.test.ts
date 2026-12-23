/**
 * A finding names every identifier it found, a run of them by its two ends (#125).
 *
 * source: measured 2026-11-13 on main @ a2c2fb6. A 23-char section holding
 * `AC-1` and `AC-20000` gave one `ac_numbering` violation of 189,076 chars; a
 * section holding `AC-1` and `AC-2000000`, one of 22.9 MB in 253 ms; with
 * `AC-2000000000` the rule threw `RangeError: Invalid array length`. The MCP
 * server declares a 100,000-char budget for a whole response. Until 2026-12-23
 * a finding named the first twenty and counted the others.
 */
import { describe, expect, it } from "vitest";
import { validateDocument, validateSection } from "../hard-output-rules/index.js";
import { missingIds, presentIds } from "../hard-output-rules/rules/listed-ids.js";

/** The serialized size of the largest violation of a report. */
function largestViolation(report: { violations: unknown[] }): number {
  return Math.max(0, ...report.violations.map((v) => JSON.stringify(v).length));
}

function messageOf(report: { violations: Array<{ rule: string; message: string }> }, rule: string): string {
  const found = report.violations.find((v) => v.rule === rule);
  expect(found, `no ${rule} violation`).toBeDefined();
  return found!.message;
}

describe("presentIds", () => {
  it.each<[number[], string]>([
    [[], ""],
    [[7], "FR-7"],
    [[1, 2], "FR-1, FR-2"],
    [[1, 2, 3], "FR-1 to FR-3"],
    [[1, 2, 3, 5, 7, 8, 20, 21, 22, 23], "FR-1 to FR-3, FR-5, FR-7, FR-8, FR-20 to FR-23"],
  ])("names %j by its runs", (numbers, text) => {
    expect(presentIds("FR", numbers)).toBe(text);
  });

  it("names five hundred that have no neighbour, each of them", () => {
    const odd = Array.from({ length: 500 }, (_, i) => 2 * i + 1);
    expect(presentIds("AC", odd)).toBe(odd.map((n) => `AC-${n}`).join(", "));
  });
});

describe("missingIds", () => {
  it.each<[number[], string]>([
    [[], ""],
    [[7], ""],
    [[1, 2, 3], ""],
    [[1, 2, 4], "AC-3"],
    [[1, 2, 5, 6, 9], "AC-3, AC-4, AC-7, AC-8"],
    [[1, 13, 15], "AC-2 to AC-12, AC-14"],
    [[1, 2_000_000_000, 2_000_000_003], "AC-2 to AC-1999999999, AC-2000000001, AC-2000000002"],
  ])("names what is missing in %j", (numbers, text) => {
    expect(missingIds("AC", numbers)).toBe(text);
  });
});

describe("numbering rules on a wide gap", () => {
  it("ac_numbering names the missing numbers by the two ends of the gap", () => {
    const report = validateSection("- AC-1: a\n- AC-20000: b", "acceptance_criteria");
    expect(messageOf(report, "ac_numbering")).toBe("AC numbering has gaps: missing AC-2 to AC-19999");
    expect(largestViolation(report)).toBeLessThan(1_000);
  });

  it("fr_numbering_gaps does the same", () => {
    const report = validateSection("- FR-1: a\n- FR-20000: b", "requirements");
    expect(messageOf(report, "fr_numbering_gaps")).toBe("FR numbering has gaps: missing FR-2 to FR-19999");
    expect(report.violations.find((v) => v.rule === "fr_numbering_gaps")?.offendingContent).toBe("Found: FR-1, FR-20000");
    expect(largestViolation(report)).toBeLessThan(1_000);
  });

  it("answers the widest gap an identifier can open", () => {
    // The range was walked number by number and every missing one stored:
    // a gap of two billion threw `RangeError: Invalid array length` after
    // about 2 s. Nine digits is the longest number read as an identifier.
    const report = validateSection("- AC-1: a\n- AC-999999999: b", "acceptance_criteria");
    expect(messageOf(report, "ac_numbering")).toBe("AC numbering has gaps: missing AC-2 to AC-999999998");
  });

  it("the document-level rule does the same", () => {
    const report = validateDocument([
      { type: "acceptance_criteria", content: "- AC-1: a\n- AC-20000: b" },
      { type: "requirements", content: "- FR-1: a\n- FR-20000: b" },
    ]);
    expect(report.violations.length).toBeGreaterThan(1);
    expect(largestViolation(report)).toBeLessThan(1_000);
    expect(report.violations.map(({ offendingContent }) => offendingContent)).toContain("Found across document: AC-1, AC-20000");
  });

  it("names a short gap in full, as before", () => {
    const report = validateSection("- AC-1: a\n- AC-4: b", "acceptance_criteria");
    const violation = report.violations.find((v) => v.rule === "ac_numbering")!;
    expect(violation.message).toBe("AC numbering has gaps: missing AC-2, AC-3");
    expect(violation.offendingContent).toBe("Found: AC-1, AC-4");
  });
});

describe("identifier numbers past nine digits", () => {
  // Review of #236: past 2^53 a number cannot be told from its neighbour, so
  // these two named AC-9007199254740992, which is present, as missing twenty
  // times; a number past the largest double, 309 nines here, read as
  // Infinity ("and Infinity more").
  it("does not read a longer run of digits as an identifier", () => {
    const report = validateSection("- AC-9007199254740992: a\n- AC-9007199254740994: b", "acceptance_criteria");
    expect(report.violations.filter((v) => v.rule === "ac_numbering")).toEqual([]);
  });

  it("keeps the identifiers it can read when another is too long", () => {
    const report = validateSection(`- AC-1: a\n- AC-3: b\n- AC-${"9".repeat(309)}: c`, "acceptance_criteria");
    expect(messageOf(report, "ac_numbering")).toBe("AC numbering has gaps: missing AC-2");
  });

  it("does not read ten digits: the bound is nine, not more", () => {
    // Review of #237: nothing held the bound from above.
    const report = validateSection("- AC-1: a\n- AC-2: b\n- AC-1000000000: c", "acceptance_criteria");
    expect(report.violations.filter((v) => v.rule === "ac_numbering")).toEqual([]);
  });

  it("still reads a nine-digit identifier", () => {
    const report = validateSection("- AC-999999998: a\n- AC-999999999: b\n- AC-999999990: c", "acceptance_criteria");
    expect(messageOf(report, "ac_numbering")).toBe("AC numbering has gaps: missing AC-999999991 to AC-999999997");
  });

  it("applies to requirements and to the document rule", () => {
    const section = validateSection("- FR-9007199254740992: a\n- FR-9007199254740994: b", "requirements");
    expect(section.violations.filter((v) => v.rule === "fr_numbering_gaps")).toEqual([]);
    const document = validateDocument([
      { type: "acceptance_criteria", content: "- AC-9007199254740992: a" },
      { type: "testing", content: "- AC-9007199254740994 is tested." },
    ]);
    expect(document.violations.filter((v) => v.rule === "ac_numbering")).toEqual([]);
  });
});

describe("lists of found identifiers", () => {
  it("names every identifier found", () => {
    // 300 consecutive ACs, then one far away: one gap finding, 301 found.
    const content = Array.from({ length: 300 }, (_, i) => `- AC-${i + 1}: criterion ${i + 1}`).join("\n") + "\n- AC-400: last";
    const violation = validateSection(content, "acceptance_criteria").violations.find((v) => v.rule === "ac_numbering")!;
    expect(violation.offendingContent).toBe("Found: AC-1 to AC-300, AC-400");
  });

  it("fr_to_ac_coverage names each of a thousand uncovered requirements", () => {
    // The rule reads the requirements defined in a table.
    const ids = Array.from({ length: 1_000 }, (_, i) => `FR-${1_000 + i}`);
    const requirements =
      "| ID | Requirement |\n|---|---|\n" + ids.map((id) => `| ${id} | The system does thing ${id}. |`).join("\n");
    const report = validateDocument([
      { type: "requirements", content: requirements },
      { type: "acceptance_criteria", content: "- AC-001: Nothing here names a requirement." },
    ]);
    const message = messageOf(report, "fr_to_ac_coverage");
    expect(message).toBe(`1000 FR(s) have no acceptance criteria: ${ids.join(", ")}`);
    expect(report.violations.find((v) => v.rule === "fr_to_ac_coverage")?.offendingContent).toBe(`Uncovered: ${ids.join(", ")}`);
  });

  it("ac_to_test_coverage names each of a thousand criteria no test covers", () => {
    const ids = Array.from({ length: 1_000 }, (_, i) => `AC-${1_000 + i}`);
    const report = validateDocument([
      { type: "acceptance_criteria", content: ids.map((id) => `- ${id}: criterion ${id}`).join("\n") },
      { type: "testing", content: "Nothing here names a criterion." },
    ]);
    const violation = report.violations.find((v) => v.rule === "ac_to_test_coverage")!;
    expect(violation.message).toBe(`1000 AC(s) have no test coverage: ${ids.join(", ")}`);
    expect(violation.offendingContent).toBe(`Uncovered: ${ids.join(", ")}`);
  });

  it("uneven_sp_distribution names the points of each of forty sprints", () => {
    const rows = Array.from({ length: 40 }, (_, i) => `| Sprint ${i + 1} | 5 SP |`).join("\n");
    const violation = validateSection(rows, "timeline").violations.find((v) => v.rule === "uneven_sp_distribution")!;
    expect(violation.offendingContent).toBe(`Sprint SP values: ${Array(40).fill("5").join(", ")}`);
  });
});
