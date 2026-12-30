/**
 * The schema declarations of a data-model section, read once: the claims made
 * of it (@prd-gen/verification) and the rules it is held to
 * (@prd-gen/validation) find the same ones.
 *
 * `CREATE`, its kind and a name are a declaration wherever they stand: after
 * a word, a comma or a quote, in a string of a program, in a comment. One
 * thing sets them aside: they stand in prose, outside fenced blocks and code
 * marks (code-ranges.ts), and nothing after the name starts what a statement
 * declares (START), nor is the whole a statement before which its line, or
 * what follows another statement, has no word (`- CREATE TYPE status;`). So "no CREATE TABLE and no
 * migration" declares no table named `and`, whose claim a judge had to
 * refuse, and "the migration runs CREATE TABLE users (id int);" declares
 * `users`.
 *
 * The rule says what is NOT read, never what is: a sentence it misses costs
 * one judgement too many, where a form missing from a list of what is read
 * would leave a schema that nobody judges. A SQL comment is a blank wherever a
 * blank may stand. Each `CREATE` reads no further than the next one, which
 * keeps the scan linear: a comment that holds the word, or that nothing
 * closes, is not read through. One that stands after the name hides what
 * follows, and the declaration is then read (UNREAD).
 *
 * The names and the modifiers are those of PostgreSQL, the dialect the drafter
 * is asked for (section-prompts.ts), with the quoted names and `VIRTUAL` of
 * the others and the bare `CREATE ENUM`.
 * source: https://www.postgresql.org/docs/current/sql-commands.html
 */
import { codeRanges, type CodeRange } from "../utils/code-ranges.js";

const BLANK = String.raw`(?:\s|--(?:(?!\bCREATE\b)[^\n])*\n|\/\*(?:(?!\*\/|\bCREATE\b)[\s\S])*\*\/)`;
/** `words` with each space between them written as SQL reads it: one blank or more. */
const sql = (words: string): string => words.replaceAll(" ", `${BLANK}+`);

const NAME_PART = String.raw`(?:"[^"\n]+"|\x60[^\x60\n]+\x60|\[[^[\]\n]+\]|[\p{L}\p{N}_$]+)`;
const NO_CREATE = String.raw`(?!\bCREATE\b)`;
/** A quoted name that does not hold the word: from inside another, a comment may hide a quote (`"CREATE TABLE x --"`), and each `CREATE` would read through all the next ones. */
const QUOTED = String.raw`"(?:${NO_CREATE}[^"\n])+"|\x60(?:${NO_CREATE}[^\x60\n])+\x60|\[(?:${NO_CREATE}[^[\]\n])+\]`;
const nameWith = (blank: string, next: string): string => String.raw`${NAME_PART}(?:${blank}*\.${blank}*${next})*`;
const NAME = nameWith(BLANK, String.raw`(?:${QUOTED}|[\p{L}\p{N}_$]+)`);
/** A name out of a statement, where no comment is a blank. */
const PLAIN_NAME = nameWith(String.raw`\s`, NAME_PART);
const MODIFIERS = sql(String.raw`(?:(?:OR REPLACE|GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED|FOREIGN|VIRTUAL|UNIQUE|RECURSIVE|MATERIALIZED) )*`);
const IF_NEW = sql("(?:IF NOT EXISTS )?");
const OPENS = String.raw`${BLANK}*\(`;
/** What starts, after its name, the text of a table, a type or a view. */
const START = sql(String.raw`(?:${OPENS}| AS(?:${OPENS}| (?:SELECT|WITH|VALUES|TABLE|ENUM|RANGE|OBJECT)\b)| PARTITION OF | (?:OF|LIKE|FROM) ${NAME}${BLANK}*(?=[(;])| USING ${NAME}${OPENS}| WITH${OPENS})`);
/** What starts the text of an index: its table, then its columns. */
const INDEXED = sql(String.raw`ON (?:ONLY )?(?<on>${NAME})(?: USING ${NAME})?${OPENS}`);
/** The words and the names that follow a name, up to the next `CREATE`. */
const WORDS = String.raw`(?:${BLANK}|${NO_CREATE}[\p{L}\p{N}_$.]|${QUOTED})*`;
/**
 * What cannot be read through, after the name and any words of the header: a
 * comment that is no blank, or a quoted part of a name that is not QUOTED.
 * Whether it hides what starts the text cannot be told.
 */
const UNREAD = String.raw`(?=${WORDS}(?:(?=--|\/\*)(?!${BLANK})|["\x60[](?<=\.\s*.)(?!\s)))`;

const DECLARATION = sql(String.raw` ${MODIFIERS}(?:(?<kind>TABLE|TYPE|ENUM|VIEW) ${IF_NEW}(?<name>${NAME})(?:(?<start>${START})|${UNREAD}(?<unread>)|${BLANK}*(?=;)(?<end>)|)|INDEX (?:CONCURRENTLY )?${IF_NEW}(?:(?:(?<index>${NAME}) )?${INDEXED}|(?<bare>${NAME})(?:(?<columns>${OPENS})|${UNREAD}(?<hidden>)|)))`);
/** `CREATE`, whether it starts a statement (`alone`), then its declaration as a lookahead, so that each `CREATE` of the text is tried whatever the one before it read. */
const DECLARATION_RE = new RegExp(String.raw`(?:(?<=(?:^|;)[^\p{L}\n]*)(?<alone>)|)\bCREATE(?=(?<rest>${DECLARATION}))`, "gimu");
const NAME_PART_RE = new RegExp(`${BLANK}|(${NAME_PART})`, "giu");

/** What may end a statement, or hide the semicolon that would: a comment, by the mark that opens it, a string or a quoted name. */
const MARK_RE = /--[^\n]*|\/\*|'[^'\n]*'|"[^"\n]*"|;/g;
/** A comment, a string or a quoted name of a statement; a comment never closed holds the rest of it. */
const HIDDEN = String.raw`--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'[^'\n]*'|"[^"\n]*"`;
const HIDDEN_RE = new RegExp(HIDDEN, "g");

/**
 * Gives the offset after the semicolon that ends the statement whose text goes
 * on at an offset of `content`, or none: one that a comment, a string or a
 * quoted name holds does not end it. The mark of a comment that nothing closes
 * hides nothing; it is told from the others without reading the rest of the
 * text again.
 */
function statementEnds(content: string): (from: number) => number | undefined {
  const closed = content.slice(0, content.lastIndexOf("*/") + 2);
  return (from) => {
    MARK_RE.lastIndex = from;
    for (let mark = MARK_RE.exec(content); mark !== null; mark = MARK_RE.exec(content)) {
      if (mark[0] === ";") return MARK_RE.lastIndex;
      const close = mark[0] === "/*" ? closed.indexOf("*/", MARK_RE.lastIndex) : -1;
      if (close !== -1) MARK_RE.lastIndex = close + 2;
    }
    return undefined;
  };
}

/** Whether an offset stands in one of `ranges`, which are in order; the offsets are asked in increasing order. */
function within(ranges: readonly CodeRange[]): (offset: number) => boolean {
  let at = 0;
  return (offset) => {
    while (at < ranges.length && ranges[at]!.end <= offset) at += 1;
    return at < ranges.length && ranges[at]!.start <= offset;
  };
}

/** The parts of a name, without their quotes and the blanks between them, their own text kept. */
const nameParts = (written: string): string[] =>
  Array.from(written.matchAll(NAME_PART_RE)).flatMap(([, part]) => (part === undefined ? [] : [part.replace(/["\x60[\]]/g, "")]));

type SchemaKind = "table" | "type" | "index" | "view";
const KIND_OF: Readonly<Record<string, SchemaKind>> = { TABLE: "table", TYPE: "type", ENUM: "type", VIEW: "view" };

/** Where a declaration starts, its kind, its name as parts and its header: `CREATE` to the start of what it declares. */
interface SchemaHeader {
  readonly kind: SchemaKind;
  readonly parts: readonly string[];
  readonly start: number;
  readonly headerEnd: number;
}

/** The declarations of `content`, in order: all but a mention in prose that starts nothing. An index without a name goes by its table. */
function* headers(content: string): Generator<SchemaHeader> {
  const inCode = within(codeRanges(content));
  for (const { 0: create, index: start, groups } of content.matchAll(DECLARATION_RE)) {
    const { alone, rest, kind, name, index, on, bare, start: text, unread, end, columns, hidden } = groups!;
    const declares = (text ?? unread ?? on ?? columns ?? hidden) !== undefined || (alone !== undefined && end !== undefined);
    if (!declares && !inCode(start)) continue;
    yield {
      kind: kind === undefined ? "index" : KIND_OF[kind.toUpperCase()]!,
      parts: nameParts((name ?? index ?? on ?? bare)!),
      start,
      headerEnd: start + create.length + rest!.length,
    };
  }
}

/**
 * The declarations of `content`, in order, each with its offsets, from
 * `CREATE` through the semicolon that ends it: one in a comment, a string or a
 * quoted name of the statement does not, unless the text holds no other. A
 * declaration no semicolon follows is none, and one inside another is part of
 * it. Linear: each search for a semicolon starts where the last one ended, and
 * once one found none outside a comment or a string, the next ones take the
 * first there is.
 */
export function* dataModelStatements(content: string) {
  const endOf = statementEnds(content);
  let from = 0;
  let counter = 0;
  let ends = true;
  for (const { parts, start, headerEnd } of headers(content)) {
    if (start < from) continue;
    const end: number | undefined = ends ? endOf(headerEnd) : undefined;
    ends = end !== undefined;
    from = end ?? content.indexOf(";", start) + 1;
    if (from === 0) return;
    counter += 1;
    const name = parts.join(".");
    const id = `DDL-${counter.toString().padStart(2, "0")}-${name.toUpperCase().replace(/[^\p{L}\p{N}_]+/gu, "_")}`;
    yield { id, name, start, end: from };
  }
}

/** A declaration a rule reads: its kind, its name without quotes, the last part of that name, and where it stands. */
export interface SchemaDeclaration {
  readonly kind: SchemaKind;
  readonly name: string;
  readonly ownName: string;
  /** The offsets of its header, from `CREATE`. */
  readonly start: number;
  readonly headerEnd: number;
  /** From `CREATE` to its semicolon or, for one that has none, to the next declaration or the end of the text. */
  readonly text: string;
}

/**
 * Every declaration of `content`, in order, with or without a semicolon: a
 * drafter who leaves the last one out has declared the table all the same. A
 * claim is made of a whole statement only (dataModelStatements). One that a
 * string or a comment of another holds counts too: the strings of a program
 * hold declarations, and a declaration without a semicolon cannot tell them
 * from its own.
 */
export function schemaDeclarations(content: string): SchemaDeclaration[] {
  const all = Array.from(headers(content));
  return all.map(({ kind, parts, start, headerEnd }, at) => {
    const text = content.slice(start, all[at + 1]?.start);
    const end = statementEnds(text)(headerEnd - start);
    return { kind, name: parts.join("."), ownName: parts.at(-1)!, start, headerEnd, text: text.slice(0, end) };
  });
}

/** `text` with a blank for each comment, string and quoted name: the words of the statement alone. */
export const statementWords = (text: string): string => text.replace(HIDDEN_RE, " ");

/** A table a foreign key names. */
const REFERENCE = String.raw`(?<![\p{L}\p{N}_$])REFERENCES\s+(${PLAIN_NAME})`;
/** The same with what may follow it in a key and does not in a sentence. */
const KEY = String.raw`${REFERENCE}(?=[^\S\n]*(?:[(),;'"\x60\n]|$)|\s+(?:ON|MATCH|NOT|NULL|DEFERRABLE|INITIALLY)\b)`;
/** A table a key of a table names, or a comment, a string or a quoted name of it, which holds none. */
const DECLARED_KEY_RE = new RegExp(`${REFERENCE}|${HIDDEN}`, "giu");
/** A key in the text of a table, in a string or not, or a comment. */
const HELD_KEY_RE = new RegExp(String.raw`${KEY}|(?:--|\/\/)[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`, "giu");
/** A key out of one, or a comment, line by line. */
const OTHER_KEY_RE = new RegExp(String.raw`${KEY}|(?:--|\/\/)[^\n]*|\/\*(?:(?!\*\/)[^\n])*`, "giu");
const ALTERATION_RE = new RegExp(String.raw`ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${PLAIN_NAME}\s+ADD\b`, "giu");

/** The statements of `content` that add to a table, in order, each read from the end of the one before; one without a semicolon goes on to the end. */
function* alterations(content: string): Generator<CodeRange> {
  const endOf = statementEnds(content);
  ALTERATION_RE.lastIndex = 0;
  for (let found = ALTERATION_RE.exec(content); found !== null; found = ALTERATION_RE.exec(content)) {
    const end = endOf(ALTERATION_RE.lastIndex) ?? content.length;
    yield { start: found.index, end };
    ALTERATION_RE.lastIndex = end;
  }
}

/**
 * The tables the foreign keys of `content` name: in the declarations of its
 * tables, in the statements that alter one, and in any other code. A sentence
 * that "references the user" is none of them. The text of a table is read both
 * ways, since the strings of a program may cut a statement anywhere: what
 * looks like a string of the table may hold the rest of it, or the next one.
 */
export function foreignKeyTables(content: string): { readonly name: string; readonly ownName: string }[] {
  const tables = schemaDeclarations(content).filter(({ kind }) => kind === "table");
  const inTable = within(tables.map(({ start, text }) => ({ start, end: start + text.length })));
  const altered = within([...alterations(content)]);
  const inCode = within(codeRanges(content));
  const declared = tables.flatMap(({ text }) => {
    // Each key once, by its place.
    const keys = new Map([DECLARED_KEY_RE, HELD_KEY_RE].flatMap((pattern) => Array.from(text.matchAll(pattern), ({ 1: written, index }) => [index, written])));
    return Array.from(keys.values());
  });
  const others = Array.from(content.matchAll(OTHER_KEY_RE))
    .filter(({ index }) => !inTable(index) && [altered(index), inCode(index)].includes(true))
    .map(([, written]) => written);
  return [...declared, ...others].filter((written) => written !== undefined).map((written) => {
    const parts = nameParts(written);
    return { name: parts.join("."), ownName: parts.at(-1)! };
  });
}
