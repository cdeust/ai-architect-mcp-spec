/**
 * The schema declarations of a data-model section.
 *
 * A declaration is `CREATE`, its kind, its name and the start of what it
 * declares: "no CREATE TABLE and no migration" once declared a table named
 * `and`, whose claim a judge had to refuse. It stands where a statement may:
 * a word, a comma or a quote before `CREATE` on its line makes it part of a
 * sentence or of a text. The forms are those of PostgreSQL, the dialect the
 * drafter is asked for (section-prompts.ts), with the quoted names, `LIKE`
 * and `VIRTUAL` of the others and the bare `CREATE ENUM`.
 * source: https://www.postgresql.org/docs/current/sql-commands.html
 */

const NAME_PART = String.raw`(?:"[^"\n]+"|\x60[^\x60\n]+\x60|\[[^[\]\n]+\]|[\p{L}\p{N}_$]+)`;
const NAME = String.raw`${NAME_PART}(?:\s*\.\s*${NAME_PART})*`;
const MODIFIERS = String.raw`(?:(?:OR\s+REPLACE|GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED|FOREIGN|VIRTUAL|UNIQUE|RECURSIVE|MATERIALIZED)\s+)*`;
const IF_NEW = String.raw`(?:IF\s+NOT\s+EXISTS\s+)?`;
const QUERY = String.raw`\s+AS\s*(?:\(|(?:SELECT|WITH|VALUES|TABLE)\b)`;

/** What each kind of declaration is, after its modifiers: the name, then the start of what it declares. */
const KINDS = [
  String.raw`TABLE\s+${IF_NEW}(?<table>${NAME})(?:\s*\(|${QUERY}|\s+PARTITION\s+OF\s|\s+OF\s+${NAME}\s*[(;]|\s+LIKE\s+${NAME}\s*;|\s+USING\s+${NAME}\s*\()`,
  String.raw`(?:TYPE|ENUM)\s+(?<type>${NAME})(?:\s*[(;]|\s+AS\s*(?:\(|(?:ENUM|RANGE)\b))`,
  String.raw`INDEX\s+(?:CONCURRENTLY\s+)?${IF_NEW}(?:(?<index>${NAME})\s*\(|(?:(?<named>${NAME})\s+)?ON\s+(?:ONLY\s+)?(?<on>${NAME})\s*(?:USING\s+${NAME}\s*)?\()`,
  String.raw`VIEW\s+${IF_NEW}(?<view>${NAME})(?:\s*\(|\s+WITH\s*\(|${QUERY})`,
];
const NAME_PART_RE = new RegExp(NAME_PART, "gu");
const DECLARATION_RE = new RegExp(String.raw`CREATE\s+${MODIFIERS}(?:${KINDS.join("|")})`, "giu");

/** What ends a statement, or hides the semicolon that would: a comment, a string or a quoted name; a comment never closed hides the rest. */
const END_OR_HIDDEN_RE = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'[^'\n]*'|"[^"\n]*"|;/g;

/** The offset after the semicolon that ends the statement whose text goes on at `from`, or none. */
function statementEnd(content: string, from: number): number | undefined {
  END_OR_HIDDEN_RE.lastIndex = from;
  for (let found = END_OR_HIDDEN_RE.exec(content); found; found = END_OR_HIDDEN_RE.exec(content)) {
    if (found[0] === ";") return END_OR_HIDDEN_RE.lastIndex;
  }
  return undefined;
}

/** Whether a statement may start at `index`: no word, comma or opening quote stands before it on its line. */
function startsStatement(content: string, index: number): boolean {
  let before = index - 1;
  while (/[^\S\n]/.test(content[before] ?? "")) before -= 1;
  return !/[\p{L}\p{N}_,'"‘“«]/u.test(content[before] ?? "");
}

/** A name without the quotes and the blanks between its parts, whose own text is kept; an index without a name goes by its table. */
function declaredName({ table, type, index, named, on, view }: Record<string, string | undefined>): string {
  const written = (table ?? type ?? index ?? named ?? on ?? view)!;
  return Array.from(written.matchAll(NAME_PART_RE), ([part]) => part.replace(/["\x60[\]]/g, "")).join(".");
}

/**
 * The declarations of `content`, in order, each with its offsets, from
 * `CREATE` through the semicolon that ends it: one in a comment, a string or a
 * quoted name of the statement does not. A declaration without one is none,
 * and one inside another is part of it. Linear: each search for a semicolon
 * starts where the last one ended, and the first that finds none is the last.
 */
export function* dataModelStatements(content: string) {
  let from = 0;
  let counter = 0;
  for (const { 0: header, index: start, groups } of content.matchAll(DECLARATION_RE)) {
    if (start < from || !startsStatement(content, start)) continue;
    // A header may end with the semicolon itself (`CREATE TYPE status;`).
    const end = statementEnd(content, start + header.length - 1);
    if (end === undefined) return;
    from = end;
    counter += 1;
    const name = declaredName(groups!);
    const id = `DDL-${counter.toString().padStart(2, "0")}-${name.toUpperCase().replace(/[^\p{L}\p{N}_]+/gu, "_")}`;
    yield { id, name, start, end: from };
  }
}
