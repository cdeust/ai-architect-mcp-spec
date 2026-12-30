/**
 * What a judge is shown of a claim: all that the section that carries it
 * holds, whole. On the Defines of five real runs (2026-12-30), 27 of 70
 * security claims were judged on a heading alone ("### Secrets handling"),
 * and each performance, story point and architecture claim on the words that
 * made it ("p95 ≤ 5 ms", "hexagonal").
 */
import { describe, expect, it } from "vitest";
import { lineLocator } from "../claim-evidence.js";
import { extractClaims, extractClaimsFromDocument } from "../claim-extractor.js";
import { classifyClaimTier } from "../claim-tier.js";

const evidence = (...of: Parameters<typeof extractClaims>) =>
  Object.fromEntries(extractClaims(...of).map((claim) => [claim.claim_id, claim.evidence]));

describe("a claim made by a word is judged on the section that holds the word", () => {
  const PROSE = "x".repeat(30_000);
  it.each([
    ["security_considerations", "SEC-01-SECRETS", "Secrets handling", "The vault holds them."],
    ["technical_specification", "ARCH-HEXAGONAL", "Structure", "The service is hexagonal, with one port."],
    ["performance_requirements", "NFR-LATENCY-01", "Targets", "A read has p95 < 20 ms under load."],
    ["user_stories", "SP-TOTAL-01", "Estimate", "Total: 8 SP for the stories above."],
    ["timeline", "SP-TOTAL-01", "Estimate", "Total: 8 SP for the stories above."],
  ] as const)("%s: %s", (type, id, title, line) => {
    const section = [`### ${title}`, "", PROSE, "", line, "", "- the last item"].join("\n");
    const around = (eol: string) => ["## The part", "", "### Before", "", "One line.", "", ...section.split("\n"), "", "### After", "", "Another."].join(eol);
    expect(evidence(type, around("\n"))).toEqual({ [id]: section + "\n" });
    expect(evidence(type, around("\r\n"))).toEqual({ [id]: section + "\n" });
    expect(evidence(type, section)).toEqual({ [id]: section });
  });

  it("holds the sections under it, up to a heading of its level or above", () => {
    const own = "### Tokens\n\n#### Rotation\n\nEach day.\n\n##### Exception\n\nNone.\n\n#### Storage\n\nIn memory.\n";
    for (const next of ["### Next", "## Next", "# Next"]) {
      expect(evidence("security_considerations", `## Part\n\n${own}\n${next}\n\nOther.`)).toEqual({ "SEC-01-TOKEN": own });
    }
  });

  it("gives the innermost section of the word, and the whole text to a word no heading precedes", () => {
    const text = "Read by session.\n\n## A\n\n### B\n\nOne token.\n\n### C\n\nEnd.";
    expect(evidence("security_considerations", text)).toEqual({ "SEC-01-TOKEN": "### B\n\nOne token.\n", "SEC-02-SESSION": text });
  });

  it("reads no heading inside a fenced block, and none without a space, past six marks or three blanks", () => {
    const text = ["   ## Tokens", "```sh", "# install", "~~~", "```", "#hash", "####### seven", "    # code", "Rotated.", "\t# tab"].join("\n");
    expect(evidence("security_considerations", text)["SEC-02-TOKEN"]).toBe(text);
    expect(evidence("security_considerations", "# a\n   ## b\ntoken\n   ## c")).toEqual({ "SEC-01-TOKEN": "   ## b\ntoken" });
    expect(evidence("security_considerations", "# a\n####### b\n    # c\ntoken")).toEqual({ "SEC-01-TOKEN": "# a\n####### b\n    # c\ntoken" });
    expect(evidence("security_considerations", "```\ntoken\n# a\n```\n# b\nend")).toEqual({ "SEC-01-TOKEN": "```\ntoken\n# a\n```\n# b\nend" });
    expect(evidence("security_considerations", "# a\n```\n# token\n```\n# b\nend")).toEqual({ "SEC-01-TOKEN": "# a\n```\n# token\n```" });
  });

  it("is not sent to a rule for a word its section holds beside it", () => {
    const beside = "We time each call and grep the log, then diff the sha256.";
    for (const [type, line] of [["performance_requirements", "p95 < 20 ms"], ["user_stories", "Total: 8 SP"]] as const) {
      expect(extractClaims(type, `### S\n${beside}\n${line}`).map(classifyClaimTier)).toEqual(["subjective"]);
    }
    expect(extractClaims("testing", `def test_a():\n    # ${beside}`).map(classifyClaimTier)).toEqual(["subjective"]);
  });
});

describe("a claim that is an item is judged on the whole item", () => {
  const body = Array.from({ length: 40 }, (_, i) => `  And line ${i}`);
  it.each([
    ["requirements", "FR-001", "FR-002", "- FR-001: a", "- FR-002: b"],
    ["api_specification", "FR-001", "FR-002", "FR-001: a", "FR-002: b"],
    ["acceptance_criteria", "AC-001", "AC-002", "- AC-001: a", "- AC-002: b"],
    ["risks", "RISK-01", "RISK-02", "- A risk a", "- A risk b"],
    ["testing", "TEST-001-test_a", "TEST-002-test_b", "def test_a(): return 1", "def test_b(): return 2"],
    ["test_code", "TEST-001-test_a", "TEST-002-test_b", "def test_a(", "def test_b("],
  ] as const)("%s: all its lines, and none of its neighbour", (type, first, second, a, b) => {
    const text = ["## Part", "Intro.", "", a, ...body, "", "  More.", b, ...body, "", "Last.", "### Next", "Other."].join("\n");
    expect(evidence(type, text)).toEqual({
      [first]: ["Intro.", "", a, ...body, "", "  More."].join("\n"),
      [second]: [b, ...body, "", "Last."].join("\n"),
    });
    expect(evidence(type, text.replaceAll("\n", "\r\n"))).toEqual(evidence(type, text));
  });

  it.each([
    ["requirements", "- FR-001: a", "fr_traceability"], ["acceptance_criteria", "- AC-001: a", "acceptance_criteria_completeness"],
    ["risks", "- A risk a", "risk"], ["testing", "def test_a():", "test_coverage"],
  ] as const)("%s: %s makes a claim of type %s", (type, line, claim_type) => {
    expect(extractClaims(type, line).map((claim) => claim.claim_type)).toEqual([claim_type]);
  });

  it("gives the first row of a table its header, and the first item after a heading what stands between", () => {
    const text = "| ID | What |\n|---|---|\n| FR-001 | a |\n| FR-002 | b |\n\n### More\n\nWhy.\n- FR-003: c";
    expect(evidence("requirements", text)).toEqual({
      "FR-001": "| ID | What |\n|---|---|\n| FR-001 | a |", "FR-002": "| FR-002 | b |\n", "FR-003": "\nWhy.\n- FR-003: c",
    });
  });

  it("finds a repeated declaration where it stands, and two on one line on that line", () => {
    expect(evidence("testing", "def test_a(\n  x\ndef test_a(\n  y")).toEqual({ "TEST-001-test_a": "def test_a(\n  x", "TEST-002-test_a": "def test_a(\n  y" });
    expect(evidence("testing", "def test_a(): 1; def test_b(): 2\n  z"))
      .toEqual({ "TEST-001-test_a": "def test_a(): 1; def test_b(): 2\n  z", "TEST-002-test_b": "def test_a(): 1; def test_b(): 2\n  z" });
  });

  it("does not end an item at a comment of its code", () => {
    const test = "def test_a():\n# arrange\n    pass";
    expect(evidence("testing", "```python\n" + test + "\n```")).toEqual({ "TEST-001-test_a": "```python\n" + test + "\n```" });
  });
});

describe("a schema claim is judged on its whole statement", () => {
  it.each([
    ["a line comment", "CREATE TABLE t (\n  a int, -- one; per user's day\n  b int\n);"],
    ["a block comment", "CREATE TABLE t (\n  a int, /* one;\n two; */ b int /**/\n);"],
    ["a string", "CREATE TABLE t (a text DEFAULT 'x;y''z;', b int);"],
    ["a quoted name", 'CREATE TABLE t ("a;b" int, c int);'],
  ])("%s that holds a semicolon does not end it", (_, statement) => {
    expect(evidence("data_model", `${statement}\nCREATE TYPE u AS ENUM ('a');`))
      .toEqual({ "DDL-01-T": statement, "DDL-02-U": "CREATE TYPE u AS ENUM ('a');" });
  });

  it("ends at the first semicolon when a quote is never closed, or a comment", () => {
    expect(evidence("data_model", "CREATE TABLE t (a int, user's int); end")).toEqual({ "DDL-01-T": "CREATE TABLE t (a int, user's int);" });
    for (const mark of ["'", '"']) {
      expect(evidence("data_model", `CREATE TABLE t (a int, user${mark}s int); end\nof user${mark}s; end`)).toEqual({ "DDL-01-T": `CREATE TABLE t (a int, user${mark}s int);` });
    }
    expect(evidence("data_model", "CREATE TABLE t (a int /* never ); end")).toEqual({ "DDL-01-T": "CREATE TABLE t (a int /* never );" });
  });
});

it("numbers the line of an offset as a split does, a line break in the line it ends", () => {
  expect([0, 1, 2, 3, 4, 5, 6].map(lineLocator("a\r\n\nb\n"))).toEqual([0, 0, 0, 1, 2, 2, 3]);
});

it("states a risk without the blanks around it", () => {
  expect(extractClaims("risks", " -  A risk a \t").map(({ text }) => text)).toEqual(["A risk a"]);
});

it("keeps one text for all the claims of a section", () => {
  const targets = Array.from({ length: 50 }, (_, i) => `- p95 < ${i + 1} ms`).join("\n");
  const claims = extractClaimsFromDocument([{ type: "performance_requirements", content: `### Targets\n${targets}` }]);
  expect(claims).toHaveLength(50);
  expect(new Set(claims.map((claim) => claim.evidence))).toEqual(new Set([`### Targets\n${targets}`]));
});
