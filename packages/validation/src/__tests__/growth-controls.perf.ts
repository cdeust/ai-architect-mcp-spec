/**
 * Controls of the growth exponent (growth.ts): two workloads whose growth is
 * known, each asserted to read at or over GROWTH_EXPONENT_CEILING on every
 * run. If either reads under it, the instrument no longer tells quadratic work
 * from linear, and the sub-quadratic assertions of the other *.perf.ts files
 * prove nothing.
 *
 * source: owner decision on #419 (2026-12-01): "an injected quadratic worker
 * and the mixed one (quadratic part = linear part at n)".
 */
import { describe, expect, it } from "vitest";
import { GROWTH_EXPONENT_CEILING, growthExponent } from "./growth.js";

/** Where the workloads leave their result, so that no loop is optimised away. */
let sink = 0;

/** n² steps. */
function quadratic(n: number): number {
  let acc = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) acc = (acc + (i ^ j)) | 0;
  return acc;
}

/** `rate`·n steps. */
function linear(n: number, rate: number): number {
  let acc = 0;
  for (let i = 0; i < n * rate; i++) acc = (acc + (i ^ rate)) | 0;
  return acc;
}

const SIZE = 1000;

describe("controls of the growth exponent", () => {
  it("reads an injected quadratic worker at or over the ceiling", () => {
    const exponent = growthExponent((n: number) => void (sink ^= quadratic(n)), (n) => n, SIZE, "quadratic control");
    expect(exponent).toBeGreaterThanOrEqual(GROWTH_EXPONENT_CEILING);
  });

  it("reads a mixed worker, its quadratic part equal to its linear part at n, at or over the ceiling", () => {
    // SIZE·m + m² steps: at m = SIZE the two parts are equal.
    const exponent = growthExponent((n: number) => void (sink ^= linear(n, SIZE) ^ quadratic(n)), (n) => n, SIZE, "mixed control");
    expect(exponent).toBeGreaterThanOrEqual(GROWTH_EXPONENT_CEILING);
    expect(Number.isInteger(sink)).toBe(true);
  });
});
