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
