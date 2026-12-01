/**
 * The CPU clock of the growth exponents (growth.ts), chosen by its measured
 * step.
 *
 * Two clocks count the CPU time of the code that runs a case: the process's
 * (process.cpuUsage: every thread, the engine's collector and compiler threads
 * included) and this thread's (process.threadCpuUsage). Each is read at load in
 * a tight loop until its value has changed 64 times (a count of changes, not a
 * time); its step is the median of the non-zero changes. The finer one is
 * used, the thread's on a tie. Where the finer step is coarser than
 * MIN_SAMPLE_MS / STEPS_PER_FLOOR, loading this module throws: no CPU clock is
 * fine enough, and the floor is not scaled to fit it.
 *
 * source: hosted run 46635309114 on #419 (2026-12-01): on the Linux runner the
 * thread clock stepped in whole milliseconds (readings of 0.000 and 0.996 to
 * 1.000 ms, and exponents of Infinity); on macOS both clocks step 1 µs. The
 * thread clock is dropped where it is tick-quantised; owner decision on #419.
 */

/**
 * The shortest batch a growth exponent reads: under it the batch is refused
 * ("input too small to measure"), never clamped. With a clock step of at most
 * MIN_SAMPLE_MS / STEPS_PER_FLOOR, the error the step can put on an exponent
 * over sizes n/4 to 2n is at most log2((1 + 1/(8N)) / (1 − 1/N)) / 3 = 0.017
 * for N = 32, under a tenth of the 0.19 between the highest linear reading
 * measured and the ceiling of 1.4 (owner decision on #419).
 */
export const MIN_SAMPLE_MS = 0.5;

/** N: steps of the clock in MIN_SAMPLE_MS at the least. */
export const STEPS_PER_FLOOR = 32;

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
const threadStep = stepOf(threadMillis);
const useThread = threadStep <= processStep;
const step = useThread ? threadStep : processStep;
const micro = (ms: number): string => (ms * 1000).toFixed(1);
if (step > MIN_SAMPLE_MS / STEPS_PER_FLOOR) {
  throw new Error(`no CPU clock fine enough: process ${micro(processStep)} µs, thread ${micro(threadStep)} µs`);
}

/** The chosen clock: its name, its step in ms. */
export const CLOCK = { name: useThread ? "thread" : "process", stepMs: step } as const;

/** The line a perf file prints once: the clock, its step and both measured steps, and where it runs. */
export const CLOCK_LINE =
  `cpu clock: ${CLOCK.name}, step ${micro(step)} µs (process ${micro(processStep)} µs, thread ${micro(threadStep)} µs), ` +
  `${process.platform} ${process.arch}, node ${process.version}`;

/** CPU time read on the chosen clock, in milliseconds. */
export const cpuMillis: Reader = useThread ? threadMillis : processMillis;
