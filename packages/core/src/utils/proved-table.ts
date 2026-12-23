/**
 * The one reader of a table that a proved program of `rattle/` prints.
 *
 * It holds no rule. A caller gives the facts of a line, and the rest of that
 * line is the answer: the reading that `reads_back` of `rattle/decision_table`
 * proves right for every table that the library prints. A question that the
 * table does not answer is an error, never a default
 * (docs/design/proved-ci-decisions.md).
 */

/** The rows that count, and whether there is one. */
export interface Selection<Row> {
  readonly rows: readonly Row[];
  readonly found: boolean;
}

export interface ProvedTable {
  /** What follows `beginning` on the first line that begins with it. */
  answer(beginning: string): string;
  /** The answer of the decision `name` on `facts`, given in the order of its columns. */
  decide(name: string, facts: readonly boolean[]): string;
  /** `found` is `finds` of `rattle/row_search`: each answer of its section `held` is the first fact of the next step. */
  select<Row>(rows: Iterable<Row>, counts: (row: Row) => boolean): Selection<Row>;
}

/** A fact as the tables write it. */
export function cell(holds: boolean): string {
  return holds ? "1\t" : "0\t";
}

export function provedTable(name: string, text: string): ProvedTable {
  const lines = text.split("\n");
  const answer = (beginning: string): string => {
    const line = lines.find(it => it.startsWith(beginning));
    if (line === undefined) throw new Error(`the table of ${name} has no line that begins with "${beginning}"`);
    return line.slice(beginning.length);
  };
  return {
    answer,
    decide: (name, facts) => answer(`${name}\t${facts.map(cell).join("")}`),
    select(rows, counts) {
      const kept = [];
      let found = "0";
      for (const row of rows) {
        const isCounted = counts(row);
        found = answer(`held\t${found}\t${cell(isCounted)}`);
        if (isCounted) kept.push(row);
      }
      return { rows: kept, found: found === "1" };
    },
  };
}
