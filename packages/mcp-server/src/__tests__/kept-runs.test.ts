/**
 * #121 — the runs of the server: found in memory, found again from their
 * file by a server that starts, dropped from both together.
 *
 * A second `KeptRuns` on the same directory stands for the server after a
 * restart: it shares nothing with the first but the files.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ABANDONED_RUN_MS, IDLE_RUN_MS, KeptRuns } from "../kept-runs.js";
import { RunFiles } from "../run-files.js";
import { cannedRun } from "./canned-run.js";

// A case that computes much, in this process, waits for nothing outside it: Vitest's default of 5 s cannot end it and
// would only read how fast the host is (docs/design/no-admitted-failure.md).
const NO_CLOCK = { timeout: 0 };

const RUN = "run_mwemwsre_a3bsp0";
const STEPS = cannedRun(RUN);
const FIRST = STEPS[0]!;
const SECOND = STEPS[1]!;
const LAST = STEPS[STEPS.length - 1]!;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let scratch: string;
let dir: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "prd-gen-kept-runs-"));
  dir = join(scratch, "runs");
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const server = (options: ConstructorParameters<typeof KeptRuns>[1] = {}) => new KeptRuns(new RunFiles(dir), options);

describe("the runs a server keeps (#121)", () => {
  it("finds a run it keeps, with the action kept last", () => {
    const runs = server();
    runs.keep(FIRST.state, FIRST.action);
    runs.keep(SECOND.state, SECOND.action);
    expect(runs.find(RUN)).toEqual({ kind: "found", run: SECOND });
    expect(runs.inFlightCount()).toBe(1);
  });

  it("finds, after a restart, the run and the action the server before it kept last", () => {
    const before = server();
    before.keep(FIRST.state, FIRST.action);
    before.keep(SECOND.state, SECOND.action);

    const after = server();
    // Nothing is loaded until a tool names the run.
    expect(after.inFlightCount()).toBe(0);
    expect(after.find(RUN)).toEqual({ kind: "found", run: SECOND });
    // The run is in memory again: it counts, and it is found without its file.
    expect(after.inFlightCount()).toBe(1);
    rmSync(join(dir, `${RUN}.json`));
    expect(after.find(RUN)).toEqual({ kind: "found", run: SECOND });
  });

  it("answers unknown for a run neither the memory nor a file holds", () => {
    expect(server().find(RUN)).toEqual({ kind: "unknown" });
    expect(server().find("../outside")).toEqual({ kind: "unknown" });
  });

  it("says so when the file of a run cannot be read as that run, and leaves the file", () => {
    server().keep(FIRST.state, FIRST.action);
    writeFileSync(join(dir, `${RUN}.json`), "{");
    const runs = server();
    // Asked again, the same: a file that is not read puts no run in memory.
    for (const _ of [1, 2]) expect(runs.find(RUN).kind).toBe("unreadable");
    expect(runs.inFlightCount()).toBe(0);
    expect(readdirSync(dir)).toEqual([`${RUN}.json`]);
  });

  it("drops a finished run from memory and from disk once the delay has passed, and says which", () => {
    let now = 0;
    const dropped: string[] = [];
    const runs = server({ clock: () => now, onDrop: (runId) => dropped.push(runId) });
    runs.keep(LAST.state, LAST.action);
    // A finished run is not in flight.
    expect(runs.inFlightCount()).toBe(0);
    now = 29 * MINUTE;
    expect(runs.find(RUN).kind).toBe("found");
    // The delay runs from the last access.
    now = 29 * MINUTE + 30 * MINUTE;
    expect(runs.find(RUN)).toEqual({ kind: "unknown" });
    expect(dropped).toEqual([RUN]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("states its two delays: half an hour without use, thirty days without a write", () => {
    expect([IDLE_RUN_MS, ABANDONED_RUN_MS]).toEqual([30 * MINUTE, 30 * DAY]);
  });

  it("finds every run, however many were started after it", NO_CLOCK, () => {
    const runs = server();
    const ids = Array.from({ length: 300 }, (_, at) => `run_${at.toString(36)}_many`);
    for (const [at, run_id] of ids.entries()) {
      const { state, action } = at % 3 === 0 ? LAST : FIRST;
      runs.keep({ ...state, run_id }, action);
    }
    for (const run_id of ids) expect(runs.find(run_id).kind, run_id).toBe("found");
    expect(readdirSync(dir)).toHaveLength(300);
    // A server that starts then finds them all too.
    const after = server();
    for (const run_id of ids) expect(after.find(run_id).kind, run_id).toBe("found");
  });

  it("lets an idle run in progress leave the memory, and reads it back from its file", () => {
    let now = 0;
    const onDrop = vi.fn();
    const runs = server({ clock: () => now, onDrop });
    runs.keep(FIRST.state, FIRST.action);
    now = IDLE_RUN_MS - 1;
    expect(runs.inFlightCount()).toBe(1);
    now = IDLE_RUN_MS;
    expect(runs.inFlightCount()).toBe(0);
    expect(readdirSync(dir)).toEqual([`${RUN}.json`]);
    expect(runs.find(RUN)).toEqual({ kind: "found", run: FIRST });
    expect(runs.inFlightCount()).toBe(1);
    // A use restarts the delay.
    now += IDLE_RUN_MS - 1;
    expect(runs.find(RUN).kind).toBe("found");
    now += IDLE_RUN_MS - 1;
    expect(runs.inFlightCount()).toBe(1);
    // Read back, it is still held by its file, and leaves the memory again.
    now += 1;
    expect(runs.inFlightCount()).toBe(0);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("removes what earlier servers left: a finished run after half an hour, one in progress after thirty days", () => {
    const earlier = server();
    const left = (run_id: string, { state, action }: typeof FIRST, age: number) => {
      earlier.keep({ ...state, run_id }, action);
      const at = new Date(Date.now() - age);
      utimesSync(join(dir, `${run_id}.json`), at, at);
    };
    left("run_a_finished", LAST, IDLE_RUN_MS + MINUTE);
    left("run_b_inflight", FIRST, ABANDONED_RUN_MS - DAY);
    left("run_c_abandoned", FIRST, ABANDONED_RUN_MS + MINUTE);

    const dropped: string[] = [];
    const runs = server({ onDrop: (runId) => dropped.push(runId) });
    // Nothing goes before the first use.
    expect(readdirSync(dir)).toHaveLength(3);
    expect(runs.find("run_a_finished")).toEqual({ kind: "unknown" });
    expect(readdirSync(dir)).toEqual(["run_b_inflight.json"]);
    expect(dropped.sort()).toEqual(["run_a_finished", "run_c_abandoned"]);
    expect(runs.find("run_b_inflight").kind).toBe("found");
  });

  it("looks through the files again after the delay, and leaves that of a run in use", () => {
    let now = Date.now();
    const runs = server({ clock: () => now });
    runs.keep({ ...LAST.state, run_id: "run_a_used" }, LAST.action);
    // Another server's finished run, whose file is written after the first look.
    server().keep({ ...LAST.state, run_id: "run_b_other" }, LAST.action);
    const at = new Date(now - DAY);
    utimesSync(join(dir, "run_b_other.json"), at, at);
    now += IDLE_RUN_MS - 1;
    runs.find("run_a_used");
    expect(readdirSync(dir)).toHaveLength(2);
    // At the delay exactly.
    now += 1;
    expect(runs.find("run_a_used").kind).toBe("found");
    expect(readdirSync(dir)).toEqual(["run_a_used.json"]);
  });

  it("goes on when what a dropped run left behind cannot be removed, and says so", () => {
    let now = 0;
    const warn = vi.fn();
    const runs = server({ clock: () => now, warn, onDrop: () => { throw new Error("locked"); } });
    runs.keep(LAST.state, LAST.action);
    now = IDLE_RUN_MS;
    expect(runs.find(RUN)).toEqual({ kind: "unknown" });
    expect(warn.mock.calls).toEqual([[`[prd-gen] what run ${RUN} left behind could not be removed (Error: locked).`]]);
  });

  it("needs no one to tell of a run dropped, and warns on stderr when no one else is named", () => {
    let now = 0;
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const quiet = server({ clock: () => now });
      quiet.keep(LAST.state, LAST.action);
      now = IDLE_RUN_MS;
      expect(quiet.find(RUN)).toEqual({ kind: "unknown" });
      expect(stderr).not.toHaveBeenCalled();
      const failing = server({ clock: () => now, onDrop: () => { throw new Error("locked"); } });
      failing.keep(LAST.state, LAST.action);
      now += IDLE_RUN_MS;
      expect(failing.find(RUN)).toEqual({ kind: "unknown" });
      expect(stderr.mock.calls).toEqual([[`[prd-gen] what run ${RUN} left behind could not be removed (Error: locked).`]]);
    } finally {
      stderr.mockRestore();
    }
  });

  it("goes on in memory when the file cannot be written, and says it once", () => {
    // The directory of the runs is a file: nothing can be written under it.
    writeFileSync(dir, "");
    const warn = vi.fn();
    const runs = server({ warn });
    runs.keep(FIRST.state, FIRST.action);
    runs.keep(SECOND.state, SECOND.action);
    expect(runs.find(RUN)).toEqual({ kind: "found", run: SECOND });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain(RUN);
    expect(warn.mock.calls[0]![0]).toContain("do not survive a restart");
    // A server that starts then knows nothing of the run.
    expect(server().find(RUN)).toEqual({ kind: "unknown" });
  });

  it("holds an idle run in progress in memory when no file holds it", () => {
    writeFileSync(dir, "");
    let now = 0;
    const runs = server({ warn: vi.fn(), clock: () => now });
    runs.keep(FIRST.state, FIRST.action);
    runs.keep({ ...LAST.state, run_id: "run_a_finished" }, LAST.action);
    now = 10 * IDLE_RUN_MS;
    expect(runs.find(RUN)).toEqual({ kind: "found", run: FIRST });
    expect(runs.find("run_a_finished")).toEqual({ kind: "unknown" });
  });
});
