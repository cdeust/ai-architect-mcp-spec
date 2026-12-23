import { describe, expect, it } from "vitest";
import { SectionTypeSchema } from "@prd-gen/core";
import { itemEnd } from "../claim-definition.js";
import {
  ARCHITECTURE_CLAIM_SECTIONS,
  extractClaims,
  extractClaimsFromDocument,
  identifierWords,
} from "../claim-extractor.js";
import {
  acceptanceProseEvidence,
  extractClaimSpans,
  extractClaimSpansFromDocument,
} from "../claim-spans.js";
import * as verification from "../index.js";

// A case that computes much, in this process, waits for nothing outside it: Vitest's default of 5 s cannot end it and
// would only read how fast the host is (docs/design/no-admitted-failure.md).
const NO_CLOCK = { timeout: 0 };

describe("ARCHITECTURE_CLAIM_SECTIONS", () => {
  // A planning run refuses to start without a panel reviewer when it plans one of these sections (#484): the list
  // must be exactly the sections whose claims can be typed "architecture", or the refusal comes too late or too often.
  it.each(SectionTypeSchema.options)("names %s exactly when its claims can be typed architecture", (section) => {
    const typed = extractClaims(section, "The adapter follows a hexagonal, event-driven design.")
      .some(({ claim_type }) => claim_type === "architecture");
    expect(ARCHITECTURE_CLAIM_SECTIONS.includes(section)).toBe(typed);
  });

  it("is the list the package entry exports, which start_pipeline reads through section-plan", () => {
    expect(verification.ARCHITECTURE_CLAIM_SECTIONS).toBe(ARCHITECTURE_CLAIM_SECTIONS);
  });
});

describe("extractClaims", () => {
  it("extracts FR claims from a requirements section", () => {
    const content = `
| ID | Requirement | Priority |
|----|-------------|----------|
| FR-001 | The system MUST support OAuth login | P0 |
| FR-002 | The system SHOULD log every failed attempt | P1 |
`.trim();
    const claims = extractClaims("requirements", content);
    expect(claims.length).toBeGreaterThanOrEqual(2);
    expect(claims.every((c) => c.claim_type === "fr_traceability")).toBe(true);
    expect(claims.find((c) => c.claim_id === "FR-001")).toBeDefined();
    expect(claims.find((c) => c.claim_id === "FR-002")).toBeDefined();
  });

  it.each([
    ["requirements", "FR", "Functional requirement"],
    ["acceptance_criteria", "AC", "Acceptance criterion"],
  ] as const)("preserves escaped pipes and verbatim evidence in %s tables", (section, prefix, label) => {
    const statement = "Status is `pass | fail | error` and the reason is retained.";
    const row = `| ${prefix}-002 | ${statement.replaceAll("|", "\\|")} | Must | Operator request |`;
    const content = [
      "| ID | Statement | Priority | Source |",
      "| --- | --- | --- | --- |",
      `| ${prefix}-001 | Previous statement. | Must | Neighbor one |`,
      row,
      `| ${prefix}-003 | Next statement. | Must | Neighbor two |`,
    ].join("\n");
    expect(extractClaims(section, content).find((claim) => claim.claim_id === `${prefix}-002`)).toMatchObject({
      text: `${label}: ${statement}`,
      evidence: row,
    });
  });

  it("leaves prose pipes and backslashes alone, while reading only the table statement", () => {
    const content = [
      String.raw`- fr-001: Pass C:\work and \\| literally | continue.`,
      String.raw`| FR-002 | Keep C:\work and \\| plus tail | Not part of the claim |`,
      "| FR-003 |   | A priority is not a statement |",
      String.raw`| FR-004 | End in an escaped \|`,
      "| FR-005 | No closing delimiter",
    ].join("\r\n");
    expect(extractClaims("requirements", content).map(({ claim_id, text, source_section }) =>
      [claim_id, text, source_section],
    )).toEqual([
      ["FR-001", String.raw`Functional requirement: Pass C:\work and \\| literally | continue.`, "requirements"],
      ["FR-002", String.raw`Functional requirement: Keep C:\work and \| plus tail`, "requirements"],
      ["FR-004", "Functional requirement: End in an escaped |", "requirements"],
      ["FR-005", "Functional requirement: No closing delimiter", "requirements"],
    ]);
  });

  it.each([
    ["requirements", "FR"],
    ["acceptance_criteria", "AC"],
  ] as const)("reads definition prefixes without turning inline references into %s claims", (section, prefix) => {
    const content = [
      `${prefix}-001:Plain statement.`,
      `  -${prefix}-002:Indented bullet.`,
      `|${prefix}-003|Compact row.|Metadata|`,
      `\t*  ${prefix.toLowerCase()}-004 — Star bullet.`,
      `  ${prefix}-0005–Indented prose.`,
      `${prefix}-006 - Dash delimiter.`,
      `\u00a0${prefix}-007: Unicode indentation.`,
      `  ${prefix}-08: Not enough digits.`,
      `  ++ ${prefix}-009: Not a definition marker.`,
      `Background discusses ${prefix}-009: not a definition.`,
      `not-${prefix}-010: not a definition either.`,
    ].join("\n");
    expect(extractClaims(section, content).map(({ claim_id }) => claim_id)).toEqual([
      `${prefix}-001`, `${prefix}-002`, `${prefix}-003`, `${prefix}-004`,
      `${prefix}-0005`, `${prefix}-006`, `${prefix}-007`,
    ]);
  });

  it("extracts AC claims with completeness type", () => {
    const content = `
- AC-001: User can log in with valid credentials
- AC-002: Failed login increments retry counter
`.trim();
    const claims = extractClaims("acceptance_criteria", content);
    expect(claims.find((c) => c.claim_id === "AC-001")?.claim_type).toBe(
      "acceptance_criteria_completeness",
    );
  });

  it("extracts NFR latency claims as performance type", () => {
    const content = "p95 < 500ms under nominal load.";
    const claims = extractClaims("performance_requirements", content);
    expect(claims.length).toBeGreaterThan(0);
    expect(claims[0].claim_type).toBe("performance");
    expect(claims[0].claim_id).toMatch(/NFR-LATENCY/);
  });

  it("extracts security claims when keywords are present", () => {
    const content =
      "We use OAuth 2.0 with JWT tokens for authentication, AES-256 at rest.";
    const claims = extractClaims("security_considerations", content);
    expect(claims.length).toBeGreaterThan(0);
    expect(claims.every((c) => c.claim_type === "security")).toBe(true);
  });

  it("returns empty for sections without registered extractors", () => {
    const claims = extractClaims("overview", "Some prose text.");
    expect(claims).toEqual([]);
  });

  it("dedupes claims with duplicate IDs across sections", () => {
    const sections = [
      { type: "requirements" as const, content: "| FR-001 | first | P0 |" },
      { type: "api_specification" as const, content: "| FR-001 | dup | P0 |" },
    ];
    const claims = extractClaimsFromDocument(sections);
    const ids = claims.map((c) => c.claim_id);
    const uniqueIds = new Set(ids);
    expect(ids.length).toBe(uniqueIds.size);
  });

  // Root-cause regression for the AC-009/AC-010 near-miss (claim-tier.ts
  // module doc): a fixed ±2-line window used to bleed a neighboring
  // claim's text into the current claim's evidence when adjacent AC
  // bullets are separated by a single blank line. `snippet()` must now
  // bound the window at the next/previous claim's own start line.
  it("does not leak an adjacent AC bullet's text into this claim's evidence", () => {
    const content = `
AC-008 : Étant donné une jauge dont le remplissage traverse plusieurs paliers, alors chaque cellule pleine est colorée individuellement selon son palier propre.

AC-009 : Étant donné une jauge partiellement remplie, alors elle conserve le caractère OVERLAY existant.

AC-010 : Étant donné le code source, quand on l'inspecte, alors aucune fonction lerp n'est présente.
`.trim();
    const claims = extractClaims("acceptance_criteria", content);
    const ac009 = claims.find((c) => c.claim_id === "AC-009")!;
    expect(ac009).toBeDefined();

    // Neither neighbor's own claim-ID marker nor its distinguishing wording
    // may appear in AC-009's evidence.
    expect(ac009.evidence).not.toContain("AC-008");
    expect(ac009.evidence).not.toContain("AC-010");
    expect(ac009.evidence).not.toContain("colorée individuellement");
    expect(ac009.evidence).not.toContain("aucune fonction lerp");
    expect(ac009.evidence).toContain("AC-009");
    expect(ac009.evidence).toContain("OVERLAY");
  });

  it("bounds requirement evidence at the neighboring FR row (dense table)", () => {
    const content = `
| ID | Requirement |
|----|-------------|
| FR-001 | First requirement, distinct wording alpha. |
| FR-002 | Second requirement, distinct wording beta. |
| FR-003 | Third requirement, distinct wording gamma. |
`.trim();
    const claims = extractClaims("requirements", content);
    const fr002 = claims.find((c) => c.claim_id === "FR-002")!;
    expect(fr002).toBeDefined();
    expect(fr002.evidence).not.toContain("wording alpha");
    expect(fr002.evidence).not.toContain("wording gamma");
    expect(fr002.evidence).toContain("wording beta");
  });

  it("does not extract TEST claims from English prose like 'it tests (' or 'test tests (' while keeping real test functions", () => {
    // e2e-live-6: "it tests (" was read as a test named `tests`, a claim no judge could pass.
    const prose = [
      "The suite is fast: it tests (1) login and (2) logout.",
      "Each unit test tests (a) happy path and (b) error handling.",
      'it("verifies login", () => { expect(true).toBe(true); });',
      'test("verifies logout", () => { expect(true).toBe(true); });',
      "Also ndef test_not_a_keyword() is not a function declaration.",
    ].join("\n");
    expect(extractClaims("testing", prose)).toEqual([]);
    expect(extractClaimSpans("testing", prose)).toEqual([]);

    const real = [
      "func TestLogin(t *testing.T) {}",
      "def test_login():",
      "    assert True",
      "fn test_logout() {}",
      "function testRefresh() {}",
      "def  myTestHelper():",
      "    assert True",
    ].join("\n");
    const ids = ["TEST-001-TestLogin", "TEST-002-test_login", "TEST-003-test_logout", "TEST-004-testRefresh", "TEST-005-myTestHelper"];
    const claims = extractClaims("testing", real);
    expect(claims.map((c) => c.claim_id)).toEqual(ids);
    expect(claims.map((c) => c.text)).toEqual(ids.map((id) => `Test function: ${id.slice(9)}`));
    expect(extractClaimSpans("testing", real).map((s) => s.claim_id)).toEqual(ids);
  });

  it("numbers TEST spans exactly as TEST claims, whatever the spacing or case of the declaration", () => {
    const content = [
      "def test_spaced ():",
      "    assert True",
      "func TestTabbed\t(t *testing.T) {",
      "}",
      "def helper(): pass",
      "function latest() {}",
      "def attestation(): pass",
      "fn contestWinner() {}",
      "func protest() {}",
      "def test(): pass",
      "fn test_last() {}",
    ].join("\n");
    const claimIds = extractClaims("testing", content).map((c) => c.claim_id);
    // `latest`, `attestation`, `contestWinner` and `protest` hold the letters of "test" in a word that is
    // not `test`; a bare `test` is the word itself (pytest collects `def test():`).
    expect(claimIds).toEqual(["TEST-001-test_spaced", "TEST-002-TestTabbed", "TEST-003-test", "TEST-004-test_last"]);
    const spans = extractClaimSpans("testing", content);
    expect(spans.map((s) => s.claim_id)).toEqual(claimIds);
    expect(spans.map((s) => s.span)).toEqual([
      "def test_spaced ():\n    assert True",
      // A declaration that is not a test does not end the test's block.
      "func TestTabbed\t(t *testing.T) {\n}\ndef helper(): pass\nfunction latest() {}\ndef attestation(): pass\n" +
        "fn contestWinner() {}\nfunc protest() {}",
      "def test(): pass",
      "fn test_last() {}",
    ]);
  });

  // Fourth independent review of 2026-12-04 (A2): the name was read as a test only when it opened with
  // `test`/`Test` or held `Test`, which dropped names main read (`login_test`, `TEST_LOGIN`, `def test()`).
  it("reads a name as a test when one of its words is test or tests, in lower, capitalized or upper case", () => {
    const tests = ["test", "test_login", "testRefresh", "TestLogin", "myTestHelper", "login_test", "check_test_login",
      "TEST_LOGIN", "it_works_test", "test1", "XCTestCase", "tests_login", "LoginTests", "HTTPTest",
      // Fifth independent review (B3): the plural in upper case is the upper-case word too.
      "TESTS", "TESTS_LOGIN", "loginTESTS"];
    const others = ["latest", "attestation", "contestWinner", "protest", "testimonial", "testify", "testament",
      "testing_helper", "Contest", "tEST", "TESTs", "TESTING", "helper"];
    const content = [...tests, ...others].map((name) => `def ${name}(): pass`).join("\n");
    const ids = tests.map((name, index) => `TEST-${String(index + 1).padStart(3, "0")}-${name}`);
    expect(extractClaims("testing", content).map((c) => c.claim_id)).toEqual(ids);
    expect(extractClaimSpans("testing", content).map((s) => s.claim_id)).toEqual(ids);
  });

  it("matches the declaration keywords with their case: DEF, Func and FN declare nothing", () => {
    expect(extractClaims("testing", "DEF test_a(): pass\nFunc TestB() {}\nFN test_c() {}")).toEqual([]);
  });

  // B4: the keyword is a whole word; main read `def` in `undef` and `it` in `submit`.
  it("reads a keyword only as a whole word: undef and submit declare nothing", () => {
    expect(extractClaims("testing", "undef test_x(): pass\nsubmit testX() {}")).toEqual([]);
    expect(extractClaimSpans("testing", "undef test_x(): pass\nsubmit testX() {}")).toEqual([]);
  });

  // A3: a declaration split over lines is found by the reader, not by a line; the block before it ends there.
  it("ends a test's block where the next test declaration starts, even one split over lines", () => {
    const content = "def test_a():\n    assert 1\ndef\n  test_b():\n    assert 2";
    expect(extractClaims("testing", content).map((c) => c.claim_id)).toEqual(["TEST-001-test_a", "TEST-002-test_b"]);
    expect(extractClaimSpans("testing", content)).toEqual([
      { claim_id: "TEST-001-test_a", section_type: "testing", span: "def test_a():\n    assert 1" },
      { claim_id: "TEST-002-test_b", section_type: "testing", span: "def\n  test_b():\n    assert 2" },
    ]);
  });

  it("gives the first of two declarations on one line that line as its block, and counts lines across CRLF", () => {
    const content = "intro\r\nfunc testA() {}; func testB() {}\r\n  more\r\n\r\nfunc testC() {}";
    expect(extractClaimSpans("testing", content).map((s) => s.span)).toEqual([
      "func testA() {}; func testB() {}",
      "func testA() {}; func testB() {}\n  more",
      "func testC() {}",
    ]);
  });

  it("reads every test declaration of a line, after a declaration that is not a test", () => {
    const content = "func helper() {}; func testA() {}; func TestB() {}";
    expect(extractClaims("testing", content).map((c) => c.claim_id)).toEqual(["TEST-001-testA", "TEST-002-TestB"]);
    expect(extractClaims("testing", content)[0]!.evidence).toBe("func testA(");
    expect(extractClaimSpans("testing", content).map((s) => s.claim_id)).toEqual(["TEST-001-testA", "TEST-002-TestB"]);
  });

  it.each([
    ["requirements", "FR"],
    ["api_specification", "FR"],
    ["acceptance_criteria", "AC"],
  ] as const)("uses the same definition grammar for claims and revision spans in %s", (section, id) => {
    const inline = `  * ${id}-001: | is the export separator.`;
    const follow = "    Show it in the first column.";
    const nested = `    - ${id}-002 — An independent definition.`;
    const table = `${id}-003 | Show pass \\| fail | Must | provenance |`;
    const emptyTable = `| ${id}-004 |   | metadata is not a statement |`;
    const emptyProse = `- ${id}-005:   `;
    const barePipe = `${id}-006: |`;
    const leadingPipe = `| ${id}-007: A colon still starts prose.`;
    const continued = "  Validation uses git diff.";
    const content = [inline, follow, nested, table, "  Not part of a row.", emptyTable, emptyProse,
      barePipe, leadingPipe, continued].join("\r\n");
    expect(extractClaims(section, content).map(({ claim_id }) => claim_id)).toEqual([
      `${id}-001`, `${id}-002`, `${id}-003`, `${id}-006`, `${id}-007`,
    ]);
    expect(extractClaimSpans(section, content)).toEqual([
      { claim_id: `${id}-001`, section_type: section, span: [inline, follow].join("\n") },
      { claim_id: `${id}-002`, section_type: section, span: nested },
      { claim_id: `${id}-003`, section_type: section, span: table },
      { claim_id: `${id}-006`, section_type: section, span: barePipe },
      { claim_id: `${id}-007`, section_type: section, span: [leadingPipe, continued].join("\n") },
    ]);
  });

  it("returns no prose evidence for a table criterion or an absent criterion", () => {
    const table = "| AC-008 | Explain the warning | audit via grep |";
    const prose = "- AC-009: Verify the warning.\n  Compare the fixture with git diff.";
    const document = [table, prose].join("\n");
    expect(acceptanceProseEvidence(document, "AC-008")).toEqual([]);
    expect(acceptanceProseEvidence(document, "AC-009")).toEqual([prose]);
    expect(acceptanceProseEvidence(document, "AC-010")).toEqual([]);
  });

  it("extractClaimSpans returns full source spans across all claim kinds and preserves duplicate IDs", () => {
    // Table row preserves every cell (even indented, without swallowing indented line below); api_specification uses FR_LINE_RE; empty text skipped
    const table = "| ID | Requirement | Priority |\n|---|---|---|\n  | FR-001 | Keep commit | Must |\n    indented after table\n- FR-002:   ";
    expect(extractClaimSpans("requirements", table)).toEqual([
      { claim_id: "FR-001", section_type: "requirements", span: "  | FR-001 | Keep commit | Must |" },
    ]);
    expect(extractClaimSpans("api_specification", "- fr-003: GET /health")).toEqual([
      { claim_id: "FR-003", section_type: "api_specification", span: "- fr-003: GET /health" },
    ]);

    // Multi-line bullet includes indented continuation lines, stops at whitespace-only blank line, indented heading (<=3 spaces), or sibling
    const multi = "  - AC-001: First\n    - Given x\n      \n    - After blank\n  - AC-002: Sibling\n   ## Indented heading\n  - AC-001: Duplicate";
    expect(extractClaimSpans("acceptance_criteria", multi)).toEqual([
      { claim_id: "AC-001", section_type: "acceptance_criteria", span: "  - AC-001: First\n    - Given x" },
      { claim_id: "AC-002", section_type: "acceptance_criteria", span: "  - AC-002: Sibling" },
      { claim_id: "AC-001", section_type: "acceptance_criteria", span: "  - AC-001: Duplicate" },
    ]);

    // Security: prose (with whitespace-only break, hyphenated prose, single-char word, -prefixed word, indented fence),
    // indented list item with sub-bullet, table row without trailing pipe followed by prose
    const sec = [
      "## Auth",
      "Earlier paragraph",
      "   ",
      "Intro - line",
      "A note about authentication",
      "-dash continuation |",
      "  ```python",
      "PII stays local.",
      "  ```",
      "  - Every token is rotated.",
      "    - daily.",
      "  - Another item",
      "  | TLS | required",
      "Prose after table",
    ].join("\n");
    expect(extractClaimSpans("security_considerations", sec)).toEqual([
      { claim_id: "SEC-01-AUTHENTICATION", section_type: "security_considerations", span: "Intro - line\nA note about authentication\n-dash continuation |" },
      { claim_id: "SEC-02-PII", section_type: "security_considerations", span: "PII stays local." },
      { claim_id: "SEC-03-TLS", section_type: "security_considerations", span: "  | TLS | required" },
      { claim_id: "SEC-04-TOKEN", section_type: "security_considerations", span: "  - Every token is rotated.\n    - daily." },
    ]);

    const arch = "The module follows ports and adapters.\n\nState changes are event-driven.";
    expect(extractClaimSpans("technical_specification", arch)).toEqual([
      { claim_id: "ARCH-PORTS-AND-ADAPTERS", section_type: "technical_specification", span: "The module follows ports and adapters." },
      { claim_id: "ARCH-EVENT-DRIVEN", section_type: "technical_specification", span: "State changes are event-driven." },
    ]);

    const perf = "Lookup: p95 < 200ms.\n\nExport: p95 < 900ms.";
    expect(extractClaimSpans("performance_requirements", perf)).toEqual([
      { claim_id: "NFR-LATENCY-01", section_type: "performance_requirements", span: "Lookup: p95 < 200ms." },
      { claim_id: "NFR-LATENCY-02", section_type: "performance_requirements", span: "Export: p95 < 900ms." },
    ]);

    expect(extractClaimSpans("user_stories", "Total: 13 sp\n\nTotal: 5 sp")).toEqual([
      { claim_id: "SP-TOTAL-01", section_type: "user_stories", span: "Total: 13 sp" },
      { claim_id: "SP-TOTAL-02", section_type: "user_stories", span: "Total: 5 sp" },
    ]);
    expect(extractClaimSpans("timeline", "Total: 8 sp")).toEqual([
      { claim_id: "SP-TOTAL-01", section_type: "timeline", span: "Total: 8 sp" },
    ]);

    // DDL multi-line statement (with multiple spaces between keywords) and unterminated DDL
    const ddl = "CREATE  TABLE  receipts (\n  id uuid\n);\n\nCREATE TABLE entries (id uuid);\n\nCREATE TABLE dangling (id uuid)";
    expect(extractClaimSpans("data_model", ddl)).toEqual([
      { claim_id: "DDL-01-RECEIPTS", section_type: "data_model", span: "CREATE  TABLE  receipts (\n  id uuid\n);" },
      { claim_id: "DDL-02-ENTRIES", section_type: "data_model", span: "CREATE TABLE entries (id uuid);" },
    ]);

    // Test functions: stops at whitespace-only blank line, fence, heading, or next test function (testing & test_code)
    // Non-test helper functions are ignored and do not terminate a test block.
    const tests = "```python\ndef test_a():\n    def helper():\n        return 1\ndef  test_b():\n    assert 2\n  ```\n## Heading\ndef test_c():\n    assert 3\n   \n    after_blank()\ndef test_d():\n    assert 4\n## After";
    expect(extractClaimSpans("testing", tests)).toEqual([
      { claim_id: "TEST-001-test_a", section_type: "testing", span: "def test_a():\n    def helper():\n        return 1" },
      { claim_id: "TEST-002-test_b", section_type: "testing", span: "def  test_b():\n    assert 2" },
      { claim_id: "TEST-003-test_c", section_type: "testing", span: "def test_c():\n    assert 3" },
      { claim_id: "TEST-004-test_d", section_type: "testing", span: "def test_d():\n    assert 4" },
    ]);
    expect(extractClaimSpans("test_code", "def test_long_function_name_exceeding_thirty_two_chars_total():\n    assert 1")).toEqual([
      { claim_id: "TEST-001-test_long_function_name_exceedin", section_type: "test_code", span: "def test_long_function_name_exceeding_thirty_two_chars_total():\n    assert 1" },
    ]);

    // FR/AC edge forms: bare IDs, compact bullets, mid-line non-matches, empty bodies, suffix-junk IDs
    expect(
      extractClaimSpans("requirements", "FR-001:x\n-FR-002: y\nprose FR-003: ignored\nFR-004:   \nFR-005x: bad"),
    ).toEqual([
      { claim_id: "FR-001", section_type: "requirements", span: "FR-001:x" },
      { claim_id: "FR-002", section_type: "requirements", span: "-FR-002: y" },
    ]);
    expect(
      extractClaimSpans("acceptance_criteria", "AC-001:x\n-AC-002: y\nprose AC-003: ignored\nAC-004:   \nAC-005x: bad"),
    ).toEqual([
      { claim_id: "AC-001", section_type: "acceptance_criteria", span: "AC-001:x" },
      { claim_id: "AC-002", section_type: "acceptance_criteria", span: "-AC-002: y" },
    ]);

    // Risks & document-level helper (indented bullet, non-bullet with dash+keyword, bullet without keyword)
    const doc = extractClaimSpansFromDocument([
      { type: "risks", content: "  - Risk of crash.\n- Benign note.\nProse - risk mid-line.\n- Risk of full disk." },
      { type: "overview", content: "No claims here." },
    ]);
    expect(doc).toEqual([
      { claim_id: "RISK-01", section_type: "risks", span: "  - Risk of crash." },
      { claim_id: "RISK-02", section_type: "risks", span: "- Risk of full disk." },
    ]);
  });

  // snippet(): a claim line that is a whole line of the section gets the window around it, found
  // whatever the indentation; a match inside a line is its own evidence.
  it("gives a whole-line claim the window of lines around it, and a match inside a line the match alone", () => {
    const ac = [
      "Intro.",
      "Acceptance criteria for login:",
      "  - AC-001: The user signs in with a password",
      "    within three attempts",
      "Notes follow.",
      "Unrelated tail.",
    ].join("\n");
    expect(extractClaims("acceptance_criteria", ac)).toEqual([
      {
        claim_id: "AC-001",
        claim_type: "acceptance_criteria_completeness",
        text: "Acceptance criterion: The user signs in with a password",
        evidence: ac.split("\n").slice(0, 5).join("\n"),
        source_section: "acceptance_criteria",
      },
    ]);
    const nfr = "Targets for the login service:\nLatency: p99 < 200ms under load";
    expect(extractClaims("performance_requirements", nfr).map((c) => c.evidence)).toEqual(["p99 < 200ms"]);
  });

  it("gives a claim its whole item, however many lines it takes, and nothing of the next one", () => {
    const steps = Array.from({ length: 200 }, (_, i) => `    step ${i + 1} is checked`);
    const criterion = ["- AC-001: The import holds when:", ...steps];
    const content = [...criterion, "- AC-002: The export holds."].join("\n");
    expect(extractClaims("acceptance_criteria", content).map(({ evidence }) => evidence)).toEqual([
      criterion.join("\n"), content.split("\n").slice(-3).join("\n"),
    ]);
    // A row of a table ends with its line: two lines of context, no more.
    const table = ["| FR-001 | Save | P0 |", "  a", "  b", "  c"].join("\n");
    expect(extractClaims("requirements", table).map(({ evidence }) => evidence)).toEqual([table.split("\n").slice(0, 3).join("\n")]);
  });

  it("gives a security claim its whole paragraph, the last of a section included", () => {
    const paragraph = `Encryption covers ${"each field of a record, ".repeat(100)}and the backups.`;
    const evidence = (content: string) => extractClaims("security_considerations", content).map((c) => c.evidence);
    expect(evidence(`Intro.\n\n${paragraph}`)).toEqual([paragraph]);
    expect(evidence(`Intro.\n\n${paragraph}\n\nOutro.`)).toEqual([paragraph]);
  });

  it("extracts a thousand criteria as a thousand claims", () => {
    const content = Array.from({ length: 1_000 }, (_, i) => `- AC-${1_000 + i}: case ${i}`).join("\n");
    expect(extractClaims("acceptance_criteria", content).map((c) => c.claim_id)).toEqual(Array.from({ length: 1_000 }, (_, i) => `AC-${1_000 + i}`));
  });

  // A declaration whose line ends at its `(` (the arguments on the next lines) is a line of the section:
  // its evidence is the window of 2 lines before and 4 after it, found whatever the indentation.
  it("gives a test declaration that is a whole line the window of lines around it", () => {
    const content = [
      "class TestLogin:",
      '    """Login flows."""',
      "    def test_login(",
      "        client,",
      "    ):",
      "        assert client.login()",
      "        assert client.session",
      "    # after the window",
    ].join("\n");
    expect(extractClaims("testing", content)).toEqual([
      {
        claim_id: "TEST-001-test_login",
        claim_type: "test_coverage",
        text: "Test function: test_login",
        evidence: content.split("\n").slice(0, 7).join("\n"),
        source_section: "testing",
      },
    ]);
  });

  it("finds a declaration line repeated in a section at its first occurrence", () => {
    const content = [
      "class TestUsers:",
      "    def test_create(",
      "        users,",
      "    ):",
      "        assert users.create()",
      "",
      "class TestGroups:",
      "    def test_create(",
      "        groups,",
      "    ):",
      "        assert groups.create()",
    ].join("\n");
    expect(extractClaims("testing", content)[0]!.evidence).toBe(content.split("\n").slice(0, 6).join("\n"));
  });
});

describe("itemEnd", () => {
  it.each([
    ["a heading of any level, up to three spaces in", "- AC-001: First\n  - Given x\n   ## Next", 2],
    ["no line that only begins with a number sign", "- AC-001: First\n  #42 tells why\n  - Given x", 3],
    ["no line that holds a number sign", "- AC-001: First\n  see issue # 42\n  - Given x", 3],
  ])("ends an item at %s", (_, text, end) => expect(itemEnd(text.split("\n"), 0)).toBe(end));
});

describe("identifierWords", () => {
  // The pattern identifierWords replaced (CodeQL js/polynomial-redos), kept here as the oracle of its words.
  const FORMER_WORD_RE = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g;

  it("cuts every name of up to 6 characters over A, B, a, b, 1, _ and é into the words the former pattern gave", NO_CLOCK, () => {
    const alphabet = ["A", "B", "a", "b", "1", "_", "é"];
    let names = [""];
    let compared = 0;
    for (let length = 1; length <= 6; length += 1) {
      names = names.flatMap((prefix) => alphabet.map((c) => prefix + c));
      for (const name of names) {
        expect(identifierWords(name), name).toEqual(name.match(FORMER_WORD_RE) ?? []);
        compared += 1;
      }
    }
    expect(compared).toBe(137_256);
  });

  it("reads every character of code 0 to 255 as the former pattern did, alone and beside capitals and lower-case letters", () => {
    for (let code = 0; code <= 255; code += 1) {
      const c = String.fromCharCode(code);
      for (const name of [c, `${c}a`, `A${c}a`, `AA${c}`, `${c}Aa`, `a${c}${c}`, `1${c}1`]) {
        expect(identifierWords(name), JSON.stringify(name)).toEqual(name.match(FORMER_WORD_RE) ?? []);
      }
    }
  });

  it("gives the last capital of a run to the lower-case word after it", () => {
    expect(identifierWords("XCTestCase2_login")).toEqual(["XC", "Test", "Case", "2", "login"]);
    expect(identifierWords("ATest")).toEqual(["A", "Test"]);
    expect(identifierWords("TESTS")).toEqual(["TESTS"]);
  });
});
