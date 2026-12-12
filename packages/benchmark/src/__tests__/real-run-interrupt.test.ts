import { ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { heldGroup, proofFixture } from "./proof-channel.js";
import { loadArms } from "../real-run/plan-file.js";
import { runBench } from "../real-run/run-bench.js";
import { cannedInvoke } from "../real-run/canned-ports.js";
import { harness, posixTest, tempDirectory } from "./real-run-cli-harness.js";

const cwd = fileURLToPath(new URL("../../", import.meta.url));

// A case waits for its children's events (a readiness line, EOF of the stream a process group holds, the
// close of a child), each child bounded by its own guard: the invoker's call timeout, a spawn `timeout`. It has no
// wall-clock bound of its own; the polls of marker files it had (3 to 4 s each) timed the host.
vi.setConfig({ testTimeout: 0 });

// The journal driver, a real process: its guard. source: a hang guard, not a cost.
const DRIVER_TIMEOUT_MS = 60_000;

posixTest.each(["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT", "exit"] as const)("journals the interrupted invocation and kills its group on %s", async signal => {
  const out = await tempDirectory("bench-signal-");
  await using group = await heldGroup(out);
  const exitCode = vi.fn();
  const host = harness(group.env, { exitCode });
  const exiting = vi.spyOn(host.io, "exit");
  const stderr = vi.spyOn(host.io, "stderr");
  const run = host.run("--i-accept-model-cost", "--plan", "real-run/plans/smoke.json", "--out", out);
  try {
    const [line] = await group.readLines(1, run, "the stand-in of claude");
    expect(line).toMatch(/^\d+ \d+$/);
    host.events.emit(signal);
    expect(exitCode).toHaveBeenCalledWith(1);
    if (signal !== "exit") expect(exiting).toHaveBeenCalledWith(1);
    const row = JSON.parse(readFileSync(join(out, "smoke/rows.jsonl"), "utf8"));
    expect(row).toMatchObject({ purpose: "probe", usage: null, error: `Interrupted by ${signal === "exit" ? "CLI exit" : signal}` });
    const result = await run;
    expect(result.status).toBe(1);
    expect(stderr).not.toHaveBeenCalled();
    expect(JSON.parse(await readFile(join(out, "smoke/rows.jsonl"), "utf8"))).toEqual(row);
    expect(host.events.eventNames()).toEqual([]);
    await group.stopped();
  } finally {
    await group.unblock();
    await run;
  }
});

async function parallelStandIn(file: string, out: string, onBatch = [
    'if /bin/mkdir "$OUT/claimed" 2>/dev/null; then',
    '  pwd > "$OUT/kept"', 'fi', '"$NODE" "$READY" || exit 1', 'exec /bin/sleep 10',
  ]) {
  const [{ plan }] = await loadArms(file);
  const fixture = JSON.parse(await readFile(join(cwd, "src/__tests__/fixtures/claude-cli-result.json"), "utf8"));
  let calls = 0;
  const canned = await runBench(plan, { clock: Date.now, record: () => {}, invoke: async inv => {
    const index = calls++;
    const result = await cannedInvoke(inv);
    await writeFile(join(out, "reply-" + index), JSON.stringify({ ...fixture, result: result.text }));
    return result;
  } });
  const start = canned.rows.findIndex((row, i) => row.batch_id === canned.rows[i + 1]?.batch_id);
  expect(start).toBeGreaterThanOrEqual(0);
  const batch = canned.rows.filter(row => row.batch_id === canned.rows[start].batch_id);
  await writeFile(join(out, "claude"), [
    "#!/bin/sh", "/bin/cat >/dev/null", 'count=$(/usr/bin/wc -l < "$OUT/parallel/rows.jsonl")',
    'if [ "$count" -lt "$START" ]; then exec /bin/cat "$OUT/reply-$((count))"; fi',
    ...onBatch,
  ].join("\n"), { mode: 0o700 });
  return { batch, start };
}

posixTest("journals the entire interrupted parallel batch when one workspace cannot be removed", async () => {
  const out = await tempDirectory("bench-parallel-exit-");
  await using proof = await proofFixture(out);
  const dir = join(out, "parallel");
  let run: Promise<unknown> | undefined;
  let interrupt: (() => void) | undefined;
  try {
    const file = join(out, "plan.json");
    const pilot = JSON.parse(await readFile(join(cwd, "real-run/plans/pilot.json"), "utf8"));
    pilot.arms = [{ ...pilot.arms[0], name: "parallel", mode: "parallel" }];
    await writeFile(file, JSON.stringify(pilot));
    const { batch, start } = await parallelStandIn(file, out);
    let blockedWorkspace: string | undefined;
    const host = harness({ ...proof.env, PATH: out, OUT: out, START: String(start), NODE: process.execPath,
      READY: join(cwd, "src/__tests__/fixtures/ready.cjs") }, {
      rm(path, options) {
        if (path === blockedWorkspace) {
          const denied = new Error("Workspace removal denied (EACCES)");
          throw Object.assign(denied, { code: "EACCES" });
        }
        rmSync(path, options);
      },
    });
    run = host.run("--i-accept-model-cost", "--plan", file, "--out", out);
    interrupt = () => host.events.emit("SIGTERM");
    const ready = await proof.readLines(batch.length, run, "the stand-ins of the batch");
    blockedWorkspace = (await readFile(join(out, "kept"), "utf8")).trim();
    expect(ready).toContain(blockedWorkspace);
    interrupt();
    const rows = readFileSync(join(dir, "rows.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    const interrupted = rows.filter(row => row.error === "Interrupted by SIGTERM");
    expect(interrupted.map(row => row.invocation_id).sort()).toEqual(batch.map(row => row.invocation_id).sort());
    expect(interrupted.filter(row => row.workspace_kept)).toHaveLength(1);
    expect(interrupted.find(row => row.workspace_kept).workspace_removal_error).toMatch(/EACCES|EPERM|ENOTEMPTY/);
  } finally {
    interrupt?.();
    await run;
  }
});

posixTest("drains a failed parallel batch before removing any process handler", async () => {
  const out = await tempDirectory("bench-journal-failure-");
  await using proof = await proofFixture(out);
  const journal = join(out, "parallel/rows.jsonl");
  let pids: number[] = [];
  let run: ReturnType<ReturnType<typeof harness>["run"]> | undefined;
  try {
    const file = join(out, "plan.json");
    const pilot = JSON.parse(await readFile(join(cwd, "real-run/plans/pilot.json"), "utf8"));
    pilot.arms = [{ ...pilot.arms[0], name: "parallel", mode: "parallel" }];
    await writeFile(file, JSON.stringify(pilot));
    // Register the wait before announcing readiness. Each peer stays alive until
    // the host kills it; only the elected child can release a complete reply.
    const child = join(cwd, "src/__tests__/fixtures/journal-failure-child.cjs");
    const { batch, start } = await parallelStandIn(file, out, ['exec "$NODE" "$BATCH_CHILD"']);
    let writes = 0;
    const host = harness({ ...proof.env, PATH: out, OUT: out, START: String(start), NODE: process.execPath, BATCH_CHILD: child, DRIVER_PID: String(process.pid) }, {
      append(path, data, options) {
        if (writes++ === start) {
          expect(JSON.parse(String(data)).error).toBeNull();
          throw new Error("journal unavailable");
        }
        appendFileSync(path, data, options);
      },
    });
    const atDisposal: number[] = [];
    const off = host.io.off;
    host.io.off = (event, handler) => {
      atDisposal.push(writes);
      off(event, handler);
    };
    run = host.run("--i-accept-model-cost", "--plan", file, "--out", out);
    pids = (await proof.readLines(batch.length, run, "the children of the batch")).map(Number);
    expect(pids.length).toBeGreaterThan(1);
    await writeFile(join(out, "release"), "");
    expect(await run).toMatchObject({ status: 1, stderr: "journal unavailable" });
    expect(atDisposal).toEqual(Array(5).fill(start + batch.length));
    const rows = readFileSync(journal, "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(rows.slice(start).map(row => row.error)).toEqual(Array(batch.length - 1).fill("Claude CLI exited with SIGKILL: Claude CLI returned invalid or incomplete JSON"));
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  } finally {
    // Also release any fixture that has not announced its PID yet.
    await writeFile(join(out, "stop"), "");
    await run;
  }
});

posixTest.each(["SIGTERM", "IPC disconnect"] as const)("the journal driver and its detached child release their pipes on %s", async interruption => {
  const out = await tempDirectory("bench-driver-exit-");
  await using proof = await proofFixture(out);
  const script = join(cwd, "src/__tests__/fixtures/journal-failure-driver.cjs");
  const driver = spawn(process.execPath, [script], { env: { ...proof.env, OUT: out },
    stdio: ["ignore", "pipe", "pipe", "ipc"], timeout: DRIVER_TIMEOUT_MS });
  await exerciseDriver(driver, out, proof, interruption);
});

async function exerciseDriver(driver: ChildProcess, out: string, proof: Awaited<ReturnType<typeof proofFixture>>,
  interruption: "SIGTERM" | "IPC disconnect") {
  await once(driver, "spawn"); // A failed launch emits error, not exit; the proof scope still closes.
  const { stdout, stderr: diagnostics } = driver;
  let pid = "";
  let stderr = "";
  // Closed: the driver has exited and both its pipes have closed, which the detached child, holding them too, delays
  // until it exits as well. Three events, awaited together: the child's `close` does not come after the test has
  // disconnected its IPC channel (measured on node 26.11.1, 2026-12-10), so it is not the one awaited.
  let isClosed = false;
  const closed = Promise.all([once(driver, "exit"), ...[stdout, diagnostics].flatMap(pipe => pipe ? [once(pipe, "close")] : [])])
    .then(() => { isClosed = true; });
  try {
    if (!stdout || !diagnostics) throw new Error("journal driver did not provide both proof pipes");
    diagnostics.setEncoding("utf8").on("data", text => { stderr += text; });
    stdout.setEncoding("utf8");
    /** Settles when the driver has printed `expected`, the PID of its child; rejects when it closes first. */
    const printed = (expected: string) => new Promise<void>((resolve, reject) => {
      const check = () => { if (pid === expected) resolve(); };
      stdout.on("data", text => { pid += text; check(); });
      check();
      void closed.then(() => reject(new Error(`the driver closed having printed ${JSON.stringify(pid)}, not ${expected}`)), reject);
    });
    const [line] = await proof.readLines(1, closed, "the detached child of the journal driver");
    expect(line).toMatch(/^\d+$/);
    await printed(line!);
    if (interruption === "SIGTERM") driver.kill("SIGTERM");
    else driver.disconnect(); // Closing the worker's end is also what the OS does on worker loss.
    // The detached child inherits these pipes; the driver exiting alone cannot close them.
    await closed;
    expect(driver.connected).toBe(false);
    if (interruption === "SIGTERM") expect(driver.signalCode).toBe("SIGTERM");
    else expect(driver.exitCode).toBe(0);
    expect(stderr).toContain("Journal fixture driver finished");
  } finally {
    if (!isClosed) {
      // Covers a failed readiness assertion, including a child yet to announce itself.
      await writeFile(join(out, "stop"), "");
      if (driver.connected) driver.disconnect();
      driver.kill("SIGTERM");
      await closed;
    }
  }
}

// Only a regression guard for the fake child; no real process owns a timeout here.
posixTest.each(["spawn error", "missing pipes"] as const)("releases the journal fixture after %s", { timeout: DRIVER_TIMEOUT_MS }, async failure => {
  const out = await tempDirectory("bench-driver-unstarted-");
  const driver = new ChildProcess(); // No process, PID or signal.
  const kill = vi.spyOn(driver, "kill").mockImplementation(() => {
    queueMicrotask(() => driver.emit("exit", null, "SIGTERM"));
    return true;
  });
  const start = async () => {
    await using proof = await proofFixture(out);
    queueMicrotask(() => {
      if (failure === "spawn error") driver.emit("error", new Error("failed journal launch"));
      else driver.emit("spawn");
    });
    await exerciseDriver(driver, out, proof, "SIGTERM");
  };
  await expect(start()).rejects.toThrow(failure === "spawn error" ? "failed journal launch" : "both proof pipes");
  expect(kill).toHaveBeenCalledTimes(failure === "spawn error" ? 0 : 1);
  await expect(stat(out)).rejects.toHaveProperty("code", "ENOENT");
});

posixTest("a journal fixture starting after teardown exits while its driver is still alive", async () => {
  const out = await tempDirectory("bench-driver-stop-");
  try {
    await writeFile(join(out, "stop"), "");
    const fixture = join(cwd, "src/__tests__/fixtures/journal-failure-child.cjs");
    const child = spawnSync(process.execPath, [fixture], {
      env: { OUT: out, DRIVER_PID: String(process.pid) }, encoding: "utf8", timeout: 4000,
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    expect(child.stderr).toContain("Journal fixture driver finished");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

it("propagates the journal error for a parallel host with no child processes", async () => {
  const [{ plan }] = await loadArms(join(cwd, "real-run/plans/pilot.json"));
  const failure = new Error("unwritable");
  await expect(runBench({ ...plan, mode: "parallel" }, { clock: Date.now, invoke: cannedInvoke,
    record() { throw failure; },
  })).rejects.toBe(failure);
});
