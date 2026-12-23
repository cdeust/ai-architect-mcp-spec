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
 * is read from a proved table (`decisions/server-runs.ts` of orchestration): a
 * run in progress leaves the memory only when its file holds it, and no number
 * of runs removes one.
 */
import { type NextAction, type PipelineState } from "@prd-gen/orchestration";
import type { KeptRun, RunFiles } from "./run-files.js";
/**
 * How long a run stays in memory, and a finished one on disk, after a tool
 * last named it. It is a delay and not a limit on the work: past it a run in
 * progress is read from its file, and a finished run has been written to the
 * user's files by its own last steps. It is the retention PRIVACY.md states
 * for the text of a finished run.
 *
 * source: PRIVACY.md, "What is stored", `~/.prd-gen/runs/` (#121).
 */
export declare const IDLE_RUN_MS: number;
/**
 * How long the file of a run in progress stays after it was last written. A
 * run is driven by a conversation, which holds its id; Claude Code deletes a
 * conversation nobody used for 30 days, and nothing can name the run then.
 *
 * source: https://code.claude.com/docs/en/data-usage (read 2026-12-23):
 * session transcripts are kept "for 30 days by default to enable session
 * resumption" (`cleanupPeriodDays`).
 */
export declare const ABANDONED_RUN_MS: number;
export type FoundRun = {
    readonly kind: "found";
    readonly run: KeptRun;
} | {
    readonly kind: "unknown";
} | {
    readonly kind: "unreadable";
    readonly reason: string;
};
export interface KeptRunsOptions {
    /** Called once per run dropped for good, after its file is removed. */
    readonly onDrop?: (runId: string) => void;
    /** Where a state that could not be written is reported. */
    readonly warn?: (message: string) => void;
    /** Injected so that a test passes time without sleeping. */
    readonly clock?: () => number;
}
export declare class KeptRuns {
    private readonly files;
    private readonly options;
    private readonly runs;
    private readonly warned;
    private readonly clock;
    private sweptAt;
    constructor(files: RunFiles, options?: KeptRunsOptions);
    /**
     * precondition:  `action` is the action `step()` returned with `state`.
     * postcondition: the run is in memory with its action, and in its file. A
     *                file that cannot be written does not stop the run: it is
     *                said once per cause, and the run stays in memory only.
     */
    keep(state: PipelineState, action: NextAction): void;
    /**
     * postcondition: `found` with the state and the pending action of the run,
     *                from memory, or from its file when the memory does not
     *                hold it (the run is then in memory again); `unknown` when
     *                neither does; `unreadable` when the file is there and is
     *                not a run of this id, which is not the same answer as
     *                `unknown`: the file is left for whoever looks into it.
     */
    find(runId: string): FoundRun;
    /** The runs in memory that have not reached their last step. */
    inFlightCount(): number;
    /**
     * postcondition: no run idle for IDLE_RUN_MS is in memory, except one in
     *                progress whose file could not be written, which nothing
     *                else holds; the finished ones have no file either. The
     *                files are looked through at the first use, for those of
     *                earlier servers, and then at most once per IDLE_RUN_MS.
     */
    private sweep;
    /** What else belongs to the run goes too, best effort: a cleanup that fails must not fail the tool call it runs in. */
    private dropped;
    private warnOnce;
    private warn;
}
//# sourceMappingURL=kept-runs.d.ts.map