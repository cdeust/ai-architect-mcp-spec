/**
 * Growth (anti-ReDoS) assertion for the test claims' declaration pattern.
 *
 * Run alone by `pnpm test:perf` (vitest.perf.config.ts), like the validation
 * cases whose method it reuses (growth.ts, cpu-clock.ts): the CPU time of the
 * extractor and of the span reader must grow less than n^GROWTH_EXPONENT_CEILING.
 * The former pattern held `\w*Test\w*` before `\s*\(`, which backtracked over
 * a long name holding `Test` with no `(` after it.
 */

import { describe, expect, it } from "vitest";
import { GROWTH_EXPONENT_CEILING, growthExponent } from "../../../validation/src/__tests__/growth.js";
import { extractClaims } from "../claim-extractor.js";
import { extractClaimSpans } from "../claim-spans.js";

describe("test claims stay sub-quadratic", () => {
  // One declaration keyword, then a name of n repetitions of `Test` and no `(`.
  const build = (n: number) => `func ${"Test".repeat(n)} is described in prose`;

  it("a long name holding Test with no parenthesis (claims)", () => {
    expect(growthExponent((input: string) => extractClaims("testing", input), build, 8000, "test claims"))
      .toBeLessThan(GROWTH_EXPONENT_CEILING);
  });

  it("a long name holding Test with no parenthesis (spans)", () => {
    expect(growthExponent((input: string) => extractClaimSpans("testing", input), build, 8000, "test spans"))
      .toBeLessThan(GROWTH_EXPONENT_CEILING);
  });

  // n test declarations: each one's evidence and span were found by re-splitting the section (quadratic).
  const many = (n: number) => Array.from({ length: n }, (_, i) => `def test_${i}():\n    assert ${i}`).join("\n");

  it("many test declarations (claims)", () => {
    expect(growthExponent((input: string) => extractClaims("testing", input), many, 8000, "many test claims"))
      .toBeLessThan(GROWTH_EXPONENT_CEILING);
  });

  it("many test declarations (spans)", () => {
    expect(growthExponent((input: string) => extractClaimSpans("testing", input), many, 8000, "many test spans"))
      .toBeLessThan(GROWTH_EXPONENT_CEILING);
  });

  // A name of n capitals then a lower-case letter, and one of n capital-lower pairs: the inputs CodeQL
  // js/polynomial-redos named for the former word pattern. Non-regression guards: that pattern measured
  // linear on them in V8 too.
  const capitals = (n: number) => `func ${"A".repeat(4 * n)}a()`;
  const pairs = (n: number) => `func ${"Aa".repeat(2 * n)}()`;

  it("a name of a long run of capitals then a lower-case letter (claims)", () => {
    expect(growthExponent((input: string) => extractClaims("testing", input), capitals, 8000, "capital-run test claims"))
      .toBeLessThan(GROWTH_EXPONENT_CEILING);
  });

  it("a name of many capital-lower pairs (claims)", () => {
    expect(growthExponent((input: string) => extractClaims("testing", input), pairs, 8000, "capital-pair test claims"))
      .toBeLessThan(GROWTH_EXPONENT_CEILING);
  });
});
