// The rules on a schema read each statement once, however many the section holds and whether they end or not.
import { expect, it } from "vitest";
import { checkFKReferencesExist, checkNoNowInPartialIndexes, checkNoOrphanDDL } from "../hard-output-rules/rules/database-rules.js";
import { GROWTH_EXPONENT_CEILING, growthExponent } from "./growth.js";

const of = (unit: (i: number) => string) => (n: number) => Array.from({ length: n }, (_, i) => unit(i)).join("\n");
for (const [label, rule, text] of [
  ["foreign keys", checkFKReferencesExist, of((i) => `CREATE TABLE t${i} (a int REFERENCES t${i});`)],
  ["foreign keys without an end", checkFKReferencesExist, of((i) => `CREATE TABLE t${i} (a int REFERENCES t${i})`)],
  ["indexes on the clock", checkNoNowInPartialIndexes, of((i) => `CREATE INDEX i${i} ON t (a) WHERE at > NOW()`)],
  ["alterations without an end", checkFKReferencesExist, of((i) => (i ? `ALTER TABLE t ADD a${i} int REFERENCES t` : "CREATE TABLE t (a int);"))],
  ["alterations with comments and without an end", checkFKReferencesExist, of((i) => (i ? "ALTER TABLE t ADD a int -- b" : "CREATE TABLE t (a int);"))],
  ["comments never closed after a key", checkFKReferencesExist, of((i) => (i ? "REFERENCES t /* a" : "CREATE TABLE t (a int);"))],
  ["comments never closed in tables", checkFKReferencesExist, of((i) => `CREATE TABLE t${i} (a int) /* a`)],
  ["declarations without a mark", checkNoOrphanDDL, of((i) => `CREATE TABLE t${i} (a int)`)],
  ["comments closed before one never closed", checkNoOrphanDDL, of((i) => `CREATE TABLE t${i} (a int /* b */) /* a`)],
  ["declarations in a string of another", checkNoOrphanDDL, of((i) => (i ? "CREATE TYPE x AS (a int)" : "CREATE TABLE t (a text DEFAULT \"").replace("\n", " "))],
  ["one type among many tables", checkNoOrphanDDL, of((i) => (i ? `CREATE TABLE t${i} (a int);` : "CREATE TYPE s AS ENUM ('a');"))],
] as const) {
  it(`reads a growing schema without repeated scans (${label})`, () => {
    expect(growthExponent((content) => rule(content, "data_model"), text, 1024, label)).toBeLessThan(GROWTH_EXPONENT_CEILING);
  });
}
