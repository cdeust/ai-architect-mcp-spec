// Representative complete documents only. The growth estimate is an empirical
// guard; the monotone cursor, not the timing, bounds the unfinished suffix.
import { expect, it } from "vitest";
import { GROWTH_EXPONENT_CEILING, growthExponent } from "../../../validation/src/__tests__/growth.js";
import { extractClaims } from "../claim-extractor.js";
import { extractClaimSpans } from "../claim-spans.js";

const ddl = (n: number) => Array.from({ length: n }, (_, i) =>
  `CREATE TABLE orders_${i} (\n  id integer PRIMARY KEY\n);`).join("\n");
for (const [label, read] of [["claims", extractClaims], ["spans", extractClaimSpans]] as const) {
  it(`reads ordinary complete schema declarations without repeated scans (${label})`, () => {
    expect(growthExponent(text => read("data_model", text), ddl, 1024, `DDL ${label}`))
      .toBeLessThan(GROWTH_EXPONENT_CEILING);
  });
}
for (const [section, prefix] of [["requirements", "FR"], ["acceptance_criteria", "AC"]] as const) {
  it(`reads a growing ${section} document with the shared definition prefix`, () => {
    const definitions = (n: number) => Array.from({ length: n }, (_, i) =>
      `  - ${prefix}-${String(i).padStart(3, "0")}: Export record ${i}.`).join("\n");
    expect(growthExponent(text => extractClaims(section, text), definitions, 1024, section))
      .toBeLessThan(GROWTH_EXPONENT_CEILING);
  });
}
// Prose that opens a declaration again and again and never ends one, and words that begin like a security term.
for (const [label, section, unit] of [
  ["an unclosed bracket", "data_model", "CREATE TABLE ["], ["an unclosed quote", "data_model", 'CREATE TABLE "x '],
  ["blanks after a name", "data_model", " "], ["a dotted name", "data_model", "x."], ["blanks before", "data_model", " CREATE"],
  ["complete headers without a semicolon", "data_model", "\nCREATE TABLE x ("],
  ["comments never closed", "data_model", " /* CREATE"], ["comments never closed after a word", "data_model", " CREATE TABLE /*"], ["comments of one line", "data_model", " CREATE -- "],
  ["comments after a name", "data_model", " /* a */"], ["comments after words", "data_model", " and /* a */"], ["comments that hold a declaration", "data_model", " and /* CREATE TABLE x"], ["lines that hold a declaration", "data_model", "\n-- CREATE TABLE x"], ["words after a name", "data_model", " and"], ["semicolons in comments alone", "data_model", " (a int) -- x;\nCREATE TABLE x"], ["mentions on one line", "data_model", " and no CREATE TYPE and"],
  ["backticks", "data_model", " ` `` CREATE TYPE x"], ["statements on one line", "data_model", ";    CREATE TYPE x"],
  ["shared letters", "security_considerations", "shareHASHtokenizatio"], ["capitals", "security_considerations", "SHA"],
  ["ordinary words", "security_considerations", "shared possession, "], ["ordinary words run together", "security_considerations", "handshake"],
] as const) {
  it(`reads a growing text without repeated scans (${label})`, () => {
    expect(growthExponent(text => extractClaims(section, text), (n: number) => "CREATE TABLE x" + unit.repeat(n), 4096, label))
      .toBeLessThan(GROWTH_EXPONENT_CEILING);
  });
}
it("reads a quoted name of any length without repeated scans", () => {
  expect(growthExponent(text => extractClaims("data_model", text), (n: number) => `CREATE TABLE "x${" ".repeat(n)}" (id int);`, 4096, "a quoted name"))
    .toBeLessThan(GROWTH_EXPONENT_CEILING);
});
