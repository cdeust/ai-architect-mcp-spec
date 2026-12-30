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

  it("gives the whole statement as evidence, up to its first semicolon", () => {
    const statement = "CREATE VIEW catalog AS SELECT '" + "☘️".repeat(30_000) + "';";
    const withPrefix = "  " + statement;
    const quoted = "CREATE TABLE note (s TEXT DEFAULT 'x;y');";
    const content = withPrefix + "\n" + quoted;
    const claims = extractClaims("data_model", content);
    expect(claims.map(c => c.evidence)).toEqual([statement, "CREATE TABLE note (s TEXT DEFAULT 'x;"]);
    expect(extractClaimSpans("data_model", content).map(s => s.span)).toEqual([withPrefix, quoted]);
  });

  const names = (content: string) => {
    const read = extractClaims("data_model", content).map(({ claim_id, text }) => [claim_id, text.replace("Schema definition: ", "")]);
    expect(extractClaimSpans("data_model", content).map(({ claim_id }) => claim_id)).toEqual(read.map(([id]) => id));
    return read;
  };

  it.each([
    "The change has no CREATE TABLE and no migration; the store is unchanged.",
    "The change has no\nCREATE TABLE and no migration; the store is unchanged.",
    "CREATE TABLE statements as described in the runbook are out of scope;",
    "CREATE INDEX statements on large tables lock their writes; none is added.",
    "CREATE VIEW permission is not granted; CREATE TYPE is not used;",
    "The CREATE TABLE statement (see the runbook) is run by hand; nothing else is.",
    "There is no CREATE TYPE here;", "Neither INSERT, CREATE TABLE x (id int);", "The text 'CREATE TABLE x (id int);' is refused.",
    "Créé CREATE TABLE x (id int);", "MY_CREATE TABLE x (id int);", "no\tCREATE TABLE x (id int);", "The text \"CREATE TABLE x (id int);\" is refused.",
    "The text ‘CREATE TABLE x (id int);’ is refused.", "The text “CREATE TABLE x (id int);” is refused.", "Le texte «\u00a0CREATE TABLE x (id int);\u00a0» est refusé.",
    "CREATE TABLE statements of users are out of scope;", "CREATE VIEW names as selected by the team;", "step 2 CREATE TABLE x (id int);",
    "CREATE TABLE of contents;", "CREATE TABLE;", "`CREATE TABLE` `users` (id);", "CREATE TABLE users is planned; not written.",
  ])("reads no declaration in the sentence %j", (content) => {
    expect(names(content)).toEqual([]);
  });

  it("reads the declaration that follows a sentence about declarations, before the same semicolon", () => {
    const table = "CREATE TABLE users (id uuid);";
    const content = `No CREATE TABLE and no index existed.\n\n${table}`;
    expect(names(content)).toEqual([["DDL-01-USERS", "users"]]);
    expect(extractClaims("data_model", content)[0]!.evidence).toBe(table);
    expect(extractClaimSpans("data_model", content)[0]!.span).toBe(table);
  });

  it.each([
    ["CREATE TABLE IF NOT EXISTS users (id uuid);", "users", "USERS"],
    ["CREATE TABLE public.users (id uuid);", "public.users", "PUBLIC_USERS"],
    ["CREATE TABLE \"public\" . \"User Accounts\"(id uuid);", "public.User Accounts", "PUBLIC_USER_ACCOUNTS"],
    ["CREATE TABLE `users` (id int);", "users", "USERS"],
    ["CREATE TABLE \"a . b\".c (id int);", "a . b.c", "A_B_C"],
    ["CREATE TABLE [dbo].[users] (id int);", "dbo.users", "DBO_USERS"],
    ["CREATE TABLE événements (id int);", "événements", "ÉVÉNEMENTS"],
    ["CREATE UNLOGGED TABLE cache (id int);", "cache", "CACHE"],
    ["CREATE GLOBAL TEMPORARY TABLE t1 (id int);", "t1", "T1"],
    ["CREATE LOCAL TEMP TABLE t2 (id int);", "t2", "T2"],
    ["CREATE FOREIGN TABLE f1 (id int) SERVER s;", "f1", "F1"],
    ["CREATE VIRTUAL TABLE docs USING fts5(body);", "docs", "DOCS"],
    ["CREATE TABLE recent AS SELECT 1;", "recent", "RECENT"],
    ["CREATE TABLE recent AS (SELECT 1);", "recent", "RECENT"],
    ["CREATE TABLE recent AS WITH a AS (SELECT 1) SELECT * FROM a;", "recent", "RECENT"],
    ["CREATE TABLE pairs AS VALUES (1);", "pairs", "PAIRS"],
    ["CREATE TABLE copy AS TABLE users;", "copy", "COPY"],
    ["CREATE TABLE logs_1 PARTITION OF logs FOR VALUES IN (1);", "logs_1", "LOGS_1"],
    ["CREATE TABLE people OF person (PRIMARY KEY (id));", "people", "PEOPLE"],
    ["CREATE TABLE people OF person;", "people", "PEOPLE"],
    ["CREATE TABLE copy LIKE users;", "copy", "COPY"],
    ["CREATE TYPE status AS ENUM ('a');", "status", "STATUS"],
    ["CREATE TYPE pair AS (a int, b int);", "pair", "PAIR"],
    ["CREATE TYPE span AS RANGE (subtype = float8);", "span", "SPAN"],
    ["CREATE TYPE address (street text);", "address", "ADDRESS"],
    ["CREATE ENUM status ('a', 'b');", "status", "STATUS"],
    ["CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS u1 ON ONLY public.users USING btree (email);", "u1", "U1"],
    ["CREATE INDEX i1 ON users(email);", "i1", "I1"],
    ["CREATE INDEX ON users (email);", "users", "USERS"],
    ["CREATE OR REPLACE VIEW v1 (a) AS SELECT 1;", "v1", "V1"],
    ["CREATE MATERIALIZED VIEW v2 WITH (fillfactor = 70) AS SELECT 1;", "v2", "V2"],
    ["CREATE RECURSIVE VIEW v3 (n) AS VALUES (1);", "v3", "V3"],
    ["CREATE VIEW IF NOT EXISTS v4 AS SELECT 1;", "v4", "V4"],
    ["CREATE TABLE \"-\" (id int);", "-", "_"],
  ])("reads the declaration %j", (statement, name, id) => {
    expect(names(statement)).toEqual([[`DDL-01-${id}`, name]]);
    expect(extractClaims("data_model", statement)[0]!.evidence).toBe(statement);
  });

  it.each(["- ", "1. ", "> ", "| ", "Migration: ", "Add `", "BEGIN; ", "\t  "])("reads a declaration after %j", (before) => {
    expect(names(before + "CREATE TABLE users (id uuid);")).toEqual([["DDL-01-USERS", "users"]]);
  });

  it("reads no declaration inside another, nor one without an end", () => {
    expect(names("CREATE TABLE a (id int)\n\nCREATE TABLE b (id int);\nCREATE TABLE c (id int);\nCREATE TABLE d (id int)"))
      .toEqual([["DDL-01-A", "a"], ["DDL-02-C", "c"]]);
  });
});
