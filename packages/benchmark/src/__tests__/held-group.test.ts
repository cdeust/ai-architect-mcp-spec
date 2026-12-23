import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it, vi } from "vitest";
import { completeLines, heldGroup } from "./proof-channel.js";
import { posixTest, tempDirectory } from "./real-run-cli-harness.js";

// Each process is bounded by this guard, which fails its case by name (ETIMEDOUT), or by the watchdog of the group it
// belongs to (proof-channel.ts); a case has no clock of its own (docs/design/no-admitted-failure.md).
// source: a hang guard, not a cost: a stand-in exits as soon as its shared file ends.
const PROCESS = { encoding: "utf8", timeout: 30_000 } as const;
vi.setConfig({ testTimeout: 0 });

it("requires the newline of each nonempty readiness record", () => {
  expect(completeLines("12 ")).toEqual([]);
  expect(completeLines("12 34\n\n56")).toEqual(["12 34"]);
  expect(completeLines("12 34\n\n56 78\n")).toEqual(["12 34", "56 78"]);
});

posixTest("does not accept an unrelated release of all writers as cancellation", async () => {
  const out = await tempDirectory("bench-negative-control-");
  await using group = await heldGroup(out);
  const child = spawn(join(out, "claude"), { env: group.env, stdio: "ignore" });
  const closed = once(child, "close");
  try {
    const [line] = await group.readLines(1, closed, "negative control");
    await group.unblock();
    await expect(group.stopped()).rejects.toThrow("survived cancellation");
    // EOF alone or only one wakeup is not proof of a release of both holders.
    const records = (await readFile(group.env.SURVIVOR, "utf8")).trim().split("\n");
    expect(records.sort()).toEqual(line!.split(" ").map(pid => pid + ": released").sort());
  } finally {
    await group.unblock();
    await closed;
  }
});

posixTest("a release before launch is still observed by the first holder", async () => {
  const out = await tempDirectory("bench-early-release-");
  await using group = await heldGroup(out);
  await group.unblock();
  const child = spawnSync(join(out, "claude"), { ...PROCESS, env: group.env });
  expect(child.error, child.stderr).toBeUndefined();
  expect(child.status, child.stderr).toBe(1);
  expect(await readFile(group.env.SURVIVOR, "utf8")).toBe(child.pid + ": released\n");
  await expect(group.stopped()).rejects.toThrow("survived cancellation");
});

// Only a failure guard: a successful witness exits on its own after the
// submitted read has been rejected AND its descriptors have been reclaimed.
posixTest("joins an early-ending reader and also closes an unused proof channel", async () => {
  const out = await tempDirectory("bench-early-reader-");
  const entry = fileURLToPath(new URL("./fixtures/proof-early-settlement.mjs", import.meta.url));
  const worker = join(out, "probe.mjs");
  try {
    await build({ entryPoints: [entry], outfile: worker, format: "esm", bundle: true, platform: "node" });
    const result = spawnSync(process.execPath, [worker, out], PROCESS);
    expect(result.error, result.stderr).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
