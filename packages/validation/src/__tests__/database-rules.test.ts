/**
 * The rules on a schema read the declarations the claims are read from
 * (core/domain/data-model-statements.ts): a sentence about DDL declares nothing.
 */
import { describe, expect, it } from "vitest";
import { checkFKReferencesExist, checkNoNowInPartialIndexes, checkNoOrphanDDL } from "../hard-output-rules/rules/database-rules.js";

const found = (rule: typeof checkNoOrphanDDL) => (content: string) => rule(content, "data_model").map(({ offendingContent }) => offendingContent);
const orphans = found(checkNoOrphanDDL);
const foreign = found(checkFKReferencesExist);
const clocks = found(checkNoNowInPartialIndexes);

// The Data Model of architect-os, step launcher-root-proven (2026-12-30): refused for a type named `and`.
const NOTHING_DECLARED = "It adds no table, no type and no index, so this section holds no DDL statement: no CREATE TYPE and no CREATE TABLE exists to be referenced.";

describe("no_orphan_ddl", () => {
  it.each([
    NOTHING_DECLARED, "This section holds no CREATE TYPE and nothing else.", "No CREATE TYPE statement is needed; the type stays.",
    "CREATE TYPE status AS ENUM ('a');\nCREATE TABLE t (s status);", "CREATE TYPE Status AS ENUM ('a');\nCREATE TABLE t (s STATUS NOT NULL);",
    "CREATE TYPE public.status AS ENUM ('a');\nCREATE TABLE t (s status);", "CREATE TYPE \"order state\" AS ENUM ('a');\nCREATE TABLE t (s \"order state\");",
    "CREATE TABLE t (s status);\nCREATE TYPE status AS ENUM ('a')", "CREATE TABLE lonely (id int);", "CREATE TYPE \"a+b\" AS ENUM ('a');\nCREATE TABLE t (s \"a+b\");",
  ])("finds none in %j", (content) => expect(orphans(content)).toEqual([]));

  it.each([
    ["CREATE TYPE status AS ENUM ('a');\nCREATE TABLE t (s text);", "status"], ["CREATE ENUM Status ('a');", "Status"], ["EXECUTE 'CREATE TYPE quoted AS ENUM (1);'", "quoted"],
    ["CREATE TYPE status AS ENUM ('a')\n```\nEnd.", "status"], ["DO $$CREATE TYPE status AS ENUM ('a')$$;", "status"], ["CREATE TYPE public.status AS ENUM ('a');\nCREATE TABLE public.t (s int);", "public.status"],
    ["CREATE TYPE état AS ENUM ('a');\nCREATE TABLE t (préétat int, états int);", "état"], ["CREATE TYPE \"a.b\" AS ENUM ('a');\nCREATE TABLE t (s axb);", "a.b"],
    ["CREATE TYPE status AS ENUM ('a');\nCREATE TABLE t (status_id int, my_status int, status$ int);", "status"],
  ])("finds the type %j never uses", (content, name) => {
    expect(checkNoOrphanDDL(content, "data_model")).toEqual([expect.objectContaining({
      rule: "no_orphan_ddl", sectionType: "data_model", offendingContent: `CREATE TYPE/ENUM ${name}`,
      message: `Type '${name}' is defined but never referenced by any table or column`,
    })]);
  });
});

describe("fk_references_exist", () => {
  const users = "CREATE TABLE users (id int);\n";
  it.each([
    NOTHING_DECLARED, `${users}Each order references the user it belongs to.`, `${users}CREATE TABLE o (u int REFERENCES users(id));`,
    "CREATE TABLE IF NOT EXISTS users (id int);\nCREATE TABLE o (u int REFERENCES users);", "CREATE TABLE public.users (id int);\nCREATE TABLE o (u int references \"Users\" (id));",
    "CREATE TABLE o (u int REFERENCES users);\nCREATE TABLE users (id int)", "CREATE TABLE o (parent int REFERENCES o);", "CREATE TABLE Users (id int);\nCREATE TABLE o (u int REFERENCES users);",
    `${users}CREATE TABLE o (u int, -- references nothing yet\n note text DEFAULT 'references the ghosts', x int /* REFERENCES\n ghosts */);`,
    `${users}CREATE TABLE o (preferences ghosts, references_ ghosts);`, "ALTER TABLE o ADD FOREIGN KEY (u) REFERENCES ghosts;", "CREATE VIEW v AS SELECT 1;",
    "CREATE TYPE status AS ENUM ('a');\nALTER TABLE o ADD FOREIGN KEY (u) REFERENCES ghosts;",
    `${users}CREATE TABLE o (note text DEFAULT 'it references the user', u int REFERENCES users);`,
    `${users}ALTER TABLE users ADD COLUMN n int; Each order references ghosts, by its number.`,
    `${users}ALTER TABLE users ADD note text DEFAULT 'a;b'; Each order references ghosts, by its number.`,
    ...["users.id", "`users.id`", "`users(id)`", "`users (id)`", "`public.users`"].map((name) => `${users}| user | uuid | REFERENCES ${name} |`),
    `${users}\`orders.user_id\` references \`users.id\` (uuid), \`tenant_id\` (text) and references [FR-001](requirements).`, "The schema does not change. No CREATE TABLE is needed. `orders.user_id` already references `users`.", "```ts\nrun(`CREATE TABLE ${s}.users (id int)`);\nrun(`CREATE TABLE ${s}.o (u int REFERENCES users (id))`);\n```",
    ...["The users table exists already: migration 001 runs CREATE TABLE users.", "- CREATE TABLE users is in migration 001.", "### CREATE TABLE users", "Migration 001 runs CREATE TABLE public.users. It stays."].map((known) =>
      `${known}\n\n\`\`\`sql\nCREATE TABLE o (id int, u int REFERENCES users (id));\n\`\`\``),
    "No CREATE TABLE statements (see `001.sql`). `orders.user_id` already references `users`.", "The CREATE TABLE o (migration 003) is unchanged. Each row references `tenant_id`.",
    "SELECT run($$CREATE TABLE users (id int);$$);\nCREATE TABLE o (u int REFERENCES users (id));", `${users}Every REFERENCES clause names a table; the key REFERENCES users. Ghosts have none.`,
  ])("finds none in %j", (content) => expect(foreign(content)).toEqual([]));

  it.each([
    [`${users}CREATE TABLE o (u int REFERENCES ghosts(id));`, ["ghosts"]], [`${users}CREATE TABLE o (u int REFERENCES public.ghosts, v int REFERENCES "more ghosts")`, ["public.ghosts", "more ghosts"]],
    [`${users}ALTER TABLE users ADD CONSTRAINT fk FOREIGN KEY (g) REFERENCES ghosts;`, ["ghosts"]],
    [`${users}ALTER TABLE IF EXISTS ONLY public.users\n ADD FOREIGN KEY (g) REFERENCES ghosts\n`, ["ghosts"]],
    [`${users}CREATE VIEW ghosts AS SELECT 1;CREATE TABLE o (u int REFERENCES ghosts);`, ["ghosts"]],
    ["CREATE TABLE a (id int)\n\nCREATE TABLE b (a int REFERENCES a, g int REFERENCES ghosts);", ["ghosts"]],
    // A program holds each statement in a string of its own, or in several.
    ['op.execute("CREATE TABLE o (id int, u int)")\nop.execute("ALTER TABLE o ADD CONSTRAINT fk FOREIGN KEY (u) REFERENCES ghosts (id)")', ["ghosts"]],
    ["await db.query('CREATE TABLE o (id int, u int)');\nawait db.query('ALTER TABLE o ADD FOREIGN KEY (u) REFERENCES ghosts (id)');", ["ghosts"]],
    ['cur.execute("CREATE TABLE o (id int, "\n  "u int REFERENCES ghosts(id))")', ["ghosts"]], ['cur.execute("CREATE TABLE o (id int); ALTER TABLE o ADD FOREIGN KEY (u) "\n  "REFERENCES ghosts")', ["ghosts"]],
    ['sql = "CREATE TABLE o (id int, " +\n  "u int REFERENCES ghosts(id));";', ["ghosts"]],
    [`${users}ALTER TABLE users ADD a int REFERENCES ghosts, ADD note text DEFAULT 'ALTER TABLE x ADD y';\nALTER TABLE users ADD b int REFERENCES spirits;`, ["ghosts", "spirits"]],
    [`${users}ALTER TABLE users ADD a int -- one; two\n REFERENCES ghosts, ADD c int /* three; four */ REFERENCES spirits;`, ["ghosts", "spirits"]],
    // Whatever follows the name, and out of code.
    ...["UNIQUE", "PRIMARY KEY", "CHECK (u > 0)", "DEFAULT 1"].flatMap((after): [string, string[]][] => [
      [`\`\`\`sql\n${users}ALTER TABLE users ADD COLUMN g int REFERENCES ghosts ${after};\n\`\`\``, ["ghosts"]], [`run("CREATE TABLE users (id int, "\n  "g int REFERENCES ghosts ${after})")`, ["ghosts"]],
    ]),
    [`${users}- user_id (uuid) -- REFERENCES ghosts(id)`, ["ghosts"]], [`${users}| user_id | REFERENCES \`ghosts(id)\` |`, ["ghosts(id)"]],
    [`${users}| user_id | uuid | REFERENCES ghosts(id) |`, ["ghosts"]], [`${users}- user_id: uuid NOT NULL REFERENCES ghosts(id)`, ["ghosts"]], [`${users}- user_id: uuid references ghosts (id)`, ["ghosts"]],
    [`run("CREATE TABLE users (n text DEFAULT 'http://x', "\n  "u text DEFAULT 'http://x', g int REFERENCES ghosts (id))")`, ["ghosts"]],
  ])("finds the tables %j never creates", (content, names) => {
    expect(checkFKReferencesExist(content, "data_model")).toEqual(names.map((name) => expect.objectContaining({
      rule: "fk_references_exist", sectionType: "data_model", offendingContent: `REFERENCES ${name}`,
      message: `Foreign key references table '${name}' which has no CREATE TABLE in the data model`,
    })));
  });
});

describe("no_now_in_partial_indexes", () => {
  it.each([
    "NO `NOW()` in a CREATE INDEX with WHERE: it is read once. NOW() is refused.", "CREATE INDEX i ON t (a) WHERE active;\nCREATE TABLE u (at timestamptz DEFAULT NOW());",
    "CREATE INDEX i ON t (a) WHERE active\n\nCREATE TABLE u (at timestamptz DEFAULT NOW());", "CREATE INDEX i ON t (a) WHERE kind = 'NOW()'; -- NOW()",
    "CREATE INDEX i ON t (a) WHERE active -- not NOW()\n;", "CREATE INDEX i ON t (date_trunc('day', NOW()));", "CREATE TABLE u (at timestamptz DEFAULT NOW());",
    "CREATE INDEX i ON t (a) WHERE is_now();", "CREATE VIEW v AS SELECT 1 WHERE at > NOW();", "CREATE INDEX i ON t (now()) WHERE a;",
  ])("finds none in %j", (content) => expect(clocks(content)).toEqual([]));

  it.each([
    "CREATE INDEX i ON t (a) WHERE at > NOW();", "CREATE UNIQUE INDEX CONCURRENTLY i ON t (a)\n where at > now ( ) - interval '1 day';",
    "CREATE INDEX i ON t (a) WHERE at > CURRENT_TIMESTAMP;", "CREATE INDEX i ON t (a) WHERE b AND at > NOW()",
  ])("finds the clock of %j", (content) => {
    expect(checkNoNowInPartialIndexes(content, "data_model")).toEqual([expect.objectContaining({
      rule: "no_now_in_partial_indexes", sectionType: "data_model", offendingContent: content,
      message: "NOW()/CURRENT_TIMESTAMP in partial index WHERE clause — evaluated once at creation, not at query time",
    })]);
  });
});
