/** The declarations of a schema, found wherever they stand but in a sentence that declares nothing; the claims made of them are tested in @prd-gen/verification. */
import { describe, expect, it } from "vitest";
import { dataModelStatements } from "../index.js";

const read = (content: string) => Array.from(dataModelStatements(content), ({ id, name, start, end }) => [id, name, content.slice(start, end)]);
const names = (content: string) => read(content).map(([id, name]) => [id, name]);

describe("dataModelStatements", () => {
  it.each([
    "The change has no CREATE TABLE and no migration; the store is unchanged.",
    "The change has no\nCREATE TABLE and no migration; the store is unchanged.",
    "CREATE TABLE statements as described in the runbook are out of scope;",
    "CREATE INDEX statements on large tables lock their writes; none is added.",
    "CREATE VIEW permission is not granted; CREATE TYPE is not used;",
    "There is no CREATE TYPE here;", "MY_CREATE TABLE x (id int);",
    "CREATE TABLE statements of users are out of scope;", "CREATE VIEW names as selected by the team;",
    "CREATE TABLE of contents;", "CREATE TABLE;", "`CREATE TABLE` `users` (id);", "CREATE TABLE users is planned; not written.",
    "Both `a` and `b`, no CREATE TABLE and no migration;", "```sql\nSELECT 1;\n```\nNo CREATE TABLE and no migration;",
    "No CREATE TABLE and /* two */ no migration;", "\"No CREATE TABLE and no migration.\" No CREATE TYPE either;", "No CREATE TABLE and no \"CREATE TYPE\" either;", "No CREATE TABLE and no CREATE TYPE /* CREATE */ either;",
    "A stray ` here.\n\nNo CREATE TABLE and no migration; another ` there.",
  ])("reads no declaration in the sentence %j", (content) => {
    expect(names(content)).toEqual([]);
  });

  it.each([
    "Neither INSERT, @", "The text '@' is refused.", "The text \"@\" is refused.", "The text “@” is refused.", "Le texte «\u00a0@\u00a0» est refusé.",
    "Créé @", "step 2 @", "The migration runs @", "- users, @", "op.execute(\"@\")", "EXECUTE '@';", "-- @", "/* @ */", "- users -- @",
  ])("reads the declaration that stands at the @ of %j", (around) => {
    for (const content of [around, `\`\`\`sql\n${around}\n\`\`\``]) {
      expect(read(content.replace("@", "CREATE TABLE users (id int);")).map(([, name, text]) => [name, text]).at(-1), content)
        .toEqual(["users", "CREATE TABLE users (id int);"]);
    }
  });

  it.each([
    ["CREATE TYPE money FROM decimal;", "money"], ["CREATE TYPE addr AS TABLE (id int);", "addr"], ["CREATE TYPE addr AS OBJECT (id int);", "addr"], ["CREATE TYPE status;", "status"], ["CREATE TYPE\n status\n;", "status"],
    ["CREATE TABLE users -- the accounts\n(id int);", "users"], ["CREATE TABLE users /* the accounts */ (id int);", "users"], ["CREATE VIEW v AS -- active\nSELECT 1;", "v"],
    ["CREATE /* a */ TABLE -- b\n users (id int);", "users"], ["CREATE TABLE IF /* new */ NOT EXISTS users (id int);", "users"], ["CREATE UNIQUE /* one */ INDEX u1 /* on */ ON users /* by */ (id);", "u1"],
    ["CREATE TABLE a /* its schema */ . b (id int);", "a.b"],
    ["CREATE TABLE users /* CREATE by hand */ (id int);", "users"], ["CREATE TABLE users -- CREATE by hand; twice\n(id int);", "users"], ["CREATE VIEW v AS -- CREATE by hand\nSELECT 1;", "v"],
    ["CREATE INDEX i /* CREATE */ ON t (a);", "i"], ["CREATE INDEX i ON /* CREATE */ t (a);", "i"], ["CREATE INDEX i ON \"t\" /* one */ /* CREATE */ (a);", "i"], ["CREATE TABLE users /* never closed (id int);", "users"],
    ["CREATE INDEX i ON `t` /* one */ /* CREATE */ (a);", "i"], ["CREATE INDEX i ON [t] /* one */ /* CREATE */ (a);", "i"], ["CREATE TABLE \"CREATE a\".b (id int);", "CREATE a.b"],
    ["CREATE TABLE a.\"CREATE b\" (id int);", "a"], ["CREATE INDEX i ON s . `CREATE t` (a);", "i"],
  ])("reads the declaration %j in prose and in code", (statement, name) => {
    for (const content of [statement, `\`\`\`sql\n${statement}\n\`\`\``]) expect(read(content), content).toEqual([[`DDL-01-${name.toUpperCase().replace(/[ .]/g, "_")}`, name, statement]]);
  });

  it.each([
    ["CREATE TABLE users ENGINE=x;", "users"], ["CREATE UNIQUE INDEX idx;", "idx"], ["CREATE TABLE and no migration;", "and"], ["CREATE TABLE IF NOT;", "IF"],
  ])("reads %j in code, whatever follows its name, and not in prose", (statement, name) => {
    for (const code of [`\`${statement}\``, `\`\` ${statement} \`\``, `\`\`\`sql\n${statement}\n\`\`\``, `~~~\n\n${statement}`, `> \`\`\`sql\n> ${statement}\n> \`\`\``]) {
      expect(names(`It runs\n${code}`).map(([, found]) => found), code).toEqual([name]);
    }
    expect(names(`It runs ${statement}`)).toEqual([]);
  });

  it("reads a sentence where a comment that cannot be read through follows the name", () => {
    expect(names("No CREATE TABLE and no /* CREATE */ migration;").map(([, name]) => name)).toEqual(["and"]);
  });

  it("reads a statement that only names its type at the start of a line or after another statement, and not after a word", () => {
    expect(names("SELECT 1; CREATE TYPE status;\n  CREATE TYPE kind;\n- CREATE TYPE item;\n2. CREATE TYPE step;\n| CREATE TYPE cell; |\nNo CREATE TYPE there;").map(([, name]) => name)).toEqual(["status", "kind", "item", "step", "cell"]);
  });

  it("reads the declaration that follows a sentence about declarations, before the same semicolon", () => {
    const table = "CREATE TABLE users (id uuid);";
    expect(read(`No CREATE TABLE and no index existed.\n\n${table}`)).toEqual([["DDL-01-USERS", "users", table]]);
  });

  it("ends a statement at its semicolon, not at one in a string, a comment or a quoted name", () => {
    const statements = ["CREATE TABLE a (s TEXT DEFAULT 'x;y');", "CREATE TABLE b (s TEXT -- one; two\n);", "CREATE TABLE c (/* one;\ntwo; */ s TEXT);", "CREATE TABLE d (\"s;t\" TEXT);", "CREATE TYPE e;"];
    expect(read(statements.join("\n")).map(([, , text]) => text)).toEqual(statements);
  });

  it("ends a statement at the first semicolon there is when each one stands in a comment or a string", () => {
    expect(read("CREATE TABLE f (/* never closed; );")).toEqual([["DDL-01-F", "f", "CREATE TABLE f (/* never closed;"]]);
    expect(read("CREATE TABLE a (id int) -- one;\nCREATE TABLE b (id int) -- two;\nCREATE TABLE c (id int)").map(([, name, text]) => [name, text]))
      .toEqual([["a", "CREATE TABLE a (id int) -- one;"], ["b", "CREATE TABLE b (id int) -- two;"]]);
    expect(read("CREATE TABLE a -- one;\n(id int)").map(([, , text]) => text)).toEqual(["CREATE TABLE a -- one;"]);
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
    expect(read(statement)).toEqual([[`DDL-01-${id}`, name, statement]]);
  });

  it.each(["- ", "1. ", "> ", "| ", "Migration: ", "Add `", "BEGIN; ", "\t  "])("reads a declaration after %j", (before) => {
    expect(names(before + "CREATE TABLE users (id uuid);")).toEqual([["DDL-01-USERS", "users"]]);
  });

  it("reads no declaration inside another, nor one without an end", () => {
    expect(names("CREATE TABLE a (id int)\n\nCREATE TABLE b (id int);\nCREATE TABLE c (id int);\nCREATE TABLE d (id int)"))
      .toEqual([["DDL-01-A", "a"], ["DDL-02-C", "c"]]);
  });
});
