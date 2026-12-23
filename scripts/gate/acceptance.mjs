/**
 * Whether the gate accepts a change, from the mutants its lanes report. The
 * run on a machine and the judge of the hosted gate (gate-lib.mjs) ask this
 * file, and nothing else decides it.
 *
 * No rule is written here. This file reads the facts, and the table of
 * `rattle/gate_acceptance`, a proved program, answers. What the answers come
 * to over any number of mutants, of lanes and of files is proved there
 * (`proofs/Acceptance.antt`, docs/design/proved-ci-decisions.md).
 */
import { GATE_ACCEPTANCE_TABLE } from "./gate-acceptance.table.mjs";
import { tableReader } from "./proved-table.mjs";
import { before, mutantOf, mutantsDigest } from "./shares.mjs";

const { answer, holds, some } = tableReader(GATE_ACCEPTANCE_TABLE);

/** The ends of a line for the parser of the mutation tool. source: ECMA-262 §12.3, LineTerminatorSequence. */
export const LINE_END = /\r\n?|[\n\u2028\u2029]/;
/** The reason that the source gives for a mutant to be left out. A blanket directive gives another, or none. */
const EQUIVALENT = /^equivalent: \S/;

/** Whether a span ({ start, end }, lines from 1) overlaps one of `ranges` ([first, last] each): what makes a mutant judged. */
export function touches(ranges, { start, end }) {
  return some(ranges, ([first, last]) => holds("touches", [start.line <= last, end.line >= first]));
}

/** Whether a text, given by its lines, has a place: lines and columns are from 1, and a column goes up to the one after the last character. */
const hasPlace = (lines, { line, column }) => [line, column].every((at) => Number.isInteger(at) && at > 0) && column <= lines[line - 1]?.length + 1;

/** The status names of mutation-testing-report-schema. Any other, one that a later version of the tool adds included, is none of these facts. */
const statusFacts = ({ status, statusReason }) => [
  status === "Killed",
  status === "Timeout",
  status === "RuntimeError",
  status === "CompileError",
  status === "Ignored",
  EQUIVALENT.test(statusReason),
];

/** What one mutant is to the gate: `ranges` are the lines the change touches in its file, `lines` those of its text. */
function verdictOf(mutant, ranges, lines) {
  const { start, end } = mutant.location;
  return answer("mutant", [touches(ranges, mutant.location), hasPlace(lines, start), hasPlace(lines, end), before(start, end) <= 0, holds("accounted_for", statusFacts(mutant))]);
}

/**
 * precondition:  `reports` are { listed, files } of each lane: the digest of
 *                the list of mutants it shared out, and the results of its
 *                share, file by file, each with a start and an end; `changes`
 *                maps each changed production file to its toolRanges; `isOff`
 *                says for each file whether it turns mutation off for more
 *                than one line; `readSource(file)` is the text of one of them.
 * postcondition: { outcome, mutants, otherLane }: the outcome of the table;
 *                every mutant reported, as { file, verdict, ...what the lane
 *                says of it }, in the order of the reports; and the place of
 *                the first lane that shared out another list, or -1.
 *                A mutant that no lane ran, or that two did, gives another
 *                digest than the one of the list that each lane made. The
 *                judge has not the tool to make that list again: it holds
 *                the lanes to the same one.
 */
export function judge({ reports, changes, isOff, readSource }) {
  const entries = reports.flatMap(({ files }) => Object.entries(files)).filter(([, { mutants }]) => mutants.length > 0);
  // The text of a file the change does not touch is not read: its name comes from a report.
  const files = new Set(entries.map(([file]) => file).filter((file) => changes.has(file)));
  const texts = new Map([...files].map((file) => [file, readSource(file).split(LINE_END)]));
  const mutants = entries.flatMap(([file, report]) =>
    // Stryker disable next-line ArrayDeclaration: equivalent: in a file that the change does not touch no range holds a line, a word put there included, and the text is of no account (elsewhere).
    report.mutants.map((mutant) => ({ ...mutant, file, verdict: verdictOf(mutant, changes.get(file) ?? [], texts.get(file) ?? []) })),
  );
  const listed = mutantsDigest(mutants.map((mutant) => mutantOf(mutant.file, mutant)));
  const isOther = (report) => report.listed !== listed;
  const has = (verdict) => some(mutants, (mutant) => mutant.verdict === verdict);
  const outcome = answer("gate", [has("elsewhere"), has("no_place"), some(reports, isOther), some(isOff, (off) => off), has("undetected")]);
  return { outcome, mutants, otherLane: reports.findIndex(isOther) };
}
