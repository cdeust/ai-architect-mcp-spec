/**
 * The growth exponent of the *.perf.ts files: how a case's CPU time grows with
 * its input, read over four sizes, not one doubling.
 *
 * A case gives a builder of its input from a size `n` and the size it was
 * written for, `size`. Its input is built at size/4, size/2, size and 2·size;
 * each pass runs the four back to back, each as one batch of k runs timed on
 * the thread CPU clock (cpu-clock.ts); one warm-up pass, then PASSES passes,
 * and the fastest batch of each size is its time T. The exponent is
 * log(T(2·size) / T(size/4)) / log(8): 1 for linear work, 2 for quadratic.
 * Every input size and the timing of the cases are the ones they were written
 * with; what changed is the statistic (owner decision on #419, 2026-12-01).
 *
 * k is one count for the four sizes: the smallest whose k runs of the size/4
 * input cost 2 × MIN_SAMPLE_MS. When the fastest size/4 batch of the passes is
 * still under MIN_SAMPLE_MS, k is doubled and the passes run again, at most
 * DOUBLINGS times; then the case is refused ("input too small to measure"),
 * never clamped: a clamped quotient of a 0.011 ms sample read a quadratic case
 * as 0.09 (review of #419 at 9c64532). The clock is cpu-clock.ts's, chosen by
 * its measured step.
 * Each exponent prints n, k, the four times and itself, so a run on any
 * machine, a hosted one included, reports its numbers.
 */
import { CLOCK, CLOCK_LINE, MIN_SAMPLE_MS, cpuMillis } from "./cpu-clock.js";

export { MIN_SAMPLE_MS };

// Once per perf file (each file loads this module once): which clock measures, and how fine it is.
console.log(CLOCK_LINE);

/** Times the passes are run again, each with k doubled, while the size/4 batch stays under the floor (k x 8 at most). */
const DOUBLINGS = 3;

/**
 * The exponent a case must stay under.
 *
 * source: derivation and measurement of the owner (Fable 5.2) on #419,
 * 2026-12-01. For work a·n + b·n², the old ratio T(2n)/T(n) under 3.0 fails
 * when b·n ≥ a; the exponent over (n/4, 2n) under 1.4 fails when b·n ≥ 0.91·a:
 * slightly stricter. Measured with load averages of 21 to 67 on 10 cores, 15
 * runs each: linear cases read 0.95 to 1.21; a quadratic control 1.96 to 2.09;
 * a mixed control (its quadratic part equal to its linear part at n) 1.38 to
 * 1.53, caught 14 to 15 times in 15, where the old ratio caught it 2 to 6 times.
 */
export const GROWTH_EXPONENT_CEILING = 1.4;

/**
 * Passes: one warm-up, then five timed. source: the owner's table on #419
 * (2026-12-01): five passes over the four sizes read the ranges above; the
 * former estimator was three warm-ups and the fastest of 15 pairs (8f252ab).
 */
export const WARM_UP_PASSES = 1;
export const PASSES = 5;

/** The CPU time of `times` consecutive runs of `run(input)`. */
function batch<T>(run: (input: T) => void, input: T, times: number): number {
  const started = cpuMillis();
  for (let i = 0; i < times; i++) run(input);
  return cpuMillis() - started;
}

/**
 * The growth exponent of `run` over its inputs of size/4, size/2, size and
 * 2·size (see the file's comment). `minimum` is a size the case needs for its
 * structure (rows that meet the first of their set from row 1024 on, for
 * instance): size/4 must not be under it, or the case is refused, and the
 * case raises its `size`. `label` names the input in the report.
 * postcondition: the exponent; an Error when size/4 is under `minimum`, or
 * ("input too small to measure") when the fastest size/4 batch is still under
 * MIN_SAMPLE_MS after DOUBLINGS doublings of k, or when a batch read no time.
 */
export function growthExponent<T>(run: (input: T) => void, build: (n: number) => T, size: number, label = "", minimum = 1): number {
  const sizes = [Math.floor(size / 4), Math.floor(size / 2), size, 2 * size];
  if (sizes[0]! < minimum) throw new Error(`size ${size} puts its quarter, ${sizes[0]}, under the minimum ${minimum} of the case`);
  const inputs = sizes.map(build);
  // k: the smallest count whose runs of the smallest input cost twice the floor, found on batches, not on single
  // runs: once every input has run once, k doubles until a batch costs that much, then the smallest k between the
  // last two that still does is taken. Each batch is the fastest of PASSES, the statistic the passes take, so k is
  // set on the time the passes will see. Measured 2026-12-01: k from the time of one run (fastest of five) gave
  // batches of 0.30 to 0.43 ms in the passes; k from the faster of two batches, under load averages of 15 to 130 on
  // 10 cores, gave fastest batches of 0.30 to 0.499 ms in 14 of 513 exponents (eight runs of the suite).
  for (const input of inputs) run(input);
  const target = 2 * MIN_SAMPLE_MS;
  const costs = (times: number): number => {
    let best = Infinity;
    for (let i = 0; i < PASSES; i++) best = Math.min(best, batch(run, inputs[0]!, times));
    return best;
  };
  let high = 1;
  while (costs(high) < target) high *= 2;
  let low = Math.floor(high / 2);
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (costs(middle) >= target) high = middle;
    else low = middle;
  }
  let k = high;
  let fastest = sizes.map(() => Infinity);
  const timeOf = (t: number): string => t.toFixed(3);
  for (let doubling = 0; ; doubling++) {
    fastest = sizes.map(() => Infinity);
    for (let pass = 0; pass < WARM_UP_PASSES + PASSES; pass++) {
      inputs.forEach((input, i) => {
        const took = batch(run, input, k);
        if (pass >= WARM_UP_PASSES) fastest[i] = Math.min(fastest[i]!, took);
      });
    }
    if (fastest[0]! >= MIN_SAMPLE_MS) break;
    // A discarded set of passes: its exponent is never computed nor compared.
    if (doubling === DOUBLINGS) {
      throw new Error(
        `input too small to measure: at k=${k} the fastest batch of size ${sizes[0]} took ${timeOf(fastest[0]!)} ms, under ${MIN_SAMPLE_MS} ms ` +
          `(T=${fastest.map(timeOf).join("/")} ms)`,
      );
    }
    console.log(`growth${label ? ` ${label}` : ""}: k=${k} size/4 batch ${timeOf(fastest[0]!)} ms under the floor, k doubled`);
    k *= 2;
  }
  // A zero time is a refusal, never a divisor: the four batches are each at least the floor's size/4 batch, and a
  // larger input that read zero would be a broken clock.
  if (fastest.some((t) => !(t > 0))) {
    throw new Error(`input too small to measure: a batch read no time (T=${fastest.map(timeOf).join("/")} ms)`);
  }
  const exponent = Math.log(fastest[3]! / fastest[0]!) / Math.log(sizes[3]! / sizes[0]!);
  console.log(
    `growth${label ? ` ${label}` : ""}: n=${sizes.join("/")} k=${k} ` +
      `T=${fastest.map(timeOf).join("/")} ms exponent=${exponent.toFixed(2)} ` +
      `(size/4 batch ${Math.round(fastest[0]! / CLOCK.stepMs)} steps of the ${CLOCK.name} clock)`,
  );
  return exponent;
}
