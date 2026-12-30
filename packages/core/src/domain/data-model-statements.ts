/**
 * The schema declarations of a data-model section, read once: the claims made
 * of it (@prd-gen/verification) and the rules it is held to
 * (@prd-gen/validation) find the same ones.
 *
 * `CREATE`, its kind and a name are a declaration wherever they stand: after
 * a word, a comma or a quote, in a string of a program, in a comment. One
 * thing sets them aside: they stand in prose, outside fenced blocks and code
 * marks (code-ranges.ts), and nothing after the name starts what a statement
 * declares (START), nor is the whole a statement that starts its line or
 * follows another (`CREATE TYPE status;`). So "no CREATE TABLE and no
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
const DECLARATION_RE = new RegExp(String.raw`(?:(?<=(?:^|;)[^\S\n]*)(?<alone>)|)\bCREATE(?=(?<rest>${DECLARATION}))`, "gimu");
const NAME_PART_RE = new RegExp(`${BLANK}|(${NAME_PART})`, "giu");

/** What may end a statement, or hide the semicolon that would: a comment, by the mark that opens it, a string or a quoted name. */
const MARK_RE = /--[^\n]*|\/\*|'[^'\n]*'|"[^"\n]*"|;/g;
/** A comment, a string or a quoted name of a statement; a comment never closed holds the rest of it. */
const HIDDEN = String.raw`--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'[^'\n]*'|"[^"\n]*"`;
const HIDDEN_RE = new RegExp(HIDDEN, "g");

/**
 * Gives the first mark of `content` from an offset on, or none: a semicolon
 * that ends a statement (`ends`), or what a comment, a string or a quoted name
 * holds. The mark of a comment that nothing closes is none. The last mark
 * found is kept: it is also the first one from each offset between the search
 * that found it and itself, so that a text of many declarations and few marks
 * is read once.
 */
function markReader(content: string) {
  const lastClosed = content.lastIndexOf("*/");
  const none = { start: content.length, end: content.length, ends: false };
  let mark = none;
  let since = Infinity;
  const search = (from: number): typeof none => {
    MARK_RE.lastIndex = from;
    for (const { 0: found, index: start } of content.matchAll(MARK_RE)) {
      if (found !== "/*") return { start, end: start + found.length, ends: found === ";" };
      if (start + 2 <= lastClosed) return { start, end: content.indexOf("*/", start + 2) + 2, ends: false };
    }
    return none;
  };
  return (from: number): typeof none | undefined => {
    if (from < since || from > mark.start) {
      mark = search(from);
      since = from;
    }
    return mark === none ? undefined : mark;
  };
}

/** The offset after the semicolon that ends the statement whose text goes on at `from`, or none. */
function statementEnd(nextMark: ReturnType<typeof markReader>, from: number): number | undefined {
  let mark = nextMark(from);
  while (mark !== undefined && !mark.ends) mark = nextMark(mark.end);
  return mark?.end;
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
  const nextMark = markReader(content);
  let from = 0;
  let counter = 0;
  let ends = true;
  for (const { parts, start, headerEnd } of headers(content)) {
    if (start < from) continue;
    const end: number | undefined = ends ? statementEnd(nextMark, headerEnd) : undefined;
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
 * comment or a string of another holds is part of that other.
 */
export function schemaDeclarations(content: string): SchemaDeclaration[] {
  const all = Array.from(headers(content));
  const nextMark = markReader(content);
  const declarations: SchemaDeclaration[] = [];
  for (let at = 0; at < all.length;) {
    const { kind, parts, start, headerEnd } = all[at]!;
    let mark = nextMark(headerEnd);
    at += 1;
    while (mark !== undefined && !mark.ends && mark.start < (all[at]?.start ?? content.length)) {
      while (at < all.length && all[at]!.start < mark.end) at += 1;
      mark = nextMark(mark.end);
    }
    const next = all[at]?.start ?? content.length;
    const end = mark?.ends ? Math.min(mark.end, next) : next;
    declarations.push({ kind, name: parts.join("."), ownName: parts.at(-1)!, start, headerEnd, text: content.slice(start, end) });
  }
  return declarations;
}

/** `text` with a blank for each comment, string and quoted name: the words of the statement alone. */
export const statementWords = (text: string): string => text.replace(HIDDEN_RE, " ");

/** A table a foreign key names; a string that starts with the word holds a text, not a key. */
const REFERENCE = String.raw`(?<![\p{L}\p{N}_$'"])REFERENCES\s+(${PLAIN_NAME})`;
/** The same in the text of a table, or a comment, a string or a quoted name that holds none. */
const DECLARED_KEY_RE = new RegExp(`${REFERENCE}|${HIDDEN}`, "giu");
/** The same out of one, with what may follow it in a key and does not in a sentence, or a comment, line by line. */
const OTHER_KEY_RE = new RegExp(String.raw`${REFERENCE}(?=[^\S\n]*(?:[(),;'"\x60\n]|$)|\s+(?:ON|MATCH|NOT|NULL|DEFERRABLE|INITIALLY)\b)|(?:--|\/\/)[^\n]*|\/\*(?:(?!\*\/)[^\n])*`, "giu");
const ALTERATION_RE = new RegExp(String.raw`ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${PLAIN_NAME}\s+ADD\b`, "giu");

/** The statements of `content` that add to a table, in order; one without a semicolon goes on to the end. */
function alterations(content: string): CodeRange[] {
  const nextMark = markReader(content);
  const ranges: CodeRange[] = [];
  let end = 0;
  for (const { 0: header, index: start } of content.matchAll(ALTERATION_RE)) {
    if (start < end) continue;
    end = statementEnd(nextMark, start + header.length) ?? content.length;
    ranges.push({ start, end });
  }
  return ranges;
}

/**
 * The tables the foreign keys of `content` name: in the declarations of its
 * tables, in the statements that alter one, and in any other code. A sentence
 * that "references the user" is none of them.
 */
export function foreignKeyTables(content: string): { readonly name: string; readonly ownName: string }[] {
  const tables = schemaDeclarations(content).filter(({ kind }) => kind === "table");
  const declared = tables.flatMap(({ text }) => Array.from(text.matchAll(DECLARED_KEY_RE), ([, written]) => written));
  const inTable = within(tables.map(({ start, text }) => ({ start, end: start + text.length })));
  const altered = within(alterations(content));
  const inCode = within(codeRanges(content));
  const others = Array.from(content.matchAll(OTHER_KEY_RE), ({ 1: written, index }) =>
    (!inTable(index) && (altered(index) || inCode(index)) ? written : undefined));
  return [...declared, ...others].flatMap((written) => {
    const parts = nameParts(written ?? "");
    return parts.length === 0 ? [] : [{ name: parts.join("."), ownName: parts.at(-1)! }];
  });
}
