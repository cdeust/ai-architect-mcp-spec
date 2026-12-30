import { foreignKeyTables, schemaDeclarations, statementWords, type HardOutputRuleViolation, type SectionType } from "@prd-gen/core";
import { excerpt, findPatternViolations, makeViolation } from "./helpers.js";

// Rule 6: No AnyCodable
export function checkNoAnyCodable(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  return findPatternViolations(
    /\bAny(?:Codable|Encodable|Decodable|JSON)\b/g,
    content,
    "no_any_codable",
    sectionType,
    "Found prohibited AnyCodable/AnyEncodable/AnyDecodable/AnyJSON type",
  );
}

const CLOCK_RE = /\b(?:NOW\s*\(\s*\)|CURRENT_TIMESTAMP\b)/i;

/** The words of a statement from its first WHERE on; without one, its last character, which names no clock. */
const condition = (words: string): string => words.slice(words.search(/\bWHERE\b/i));

// Rule 5: No NOW() in Partial Indexes
export function checkNoNowInPartialIndexes(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  return schemaDeclarations(content)
    .filter(({ kind, text }) => kind === "index" && CLOCK_RE.test(condition(statementWords(text))))
    .map(({ text }) => makeViolation(
      "no_now_in_partial_indexes",
      sectionType,
      "NOW()/CURRENT_TIMESTAMP in partial index WHERE clause — evaluated once at creation, not at query time",
      excerpt(text),
    ));
}

/** Whether `name` is a word of `text`, in any case. */
function names(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_$])${escaped}(?![\\p{L}\\p{N}_$])`, "iu").test(text);
}

// Rule 4: No Orphan DDL
export function checkNoOrphanDDL(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  return schemaDeclarations(content)
    .filter(({ kind, ownName, start, headerEnd }) =>
      kind === "type" && !names(content.slice(0, start), ownName) && !names(content.slice(headerEnd), ownName))
    .map(({ name }) => makeViolation(
      "no_orphan_ddl",
      sectionType,
      `Type '${name}' is defined but never referenced by any table or column`,
      `CREATE TYPE/ENUM ${name}`,
    ));
}

// Rule 21: FK References Exist
export function checkFKReferencesExist(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  const tables = new Set(schemaDeclarations(content).filter(({ kind }) => kind === "table").map(({ ownName }) => ownName.toLowerCase()));
  if (tables.size === 0) return [];
  // A document also writes the column after the table, within its quotes or not: `users.id`, `users(id)`.
  return Array.from(foreignKeyTables(content))
    .filter(({ parts }) => !parts.flatMap((part) => [part, ...part.split(/[.(]/)]).some((part) => tables.has(part.trim().toLowerCase())))
    .map(({ name }) => makeViolation(
      "fk_references_exist",
      sectionType,
      `Foreign key references table '${name}' which has no CREATE TABLE in the data model`,
      `REFERENCES ${name}`,
    ));
}
