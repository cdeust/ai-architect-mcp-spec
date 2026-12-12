import { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { expect, it, vi } from "vitest";
import * as teardown from "./stop-stdio-server.js";
import { startStdioServer } from "./stdio-server.js";

// All children here are small, owned Node fixtures. Their own guard also
// bounds a broken cleanup implementation during a regression.
const guard = 'setTimeout(() => process.exit(23), 4000);';

it.each([
  ["never spawned", undefined, null, null],
  ["finished normally", 1, 0, null],
  ["already signalled", 1, null, "SIGTERM"],
] as const)("does not signal a server that %s", async (_label, pid, exitCode, signalCode) => {
  const child = Object.assign(new ChildProcess(), { pid, exitCode, signalCode });
  const kill = vi.spyOn(child, "kill").mockImplementation(() => { throw new Error("not live"); });
  await teardown.stopStdioServer(child);
  expect(kill).not.toHaveBeenCalled();
});

it("subscribes before signalling, even for an immediately exiting child", async () => {
  const child = Object.assign(new ChildProcess(), { pid: 1 });
  const kill = vi.spyOn(child, "kill").mockImplementation(() => {
    expect(child.listenerCount("exit")).toBe(1);
    child.emit("exit", 0, null);
    return true;
  });
  await teardown.stopStdioServer(child);
  expect(kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
});

it("retains both errors when initialization and teardown both fail", async () => {
  const stop = teardown.stopStdioServer;
  const fault = new Error("fixture teardown failed");
  const cleanup = vi.spyOn(teardown, "stopStdioServer").mockImplementationOnce(async child => {
    await stop(child);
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
      const failed = expect(closing).rejects.toThrow("did not stop after SIGTERM within 2000 ms");
      vi.advanceTimersByTime(2_000);
      await failed;
    }
    expect(existsSync(scratch)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
