/**
 * Controls of the growth exponent (growth.ts): workloads whose growth is
 * known. The quadratic and the mixed one must read at or over
 * GROWTH_EXPONENT_CEILING on every run, the linear one under it. If a control
 * reads on the wrong side, the instrument no longer tells quadratic work from
 * linear on this machine, and the sub-quadratic assertions of the other
 * *.perf.ts files, statistical regression tests and not proofs, say nothing.
 *
 * source: owner decisions on #419 (2026-12-01): an injected quadratic worker,
 * a mixed one (quadratic part twice the linear part at n), and a linear one
 * that must stay under the ceiling.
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

  it("reads a mixed worker, its quadratic part twice its linear part at n, at or over the ceiling", () => {
    // SIZE·m + 2·m² steps: at m = SIZE the quadratic part is twice the linear one (b·n = 2a), an exponent of 1.58
    // over SIZE/4 to 2·SIZE. With b·n = a the exponent is 1.42, too close to 1.4 to tell on every run (owner
    // decision on #419: it read 1.38 to 1.53).
    const exponent = growthExponent(
      (n: number) => void (sink ^= linear(n, SIZE) ^ quadratic(n) ^ quadratic(n)),
      (n) => n,
      SIZE,
      "mixed control",
    );
    expect(exponent).toBeGreaterThanOrEqual(GROWTH_EXPONENT_CEILING);
  });

  it("reads a linear worker under the ceiling", () => {
    const exponent = growthExponent((n: number) => void (sink ^= linear(n, SIZE)), (n) => n, SIZE, "linear control");
    expect(exponent).toBeLessThan(GROWTH_EXPONENT_CEILING);
    expect(Number.isInteger(sink)).toBe(true);
  });
});
