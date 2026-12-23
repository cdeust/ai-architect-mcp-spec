/** Mutants for the tests of the gate, as the gate lists one and as the mutation tool reports it. */

/** A mutant of a file, on one line unless `over` says more, as the gate lists one. */
export const listedAt = (file, line, over = {}) => ({ file, start: { line, column: 1 }, end: { line, column: 9 }, mutator: "Bool", replacement: "true", ...over });
export const span = (startLine, startColumn, endLine, endColumn) => ({ start: { line: startLine, column: startColumn }, end: { line: endLine, column: endColumn } });
/** The same mutant as the tool reports it. */
export const reportedOf = ({ start, end, mutator, replacement }, status = "Killed") => ({ location: { start, end }, mutatorName: mutator, replacement, status });
