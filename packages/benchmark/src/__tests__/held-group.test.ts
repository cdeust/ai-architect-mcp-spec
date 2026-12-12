import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { completeLines, heldGroup, readLines } from "./fifo.js";
import { posixTest, tempDirectory } from "./real-run-cli-harness.js";

it("requires the newline of each nonempty readiness record", () => {
  expect(completeLines("12 ")).toEqual([]);
  expect(completeLines("12 34\n\n56")).toEqual(["12 34"]);
  expect(completeLines("12 34\n\n56 78\n")).toEqual(["12 34", "56 78"]);
});

posixTest("does not accept an unrelated release of all writers as cancellation", async () => {
  const out = await tempDirectory("bench-negative-control-");
  const group = await heldGroup(out);
  const child = spawn(join(out, "claude"), { env: group.env, stdio: "ignore" });
  const closed = once(child, "close");
  try {
    const [line] = await readLines(group.marker, 1, closed, "negative control");
    await group.unblock();
    await expect(group.stopped()).rejects.toThrow("survived cancellation");
    // EOF alone or only one wakeup is not proof of a release of both holders.
    const records = (await readFile(group.env.SURVIVOR, "utf8")).trim().split("\n");
    expect(records.sort()).toEqual(line!.split(" ").map(pid => pid + ": released").sort());
  } finally {
    await group.unblock();
    await closed;
    await group.close();
    await rm(out, { recursive: true, force: true });
  }
});

posixTest("a release before launch is still observed by the first holder", async () => {
  const out = await tempDirectory("bench-early-release-");
  const group = await heldGroup(out);
  try {
    await group.unblock();
    const child = spawnSync(join(out, "claude"), { env: group.env, encoding: "utf8", timeout: 4_000 });
    expect(child.error, child.stderr).toBeUndefined();
    expect(child.status, child.stderr).toBe(1);
    expect(await readFile(group.env.SURVIVOR, "utf8")).toBe(child.pid + ": released\n");
    await expect(group.stopped()).rejects.toThrow("survived cancellation");
  } finally {
    await group.close();
    await rm(out, { recursive: true, force: true });
  }
});

// Only a failure guard: a successful witness exits on its own after the
// submitted read has been rejected AND its descriptors have been reclaimed.
posixTest("joins an early-ending FIFO reader and also drains an unused proof pipe", async () => {
  const out = await tempDirectory("bench-early-reader-");
  const entry = fileURLToPath(new URL("./fixtures/fifo-early-settlement.mjs", import.meta.url));
  const worker = join(out, "probe.mjs");
  try {
    await build({ entryPoints: [entry], outfile: worker, format: "esm", bundle: true, platform: "node" });
    const result = spawnSync(process.execPath, [worker, out], { encoding: "utf8", timeout: 4_000 });
    expect(result.error, result.stderr).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
