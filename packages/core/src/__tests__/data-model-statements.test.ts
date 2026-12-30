/** The declarations of a schema, found where a statement may start; the claims made of them are tested in @prd-gen/verification. */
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
    expect(read(`No CREATE TABLE and no index existed.\n\n${table}`)).toEqual([["DDL-01-USERS", "users", table]]);
  });

  it("ends a statement at its semicolon, not at one in a string, a comment or a quoted name", () => {
    const statements = ["CREATE TABLE a (s TEXT DEFAULT 'x;y');", "CREATE TABLE b (s TEXT -- one; two\n);", "CREATE TABLE c (/* one;\ntwo; */ s TEXT);", "CREATE TABLE d (\"s;t\" TEXT);", "CREATE TYPE e;"];
    expect(read(statements.join("\n")).map(([, , text]) => text)).toEqual(statements);
    expect(read("CREATE TABLE f (/* never closed; );")).toEqual([]);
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
