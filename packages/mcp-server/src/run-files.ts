/**
 * The runs the server keeps on disk (#121): one file per run,
 * `~/.prd-gen/runs/<run_id>.json`, holding the state of the run and the
 * action its host has to execute next.
 *
 * Until #121 both lived only in the memory of the server process, so a
 * restart of the server, or a reload of the plugin, lost every run: its id
 * then named nothing.
 *
 * A file and not a table: a run is one document, read and written whole, and
 * the store has to exist where `better-sqlite3` does not. The
 * `.mcpb` leaves that addon out (#124), and a packaged host is where a
 * plugin reload happens.
 *
 * This module only reads and writes files. When a run is kept, found or
 * dropped is decided by kept-runs.ts.
 */
import { closeSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import {
  NextActionSchema,
  PipelineStateSchema,
  isTerminalRun,
  type NextAction,
  type PipelineState,
} from "@prd-gen/orchestration";
import { isRemoved } from "./server-runs.js";

/** Where the server keeps its runs: beside its databases. */
export const RUNS_DIR = join(homedir(), ".prd-gen", "runs");

/**
 * The form of the ids `start_pipeline` generates: `run_`, the time in base
 * 36, `_`, up to six random characters in base 36. A run id comes from the
 * host and becomes a file name, so only an id of this form is ever turned
 * into a path.
 */
const RUN_ID = /^run_[0-9a-z]+_[0-9a-z]*$/;

/**
 * The layout of a run file, and the shape of the state in it. A file of
 * another version is not read. Version 2 (2026-12-23): a state counts no
 * attempts, and the file says at its head whether its run is finished.
 */
const FILE_VERSION = 2;
/** How the file of a finished run begins: the sweep reads these bytes and not the state after them, whatever its size. */
const FINISHED_HEAD = Buffer.from(`{"version":${FILE_VERSION},"finished":true,`);

const RUN_FILE = ".json";
/** A file being written; it takes its final name by a rename. */
const PARTIAL_FILE = ".tmp";

export interface KeptRun {
  readonly state: PipelineState;
  /** The action the host has to execute next; null when none was kept. */
  readonly action: NextAction | null;
}

export type RunFileRead =
  | { readonly kind: "found"; readonly run: KeptRun }
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly reason: string };

export interface SweepAges {
  /** The file of a finished run is removed this long after it was written. */
  readonly finishedMs: number;
  /** Any other file is removed this long after it was written. */
  readonly abandonedMs: number;
  readonly now: number;
  /** Whether a run is in use: its file is left, whatever its age. */
  readonly held: (runId: string) => boolean;
}

interface RunFileEntry {
  /** The name of the file without its suffix: the run id, for a run file. */
  readonly name: string;
  /** Left unfinished by a write: its name is not that of a run. */
  readonly partial: boolean;
  readonly path: string;
  readonly mtimeMs: number;
}

export class RunFiles {
  constructor(private readonly dir: string) {}

  /**
   * postcondition: the path of the file of run `runId`, or null when `runId`
   *                is not of the form the server generates.
   */
  pathOf(runId: string): string | null {
    return RUN_ID.test(runId) ? join(this.dir, runId + RUN_FILE) : null;
  }

  /**
   * precondition:  `state.run_id` is an id the server generated.
   * postcondition: the file of the run holds `state` and `action`, whole: it
   *                is written under another name and renamed, so a reader
   *                sees the previous content or this one. The directory and
   *                the file are readable by their owner only.
   * throws:        when the id is not a run id, or the file system refuses.
   */
  write(state: PipelineState, action: NextAction | null): void {
    const path = this.pathOf(state.run_id);
    if (path === null) throw new Error(`"${state.run_id}" is not a run id`);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const partial = `${path}.${process.pid}${PARTIAL_FILE}`;
    writeFileSync(partial, JSON.stringify({ version: FILE_VERSION, finished: isTerminalRun(state), state, action }), { mode: 0o600 });
    renameSync(partial, path);
  }

  /**
   * postcondition: `found` with the state and the action of the file, both
   *                checked against their schemas; `absent` when `runId` is
   *                not a run id or has no file; `unreadable`, with the
   *                reason, when the file is there and is not a run of this
   *                version under this id. Nothing is written or removed.
   */
  read(runId: string): RunFileRead {
    const path = this.pathOf(runId);
    if (path === null) return { kind: "absent" };
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      // ENOTDIR: the directory of the runs is not one, so it holds no run.
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return { kind: "absent" };
      return { kind: "unreadable", reason: String(error) };
    }
    return parseRunFile(runId, text);
  }

  /**
   * postcondition: run `runId` has no file, unless the file system refuses;
   *                a file left that way is removed by a later sweep. Never
   *                throws: this runs while a run is dropped from memory.
   */
  remove(runId: string): void {
    const path = this.pathOf(runId);
    if (path === null) return;
    try {
      rmSync(path, { force: true });
    } catch {
      // Left for the sweep.
    }
  }

  /**
   * What the directory has accumulated leaves by its age, never by a count:
   * no run is dropped because others were started.
   *
   * postcondition: removed: the files of finished runs written `finishedMs`
   *                ago or earlier, and the files of any other run, or those a
   *                write left unfinished, `abandonedMs` ago or earlier, except
   *                that of a run in use. Returns the ids of the runs whose
   *                file was removed. A file that is not one of a finished run,
   *                a broken one included, has the longer delay. A file the
   *                file system refuses to remove is left, and the sweep goes
   *                on: this never throws, so that a tool call does not fail
   *                on a leftover.
   */
  sweep({ finishedMs, abandonedMs, now, held }: SweepAges): string[] {
    const aged = (entry: RunFileEntry, ms: number) => now - entry.mtimeMs >= ms;
    return this.list()
      .filter((entry) => isRemoved({
        partial: entry.partial,
        inUse: held(entry.name),
        ended: aged(entry, finishedMs) && isFinishedRunFile(entry.path),
        abandoned: aged(entry, abandonedMs),
      }))
      .filter((entry) => removed(entry.path) && !entry.partial)
      .map(({ name }) => name);
  }

  /** The files of the runs, and those a write left unfinished; anything else in the directory is not the server's. */
  private list(): RunFileEntry[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    const entries: RunFileEntry[] = [];
    for (const name of names) {
      const partial = name.endsWith(PARTIAL_FILE);
      if (!partial && !name.endsWith(RUN_FILE)) continue;
      const path = join(this.dir, name);
      try {
        entries.push({ name: basename(name, partial ? PARTIAL_FILE : RUN_FILE), partial, path, mtimeMs: statSync(path).mtimeMs });
      } catch {
        // Removed since it was listed.
      }
    }
    return entries;
  }
}

function parseRunFile(runId: string, text: string): RunFileRead {
  let doc: { version?: unknown; state?: unknown; action?: unknown };
  try {
    doc = JSON.parse(text) as typeof doc;
  } catch (error) {
    return { kind: "unreadable", reason: `not JSON (${String(error)})` };
  }
  if (doc === null || typeof doc !== "object" || doc.version !== FILE_VERSION) {
    return { kind: "unreadable", reason: `not a run file of version ${FILE_VERSION}` };
  }
  const state = PipelineStateSchema.safeParse(doc.state);
  if (!state.success) return { kind: "unreadable", reason: `its state is not valid (${state.error.message})` };
  if (state.data.run_id !== runId) {
    return { kind: "unreadable", reason: `it holds run ${state.data.run_id}` };
  }
  if (doc.action === null) return { kind: "found", run: { state: state.data, action: null } };
  const action = NextActionSchema.safeParse(doc.action);
  if (!action.success) return { kind: "unreadable", reason: `its action is not valid (${action.error.message})` };
  return { kind: "found", run: { state: state.data, action: action.data } };
}

/** Whether the file at `path` is one of this version that holds a finished run. */
function isFinishedRunFile(path: string): boolean {
  let finished = false;
  try {
    const file = openSync(path, "r");
    try {
      const head = Buffer.alloc(FINISHED_HEAD.length);
      readSync(file, head, 0, head.length, 0);
      finished = head.equals(FINISHED_HEAD);
    } finally {
      closeSync(file);
    }
  } catch {
    // A file that does not open, or does not read, has the longer delay.
  }
  return finished;
}

/** Removes the file at `path`; false when the file system refuses, or when another server removed it since it was listed. */
function removed(path: string): boolean {
  try {
    rmSync(path);
    return true;
  } catch {
    return false;
  }
}
