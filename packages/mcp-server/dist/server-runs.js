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
export const admission = ({ limited, isNumber, hasRoom }) => decide("start", [limited, isNumber, hasRoom]);
export const observations = ({ given, planning }) => decide("grounding", [given, planning]);
export const holding = ({ idle, finished, written }) => decide("memory", [idle, finished, written]);
export const isRemoved = ({ partial, inUse, ended, abandoned }) => decide("file", [partial, inUse, ended, abandoned]) === "removed";
//# sourceMappingURL=server-runs.js.map