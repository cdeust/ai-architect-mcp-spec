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
import { SAMPLE_TARGET_MS, perfClock, processMillis, stepOf, threadMillis } from "./clock-step.js";

export { SAMPLE_TARGET_MS };

/** The steps measured at load, in ms: the thread's is undefined where the runtime has no thread clock. */
export const STEPS = {
  process: stepOf(processMillis),
  thread: typeof process.threadCpuUsage === "function" ? stepOf(threadMillis) : undefined,
} as const;

const chosen = perfClock(STEPS);

/** The chosen clock: its name, its step in ms. Loading this module throws where no clock is fine enough. */
export const CLOCK = chosen.clock;

/** The line a perf file prints once: the clock, its step and both measured steps, and where it runs. */
export const CLOCK_LINE = chosen.line;

/** CPU time read on the chosen clock, in milliseconds. */
export const cpuMillis: () => number = chosen.read;
