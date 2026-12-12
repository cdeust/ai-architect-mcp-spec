/**
 * The test claims' declaration pattern stays linear, counted
 * (regexp-steps.ts): the regular-expression steps of the extractor and of the
 * span reader may not grow faster than n^STEP_EXPONENT_CEILING per doubling.
 * The former pattern held `\w*Test\w*` before `\s*\(`, which backtracked over
 * a long name holding `Test` with no `(` after it, and the evidence of each
 * declaration was found by splitting the whole section again.
 *
 * These cases timed the CPU before (test-claims.perf.ts, growth.ts): a gate
 * run beside another on a host short of memory read 1.4117 against a ceiling
 * of 1.4 on a linear case. A count does not depend on the host.
 */
import { describe, expect, it, vi } from "vitest";
import { STEP_EXPONENT_CEILING, stepExponents } from "../../../validation/src/__tests__/regexp-steps.js";

// Each case's work is its children, each bounded by STEP_CHILD_TIMEOUT_MS: the case itself has no wall-clock bound.
vi.setConfig({ testTimeout: 0 });

const extractor = new URL("../../dist/claim-extractor.js", import.meta.url);
const spans = new URL("../../dist/claim-spans.js", import.meta.url);
const SIZES = [32, 64, 128];

describe("test claims stay linear, counted", () => {
  // One declaration keyword, then a name of n repetitions of `Test` and no `(`.
  const name = (n: number) => `func ${"Test".repeat(n)} is described in prose`;
  // n test declarations.
  const many = (n: number) => Array.from({ length: n }, (_, i) => `def test_${i}():\n    assert ${i}`).join("\n");
  // A name of n capitals then a lower-case letter, and one of n capital-lower pairs: the inputs CodeQL
  // js/polynomial-redos named for the former word pattern.
  const capitals = (n: number) => `func ${"A".repeat(4 * n)}a()`;
  const pairs = (n: number) => `func ${"Aa".repeat(2 * n)}()`;

  it.each([
    ["a long name holding Test with no parenthesis (claims)", extractor, "extractClaims", name],
    ["a long name holding Test with no parenthesis (spans)", spans, "extractClaimSpans", name],
    ["many test declarations (claims)", extractor, "extractClaims", many],
    ["many test declarations (spans)", spans, "extractClaimSpans", many],
    ["a long run of capitals then a lower-case letter (claims)", extractor, "extractClaims", capitals],
    ["many capital-lower pairs (claims)", extractor, "extractClaims", pairs],
  ] as const)("%s", async (label, module, fn, build) => {
    const read = await stepExponents(module, fn, (n) => ["testing", build(n)], SIZES);
    expect(read.every((exponent) => exponent < STEP_EXPONENT_CEILING), `${label}: ${read.map((e) => e.toFixed(3)).join(", ")}`).toBe(true);
  });
});
