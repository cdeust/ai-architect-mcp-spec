/**
 * How a finding names the numbered identifiers it is about (#125).
 *
 * The identifiers missing between two others are as many as the gap is wide:
 * a 23-char section holding `AC-1` and `AC-20000` once gave one violation of
 * 189,076 chars, and with `AC-2000000000` the rule threw `RangeError: Invalid
 * array length` (measured 2026-11-13 on main @ a2c2fb6). Until 2026-12-23 a
 * finding then named the first twenty and counted the rest, so an author
 * could not fix the twenty-first in the same round. A run of consecutive
 * numbers is named by its two ends: every identifier is there, and the text
 * grows with the document, never with the width of a gap. Which numbers make
 * a run, and how it is named, are read from a proved table
 * (table-findings.ts).
 */
import { joinsRun, naming } from "./table-findings.js";

/** Consecutive numbers, from the first to the last one; none when the last is before the first. */
type Run = readonly [first: number, last: number];

/**
 * precondition:  `runs` are in ascending order.
 * postcondition: `PREFIX-1, PREFIX-2 to PREFIX-9`: the two ends of a run of
 *                three or more, and every number of a shorter one.
 */
function namedRuns(prefix: string, runs: readonly Run[]): string {
  return runs
    .flatMap(([first, last]) => ({
      nothing: [],
      one: [`${prefix}-${first}`],
      both: [`${prefix}-${first}`, `${prefix}-${last}`],
      ends: [`${prefix}-${first} to ${prefix}-${last}`],
    })[naming(first, last)])
    .join(", ");
}

/**
 * precondition:  `sorted` holds distinct non-negative integers in ascending order.
 * postcondition: the identifiers `prefix-n` of all of them, runs by their ends.
 */
export function presentIds(prefix: string, sorted: readonly number[]): string {
  const runs: Array<[number, number]> = [];
  for (const n of sorted) {
    const run = runs.at(-1);
    if (joinsRun(run?.[1], n)) run![1] = n;
    else runs.push([n, n]);
  }
  return namedRuns(prefix, runs);
}

/**
 * precondition:  `sorted` holds distinct non-negative integers in ascending order.
 * postcondition: the identifiers `prefix-n` strictly between two consecutive
 *                elements of `sorted`, runs by their ends; "" when none is
 *                missing. The cost grows with the length of `sorted`.
 */
export function missingIds(prefix: string, sorted: readonly number[]): string {
  return namedRuns(prefix, sorted.slice(1).map((high, i) => [sorted[i] + 1, high - 1]));
}
