import { expect, it, vi } from "vitest";

it("uses the process clock when the supported Node runtime has no thread clock", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, "threadCpuUsage");
  Object.defineProperty(process, "threadCpuUsage", { configurable: true, value: undefined });
  try {
    vi.resetModules();
    const { CLOCK, CLOCK_LINE, SAMPLE_TARGET_MS, STEPS_PER_SAMPLE, cpuMillis } = await import("./cpu-clock.js");
    expect(CLOCK.name).toBe("process");
    expect(CLOCK.stepMs).toBeLessThanOrEqual(SAMPLE_TARGET_MS / STEPS_PER_SAMPLE);
    expect(CLOCK_LINE).toContain("thread unavailable");
    expect(cpuMillis()).toBeGreaterThan(0);
  } finally {
    if (descriptor) Object.defineProperty(process, "threadCpuUsage", descriptor);
    else Reflect.deleteProperty(process, "threadCpuUsage");
    vi.resetModules();
  }
});
