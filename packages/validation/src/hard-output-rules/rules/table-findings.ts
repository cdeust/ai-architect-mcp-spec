/**
 * What a rule refuses in the tables of a document and in its numbering, read
 * from a table.
 *
 * `table-findings.table.ts` is the output of `rattle/table_findings`, a
 * program that is proved to print its decisions and nothing else. This module
 * holds no rule of its own: it gives the facts, and the one reader of the
 * proved tables gives the answer. That every missing number is told, however
 * wide a gap, and each number that is there and no other, is proved in
 * `proofs/Numbers.antt`, and that one answer completes a risk, whatever the
 * number of its cells, in `proofs/Rows.antt` (docs/design/proved-limits.md).
 */
import { provedTable } from "@prd-gen/core";
import { TABLE_FINDINGS_TABLE } from "./table-findings.table.js";

const { decide, select } = provedTable("the findings on tables", TABLE_FINDINGS_TABLE);

/** How the numbers from one to another are named: none, the one, both, or by the two ends of a longer run. */
export type Naming = "nothing" | "one" | "both" | "ends";

export const naming = (first: number, last: number): Naming =>
  decide("run", [first <= last, first === last, last === first + 1]) as Naming;

/** Whether a number that a section uses is named with those before it: `last` ends the open run, if one is open. */
export const joinsRun = (last: number | undefined, one: number): boolean =>
  decide("present", [last !== undefined, last !== undefined && one === last + 1]) === "joins";

/**
 * Whether a row of a table of risks says nothing of what is done.
 * `actions` are its cells under a header that names an action, `isAnswer`
 * whether one of them says something.
 */
export const isUnanswered = (actions: readonly string[], isAnswer: (cell: string) => boolean): boolean =>
  decide("mitigation", [actions.length > 0, select(actions, isAnswer).found]) === "missing";

/** Whether the tables of a section that name an ID hold requirements, and say nowhere where they come from. */
export const isUntraced = ({ hasRequirements, hasSource }: { readonly hasRequirements: boolean; readonly hasSource: boolean }): boolean =>
  decide("traceability", [hasRequirements, hasSource]) === "untraced";
