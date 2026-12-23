/**
 * The runs of the server (#121): in memory while they are used, and each in
 * a file of its own, so that a restart of the server does not lose them.
 *
 * The files are the store and the memory is a cache of it: no count bounds
 * either. A run nobody named for IDLE_RUN_MS leaves the memory. When it is
 * finished its file goes with it; when it is not, its file stays and the run
 * is read back from there the next time a tool names it. A file nobody wrote
 * to for ABANDONED_RUN_MS is that of a run its host will not come back to,
 * and goes too. So the memory holds the runs of the last half hour, and the
 * directory those of the last thirty days, however many there have been.
 *
 * Until 2026-12-23 both held at most 64 runs, and the 65th file removed a run
 * in progress (docs/design/work-follows-its-input.md). What becomes of a run
 * is read from a proved table (server-runs.ts): a run in progress leaves the
 * memory only when its file holds it, and no number of runs removes one.
 */
import { isTerminalRun, type NextAction, type PipelineState } from "@prd-gen/orchestration";
import type { KeptRun, RunFiles } from "./run-files.js";
import { holding } from "./server-runs.js";

/**
 * How long a run stays in memory, and a finished one on disk, after a tool
 * last named it. It is a delay and not a limit on the work: past it a run in
 * progress is read from its file, and a finished run has been written to the
 * user's files by its own last steps. It is the retention PRIVACY.md states
 * for the text of a finished run.
 *
 * source: PRIVACY.md, "What is stored", `~/.prd-gen/runs/` (#121).
 */
export const IDLE_RUN_MS = 30 * 60 * 1_000;

/**
 * How long the file of a run in progress stays after it was last written. A
 * run is driven by a conversation, which holds its id; Claude Code deletes a
 * conversation nobody used for 30 days, and nothing can name the run then.
 *
 * source: https://code.claude.com/docs/en/data-usage (read 2026-12-23):
 * session transcripts are kept "for 30 days by default to enable session
 * resumption" (`cleanupPeriodDays`).
 */
export const ABANDONED_RUN_MS = 30 * 24 * 60 * 60 * 1_000;

export type FoundRun =
  | { readonly kind: "found"; readonly run: KeptRun }
  | { readonly kind: "unknown" }
  | { readonly kind: "unreadable"; readonly reason: string };

export interface KeptRunsOptions {
  /** Called once per run dropped for good, after its file is removed. */
  readonly onDrop?: (runId: string) => void;
  /** Where a state that could not be written is reported. */
  readonly warn?: (message: string) => void;
  /** Injected so that a test passes time without sleeping. */
  readonly clock?: () => number;
}

interface Entry {
  readonly run: KeptRun;
  /** Whether the file of the run holds this state: false when it could not be written. */
  readonly written: boolean;
  usedAt: number;
}

export class KeptRuns {
  private readonly runs = new Map<string, Entry>();
  private readonly warned = new Set<string>();
  private readonly clock: () => number;
  private sweptAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly files: RunFiles,
    private readonly options: KeptRunsOptions = {},
  ) {
    this.clock = options.clock ?? Date.now;
  }

  /**
   * precondition:  `action` is the action `step()` returned with `state`.
   * postcondition: the run is in memory with its action, and in its file. A
   *                file that cannot be written does not stop the run: it is
   *                said once per cause, and the run stays in memory only.
   */
  keep(state: PipelineState, action: NextAction): void {
    this.sweep();
    let written = true;
    try {
      this.files.write(state, action);
    } catch (error) {
      written = false;
      this.warnOnce(String((error as NodeJS.ErrnoException).code ?? error), state.run_id, error);
    }
    this.runs.set(state.run_id, { run: { state, action }, written, usedAt: this.clock() });
  }

  /**
   * postcondition: `found` with the state and the pending action of the run,
   *                from memory, or from its file when the memory does not
   *                hold it (the run is then in memory again); `unknown` when
   *                neither does; `unreadable` when the file is there and is
   *                not a run of this id, which is not the same answer as
   *                `unknown`: the file is left for whoever looks into it.
   */
  find(runId: string): FoundRun {
    this.sweep();
    const entry = this.runs.get(runId);
    if (entry !== undefined) {
      entry.usedAt = this.clock();
      return { kind: "found", run: entry.run };
    }
    const read = this.files.read(runId);
    if (read.kind === "absent") return { kind: "unknown" };
    if (read.kind === "found") this.runs.set(runId, { run: read.run, written: true, usedAt: this.clock() });
    return read;
  }

  /** The runs in memory that have not reached their last step. */
  inFlightCount(): number {
    this.sweep();
    return [...this.runs.values()].filter(({ run }) => !isTerminalRun(run.state)).length;
  }

  /**
   * postcondition: no run idle for IDLE_RUN_MS is in memory, except one in
   *                progress whose file could not be written, which nothing
   *                else holds; the finished ones have no file either. The
   *                files are looked through at the first use, for those of
   *                earlier servers, and then at most once per IDLE_RUN_MS.
   */
  private sweep(): void {
    const now = this.clock();
    for (const [runId, { run, written, usedAt }] of this.runs) {
      const next = holding({ idle: now - usedAt >= IDLE_RUN_MS, finished: isTerminalRun(run.state), written });
      if (next === "stays") continue;
      this.runs.delete(runId);
      if (next === "leaves") continue;
      this.files.remove(runId);
      this.dropped(runId);
    }
    if (now - this.sweptAt < IDLE_RUN_MS) return;
    this.sweptAt = now;
    const held = (runId: string) => this.runs.has(runId);
    for (const runId of this.files.sweep({ finishedMs: IDLE_RUN_MS, abandonedMs: ABANDONED_RUN_MS, now, held })) {
      this.dropped(runId);
    }
  }

  /** What else belongs to the run goes too, best effort: a cleanup that fails must not fail the tool call it runs in. */
  private dropped(runId: string): void {
    try {
      this.options.onDrop?.(runId);
    } catch (error) {
      this.warn(`[prd-gen] what run ${runId} left behind could not be removed (${String(error)}).`);
    }
  }

  private warnOnce(cause: string, runId: string, error: unknown): void {
    if (this.warned.has(cause)) return;
    this.warned.add(cause);
    this.warn(
      `[prd-gen] the state of run ${runId} could not be written (${String(error)}); ` +
        "runs stay in memory only and do not survive a restart of the server.",
    );
  }

  private warn(message: string): void {
    (this.options.warn ?? ((text: string) => console.error(text)))(message);
  }
}
