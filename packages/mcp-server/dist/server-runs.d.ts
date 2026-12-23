/** A run that is asked for, and the limit of the operator. */
export interface Start {
    /** The operator set a limit. */
    readonly limited: boolean;
    /** It is a positive whole number. */
    readonly isNumber: boolean;
    /** Fewer runs are in progress than the limit. */
    readonly hasRoom: boolean;
}
export type Admission = "starts" | "run_limit_invalid" | "run_capacity_exceeded";
export declare const admission: ({ limited, isNumber, hasRoom }: Start) => Admission;
/** Whether a run reads the code observations given with it: `absent` when there are none. */
export type Observations = "absent" | "read" | "plan_grounding_requires_step";
export declare const observations: ({ given, planning }: {
    readonly given: boolean;
    readonly planning: boolean;
}) => Observations;
/** A run that the memory holds. */
export interface HeldRun {
    /** No tool named it for the delay. */
    readonly idle: boolean;
    /** It reached its last step. */
    readonly finished: boolean;
    /** Its file holds this state. */
    readonly written: boolean;
}
/** `leaves`: it is read back from its file when a tool names it. `dropped`: its file goes with it. */
export type Holding = "stays" | "leaves" | "dropped";
export declare const holding: ({ idle, finished, written }: HeldRun) => Holding;
/** A file of the directory of the runs. */
export interface StoredFile {
    /** A write left it unfinished: it is no file of a run yet. */
    readonly partial: boolean;
    /** The memory holds its run. */
    readonly inUse: boolean;
    /** Its run is finished, and nobody wrote to it for the delay of a finished run. */
    readonly ended: boolean;
    /** Nobody wrote to it for the delay of a run in progress. */
    readonly abandoned: boolean;
}
export declare const isRemoved: ({ partial, inUse, ended, abandoned }: StoredFile) => boolean;
//# sourceMappingURL=server-runs.d.ts.map