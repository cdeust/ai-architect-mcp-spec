/**
 * The two CPU clocks of cpu-clock.ts, the measure of their step and the choice
 * between them, as functions: loading this module reads no clock and throws
 * nothing. cpu-clock.ts measures once at load and applies chooseClock; a test
 * plays chooseClock on given steps, on any machine.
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

/** The process's CPU time (every thread), in ms: the clock of a runtime without a thread clock. */
export const processMillis: Reader = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

/** This thread's CPU time, in ms, where the runtime has process.threadCpuUsage. */
export const threadMillis: Reader = () => {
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

/** A step in ms, written in µs with one decimal. */
export const micro = (ms: number): string => (ms * 1000).toFixed(1);

/** A clock chosen by its step: its name and its step in ms. */
export interface Clock {
  readonly name: "thread" | "process";
  readonly stepMs: number;
}

/**
 * The finer of the two clocks, the thread's on a tie or the process's where the
 * runtime has no thread clock (`threadStep` undefined). Throws where the chosen
 * step is coarser than SAMPLE_TARGET_MS / STEPS_PER_SAMPLE: no CPU clock is
 * fine enough, and the target is not scaled to fit it.
 */
export function chooseClock(processStep: number, threadStep: number | undefined): Clock {
  const useThread = threadStep !== undefined && threadStep <= processStep;
  const stepMs = useThread ? threadStep : processStep;
  if (stepMs > SAMPLE_TARGET_MS / STEPS_PER_SAMPLE) {
    throw new Error(`no CPU clock fine enough: process ${micro(processStep)} µs, thread ${threadReading(threadStep)}`);
  }
  return { name: useThread ? "thread" : "process", stepMs };
}

/** How a line names the thread clock's step: in µs, or "unavailable". */
export const threadReading = (threadStep: number | undefined): string =>
  threadStep === undefined ? "unavailable" : `${micro(threadStep)} µs`;

/** The steps measured on a machine, in ms: the thread's is undefined where the runtime has no thread clock. */
export interface Steps {
  readonly process: number;
  readonly thread: number | undefined;
}

/** The perf clock of measured steps: the chosen clock, the line a perf file prints, and the reader of that clock. */
export interface PerfClock {
  readonly clock: Clock;
  readonly line: string;
  readonly read: Reader;
}

/** Applies chooseClock to `steps` (and throws where it does), and names the reader of the chosen clock. */
export function perfClock(steps: Steps): PerfClock {
  const clock = chooseClock(steps.process, steps.thread);
  const line =
    `cpu clock: ${clock.name}, step ${micro(clock.stepMs)} µs (process ${micro(steps.process)} µs, thread ${threadReading(steps.thread)}), ` +
    `${process.platform} ${process.arch}, node ${process.version}`;
  return { clock, line, read: clock.name === "thread" ? threadMillis : processMillis };
}
