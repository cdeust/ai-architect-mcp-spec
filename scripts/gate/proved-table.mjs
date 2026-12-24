/**
 * Reads the table that a proved program of rattle/ printed
 * (docs/design/proved-ci-decisions.md).
 *
 * precondition:  `text` is such a table: a line has the name of its section,
 *                its cells, 0 or 1, and its answer, with a tab between them.
 * postcondition: `answer(section, cells)` is what follows the name and the
 *                cells on the first line that begins with them, the reading
 *                that `reads_back` proves right (rattle/decision_table); an
 *                error when there is no such line: nothing is decided for a
 *                question the program does not answer. `holds` is whether
 *                that answer is yes. `some(rows, counts)` is whether some row
 *                counts, each answer of `held` being the first cell of the
 *                next step (rattle/row_search).
 */
export function tableReader(text) {
  const lines = text.split("\n");
  // Each line is looked for once, however many rows ask for it.
  const read = new Map();
  const answer = (section, cells) => {
    const beginning = [section, ...cells.map((cell) => ({ true: "1", false: "0" })[cell]), ""].join("\t");
    if (!read.has(beginning)) {
      const line = lines.find((one) => one.startsWith(beginning));
      if (line === undefined) throw new Error(`no proved decision begins with ${JSON.stringify(beginning)}`);
      read.set(beginning, line.slice(beginning.length));
    }
    return read.get(beginning);
  };
  const holds = (section, cells) => answer(section, cells) === "1";
  const some = (rows, counts) => rows.reduce((before, row) => holds("held", [before, counts(row)]), false);
  return { answer, holds, some };
}
