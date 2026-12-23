/**
 * What the gate accepts (acceptance.mjs), read from the proved table. The
 * rules themselves, and what they come to over any number of mutants and of
 * lanes, are proved in rattle/gate_acceptance: these tests hold the facts
 * that the file reads from a report and a text, and the words it asks with.
 */
import { describe, it, expect } from "vitest";
import { judge, touches } from "./acceptance.mjs";
import { listedAt, reportedOf, span } from "./testing/mutant-doubles.mjs";
import { tableReader } from "./proved-table.mjs";
import { mutantsDigest } from "./shares.mjs";

const FILE = "src/a.ts";
const TEXT = "0123456789\n".repeat(20);
const spanAt = (first, last) => span(first, 1, last, 2);

/** The judgment of one lane that ran `mutants` of FILE, { listed, over }: the list it read and what else to change. */
function judged(mutants, { listed, ranges = [[10, 12]], isOff = [], file = FILE, read = [] } = {}) {
  const own = mutantsDigest(mutants.map(({ location, mutatorName, replacement }) => ({ file, ...location, mutator: mutatorName, replacement })));
  const readSource = (name) => (read.push(name), TEXT);
  return judge({ reports: [{ listed: listed ?? own, files: { [file]: { mutants } } }], changes: new Map([[FILE, ranges]]), isOff, readSource });
}
const verdicts = (...args) => judged(...args).mutants.map(({ verdict }) => verdict);
const mutant = (location, status, more = {}) => ({ ...reportedOf(listedAt(FILE, 1, location), status), ...more });
const on = (line, status, more) => mutant(spanAt(line, line), status, more);

describe("tableReader", () => {
  const TABLE = "held\tbefore\tcounts\theld\nheld\t0\t0\t0\nheld\t0\t1\t1\nheld\t1\t0\t1\nheld\t1\t1\t1\nshort\t1\tfirst\nshort\t1\tlater\nshort\t0\t\n";
  const { answer, holds, some } = tableReader(TABLE);

  it("gives what follows the name and the cells on the first line that begins with them", () => {
    expect([answer("short", [true]), answer("short", [true]), answer("short", [false])]).toEqual(["first", "first", ""]);
    expect([holds("held", [true, false]), holds("held", [false, false]), holds("short", [true])]).toEqual([true, false, false]);
  });

  it("has no answer for a question the program does not answer", () => {
    for (const [section, cells, beginning] of [["short", [], "short\\t"], ["short", [true, true], "short\\t1\\t1\\t"], ["other", [true], "other\\t1\\t"], ["short", [1], "short\\t\\t"], ["short", [undefined], "short\\t\\t"]]) {
      if (cells.length === 0) expect(answer(section, cells)).toBe("1\tfirst");
      else expect(() => answer(section, cells), beginning).toThrow(new Error(`no proved decision begins with "${beginning}"`));
    }
  });

  it("finds a row that counts wherever it is", () => {
    const is = (row) => row === "x";
    expect([["x", "", ""], ["", "x", ""], ["", "", "x"], ["", ""], []].map((rows) => some(rows, is))).toEqual([true, true, true, false, false]);
  });
});

describe("touches", () => {
  it("is true when the span overlaps one of the ranges, by one line at either end", () => {
    const ranges = [[3, 4], [10, 10]];
    for (const [first, last, overlaps] of [[1, 2, false], [1, 3, true], [4, 9, true], [5, 9, false], [10, 10, true], [11, 12, false], [1, 99, true]]) {
      expect(touches(ranges, spanAt(first, last)), `${first}-${last}`).toBe(overlaps);
    }
    expect(touches([], spanAt(1, 99))).toBe(false);
  });
});

describe("judge", () => {
  it("finds undetected a survivor, one with no coverage, one that did not run and a status it does not know", () => {
    const statuses = ["Survived", "NoCoverage", "Pending", "SomeLaterStatus", undefined, "killed"];
    const { outcome, mutants, otherLane } = judged([...statuses.map((status) => on(11, status ?? null)), on(11, "Killed")]);
    expect(outcome).toBe("undetected");
    expect(mutants.map(({ verdict }) => verdict)).toEqual([...statuses.map(() => "undetected"), "passed"]);
    expect(mutants[0]).toEqual({ ...on(11, "Survived"), file: FILE, verdict: "undetected" });
    expect(otherLane).toBe(-1);
  });

  it("accepts a mutant a test saw: killed, timed out, or that did not load or compile", () => {
    const seen = ["Killed", "Timeout", "RuntimeError", "CompileError"].map((status) => on(10, status));
    expect(judged(seen)).toMatchObject({ outcome: "accepted", mutants: seen.map(() => ({ verdict: "passed" })) });
    expect(judged([]).outcome).toBe("accepted");
  });

  it("accepts a marked mutant only for a stated equivalence", () => {
    const ignored = (statusReason) => on(11, "Ignored", { statusReason });
    expect(verdicts([ignored("equivalent: the list has one element")])).toEqual(["passed"]);
    // A blanket disable, a reason that is not an equivalence, an empty one.
    for (const reason of [undefined, "", "Ignored using a comment", "equivalent:", "equivalent:  ", "not equivalent: x", "Equivalent: x"]) {
      expect(verdicts([ignored(reason)]), String(reason)).toEqual(["undetected"]);
    }
    // The reason is read on a marked mutant only.
    expect(verdicts([on(11, "Survived", { statusReason: "equivalent: x" })])).toEqual(["undetected"]);
  });

  it("takes a mutant on several lines when one of them changed, in any of the ranges, and calls every other one of another change", () => {
    expect(verdicts([mutant(spanAt(8, 10)), mutant(spanAt(12, 15)), mutant(spanAt(1, 20))])).toEqual(["passed", "passed", "passed"]);
    expect(verdicts([on(11)], { ranges: [[1, 2], [10, 12]] })).toEqual(["passed"]);
    const other = judged([on(11), on(9), on(13, "Survived")]);
    expect([other.outcome, ...other.mutants.map(({ verdict }) => verdict)]).toEqual(["elsewhere", "passed", "elsewhere", "elsewhere"]);
  });

  it("does not read the text of a file that the change does not touch, nor of one with no mutant", () => {
    const read = [];
    expect(judged([on(11)], { file: "../secret", read }).outcome).toBe("elsewhere");
    expect(judged([], { read }).outcome).toBe("accepted");
    expect(read).toEqual([]);
    judged([on(11), on(12)], { read });
    expect(read).toEqual([FILE]);
  });

  it("refuses a place that the text has not, or that ends before it begins", () => {
    const places = (...at) => verdicts([mutant(span(...at))], { ranges: [[0, 99]] })[0];
    for (const at of [[1, 1, 1, 1], [1, 11, 1, 11], [1, 1, 20, 11], [21, 1, 21, 1], [3, 9, 4, 1]]) expect(places(...at), `${at}`).toBe("passed");
    const wrong = [[1, 1, 1, 12], [1, 12, 2, 1], [20, 1, 21, 2], [20, 1, 22, 1], [0, 1, 1, 1], [1, 0, 1, 1], [1, 1, 1, 0], [1, 2, 1, 1], [2, 1, 1, 5], [1, 1.5, 1, 5], [1, 1, 1, 4.5], ["1", 1, 1, 2], [1, "1", 1, 2], [1, 1, "2", 2], [1, 1, 1, undefined]];
    for (const at of wrong) expect(places(...at), `${at}`).toBe("no_place");
    expect(judged([on(11), mutant(span(11, 1, 11, 12))]).outcome).toBe("no_place");
  });

  it("holds each lane to the list that the lanes report together", () => {
    const list = [listedAt(FILE, 10), listedAt(FILE, 11)];
    const digest = mutantsDigest(list);
    const lane = (own, listed = digest) => ({ listed, files: { [FILE]: { mutants: own.map((one) => reportedOf(one)) } } });
    const of = (...reports) => {
      const { outcome, otherLane } = judge({ reports, changes: new Map([[FILE, [[10, 12]]]]), isOff: [], readSource: () => TEXT });
      return [outcome, otherLane];
    };
    expect(of(lane([list[0]]), lane([list[1]]))).toEqual(["accepted", -1]);
    expect(of(lane([list[0]]), lane([]))).toEqual(["another_list", 0]);
    expect(of(lane(list), lane([list[1]]))).toEqual(["another_list", 0]);
    expect(of(lane([list[0]]), lane([list[1]], mutantsDigest([list[1]])))).toEqual(["another_list", 1]);
  });

  it("fails a change with a file that turns mutation off, before it looks at what the tests saw", () => {
    expect(judged([on(11)], { isOff: [false, true, false] }).outcome).toBe("mutation_off");
    expect(judged([on(11, "Survived")], { isOff: [true] }).outcome).toBe("mutation_off");
    expect(judged([on(11)], { isOff: [false, false] }).outcome).toBe("accepted");
  });
});
