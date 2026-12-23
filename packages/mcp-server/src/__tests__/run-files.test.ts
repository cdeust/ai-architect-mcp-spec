/**
 * #121 — the file of a run: what is written is what is read back, an id that
 * is not a run id never becomes a path, a file that is not a run is said to
 * be unreadable, and the sweep removes by age, never by count.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunFiles } from "../run-files.js";
import { cannedRun } from "./canned-run.js";

const RUN = "run_mwemwsre_a3bsp0";
const STEPS = cannedRun(RUN);
const FIRST = STEPS[0]!;
const LAST = STEPS[STEPS.length - 1]!;
const MINUTE = 60_000;
const NOW = Date.parse("2026-11-13T12:00:00Z");

let scratch: string;
let dir: string;
let files: RunFiles;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "prd-gen-run-files-"));
  dir = join(scratch, "runs");
  files = new RunFiles(dir);
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Writes the file of a run and gives it an age, in minutes before NOW. */
function aged(runId: string, minutes: number, source = FIRST): string {
  files.write({ ...source.state, run_id: runId }, source.action);
  const path = files.pathOf(runId)!;
  const at = new Date(NOW - minutes * MINUTE);
  utimesSync(path, at, at);
  return `${runId}.json`;
}

describe("the file of a run (#121)", () => {
  it("reads back, for every step of a run, the state and the action that were written", () => {
    expect(LAST.state.current_step).toBe("complete");
    expect(STEPS.length).toBeGreaterThan(10);
    for (const { state, action } of STEPS) {
      files.write(state, action);
      expect(files.read(RUN), `${state.current_step}/${action.kind}`).toEqual({ kind: "found", run: { state, action } });
    }
    // One file per run, and nothing left of the writes.
    expect(readdirSync(dir)).toEqual([`${RUN}.json`]);
  });

  it("reads back a run that was kept without an action", () => {
    files.write(FIRST.state, null);
    expect(files.read(RUN)).toEqual({ kind: "found", run: { state: FIRST.state, action: null } });
  });

  it("changes nothing of the state it reads: a marker the run did not write stays absent", () => {
    for (const marker of [undefined, false, true]) {
      const state = { ...FIRST.state, current_step: "clarification" as const, clarification_continue_pending: marker };
      files.write(state, FIRST.action);
      const read = files.read(RUN);
      expect(read.kind === "found" && read.run.state.clarification_continue_pending).toBe(marker);
    }
  });

  it.skipIf(process.platform === "win32")("keeps the directory and the file to their owner", () => {
    files.write(FIRST.state, FIRST.action);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(files.pathOf(RUN)!).mode & 0o777).toBe(0o600);
  });

  it("turns into a path only an id of the form the server generates", () => {
    expect(files.pathOf(RUN)).toBe(join(dir, `${RUN}.json`));
    // Math.random() can give 0, whose base-36 form has no digit after the point.
    expect(files.pathOf("run_mwemwsre_")).toBe(join(dir, "run_mwemwsre_.json"));
    for (const id of ["", "run", "run__a", "../outside", "run_a/../../outside", "run_a_b/c", "run_A_b", "run_a_b.json", "x_run_a_b"]) {
      expect(files.pathOf(id), id).toBeNull();
      expect(files.read(id), id).toEqual({ kind: "absent" });
    }
    expect(() => files.write({ ...FIRST.state, run_id: "../outside" }, FIRST.action)).toThrow(/not a run id/);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it("answers absent for a run that has no file", () => {
    expect(files.read(RUN)).toEqual({ kind: "absent" });
  });

  it("says a file is unreadable, and why, when it is not a run of this id", () => {
    mkdirSync(dir);
    const path = files.pathOf(RUN)!;
    const kept = { version: 2, finished: false, state: FIRST.state, action: FIRST.action };
    const cases: Array<[string, string, RegExp]> = [
      ["cut short", JSON.stringify(kept).slice(0, 200), /not JSON/],
      ["null", "null", /not a run file of version 2/],
      ["another version", JSON.stringify({ ...kept, version: 1 }), /not a run file of version 2/],
      ["a state that is not one", JSON.stringify({ ...kept, state: { run_id: RUN } }), /its state is not valid/],
      ["the state of another run", JSON.stringify({ ...kept, state: { ...FIRST.state, run_id: "run_other_000000" } }), /it holds run run_other_000000/],
      ["an action that is not one", JSON.stringify({ ...kept, action: { kind: "no_such_action" } }), /its action is not valid/],
    ];
    for (const [label, text, reason] of cases) {
      writeFileSync(path, text);
      const read = files.read(RUN);
      expect(read.kind, label).toBe("unreadable");
      expect(read.kind === "unreadable" ? read.reason : "", label).toMatch(reason);
      // Reading changes nothing: the file is left for whoever looks into it.
      expect(readFileSync(path, "utf8"), label).toBe(text);
    }
  });

  it.each([
    ["options", ["a"]],
    ["options", ["a", "b", "c", "d", "e"]],
    ["options", ["a", "  "]],
    ["options", ["a", false]],
    ["options", []],
    ["rationale", 1],
  ])("reports invalid clarification %s and preserves the file", (field, value) => {
    mkdirSync(dir);
    const turn = { round: 1, asked_at: "now", question: "Which?", [String(field)]: value };
    const text = JSON.stringify({ version: 2, finished: false, state: { ...FIRST.state, clarifications: [turn] }, action: null });
    const path = files.pathOf(RUN)!;
    writeFileSync(path, text);
    const read = files.read(RUN);
    expect(read.kind).toBe("unreadable");
    expect(read.kind === "unreadable" && read.reason).toMatch(new RegExp(`its state is not valid.*${field}`, "s"));
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  it("reads back a question, its options and its reason whole, however long", () => {
    const long = "x".repeat(50_000);
    const turn = { round: 1, asked_at: "now", question: long, options: [long, "b"], rationale: long };
    const state = { ...FIRST.state, clarifications: [turn] };
    files.write(state, null);
    expect(files.read(RUN)).toEqual({ kind: "found", run: { state, action: null } });
  });

  it("removes the file of a run, and does not mind one that is not there", () => {
    files.write(FIRST.state, FIRST.action);
    files.remove(RUN);
    files.remove(RUN);
    files.remove("../outside");
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("the sweep of the run files (#121)", () => {
  const DAY = 24 * 60;
  const AGES = { finishedMs: 30 * MINUTE, abandonedMs: 30 * DAY * MINUTE, now: NOW, held: () => false };

  it("removes the finished runs older than the first delay and the others older than the second, and says which", () => {
    aged("run_a_finishedold", 31, LAST);
    // At the delay exactly a run is dropped.
    aged("run_d_finishedatthedelay", 30, LAST);
    aged("run_e_abandoned", 30 * DAY);
    const kept = [aged("run_b_finishedyoung", 29, LAST), aged("run_c_inflightold", 30 * DAY - 1)];
    // Whatever else stands in the directory is not the server's to remove, however old.
    const note = join(dir, "notes.txt");
    writeFileSync(note, "kept by its owner");
    utimesSync(note, new Date(0), new Date(0));
    expect(files.sweep(AGES).sort()).toEqual(["run_a_finishedold", "run_d_finishedatthedelay", "run_e_abandoned"]);
    expect(readdirSync(dir).sort()).toEqual([...kept, "notes.txt"].sort());
  });

  it("leaves the file of a run in use, whatever its age", () => {
    const names = [aged("run_a_finished", 90 * DAY, LAST), aged("run_b_inflight", 90 * DAY)];
    expect(files.sweep({ ...AGES, held: (runId) => names.includes(`${runId}.json`) })).toEqual([]);
    expect(readdirSync(dir).sort()).toEqual(names);
  });

  it("removes a partial file nobody finished, and leaves one that may be being written", () => {
    aged("run_a_kept", 1);
    for (const [name, minutes] of [["run_b_dead.json.4242.tmp", 30 * DAY], ["run_c_live.json.4243.tmp", 1]] as const) {
      writeFileSync(join(dir, name), "{");
      const at = new Date(NOW - minutes * MINUTE);
      utimesSync(join(dir, name), at, at);
    }
    expect(files.sweep(AGES)).toEqual([]);
    expect(readdirSync(dir).sort()).toEqual(["run_a_kept.json", "run_c_live.json.4243.tmp"]);
  });

  it("drops no run because others were started", () => {
    for (let at = 0; at < 300; at++) aged(`run_${at.toString(36)}_inflight`, 29 * DAY);
    expect(files.sweep(AGES)).toEqual([]);
    expect(readdirSync(dir)).toHaveLength(300);
  });

  it("gives a file it cannot read the longer delay", () => {
    mkdirSync(dir);
    const path = join(dir, "run_a_broken.json");
    for (const text of ["{", "", `{"version":1,"finished":true,"state":{}}`]) {
      writeFileSync(path, text);
      utimesSync(path, new Date(NOW - 600 * MINUTE), new Date(NOW - 600 * MINUTE));
      expect(files.sweep(AGES), text).toEqual([]);
    }
    utimesSync(path, new Date(NOW - 30 * DAY * MINUTE), new Date(NOW - 30 * DAY * MINUTE));
    expect(files.sweep(AGES)).toEqual(["run_a_broken"]);
  });

  it("leaves what it cannot remove and goes on with the rest", () => {
    // A directory under the name of a run file: removing it as a file fails.
    mkdirSync(join(dir, "run_0_notafile.json"), { recursive: true });
    aged("run_a_finished", 31, LAST);
    const old = new Date(NOW - 60 * DAY * MINUTE);
    utimesSync(join(dir, "run_0_notafile.json"), old, old);
    expect(files.sweep(AGES)).toEqual(["run_a_finished"]);
    expect(readdirSync(dir)).toEqual(["run_0_notafile.json"]);
  });

  it("finds nothing to do where there is no directory yet", () => {
    expect(files.sweep(AGES)).toEqual([]);
    expect(readdirSync(scratch)).toEqual([]);
  });
});
