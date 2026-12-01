/**
 * The growth exponent of the *.perf.ts files: how a case's CPU time grows with
 * its input, read over four sizes, not one doubling. It is a statistical
 * regression test, not a proof: it catches growth past n^1.4 on the inputs a
 * case builds, with the noise of the machine it runs on, and says nothing of
 * an input it does not build.
 *
 * A case gives a builder of its input from a size `n` and the size it was
 * written for, `size`. Its input is built at size/4, size/2, size and 2·size;
 * each pass takes one sample of each of the four, back to back; one warm-up
 * pass, then PASSES passes, and the fastest sample of each size is its time T.
 * The exponent is log(T(2·size) / T(size/4)) / log(8): 1 for linear work, 2 for
 * quadratic. Every input size and the timing of the cases are the ones they
 * were written with (owner decision on #419, 2026-12-01).
 *
 * A sample sizes itself: it runs the case in groups of 1, 2, 4, … runs until
 * the CPU clock has advanced SAMPLE_TARGET_MS or more, and is the CPU time per
 * run. No count is calibrated beforehand and nothing is retried: a short input
 * runs more times, a long one once. The clock is cpu-clock.ts's, chosen by its
 * measured step, at most 1/32 of the target.
 * Each exponent prints the sizes, the runs of each fastest sample, the four
 * per-run times and itself, so a run on any machine, a hosted one included,
 * reports its numbers.
 */
import { CLOCK_LINE, SAMPLE_TARGET_MS, cpuMillis } from "./cpu-clock.js";

// The process clock counts every thread of the process, V8's background compiler and garbage collector included:
// their work lands on a sample by chance and bends the exponent. On Linux the thread clock is too coarse and the
// process clock is chosen: the hosted regression run on #420 (job 142937117513) read 1.41 for listMarker, whose
// sizes go to about 64000 characters, a case that grows linearly (measured on macOS outside the suite, from 8000 to
// 512000 characters: x1.9 per doubling). On macOS, on the same samples, the process clock read up to 1.85 times the
// thread clock by default, and 1.00 with --single-threaded (measured 2026-12-01, three runs). vitest.perf.config.ts
// starts the perf workers with --single-threaded, so V8 runs no background thread of its own; node's platform and
// libuv threads remain. A perf file started any other way does not measure.
//
// With no background thread, the garbage collector works on this thread: the garbage of earlier samples, of other
// sizes, is collected inside whichever sample runs out of room, and bends the exponent (gate-macos on #420, run of
// 2026-12-01 22:14: blockquote mentions read 1.41 for a case that doubles in time per doubling of its input from
// 2000 items on). So each sample starts on a collected heap (`--expose-gc`, `gc()` below): what it collects is the
// garbage of its own runs.
for (const flag of ["--single-threaded", "--expose-gc"]) {
  if (!process.execArgv.includes(flag)) {
    throw new Error(`perf files run in a node started with ${flag} (vitest.perf.config.ts): run them with pnpm test:perf`);
  }
}
const collect = globalThis.gc as () => void;

// Once per perf file (each file loads this module once): which clock measures, and how fine it is.
console.log(CLOCK_LINE);

/**
 * The exponent a case must stay under.
 *
 * source: derivation and measurement of the owner (Fable 5.2) on #419,
 * 2026-12-01. For work a·n + b·n², the old ratio T(2n)/T(n) under 3.0 fails
 * when b·n ≥ a; the exponent over (n/4, 2n) under 1.4 fails when b·n ≥ 0.91·a:
 * slightly stricter. Measured with load averages of 21 to 67 on 10 cores, 15
 * runs each: linear cases read 0.95 to 1.21; a quadratic control 1.96 to 2.09;
 * a mixed control with its quadratic part equal to its linear part at n read
 * 1.38 to 1.53 (analytically 1.42, on the ceiling), so the control kept is the
 * one with the quadratic part twice the linear part, 1.58 (growth-controls).
 */
export const GROWTH_EXPONENT_CEILING = 1.4;

/**
 * Passes: one warm-up, then five timed. source: the owner's table on #419
 * (2026-12-01): five passes over the four sizes read the ranges above; the
 * former estimator was three warm-ups and the fastest of 15 pairs (8f252ab).
 */
export const WARM_UP_PASSES = 1;
export const PASSES = 5;

/**
 * One sample of `run(input)`, on a heap collected just before it: runs in
 * groups of 1, 2, 4, … until the clock has advanced SAMPLE_TARGET_MS or more. postcondition: { perRun, runs }: the CPU
 * time per run, and the count of runs it was taken on.
 */
function sample<T>(run: (input: T) => void, input: T): { perRun: number; runs: number } {
  collect();
  const started = cpuMillis();
  let runs = 0;
  for (let group = 1; ; group *= 2) {
    for (let i = 0; i < group; i++) run(input);
    runs += group;
    const elapsed = cpuMillis() - started;
    if (elapsed >= SAMPLE_TARGET_MS) return { perRun: elapsed / runs, runs };
  }
}

/**
 * The growth exponent of `run` over its inputs of size/4, size/2, size and
 * 2·size (see the file's comment). `minimum` is a size the case needs for its
 * structure (rows that meet the first of their set from row 1024 on, for
 * instance): size/4 must not be under it, or the case is refused, and the
 * case raises its `size`. `label` names the input in the report.
 * postcondition: the exponent; an Error when size/4 is under `minimum`.
 */
export function growthExponent<T>(run: (input: T) => void, build: (n: number) => T, size: number, label = "", minimum = 1): number {
  const sizes = [Math.floor(size / 4), Math.floor(size / 2), size, 2 * size];
  if (sizes[0]! < minimum) throw new Error(`size ${size} puts its quarter, ${sizes[0]}, under the minimum ${minimum} of the case`);
  const inputs = sizes.map(build);
  const fastest = sizes.map(() => ({ perRun: Infinity, runs: 0 }));
  for (let pass = 0; pass < WARM_UP_PASSES + PASSES; pass++) {
    inputs.forEach((input, i) => {
      const taken = sample(run, input);
      if (pass >= WARM_UP_PASSES && taken.perRun < fastest[i]!.perRun) fastest[i] = taken;
    });
  }
  const exponent = Math.log(fastest[3]!.perRun / fastest[0]!.perRun) / Math.log(sizes[3]! / sizes[0]!);
  console.log(
    `growth${label ? ` ${label}` : ""}: n=${sizes.join("/")} runs=${fastest.map((s) => s.runs).join("/")} ` +
      `T=${fastest.map((s) => s.perRun.toFixed(4)).join("/")} ms per run exponent=${exponent.toFixed(2)}`,
  );
  return exponent;
}
