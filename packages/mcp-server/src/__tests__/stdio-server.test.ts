import { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { expect, it, vi } from "vitest";
import * as teardown from "./stop-stdio-server.js";
import { startStdioServer } from "./stdio-server.js";

// All children here are small, owned Node fixtures. Their own guard also
// bounds a broken cleanup implementation during a regression.
const guard = 'setTimeout(() => process.exit(23), 4000);';

it("cleans a scratch before any launch", async () => {
  const cleanup = vi.fn();
  await teardown.stopStdioServer(undefined, cleanup);
  expect(cleanup).toHaveBeenCalledOnce();
});

it.each([
  ["never spawned", undefined, null, null],
  ["finished normally", 1, 0, null],
  ["already signalled", 1, null, "SIGTERM"],
] as const)("does not signal a server that %s", async (_label, pid, exitCode, signalCode) => {
  const child = Object.assign(new ChildProcess(), { pid, exitCode, signalCode });
  const kill = vi.spyOn(child, "kill").mockImplementation(() => { throw new Error("not live"); });
  const cleanup = vi.fn();
  await teardown.stopStdioServer(child, cleanup);
  expect(cleanup).toHaveBeenCalledOnce();
  expect(kill).not.toHaveBeenCalled();
});

it("subscribes before signalling, even for an immediately exiting child", async () => {
  const child = Object.assign(new ChildProcess(), { pid: 1 });
  const kill = vi.spyOn(child, "kill").mockImplementation(() => {
    expect(child.listenerCount("exit")).toBe(1);
    child.emit("exit", 0, null);
    return true;
  });
  const cleanup = vi.fn();
  const closing = teardown.stopStdioServer(child, cleanup);
  // Scheduling is synchronous: detect an absent request before awaiting it.
  expect(kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  await closing;
  expect(cleanup).toHaveBeenCalledOnce();
});

it.each(["rejected", "thrown", "error event", "delivered"])(
  "does not infer exit or remove scratch when both signals are %s without an exit",
  async mode => {
    const child = Object.assign(new ChildProcess(), { pid: 1 });
    const fault = new Error("fixture signal fault");
    const cleanup = vi.fn();
    const kill = vi.spyOn(child, "kill").mockImplementation(() => {
      if (mode === "thrown") throw fault;
      if (mode === "error event") child.emit("error", fault);
      return mode !== "rejected";
    });
    vi.useFakeTimers();
    try {
      const closing = teardown.stopStdioServer(child, cleanup);
      const evidence = new Error("stdio server did not stop after SIGTERM within 2000 ms");
      const errors = mode === "delivered" ? [evidence] : mode === "rejected"
        ? [new Error("stdio server: SIGTERM not sent"), evidence, new Error("stdio server: SIGKILL not sent")]
        : [fault, evidence, fault];
      const failed = expect(closing).rejects.toMatchObject({
        message: "stdio server exit unconfirmed after SIGKILL; scratch retained",
        errors,
      });
      await vi.advanceTimersByTimeAsync(1_999);
      expect(kill.mock.calls).toEqual([["SIGTERM"]]);
      await vi.advanceTimersByTimeAsync(1);
      expect(kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(child.listenerCount("exit")).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(child.listenerCount("exit")).toBe(0);
      expect(child.listenerCount("error")).toBe(0);
      expect(cleanup).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      await failed;
    } finally { vi.useRealTimers(); }
  },
);

it.each(["SIGTERM", "SIGKILL"])(
  "observes an exit between the %s deadline and its continuation",
  async lastSignal => {
    const child = Object.assign(new ChildProcess(), { pid: 1 });
    const kill = vi.spyOn(child, "kill").mockReturnValue(true);
    const cleanup = vi.fn();
    vi.useFakeTimers();
    try {
      const closing = teardown.stopStdioServer(child, cleanup);
      const failed = expect(closing).rejects.toMatchObject({
        message: "stdio server teardown failed",
        errors: [new Error("stdio server did not stop after SIGTERM within 2000 ms")],
      });
      if (lastSignal === "SIGKILL") await vi.advanceTimersByTimeAsync(2_000);
      // Synchronous advancement fires the deadline but does not yet let the
      // awaiting continuation resume. This is the only exit it will hear.
      vi.advanceTimersByTime(2_000);
      expect(child.listenerCount("exit")).toBe(1);
      expect(cleanup).not.toHaveBeenCalled();
      child.emit("exit", 0, null);
      await vi.advanceTimersByTimeAsync(0);
      expect(kill.mock.calls).toEqual(lastSignal === "SIGTERM" ? [["SIGTERM"]] : [["SIGTERM"], ["SIGKILL"]]);
      expect(cleanup).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      await failed;
    } finally { vi.useRealTimers(); }
  },
);

it("preserves a signal error until exit and reports the cleanup error alongside it", async () => {
  const child = Object.assign(new ChildProcess(), { pid: 1 });
  const fault = new Error("owned signal failed");
  const cleanupFault = new Error("owned scratch failed");
  const cleanup = vi.fn(() => { throw cleanupFault; });
  vi.spyOn(child, "kill").mockReturnValue(true);
  const closing = teardown.stopStdioServer(child, cleanup);
  expect(child.listenerCount("exit")).toBe(1);
  const failed = expect(closing).rejects.toMatchObject({
    message: "stdio server teardown failed",
    errors: [fault, cleanupFault],
  });
  child.emit("error", fault);
  await Promise.resolve();
  expect(cleanup).not.toHaveBeenCalled();
  child.emit("exit", 0, null);
  await failed;
  expect(cleanup).toHaveBeenCalledOnce();
});

it("retains both errors when initialization and teardown both fail", async () => {
  const stop = teardown.stopStdioServer;
  const fault = new Error("fixture teardown failed");
  const cleanup = vi.spyOn(teardown, "stopStdioServer").mockImplementationOnce(async (child, remove) => {
    await stop(child, remove);
    throw fault;
  });
  try {
    const start = startStdioServer(undefined, {
      entry: "-e",
      args: [guard + 'process.stdin.once("data", () => console.log(JSON.stringify({id:1,error:{message:"fixture refused"}})));'],
    });
    await expect(start).rejects.toMatchObject({
      message: "stdio initialization and teardown failed",
      errors: [expect.objectContaining({message: "initialize failed: fixture refused"}), fault],
    });
  } finally { cleanup.mockRestore(); }
});

it("removes scratch when preparing a server fails before spawn", async () => {
  let scratch = "";
  const failure = new Error("setup failed");
  await expect(startStdioServer(db => { scratch = dirname(db); throw failure; })).rejects.toBe(failure);
  expect(scratch).not.toBe("");
  expect(existsSync(scratch)).toBe(false);
});

it("joins an uninitialized server and removes its scratch on the request deadline", async () => {
  let scratch = "";
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const start = startStdioServer(db => { scratch = dirname(db); }, { entry: "-e", args: [guard] });
    expect(existsSync(scratch)).toBe(true);
    const failed = expect(start).rejects.toThrow("no answer to initialize within 30000 ms");
    vi.advanceTimersByTime(30_000);
    await failed;
    expect(existsSync(scratch)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("joins before cleanup and never reports a forced stop as graceful", async () => {
  let scratch = "";
  const server = await startStdioServer(db => { scratch = dirname(db); }, {
    entry: "-e",
    args: [guard + 'process.on("SIGTERM", () => {}); process.stdin.once("data", () => console.log(JSON.stringify({id:1,result:{}})));'],
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const closing = server.close();
    expect(server.close()).toBe(closing);
    expect(existsSync(scratch)).toBe(true);
    // On Windows SIGTERM itself is unconditional. On POSIX the fixture
    // ignores it; advance only the test parent's guard, not the child.
    if (process.platform === "win32") await closing;
    else {
      const failed = expect(closing).rejects.toMatchObject({
        message: "stdio server teardown failed",
        errors: [new Error("stdio server did not stop after SIGTERM within 2000 ms")],
      });
      vi.advanceTimersByTime(2_000);
      await failed;
    }
    expect(existsSync(scratch)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
