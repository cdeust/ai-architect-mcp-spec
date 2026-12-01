import { describe, expect, it, vi } from "vitest";
import { SAMPLE_TARGET_MS, chooseClock, perfClock, processMillis, stepOf, threadMillis } from "./clock-step.js";

// The bound of a step: SAMPLE_TARGET_MS / STEPS_PER_SAMPLE = 1 ms / 32 = 31.25 µs (clock-step.ts). Written here
// as a number, not read from the module, so a change of the bound fails this test.
const BOUND_MS = 1 / 32;

describe("chooseClock", () => {
  it.each([
    ["no thread clock", 0.001, undefined, "process", 0.001],
    ["the thread clock on a tie", 0.001, 0.001, "thread", 0.001],
    ["the finer process clock", 0.001, 0.002, "process", 0.001],
    ["the finer thread clock", 0.002, 0.001, "thread", 0.001],
    ["a step exactly at the bound", BOUND_MS, undefined, "process", BOUND_MS],
    ["the fine thread clock beside a coarse process clock", 16, 0.001, "thread", 0.001],
  ])("chooses %s", (_, processStep, threadStep, name, stepMs) => {
    expect(chooseClock(processStep, threadStep)).toEqual({ name, stepMs });
  });

  it.each([
    // hosted run 46704252560 (windows-latest) read 16000.0 µs on the process clock.
    ["only a coarse process clock", 16, undefined, "no CPU clock fine enough: process 16000.0 µs, thread unavailable"],
    ["two coarse clocks", 16, 15.625, "no CPU clock fine enough: process 16000.0 µs, thread 15625.0 µs"],
    ["a step just above the bound", BOUND_MS + 1e-6, undefined, "no CPU clock fine enough: process 31.3 µs, thread unavailable"],
  ])("refuses %s", (_, processStep, threadStep, message) => {
    expect(() => chooseClock(processStep, threadStep)).toThrow(new Error(message));
  });

  it.each([
    ["the thread clock", { process: 0.002, thread: 0.001 }, "thread", threadMillis, "step 1.0 µs (process 2.0 µs, thread 1.0 µs)"],
    ["the process clock", { process: 0.001, thread: 0.002 }, "process", processMillis, "step 1.0 µs (process 1.0 µs, thread 2.0 µs)"],
    ["the process clock without a thread clock", { process: 0.003, thread: undefined }, "process", processMillis, "step 3.0 µs (process 3.0 µs, thread unavailable)"],
  ])("reads and prints %s it chose", (_, steps, name, read, measured) => {
    const { clock, line, read: reader } = perfClock(steps);
    expect(clock).toEqual(chooseClock(steps.process, steps.thread));
    expect(clock.name).toBe(name);
    expect(reader).toBe(read);
    expect(line).toBe(`cpu clock: ${name}, ${measured}, ${process.platform} ${process.arch}, node ${process.version}`);
  });

  it("refuses the perf clock of steps no clock is fine enough in", () => {
    expect(() => perfClock({ process: 16, thread: undefined })).toThrow("no CPU clock fine enough");
  });

  it("samples for 1 ms of CPU time, the target growth.ts runs each sample to", () => {
    expect(SAMPLE_TARGET_MS).toBe(1);
  });
});

describe("the clocks and their step", () => {
  // A clock read as a list of readings: each reading is returned twice (a clock reads the same value until it
  // steps), so only the changes count. 64 changes, out of order: 20 of 5 µs, 20 of 1 µs, 24 of 2 µs; their median
  // is 2 µs, their least 1 µs, their greatest 5 µs, and the 33rd as read 1 µs. Past its last reading the clock
  // throws: a stepOf that wants more changes than the list holds fails instead of waiting for a change forever.
  const changes = [...Array<number>(20).fill(0.005), ...Array<number>(20).fill(0.001), ...Array<number>(24).fill(0.002)];
  const readings = changes.reduce((list, change) => [...list, list.at(-1)! + change], [10]);

  it("is the median of the 64 non-zero changes of a clock, read to the last", () => {
    let calls = 0;
    const read = (): number => {
      const index = Math.floor(calls++ / 2);
      if (index >= readings.length) throw new Error(`read past the ${readings.length} readings of the clock`);
      return readings[index]!;
    };
    expect(stepOf(read)).toBeCloseTo(0.002, 9);
    // The last reading was read: fewer than 64 changes would stop short of it.
    expect(Math.floor((calls - 1) / 2)).toBe(readings.length - 1);
  });

  it("reads the process's CPU time in milliseconds", () => {
    const before = process.cpuUsage();
    const read = processMillis();
    const after = process.cpuUsage();
    expect(read).toBeGreaterThanOrEqual((before.user + before.system) / 1000);
    expect(read).toBeLessThanOrEqual((after.user + after.system) / 1000);
  });

  it.skipIf(typeof process.threadCpuUsage !== "function")("reads this thread's CPU time in milliseconds", () => {
    const before = process.threadCpuUsage();
    const read = threadMillis();
    const after = process.threadCpuUsage();
    expect(read).toBeGreaterThanOrEqual((before.user + before.system) / 1000);
    expect(read).toBeLessThanOrEqual((after.user + after.system) / 1000);
  });
});

// cpu-clock.ts measures its clocks once at load: on a machine whose clocks tick coarsely that is seconds of CPU time
// (Windows: in hosted run 46704252560 the test that loaded the module and measured the process clock took 1255 ms).
// Each form of the runtime is loaded once, here, while the file is collected, and the clocks are measured once more
// by this file, independently of the module; the tests read the outcomes and measure nothing.
type Loaded = { module: typeof import("./cpu-clock.js") } | { error: unknown };
const load = (): Promise<Loaded> => {
  vi.resetModules();
  return import("./cpu-clock.js").then(module => ({ module }), (error: unknown) => ({ error }));
};
const message = (loaded: { error: unknown }): string =>
  loaded.error instanceof Error ? loaded.error.message : String(loaded.error);

const withoutThreadClock = await (async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, "threadCpuUsage");
  Object.defineProperty(process, "threadCpuUsage", { configurable: true, value: undefined });
  try {
    return await load();
  } finally {
    if (descriptor) Object.defineProperty(process, "threadCpuUsage", descriptor);
    else Reflect.deleteProperty(process, "threadCpuUsage");
  }
})();
const withRuntime = typeof process.threadCpuUsage === "function" ? await load() : undefined;
vi.resetModules();
const independent = {
  process: stepOf(processMillis),
  thread: typeof process.threadCpuUsage === "function" ? stepOf(threadMillis) : undefined,
};

/**
 * A step the module measured, against the same clock measured here: within a factor of 4. The median of a clock's
 * changes is its tick, read again at most one tick apart (macOS: thread 1.0 or 2.0 µs from one measure to the next);
 * a step taken from the other clock (Linux: process 1 µs, thread 1 ms) or in the wrong unit (× 1000) is not.
 */
function expectSameClock(measured: number, again: number) {
  expect(measured / again, `${measured} ms measured by the module, ${again} ms here`).toBeGreaterThanOrEqual(1 / 4);
  expect(measured / again, `${measured} ms measured by the module, ${again} ms here`).toBeLessThanOrEqual(4);
}

/** The module is the perf clock of the steps it measured. */
function expectPerfClockOfItsSteps({ CLOCK, CLOCK_LINE, STEPS, cpuMillis }: typeof import("./cpu-clock.js")) {
  const expected = perfClock(STEPS);
  expect(CLOCK).toEqual(expected.clock);
  expect(CLOCK_LINE).toBe(expected.line);
  // A fresh load has its own copy of clock-step.js: the reader is known by its name.
  expect(cpuMillis.name).toBe(expected.read.name);
  expect(cpuMillis()).toBeGreaterThan(0);
}

it("without a thread clock, chooses the process clock within the bound or refuses to load with a step above it", () => {
  if ("module" in withoutThreadClock) {
    const { CLOCK, STEPS } = withoutThreadClock.module;
    expect(STEPS.thread).toBeUndefined();
    expectSameClock(STEPS.process, independent.process);
    expect(CLOCK.name).toBe("process");
    expect(CLOCK.stepMs).toBeLessThanOrEqual(BOUND_MS);
    expectPerfClockOfItsSteps(withoutThreadClock.module);
  } else {
    const refused = /^no CPU clock fine enough: process (\d+\.\d) µs, thread unavailable$/.exec(message(withoutThreadClock));
    expect(refused, message(withoutThreadClock)).not.toBeNull();
    expect(Number(refused![1]) / 1000).toBeGreaterThan(BOUND_MS);
    expectSameClock(Number(refused![1]) / 1000, independent.process);
  }
});

// The runtimes of CI (Node 26) have process.threadCpuUsage; an older runtime without it skips this test.
it.skipIf(withRuntime === undefined)("with the runtime's thread clock, chooses from both measured steps or refuses with both", () => {
  const loaded = withRuntime!;
  if ("module" in loaded) {
    expectSameClock(loaded.module.STEPS.process, independent.process);
    expectSameClock(loaded.module.STEPS.thread!, independent.thread!);
    expectPerfClockOfItsSteps(loaded.module);
  } else {
    const refused = /^no CPU clock fine enough: process (\d+\.\d) µs, thread (\d+\.\d) µs$/.exec(message(loaded));
    expect(refused, message(loaded)).not.toBeNull();
    expect(Math.min(Number(refused![1]), Number(refused![2])) / 1000).toBeGreaterThan(BOUND_MS);
    expectSameClock(Number(refused![1]) / 1000, independent.process);
    expectSameClock(Number(refused![2]) / 1000, independent.thread!);
  }
});
