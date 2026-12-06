import { describe, expect, it } from "vitest";
import { extractClaims } from "../claim-extractor.js";
import { extractClaimSpans } from "../claim-spans.js";

describe("DDL claims and revision provenance", () => {
  it("recognizes the five standalone headers, preserves case, and freezes the whole source line", () => {
    const first = '  cReAtE\tTaBlE  t_Order1 (message text DEFAULT \'CREATE TYPE in_a_string\');';
    const shared = 'CREATE TYPE Status;create Enum E2;';
    const last = '  (id); -- index';
    const section = [
      "## Schema", "RECREATE TABLE not_a_statement;", "CREATEpolicy X;", "CREATE TABLEwithout_space;",
      first, shared, "", "create", " INDEX I_x", last, "CREATE VIEW V3 AS SELECT 1;",
      "CREATE TABLE not_finished",
    ].join("\r\n");
    const statements = [
      ["01-T_ORDER1", "t_Order1", first.trim(), first],
      ["02-STATUS", "Status", "CREATE TYPE Status;", shared],
      ["03-E2", "E2", "create Enum E2;", shared],
      ["04-I_X", "I_x", "create\r\n INDEX I_x\r\n  (id);", ["create"," INDEX I_x",last].join("\n")],
      ["05-V3", "V3", "CREATE VIEW V3 AS SELECT 1;", "CREATE VIEW V3 AS SELECT 1;"],
    ];
    expect(extractClaims("data_model", section)).toEqual(statements.map(([id, name, evidence]) => ({
      claim_id: "DDL-" + id, claim_type: "data_model", source_section: "data_model", text: "Schema definition: " + name, evidence,
    })));
    expect(extractClaimSpans("data_model", section)).toEqual(statements.map(([id,,, span]) => ({
      claim_id: "DDL-" + id, section_type: "data_model", span,
    })));
  });

  it("keeps the existing first-semicolon heuristic and limits only claim evidence to 600 UTF-16 code units", () => {
    const statement = "CREATE VIEW catalog AS SELECT '" + "☘️".repeat(300) + "';";
    const withPrefix = "  " + statement;
    const quoted = "CREATE TABLE note (s TEXT DEFAULT 'x;y');";
    const content = withPrefix + "\n" + quoted;
    const claims = extractClaims("data_model", content);
    expect(claims.map(c => c.evidence)).toEqual([statement.slice(0, 600), "CREATE TABLE note (s TEXT DEFAULT 'x;"]);
    expect(extractClaimSpans("data_model", content).map(s => s.span)).toEqual([withPrefix, quoted]);
  });
});
