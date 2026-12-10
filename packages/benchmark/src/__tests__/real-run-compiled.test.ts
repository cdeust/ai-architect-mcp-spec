import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, vi } from "vitest";
import { allWritersClosed, makeFifo, readLines } from "./fifo.js";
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
  const marker = join(out, "pids");
  const alive = join(out, "alive");
  makeFifo(marker);
  makeFifo(alive);
  // The stand-in and its sleep hold `alive` open: its end of file is the death of the whole group.
  await writeFile(join(out, "claude"), '#!/bin/sh\nexec 3>"$ALIVE"\n/bin/sleep 60 &\necho "$$ $!" >> "$MARKER"\nwait\n', { mode: 0o700 });
  const group = allWritersClosed(alive);
  const child = spawn(process.execPath, [cli, "--i-accept-model-cost", "--plan", plan, "--out", out],
    { env: { PATH: out, MARKER: marker, ALIVE: alive }, stdio: "ignore", timeout: CLI_TIMEOUT_MS });
  const closed = new Promise(resolve => child.once("close", (code, sig) => resolve([code, sig])));
  let pids: number[] = [];
  try {
    const [line] = await readLines(marker, 1, closed, "the stand-in of claude");
    expect(line).toMatch(/^\d+ \d+$/);
    pids = line!.split(" ").map(Number);
    child.kill(signal);
    expect(await closed).toEqual([1, null]);
    expect(JSON.parse(await readFile(join(out, "smoke/rows.jsonl"), "utf8"))).toMatchObject({
      purpose: "probe", workspace_kept: false, error: `Interrupted by ${signal}`,
    });
    expect((await readdir(join(out, "smoke"))).filter(name => name.startsWith("call-"))).toEqual([]);
    // The stand-in and its sleep are gone when the last of them has closed `alive`.
    await group.closed;
  } finally {
    child.kill("SIGKILL");
    for (const pid of pids) {
      try { process.kill(pid, "SIGKILL"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    }
    await closed;
    await group.release();
    await rm(out, { recursive: true, force: true });
  }
});
