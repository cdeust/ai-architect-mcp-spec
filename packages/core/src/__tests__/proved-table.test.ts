/** The reader of the tables that the proved programs print (utils/proved-table.ts). */
import { describe, expect, it } from "vitest";
import { cell, provedTable } from "../index.js";

const HELD = "held\tbefore\tcounts\theld\nheld\t0\t0\t0\nheld\t0\t1\t1\nheld\t1\t0\t1\nheld\t1\t1\t1\n";
const { answer, select } = provedTable("the example", HELD);

describe("provedTable", () => {
  it("writes a fact as the tables do", () => expect([cell(false), cell(true)]).toEqual(["0\t", "1\t"]));

  it("gives the rest of the line that begins with the facts", () => {
    expect(answer("held\t0\t1\t")).toBe("1");
    expect(answer("held\tbefore\t")).toBe("counts\theld");
  });

  it("reads the answer of a decision from its name and its facts", () => {
    const { decide } = provedTable("the example", HELD);
    expect([decide("held", [false, false]), decide("held", [false, true])]).toEqual(["0", "1"]);
    expect(() => decide("kept", [true])).toThrow('has no line that begins with "kept\t1\t"');
  });

  it("has an error for a line that the table lacks, never a default", () => {
    expect(() => answer("held\t2\t")).toThrow('the table of the example has no line that begins with "held\t2\t"');
    const without = provedTable("the example", HELD.replace("held\t0\t1\t1\n", ""));
    expect(() => without.select([1], () => true)).toThrow('has no line that begins with "held\t0\t1\t"');
  });

  it("keeps the rows that count, and finds one exactly when there is one", () => {
    const lists = [[], [1], [2], [2, 2], [1, 2], [2, 1], [2, 1, 2], [1, 3, 2, 5]];
    for (const rows of lists) {
      const odd = rows.filter(row => row % 2 === 1);
      expect(select(rows, row => row % 2 === 1)).toEqual({ rows: odd, found: odd.length > 0 });
    }
  });

  it("takes what it found from the table and not from the rows", () => {
    const never = provedTable("a table that finds nothing", HELD.replace(/1$/gm, "0"));
    expect(never.select([1], () => true)).toEqual({ rows: [1], found: false });
  });
});
