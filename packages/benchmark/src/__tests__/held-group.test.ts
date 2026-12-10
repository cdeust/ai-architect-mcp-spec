import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { join } from "node:path";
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
    await readLines(group.marker, 1, closed, "negative control");
    await group.unblock();
    await expect(group.stopped()).rejects.toThrow("survived cancellation");
  } finally {
    await group.unblock();
    await closed;
    await group.close();
    await rm(out, { recursive: true, force: true });
  }
});
