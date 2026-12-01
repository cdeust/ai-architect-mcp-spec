/**
 * The CPU clock of the growth exponents (growth.ts), chosen by its measured
 * step and printed once per perf file (growth.ts).
 *
 * Two clocks count the CPU time of the code that runs a case: the process's
 * (process.cpuUsage: every thread, the engine's collector and compiler threads
 * included) and this thread's (process.threadCpuUsage, when available). Each is read at load in
 * a tight loop until its value has changed 64 times (a count of changes, not a
 * time); its step is the median of the non-zero changes. The finer one is
 * used, the thread's on a tie. Where the finer step is coarser than
 * SAMPLE_TARGET_MS / STEPS_PER_SAMPLE, loading this module throws: no CPU
 * clock is fine enough, and the target is not scaled to fit it.
 *
 * source: hosted run 46635309114 on #419 (2026-12-01): on the Linux runner the
 * thread clock stepped in whole milliseconds (readings of 0.000 and 0.996 to
 * 1.000 ms, and exponents of Infinity); on macOS both clocks step 1 µs. The
 * thread clock is dropped where it is tick-quantised; owner decision on #419.
 */

/**
 * The CPU time a sample runs for at the least (growth.ts: a sample runs its
 * case until the clock has advanced this much, and is the time per run).
 */
export const SAMPLE_TARGET_MS = 1;

/**
 * N: steps of the clock in SAMPLE_TARGET_MS at the least. With a step of at
 * most SAMPLE_TARGET_MS / 32 (31 µs), a sample's reading is off by at most one
 * step in 32, and an exponent over sizes n/4 to 2n by at most
 * log2((1 + 1/32) / (1 − 1/32)) / 3 = 0.03, under a fifth of the 0.19 between
 * the highest linear reading measured and the ceiling of 1.4 (owner decision
 * on #419).
 */
export const STEPS_PER_SAMPLE = 32;

/** Changes of a clock read to measure its step. */
const CHANGES = 64;

type Reader = () => number;

const processMillis: Reader = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

const threadMillis: Reader = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

/** The median of the non-zero changes of `read` over CHANGES changes, in ms. */
export function stepOf(read: Reader): number {
  const steps: number[] = [];
  let last = read();
  while (steps.length < CHANGES) {
    const now = read();
    if (now !== last) {
      steps.push(now - last);
      last = now;
    }
  }
  steps.sort((a, b) => a - b);
  return steps[Math.floor(steps.length / 2)]!;
}

const processStep = stepOf(processMillis);
const threadStep = typeof process.threadCpuUsage === "function" ? stepOf(threadMillis) : undefined;
const useThread = threadStep !== undefined && threadStep <= processStep;
const step = useThread ? threadStep : processStep;
const micro = (ms: number): string => (ms * 1000).toFixed(1);
const threadReading = threadStep === undefined ? "unavailable" : `${micro(threadStep)} µs`;
if (step > SAMPLE_TARGET_MS / STEPS_PER_SAMPLE) {
  throw new Error(`no CPU clock fine enough: process ${micro(processStep)} µs, thread ${threadReading}`);
}

/** The chosen clock: its name, its step in ms. */
export const CLOCK = { name: useThread ? "thread" : "process", stepMs: step } as const;

/** The line a perf file prints once: the clock, its step and both measured steps, and where it runs. */
export const CLOCK_LINE =
  `cpu clock: ${CLOCK.name}, step ${micro(step)} µs (process ${micro(processStep)} µs, thread ${threadReading}), ` +
  `${process.platform} ${process.arch}, node ${process.version}`;

/** CPU time read on the chosen clock, in milliseconds. */
export const cpuMillis: Reader = useThread ? threadMillis : processMillis;
