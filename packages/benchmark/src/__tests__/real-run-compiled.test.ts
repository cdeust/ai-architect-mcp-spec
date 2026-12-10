import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, vi } from "vitest";
import { heldGroup, readLines } from "./fifo.js";
import { posixTest, tempDirectory } from "./real-run-cli-harness.js";

const cli = fileURLToPath(new URL("../../dist/src/real-run/cli.js", import.meta.url));
const plan = fileURLToPath(new URL("../../real-run/plans/smoke.json", import.meta.url));

// The compiled CLI, a real process: its guard. source: a hang guard, not a cost.
const CLI_TIMEOUT_MS = 60_000;

// A case waits for its children's events (the stand-in's line, the CLI's close, the end of the pipe its process
// group holds), each child bounded by its own guard; it has no wall-clock bound of its own (it had 12 s, and a poll
// of the marker file had 7 s, which timed the host).
vi.setConfig({ testTimeout: 0 });

posixTest.each(["SIGTERM", "SIGHUP", "SIGQUIT"] as const)("compiled CLI handles %s sent only to its PID", async signal => {
  expect(existsSync(cli), `Run pnpm build before this test. Missing ${cli}`).toBe(true);
  const out = await tempDirectory("bench-compiled-");
  const group = await heldGroup(out);
  const child = spawn(process.execPath, [cli, "--i-accept-model-cost", "--plan", plan, "--out", out],
    { env: group.env, stdio: "ignore", timeout: CLI_TIMEOUT_MS });
  const closed = new Promise(resolve => child.once("close", (code, sig) => resolve([code, sig])));
  try {
    const [line] = await readLines(group.marker, 1, closed, "the stand-in of claude");
    expect(line).toMatch(/^\d+ \d+$/);
    child.kill(signal);
    expect(await closed).toEqual([1, null]);
    expect(JSON.parse(await readFile(join(out, "smoke/rows.jsonl"), "utf8"))).toMatchObject({
      purpose: "probe", workspace_kept: false, error: `Interrupted by ${signal}`,
    });
    expect((await readdir(join(out, "smoke"))).filter(name => name.startsWith("call-"))).toEqual([]);
    await group.stopped();
  } finally {
    await group.unblock();
    child.kill("SIGKILL");
    await closed;
    await group.close();
    await rm(out, { recursive: true, force: true });
  }
});
