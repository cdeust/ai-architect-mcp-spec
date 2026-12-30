/**
 * What the claims were read from before (commit d6368bf1) is still read, but
 * for the written exclusions: an ordinary word that holds the letters of a
 * security term (core/domain/security-terms.ts), and a mention of a declaration
 * in prose that starts nothing (core/domain/data-model-statements.ts).
 *
 * The former readers are the oracle, copied below. The texts are made of
 * pieces whose nature is known when they are drawn, so that what explains a
 * difference never comes from the readers under test: each piece the exclusion
 * covers is blanked, and all that the oracle finds in what is left must be found.
 * The tests stand here because fast-check is a dependency of this package. Its
 * `assert` returns a promise: without `await`, a failure is no failure of the test.
 */
import { dataModelStatements, securityMentions } from "@prd-gen/core";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkFKReferencesExist, checkNoOrphanDDL } from "../hard-output-rules/rules/database-rules.js";

const RUNS = { numRuns: 1_000 };

interface Piece {
  readonly text: string;
  /** Whether a written exclusion sets the piece aside. */
  readonly aside: boolean;
}
const piece = (aside: boolean) => (text: string): Piece => ({ text, aside });
const whole = (pieces: readonly Piece[]): string => pieces.map(({ text }) => text).join("");
/** The text of `pieces` without those an exclusion sets aside, at the same offsets and with the same semicolons. */
const unexplained = (pieces: readonly Piece[]): string =>
  pieces.map(({ text, aside }) => (aside ? text.replace(/[^\n;]/gu, (character) => " ".repeat(character.length)) : text)).join("");

const FORMER_TERMS = ["authentication", "authorization", "encryption", "secrets", "PII", "OAuth", "JWT", "TLS", "AES", "SHA", "hash", "token", "session"];
const formerTerms = (content: string): string[] => FORMER_TERMS.filter((term) => content.toLowerCase().includes(term.toLowerCase()));
const terms = (content: string): string[] => securityMentions(content).map(({ keyword }) => keyword);

describe("the security terms", () => {
  /** Ordinary words of each list, in the cases a text writes them. */
  const ordinary = fc.constantFrom(
    "share", "shared", "sharing", "shall", "shape", "shadow", "shard", "sharp", "shallow", "handshake", "marshal", "indistinguishable", "unshare",
    "caesar", "aesthetic", "maestro", "coauthor", "hashish", "betoken", "possession", "obsession", "supersession",
  ).chain((word) => fc.constantFrom(word, word[0]!.toUpperCase() + word.slice(1), word.toUpperCase()));
  const anyCase = (word: string) => fc.array(fc.boolean(), { minLength: word.length, maxLength: word.length })
    .map((capitals) => Array.from(word, (letter, at) => (capitals[at] ? letter.toUpperCase() : letter.toLowerCase())).join(""));
  /** A term as a program or a sentence runs it together with others: "STARTTLS", "userhash", "hashlib", "content_sha256". */
  const glue = fc.constantFrom("", "", "START", "user", "csrf", "RSA", "x", "X", "é", "_", "256", "GCM", "lib", "ed", "s", "\u0130", "\u212a");
  const named = fc.tuple(glue, fc.constantFrom(...FORMER_TERMS).chain((term) => fc.oneof(fc.constant(term), anyCase(term))), glue).map((parts) => parts.join(""));
  /** The letters of an ordinary word with a capital inside: the name of another thing. */
  const compound = fc.constantFrom("beToken", "BeToken", "coAuthor", "interSession", "superSession", "obSession", "shaRing", "shaRed", "handShake", "marShal", "hashIsh");
  const between = fc.constantFrom(" ", " ", "_", "-", ".", "2", "\n\n", ", ", " `", "` ", "'s ");

  it("finds each term the former reader finds, but in an ordinary word", async () => {
    const parts = fc.array(fc.tuple(fc.oneof(ordinary.map(piece(true)), named.map(piece(false)), compound.map(piece(false)), fc.lorem({ maxCount: 2 }).map(piece(false))), between.map(piece(false))));
    await fc.assert(fc.property(parts, (drawn) => {
      const pieces = drawn.flat();
      expect(terms(whole(pieces))).toEqual(formerTerms(unexplained(pieces)));
    }), RUNS);
  });

  it("finds each term the former reader finds in letters run together at random", async () => {
    // Letters that spell no ordinary word of a list, whatever their order: no `e`, `i` or `r` stands alone.
    const halves = FORMER_TERMS.flatMap((term) => [term.slice(0, term === "PII" ? 1 : -1), term.slice(term === "PII" ? 1 : -1), term.toLowerCase(), term.toUpperCase()]);
    await fc.assert(fc.property(fc.array(fc.constantFrom(...halves, "x", "Z", "q", "7", "_", " ", "\u0130", "\u212a", "é", "\ud800")), (parts) => {
      const content = parts.join("");
      expect(terms(content)).toEqual(expect.arrayContaining(formerTerms(content)));
    }), RUNS);
  });

  it("finds none in ordinary words, whatever joins them", async () => {
    await fc.assert(fc.property(fc.array(fc.tuple(ordinary, fc.constantFrom(" ", "_", "-", "State ", "2", "\n"))), (words) => {
      expect(terms(words.flat().join(""))).toEqual([]);
    }), RUNS);
  });
});

/** The former reader: the first header before each semicolon, through that semicolon. */
function formerStatements(content: string) {
  const found: { readonly start: number; readonly end: number }[] = [];
  let from = 0;
  for (const { index } of content.matchAll(/;/g)) {
    const header = /\bCREATE\s+(?:TABLE|TYPE|ENUM|INDEX|VIEW)\s+(\w+)/i.exec(content.slice(from, index));
    if (header) found.push({ start: from + header.index, end: index + 1 });
    from = index + 1;
  }
  return found;
}

describe("the schema declarations", () => {
  const kind = fc.constantFrom("TABLE", "TYPE", "ENUM", "INDEX", "VIEW", "table", "Type");
  const create = fc.constantFrom("CREATE", "create", "Create");
  const blank = fc.constantFrom(" ", "  ", "\n", "\t");
  const name = fc.constantFrom("users", "Order_1", "IF NOT EXISTS t2", "public.users", "and", "IF");
  const comment = fc.constantFrom("", "", " -- the user's; accounts\n", " /* kept; \"as is\" */ ", " /* CREATE by hand */ ", " -- CREATE by hand\n", "\n");
  const body = fc.constantFrom("(id int)", "(a text DEFAULT 'x;y', b int)", "(\n  a int, -- one; two\n  b text\n)", "(a text DEFAULT 'it''s')", "(\"a;b\" int /* ; */)");
  /** A declaration anywhere: something starts it after its name. */
  const started = fc.tuple(create, blank, kind, blank, name, comment, comment, body, fc.constantFrom(";", ";", "")).map(([word, first, what, second, called, note, other, text, end]) =>
    [word, first, what, second, called, note, what === "INDEX" ? ` ON${other} t ` : other, text, end].join(""));
  /** One whose text starts as no other does: a declaration in code alone. */
  const unknown = fc.tuple(create, blank, kind, blank, name, fc.constantFrom(" ENGINE=x;", " FOR ever;", ";", " no more;")).map((parts) => parts.join(""));
  const place = fc.constantFrom<readonly [string, string]>(
    ["", ""], ["The migration runs ", ""], ["- users, ", ""], ["op.execute(\"", "\")"], ["EXECUTE '", "';"], ["The text “", "” is refused."], ["-- ", "\n"], ["/* ", " */"],
  );
  const fenced = fc.constantFrom<readonly [string, string]>(["\n```sql\n", "\n```\n"], ["\n~~~\n", "\n~~~\n"], ["\n```python\nop.execute(\"", "\")\n```\n"], ["\n```sql\n-- no ", "\n```\n"]);
  const put = ([[before, after], text]: readonly [readonly [string, string], string]) => before + text + after;
  /** A sentence about declarations that declares nothing. */
  const mention = fc.tuple(fc.constantFrom("no ", "The change has no ", "Neither a "), create, blank, kind,
    fc.constantFrom(" and no migration", " here", " is not used; the store stays", " statements of users are out of scope", " or trigger, as before")).map((parts) => parts.join(""));
  const noise = fc.constantFrom("The user's text.", "src/**/*.ts", "/* open", "a -- b", "it's; \"so", "a `b` c", "**users**", "|---|", ";", "\r\n");
  const between = fc.constantFrom("\n\n", "\n", " ", "; ").map(piece(false));

  const document = fc.array(fc.tuple(fc.oneof(
    fc.tuple(place, started).map(put).map(piece(false)), fc.tuple(fenced, fc.oneof(started, unknown)).map(put).map(piece(false)),
    mention.map(piece(true)), noise.map(piece(false)),
  ), between), { maxLength: 8 });

  it("covers each statement the former reader finds, but a mention in prose that starts nothing", async () => {
    await fc.assert(fc.property(document, (drawn) => {
      const pieces = drawn.flat();
      const found = Array.from(dataModelStatements(whole(pieces)));
      for (const former of formerStatements(unexplained(pieces))) {
        expect(found.some(({ start, end }) => start <= former.start && end >= former.end), JSON.stringify([whole(pieces), former])).toBe(true);
      }
    }), RUNS);
  });

  it("finds none in sentences about declarations", async () => {
    await fc.assert(fc.property(fc.array(fc.tuple(mention, fc.constantFrom(". ", "; ", ".\n\n", ", ", "\n", ". `orders.id` stays. ", ".\n\n\"orders\" stays; ", ". [FR-001](x) holds.\n", " in src/*. ", ". Users (all of them) stay. "))), (sentences) => {
      expect(Array.from(dataModelStatements(sentences.flat().join("")))).toEqual([]);
    }), RUNS);
  });
});

describe("the rules on a schema", () => {
  /** How a document holds a statement: in SQL, in a string of a program, in a sentence. */
  const wrap = fc.constantFrom<readonly [string, string, string?]>(
    ["", ";"], ["", ""], ["op.execute(\"", "\")"], ["op.execute(\"", "\")", "\"\n  \""], ["sql = \"", ";\";", "\" +\n  \""], ["await db.query('", "')", "' +\n  '"], ["op.execute(\"\"\"", "\"\"\")"], ["await db.query('", "')"], ["db.query(`", "`);"], ["EXECUTE '", "';"],
    ["The team's `", "` stays."], ["The user's table: ", "."],
    ["- ", ""], ["| ", " |"], ["run(\"BEGIN;\\n", ";\\n\")"], ["DO $$", "$$;"], ["EXECUTE $q$", "$q$;"],
  );
  /** What may stand after the table of a key, in SQL or not. */
  const follows = fc.constantFrom(" (id)", "", " UNIQUE", " PRIMARY KEY", " CHECK (k > 0)", " DEFAULT 1", " ON DELETE CASCADE", " NOT NULL", " or any word", " -- its owner\n", "(id)");
  const options = fc.constantFrom("", ", n text", ", n int -- the user's\n", ", \"m\" int", ", n int /* one; two */");
  const TABLES = ["users", "teams", "members", "Orders", "s.items"];
  const column = fc.oneof(options, fc.tuple(fc.constantFrom(...TABLES), follows).map(([table, after]) => `, k int REFERENCES ${table}${after}`), fc.constant(", k status"));
  const columns = fc.array(column, { maxLength: 4 }).map((drawn) => drawn.join(""));
  /** Every table once, in any order, and a type that a column names; each holds keys to the others. */
  const schema = fc.tuple(
    fc.shuffledSubarray(TABLES, { minLength: TABLES.length }), fc.array(fc.tuple(wrap, columns), { minLength: TABLES.length, maxLength: TABLES.length }), wrap,
  ).map(([tables, parts, type]) => [
    `${type[0]}CREATE TYPE status AS (a int)${type[1]}`,
    ...tables.map((table, at) => {
      const [[before, after, cut = ""], drawn] = parts[at]!;
      return `${before}CREATE TABLE ${table} (${cut}id int${drawn})${after}`;
    }),
  ]);
  const layout = fc.constantFrom<readonly [string, string, string]>(["", "\n", ""], ["```sql\n", "\n", "\n```"], ["```python\n", "\n", "\n```"], ["", " ", ""], ["- ", "\n- ", ""]);
  const laidOut = (statements: readonly string[], [before, between, after]: readonly [string, string, string]) => before + statements.join(between) + after;

  it("refuse no key to a table that the document declares, whatever holds the statements", async () => {
    await fc.assert(fc.property(schema, layout, (statements, how) => {
      const content = laidOut(statements, how);
      expect(checkFKReferencesExist(content, "data_model"), content).toEqual([]);
    }), RUNS);
  });

  it("refuse a key to a table that no statement declares, and a type that nothing names", async () => {
    const holder = fc.constantFrom("CREATE TABLE lost (id int, ", "ALTER TABLE users ADD FOREIGN KEY (k) ");
    await fc.assert(fc.property(schema, layout, fc.nat(TABLES.length), wrap, holder, follows, (statements, how, at, [before, after, cut = ""], held, next) => {
      const key = held.startsWith("ALTER") ? `${held}${cut}REFERENCES nowhere${next}` : `${held}${cut}k int REFERENCES nowhere${next})`;
      const lost = [`${before}${key}${after}`, `${before}CREATE TYPE alone AS (a int)${after}`];
      const content = laidOut([...statements.slice(0, at), ...lost, ...statements.slice(at)], how);
      expect(checkFKReferencesExist(content, "data_model").map(({ offendingContent }) => offendingContent), content).toEqual(["REFERENCES nowhere"]);
      expect(checkNoOrphanDDL(content, "data_model").map(({ offendingContent }) => offendingContent), content).toContain("CREATE TYPE/ENUM alone");
    }), RUNS);
  });
});
