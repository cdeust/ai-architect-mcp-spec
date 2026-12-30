/** What a rule reads of a schema; the claims made of it are tested in @prd-gen/verification (data-model-statements.test.ts). */
import { describe, expect, it } from "vitest";
import { dataModelStatements, foreignKeyTables, schemaDeclarations, statementWords } from "../index.js";

const read = (content: string) => schemaDeclarations(content).map(({ kind, name, ownName, text }) => [kind, name, ownName, text]);

describe("schemaDeclarations", () => {
  it("gives the kind, the names and the statement of each declaration", () => {
    const statements = [
      ["type", "bare", "bare", "CREATE TYPE bare;"], ["table", "a;b", "a;b", "CREATE TABLE `a;b` (id int);"],
      ["table", "public.users", "users", "CREATE TABLE public.\"users\" (id int);"], ["type", "a.b", "a.b", "CREATE TYPE \"a.b\" AS ENUM ('x;y');"],
      ["type", "E", "E", "CREATE ENUM E ('a');"], ["index", "i", "i", "CREATE INDEX i ON t (a) WHERE b;"], ["index", "s.t", "t", "CREATE INDEX ON s.t (a);"],
      ["view", "v", "v", "CREATE MATERIALIZED VIEW v AS SELECT 1;"],
    ];
    expect(read(statements.map((statement) => statement[3]).join(" -- then;\n"))).toEqual(statements);
  });

  it("ends a declaration without a semicolon where the next one starts, or with the text", () => {
    expect(read("CREATE TABLE a (id int)\n\nCREATE TABLE b (id int)\nEnd."))
      .toEqual([["table", "a", "a", "CREATE TABLE a (id int)\n\n"], ["table", "b", "b", "CREATE TABLE b (id int)\nEnd."]]);
  });

  it.each([
    ["op.execute(\"CREATE TABLE a (id int)\")\nop.execute(\"CREATE TABLE b (id int)\")\nop.execute(\"\"\"CREATE TABLE c (id int)\"\"\")", ["a", "b", "c"]],
    ["db.query('CREATE TABLE a (id int)')\ndb.query('CREATE TABLE b (id int)')\n", ["a", "b"]],
    ["The team's `CREATE TABLE a (id int)` and the user's `CREATE TABLE b (id int)`.", ["a", "b"]],
    ["CREATE TABLE a (n int /* CREATE TABLE b (id int); */, m text DEFAULT 'CREATE TABLE c (id int)');", ["a", "b", "c"]],
  ])("reads in %j the ones that strings and comments hold", (content, names) => {
    expect(read(content).map(([, name]) => name)).toEqual(names);
  });

  it("ends the last declaration at its semicolon, whatever comments and strings it holds", () => {
    const statement = "CREATE TABLE a (n text DEFAULT 'x;', \"m;\" int /* ; */);";
    for (const before of ["", "/* closed */ ", "CREATE TABLE z (n int) "]) {
      expect(read(`${before}${statement} Then b; -- c`).at(-1), before).toEqual(["table", "a", "a", statement]);
    }
  });

  it("does not lose the declarations that follow a comment never closed", () => {
    for (const [closed, open] of [["", "/* open"], ["/* closed */ ", "/* open"], ["", "/*/"]]) {
      expect(read(`CREATE TABLE a (n int ${closed}) ${open}\nCREATE TABLE b (id int);`).map(([, name]) => name), `${closed}${open}`).toEqual(["a", "b"]);
    }
    expect(read("CREATE TABLE a (n int) /* open; Then b.").map(([, , , text]) => text)).toEqual(["CREATE TABLE a (n int) /* open;"]);
  });

  it("gives the offsets of the header", () => {
    const content = "Text.\nCREATE TABLE a (id int);";
    expect(schemaDeclarations(content).map(({ start, headerEnd }) => content.slice(start, headerEnd))).toEqual(["CREATE TABLE a ("]);
  });

  it("finds nothing in a sentence about DDL", () => {
    expect(read("no CREATE TYPE and no CREATE TABLE exists to be referenced.")).toEqual([]);
  });
});

describe("statementWords", () => {
  it("leaves a blank for each comment, string and quoted name", () => {
    expect(statementWords("a -- b\nc /* d\n */e 'f' \"g\"; h /* i")).toBe("a  \nc  e    ; h  ");
  });
});

describe("foreignKeyTables", () => {
  it("reads those of the declared and of the altered tables", () => {
    expect(foreignKeyTables("ALTER TABLE a ADD FOREIGN KEY (b) REFERENCES s.\"B c\" (id);\nCREATE TABLE d (e int REFERENCES e, f int REFERENCES f);"))
      .toEqual([{ name: "e", ownName: "e" }, { name: "f", ownName: "f" }, { name: "s.B c", ownName: "B c" }]);
  });

  it.each([
    "ALTER TABLE IF EXISTS a ADD b int REFERENCES c;", "alter table only a add b int references c;", "SELECT 1;\nALTER TABLE s.a ADD b int REFERENCES c", "CREATE TABLE a (b int references c);",
    "We ALTER TABLE a ADD FOREIGN KEY (b) REFERENCES c;", "op.execute(\"ALTER TABLE a ADD b int REFERENCES c\");", "ALTER TABLE a ADD b int REFERENCES c ON DELETE CASCADE;",
    "A column `b int REFERENCES c`.", "```sql\nb int REFERENCES c (id)\n```", "```sql\nALTER TABLE a /* later */ ADD b int REFERENCES c NOT NULL;\n```",
    "CREATE TABLE a (n text DEFAULT 'CREATE TABLE x (y int)', b int REFERENCES c);", "```sql\nCREATE TABLE a (b int REFERENCES c);\n```",
    // Words that a sentence could hold after the name, in the declaration itself.
    "CREATE TABLE a (b int REFERENCES c UNIQUE);", "CREATE TABLE a (b int REFERENCES c -- its owner\n);", "CREATE TABLE a (d text DEFAULT '--', b int REFERENCES c (id));",
    // A program holds each statement in a string of its own, or in several.
    'op.execute("CREATE TABLE a (b int)")\nop.execute("ALTER TABLE a ADD FOREIGN KEY (b) REFERENCES c (id)")', 'cur.execute("CREATE TABLE a (d int, "\n  "b int REFERENCES c(id))")',
    "run('CREATE TABLE a (b int, ' +\n  'FOREIGN KEY (b) ' +\n  'REFERENCES c (id));')", "run(\"CREATE TABLE a (b int) \n \" + \"REFERENCES c\")",
    "```sql\nb int REFERENCES c DEFERRABLE\n```", "```sql\nb int REFERENCES c INITIALLY DEFERRED\n```",
  ])("reads the one of %j", (content) => expect(foreignKeyTables(content)).toEqual([{ name: "c", ownName: "c" }]));

  it.each([
    "ALTER TABLE statements are run by hand, one that REFERENCES c;", "CREATE TYPE t AS (a int REFERENCES c);", "CREATE TABLE a (my_REFERENCES c, $REFERENCES c);",
    "It references users.", "The mark `b int`references users;", "CREATE VIEW v AS SELECT 1 REFERENCES a;", "The ALTER TABLE a ADD step references the runbook;",
    "ALTER TABLE a ADD b int; The change REFERENCES c.", "ALTER TABLE a ADD b int -- REFERENCES c\n;", "CREATE TABLE a (éREFERENCES c);",
    "```ts\n// references users\n/* references users */\n * It references the users.\n```", "It references users (their owner).", "```sql\nCREATE TABLE a (b text DEFAULT 'references c or d');\n```",
    "ALTER TABLE a ADD b text DEFAULT 'references c or d';", "```sql\nCREATE TABLE a (b int /* one\nREFERENCES c (id) */);\n```",
  ])("reads none in %j", (content) => expect(foreignKeyTables(content)).toEqual([]));
});

it("ends a declaration at the first semicolon there is, once a search found none out of a string", () => {
  const content = `CREATE TABLE a (b '; CREATE TABLE c (d ";"); ')`;
  expect(Array.from(dataModelStatements(content), ({ name, start, end }) => [name, content.slice(start, end)]))
    .toEqual([["a", "CREATE TABLE a (b ';"], ["c", 'CREATE TABLE c (d ";']]);
});

// Read again for each mark, these texts would take minutes: the test would end by its time.
it.each([
  ["comments never closed", `CREATE TABLE a (${"/* b ".repeat(200_000)}`], ["comments, the first one alone closed", `CREATE TABLE a (/* b */${"/* b ".repeat(200_000)}`],
  ["changes of tables that nothing ends", "ALTER TABLE a ADD b int\n".repeat(50_000)],
])("reads once a text of many %s", (_, content) => {
  expect(foreignKeyTables(content)).toEqual([]);
  expect([...dataModelStatements(content)]).toEqual([]);
});
