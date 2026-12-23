/**
 * Which runs the server starts and how long it keeps one, read from a table.
 *
 * `server-runs.table.ts` is the output of `rattle/server_runs`, a program
 * that is proved to print its decisions and nothing else. This module holds
 * no rule of its own: it gives the facts, and the one reader of the proved
 * tables gives the answer. What the decisions come to over any number of runs
 * is proved in `proofs/Started.antt` and `proofs/Kept.antt`
 * (docs/design/proved-limits.md).
 */
import { provedTable } from "@prd-gen/core";
import { SERVER_RUNS_TABLE } from "./server-runs.table.js";

const { decide } = provedTable("the runs of the server", SERVER_RUNS_TABLE);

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

export const admission = ({ limited, isNumber, hasRoom }: Start): Admission =>
  decide("start", [limited, isNumber, hasRoom]) as Admission;

/** Whether a run reads the code observations given with it: `absent` when there are none. */
export type Observations = "absent" | "read" | "plan_grounding_requires_step";

export const observations = ({ given, planning }: { readonly given: boolean; readonly planning: boolean }): Observations =>
  decide("grounding", [given, planning]) as Observations;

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

export const holding = ({ idle, finished, written }: HeldRun): Holding =>
  decide("memory", [idle, finished, written]) as Holding;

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

export const isRemoved = ({ partial, inUse, ended, abandoned }: StoredFile): boolean =>
  decide("file", [partial, inUse, ended, abandoned]) === "removed";
