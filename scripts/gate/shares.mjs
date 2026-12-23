/**
 * The mutants of a change, what tells one from another, and their shares: one
 * for each lane of the hosted gate (gate-lib.mjs).
 *
 * How the shares are made is an algorithm, and nothing proves it. What it
 * made is checked before a lane runs any of it: `sharesOutcome` asks the table
 * of `rattle/lane_shares`, and `proofs/Certificate.antt` there says what
 * shares are that it calls whole (docs/design/proved-ci-decisions.md).
 */
import { createHash } from "node:crypto";
import { LANE_SHARES_TABLE } from "./lane-shares.table.mjs";
import { tableReader } from "./proved-table.mjs";
import { Refusal } from "./refusal.mjs";

const { answer, holds: isYes, some } = tableReader(LANE_SHARES_TABLE);

/** source: GitHub Actions, "Running variations of jobs in a workflow": a matrix generates at most 256 jobs per run. */
export const MATRIX_LIMIT = 256;

// The gate runs the mutants it judges and no other: those whose span overlaps
// a changed line. mutants.mjs lists them in the copy; a lane runs its share of
// the list, and the judge checks that the shares were run whole. source:
// measured on 2026-12-23 on the pull requests 507, 508, 510 and 511, whose
// lanes ran whole files: 9,729 mutants ran for 1,308 judged.

/**
 * What the gate and its programs hand each other in the copy, at its root:
 * the changed lines of each file, the mutants listed on them, and the share
 * of them to run.
 */
export const CHANGES = ".gate-changes.json";
export const LISTED = ".gate-mutants.json";
export const SHARE = ".gate-share.json";

/** What tells a mutant from every other of its change, as text: its file, its span, its mutator and its replacement. */
export function mutantKey({ file, start, end, mutator, replacement }) {
  return JSON.stringify([file, start.line, start.column, end.line, end.column, mutator, replacement]);
}

/** Below 0 when the place `a` comes before the place `b` in a text, 0 when they are the same. */
export const before = (a, b) => a.line - b.line || a.column - b.column;
/** Whether the span `outer` holds the span `inner` whole. */
const holds = (outer, inner) => before(outer.start, inner.start) <= 0 && before(outer.end, inner.end) >= 0;

const byCodeUnit = (a, b) => (a < b ? -1 : Number(a > b));

/**
 * The mutants in the one order every reader of a list gives them: by file,
 * then as the text goes, an outer one before those that start with it; two of
 * one span by what tells them apart (mutantKey).
 */
export function inOrder(mutants) {
  return [...mutants].sort((a, b) => byCodeUnit(a.file, b.file) || before(a.start, b.start) || before(b.end, a.end) || byCodeUnit(mutantKey(a), mutantKey(b)));
}

/** A digest of a list of mutants, whatever order it comes in: two lists have the same when they hold the same mutants, each as often. */
export function mutantsDigest(mutants) {
  return createHash("sha256").update(JSON.stringify(inOrder(mutants).map(mutantKey))).digest("hex");
}

/**
 * precondition:  `mutants` are inOrder; `lanes` is at least 1.
 * postcondition: `lanes` shares that hold each mutant exactly once, each in
 *                the order of the list. A mutant and those nested in it are
 *                one group, closed once it holds an even share or more, but
 *                never between two mutants of one span: the tool runs all it
 *                makes of a span, or none. The largest group first goes to
 *                the lane with the fewest mutants, the lower number on a tie.
 *                The same list always gives the same shares.
 *
 *                The tool runs the mutants of a share and no other. It runs
 *                one that lies between two of the share, inside the one and
 *                around the other. A group is a piece of the list, which
 *                gives an outer mutant before those in it, so what lies
 *                between two of a group is in it. And a share holds one group
 *                of an outer mutant at most: every group but its last has an
 *                even share or more, and a lane that has as much receives
 *                nothing else, since when all have as much no mutant is left.
 */
function evenShares(mutants, lanes) {
  const even = Math.ceil(mutants.length / lanes);
  const groups = [];
  let outer;
  mutants.forEach((mutant, index) => {
    const nested = outer !== undefined && outer.file === mutant.file && holds(outer, mutant);
    if (!nested) outer = mutant;
    const sameSpan = nested && holds(mutant, mutants[index - 1]);
    if (sameSpan || (nested && groups.at(-1).length < even)) groups.at(-1).push(index);
    else groups.push([index]);
  });
  const shares = Array.from({ length: lanes }, () => []);
  for (const group of groups.sort((a, b) => b.length - a.length)) {
    shares.reduce((fewest, share) => (share.length < fewest.length ? share : fewest)).push(...group);
  }
  return shares.map((share) => share.sort((a, b) => a - b).map((index) => mutants[index]));
}

/** What tells a span from every other of a change. */
const spanKey = ({ file, start, end }) => JSON.stringify([file, start.line, start.column, end.line, end.column]);

/**
 * precondition:  `listed` are the mutants of the change; `shares` hold some,
 *                one share for each lane.
 * postcondition: "whole" when each of `listed` is in the shares exactly once
 *                and nothing else is, the mutants of one span are in one
 *                share, and there is a lane and no more than one matrix
 *                starts; else the first of these that does not hold.
 */
export function sharesOutcome(listed, shares) {
  const keys = new Set(listed.map(mutantKey));
  const placed = new Set();
  const firstLane = new Map();
  const isMisplaced = ({ mutant, lane }) => {
    const [key, span] = [mutantKey(mutant), spanKey(mutant)];
    const isPlaced = placed.has(key);
    placed.add(key);
    // The shares are read in the order of the lanes: a span is in another one exactly when the first is.
    if (!firstLane.has(span)) firstLane.set(span, lane);
    return isYes("misplaced", [keys.has(key), isPlaced, firstLane.get(span) !== lane]);
  };
  const misplaced = some(shares.flatMap((share, lane) => share.map((mutant) => ({ mutant, lane }))), isMisplaced);
  return answer("shares", [...laneFacts(shares.length), misplaced, some([...keys], (key) => !placed.has(key))]);
}

/** Whether `lanes` is no count of lanes, and whether one matrix cannot start them: a count that is no number is neither. */
const laneFacts = (lanes) => [!(lanes >= 1), !(lanes <= MATRIX_LIMIT)];

/** `lanes`, a count that one matrix starts; a Refusal when it is not one. */
export function startedLanes(lanes) {
  const outcome = answer("shares", [...laneFacts(lanes), false, false]);
  if (outcome !== "whole") throw new Refusal(`${lanes} is not a count of lanes that one matrix starts: ${outcome}`);
  return lanes;
}

/**
 * precondition:  `mutants` are inOrder; `share` makes `lanes` shares of them.
 * postcondition: the shares; a Refusal when they are not whole
 *                (sharesOutcome).
 */
export function shareMutants(mutants, lanes, share = evenShares) {
  const shares = share(mutants, lanes);
  const outcome = sharesOutcome(mutants, shares);
  if (outcome !== "whole") throw new Refusal(`the shares of the ${lanes} lane(s) are not the ${mutants.length} mutant(s) of the change, each once: ${outcome}`);
  return shares;
}

/** What the mutation tool is asked to mutate for `share`: the span of each mutant, once, as it reads a range (lines from 1, columns from 0). */
export function strykerRanges({ mutants }) {
  const range = ({ file, start, end }) => `${file}:${start.line}:${start.column - 1}-${end.line}:${end.column - 1}`;
  return [...new Set(mutants.map(range))];
}

/**
 * The question of lane-ignorer.mjs for `share` ({ mutants }): why a node of
 * the tool's tree of `file` (loc: lines from 1, columns from 0) is left out,
 * or undefined when it holds a mutant of the share or is one. Nothing is asked
 * of a file the share does not name.
 */
export function laneIgnorer({ mutants }) {
  const asked = Map.groupBy(mutants, ({ file }) => file);
  return (file, { loc }) => {
    const span = { start: { line: loc.start.line, column: loc.start.column + 1 }, end: { line: loc.end.line, column: loc.end.column + 1 } };
    return asked.get(file)?.some((mutant) => holds(span, mutant)) ? undefined : "not of this lane";
  };
}

/**
 * precondition:  `report` is a mutation-testing-report-schema document.
 * postcondition: { files, missing }: the mutants of `report` that are of
 *                `share`, file by file, with what the judge reads of each,
 *                and how many of the share the report does not name. What the
 *                tool ran besides is dropped: another lane answers for it, or
 *                no changed line asks for it.
 */
export function reportOfShare(report, share) {
  const left = new Set(share.map(mutantKey));
  const files = {};
  for (const [file, { mutants }] of Object.entries(report.files)) {
    for (const mutant of mutants) {
      if (!left.delete(mutantKey(mutantOf(file, mutant)))) continue;
      const { location, mutatorName, replacement, status, statusReason } = mutant;
      (files[file] ??= { mutants: [] }).mutants.push({ location, mutatorName, replacement, status, statusReason });
    }
  }
  return { files, missing: left.size };
}

/** A mutant the tool reports on `file`, as the gate lists one. */
export function mutantOf(file, { location, mutatorName, replacement }) {
  return { file, start: location.start, end: location.end, mutator: mutatorName, replacement };
}
