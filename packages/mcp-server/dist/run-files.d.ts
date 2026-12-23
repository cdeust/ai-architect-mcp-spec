import { type NextAction, type PipelineState } from "@prd-gen/orchestration";
/** Where the server keeps its runs: beside its databases. */
export declare const RUNS_DIR: string;
export interface KeptRun {
    readonly state: PipelineState;
    /** The action the host has to execute next; null when none was kept. */
    readonly action: NextAction | null;
}
export type RunFileRead = {
    readonly kind: "found";
    readonly run: KeptRun;
} | {
    readonly kind: "absent";
} | {
    readonly kind: "unreadable";
    readonly reason: string;
};
export interface SweepAges {
    /** The file of a finished run is removed this long after it was written. */
    readonly finishedMs: number;
    /** Any other file is removed this long after it was written. */
    readonly abandonedMs: number;
    readonly now: number;
    /** Whether a run is in use: its file is left, whatever its age. */
    readonly held: (runId: string) => boolean;
}
export declare class RunFiles {
    private readonly dir;
    constructor(dir: string);
    /**
     * postcondition: the path of the file of run `runId`, or null when `runId`
     *                is not of the form the server generates.
     */
    pathOf(runId: string): string | null;
    /**
     * precondition:  `state.run_id` is an id the server generated.
     * postcondition: the file of the run holds `state` and `action`, whole: it
     *                is written under another name and renamed, so a reader
     *                sees the previous content or this one. The directory and
     *                the file are readable by their owner only.
     * throws:        when the id is not a run id, or the file system refuses.
     */
    write(state: PipelineState, action: NextAction | null): void;
    /**
     * postcondition: `found` with the state and the action of the file, both
     *                checked against their schemas; `absent` when `runId` is
     *                not a run id or has no file; `unreadable`, with the
     *                reason, when the file is there and is not a run of this
     *                version under this id. Nothing is written or removed.
     */
    read(runId: string): RunFileRead;
    /**
     * postcondition: run `runId` has no file, unless the file system refuses;
     *                a file left that way is removed by a later sweep. Never
     *                throws: this runs while a run is dropped from memory.
     */
    remove(runId: string): void;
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
    sweep({ finishedMs, abandonedMs, now, held }: SweepAges): string[];
    /** The files of the runs, and those a write left unfinished; anything else in the directory is not the server's. */
    private list;
}
//# sourceMappingURL=run-files.d.ts.map