/** The mutants of a change and their shares (shares.mjs): what tells one mutant from another, the algorithm and its certificate. */
import { describe, it, expect } from "vitest";
import { listedAt, reportedOf, span } from "./testing/mutant-doubles.mjs";
import { Refusal } from "./refusal.mjs";
import { inOrder, laneIgnorer, mutantKey, mutantsDigest, reportOfShare, shareMutants, sharesOutcome, startedLanes, strykerRanges } from "./shares.mjs";

describe("mutantKey, inOrder and mutantsDigest", () => {
  const one = listedAt("a", 2);

  it("tell a mutant from every other by its file, its span, its mutator and its replacement", () => {
    const others = [
      listedAt("b", 2),
      { ...one, start: { line: 1, column: 1 } },
      { ...one, start: { line: 2, column: 2 } },
      { ...one, end: { line: 3, column: 9 } },
      { ...one, end: { line: 2, column: 8 } },
      { ...one, mutator: "Text" },
      { ...one, replacement: "false" },
    ];
    expect(new Set([one, ...others].map(mutantKey)).size).toBe(8);
    expect(new Set([one, ...others].map((mutant) => mutantsDigest([mutant]))).size).toBe(8);
    expect(mutantKey({ ...one, status: "Killed" })).toBe(mutantKey(one));
  });

  it("order the mutants by file, then by the text, the outer one first, then by what tells two of one span apart, whatever order they come in", () => {
    const ordered = [
      { ...one, file: "B" },
      { ...one, ...span(2, 1, 5, 1) },
      { ...one, ...span(2, 1, 2, 9), mutator: "A" },
      { ...one, ...span(2, 1, 2, 9), mutator: "B" },
      { ...one, ...span(2, 1, 2, 8) },
      { ...one, ...span(2, 3, 2, 4) },
      { ...one, ...span(3, 1, 3, 2) },
      { ...one, file: "b", ...span(1, 1, 1, 2) },
    ];
    expect(inOrder(ordered)).toEqual(ordered);
    const mixed = [5, 2, 7, 0, 3, 6, 1, 4].map((index) => ordered[index]);
    expect(inOrder(mixed)).toEqual(ordered);
    expect(mixed[0]).toBe(ordered[5]);
    expect(mutantsDigest(mixed)).toBe(mutantsDigest(ordered));
  });

  it("gives another digest when a mutant is missing or is there twice", () => {
    const list = [one, listedAt("a", 3)];
    expect(mutantsDigest(list)).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set([list, [one], [...list, one], []].map(mutantsDigest)).size).toBe(4);
  });
});

// A case that computes much, in this process, waits for nothing outside it: Vitest's default of 5 s cannot end it and
// would only read how fast the host is.
const NO_CLOCK = { timeout: 0 };

describe("shareMutants", () => {
  const lines = (shares) => shares.map((share) => share.map((mutant) => mutant.start.line));
  const flat = (count, file = "a") => Array.from({ length: count }, (_, index) => listedAt(file, index + 1));

  it("gives each mutant to one lane, the lanes within one mutant of each other when nothing is nested", () => {
    expect(lines(shareMutants(flat(5), 2))).toEqual([[1, 3, 5], [2, 4]]);
    expect(lines(shareMutants(flat(2), 3))).toEqual([[1], [2], []]);
    expect(shareMutants([], 2)).toEqual([[], []]);
    expect(shareMutants(flat(4), 1)).toEqual([flat(4)]);
  });

  it("keeps an outer mutant with those nested in it, the largest group first to the lane with the fewest", () => {
    const outer = listedAt("a", 10, span(10, 1, 13, 1));
    const list = [listedAt("a", 1), listedAt("a", 2), outer, listedAt("a", 11), listedAt("a", 13, span(12, 1, 13, 1)), listedAt("a", 14)];
    expect(lines(shareMutants(list, 2))).toEqual([[10, 11, 12], [1, 2, 14]]);
    // The same span is nested; one that ends past the outer one, and one of another file, are not.
    expect(lines(shareMutants([outer, { ...outer, mutator: "Text" }, listedAt("a", 20), listedAt("a", 21)], 2))).toEqual([[10, 10], [20, 21]]);
    expect(lines(shareMutants([outer, listedAt("a", 13, span(13, 1, 13, 2)), listedAt("b", 11), listedAt("b", 12)], 2))).toEqual([[10, 11], [13, 12]]);
    expect(lines(shareMutants([outer, listedAt("b", 11), listedAt("b", 12)], 2))).toEqual([[10, 12], [11]]);
  });

  it("measures what is nested against the outer mutant, not against the one before, and keeps the order of the list in a lane", () => {
    const outer = listedAt("a", 10, span(10, 1, 13, 1));
    const list = [outer, listedAt("a", 11), listedAt("a", 12), listedAt("a", 20), listedAt("a", 21), listedAt("a", 22)];
    expect(lines(shareMutants(list, 2))).toEqual([[10, 11, 12], [20, 21, 22]]);
    expect(lines(shareMutants([listedAt("a", 1), outer, listedAt("a", 11)], 1))).toEqual([[1, 10, 11]]);
  });

  it("divides a group that is larger than an even share: one long expression does not make one long lane", () => {
    const list = [listedAt("a", 1, span(1, 1, 99, 1)), ...flat(9).map((mutant) => ({ ...mutant, start: { line: mutant.start.line, column: 2 } }))];
    expect(shareMutants(list, 5).map((share) => share.length)).toEqual([2, 2, 2, 2, 2]);
  });

  it("keeps the mutants of one span in one lane, however few a lane holds: the tool runs all it makes of a span, or none", () => {
    const same = (line, count) => Array.from({ length: count }, (_, index) => ({ ...listedAt("a", line), replacement: String(index) }));
    expect(lines(shareMutants(same(1, 2), 2))).toEqual([[1, 1], []]);
    expect(lines(shareMutants([...same(1, 5), ...same(2, 1), ...same(3, 1)], 7).filter((share) => share.length > 0))).toEqual([[1, 1, 1, 1, 1], [2], [3]]);
    // Inside a larger expression too, which is divided between its spans.
    const outer = listedAt("a", 1, span(1, 1, 9, 9));
    expect(lines(shareMutants([outer, ...same(2, 3), ...same(3, 2)], 3))).toEqual([[1, 2, 2, 2], [3, 3], []]);
  });

  it("gives shares of which the tool runs every mutant and no other, whatever the expressions and the count of lanes", NO_CLOCK, () => {
    // What the tool runs of a share: what a range of it holds (strykerRanges) and holds a mutant of it (laneIgnorer).
    const within = (outer, inner) => {
      const place = ({ line, column }) => line * 1_000 + column;
      return outer.file === inner.file && place(outer.start) <= place(inner.start) && place(outer.end) >= place(inner.end);
    };
    // Expressions that nest as trees do, by a fixed sequence: a span is divided in pieces, each with one to three mutants.
    let state = 7;
    const next = (below) => (state = (state * 48_271) % 2_147_483_647) % below;
    const tree = (file, first, last) => {
      const own = Array.from({ length: 1 + next(3) }, (_, index) => ({ ...listedAt(file, 1, span(1, first, 1, last)), replacement: String(index) }));
      const cut = first + 1 + next(Math.max(1, last - first));
      return last - first < 4 ? own : [...own, ...tree(file, first + 1, Math.min(cut, last - 1)), ...(cut + 1 < last - 1 ? tree(file, cut + 1, last - 1) : [])];
    };
    for (let round = 0; round < 60; round += 1) {
      const list = inOrder(["a", "b"].flatMap((file) => tree(file, 1, 8 + next(60))));
      for (const lanes of [1, 2, 3, 5, 16, list.length, 2 * list.length]) {
        const shares = shareMutants(list, lanes);
        for (const share of shares) {
          const run = list.filter((one) => share.some((outer) => within(outer, one)) && share.some((inner) => within(one, inner)));
          expect(run.map(mutantKey), `round ${round}, ${lanes} lanes`).toEqual(share.map(mutantKey));
        }
        expect(mutantsDigest(shares.flat())).toBe(mutantsDigest(list));
      }
    }
  });

  it("holds each of 100,000 mutants once in 256 lanes that differ by one at most", NO_CLOCK, () => {
    const list = flat(100_000);
    const shares = shareMutants(list, 256);
    expect(new Set(shares.flat()).size).toBe(100_000);
    expect(new Set(shares.map((share) => share.length))).toEqual(new Set([390, 391]));
  });
});

describe("sharesOutcome, startedLanes and the certificate of shareMutants", () => {
  const [one, two, three] = [1, 2, 3].map((line) => listedAt("a", line));
  const twin = { ...one, replacement: "false" };
  const outcome = (...shares) => sharesOutcome([one, twin, two, three], shares);

  it("calls whole the shares that hold each mutant once, those of one span together", () => {
    expect(outcome([one, two, twin], [three])).toBe("whole");
    expect(outcome([], [three, two, twin, one])).toBe("whole");
    expect(sharesOutcome([], [[]])).toBe("whole");
  });

  it("names the first thing that is wrong with them", () => {
    expect(outcome([one, twin, two])).toBe("left_out");
    expect(outcome([one, twin, two, three], [three])).toBe("misplaced");
    expect(outcome([one, twin, two, three, three])).toBe("misplaced");
    expect(outcome([one, twin, two, three, listedAt("b", 3)])).toBe("misplaced");
    expect(outcome([one, two], [twin, three])).toBe("misplaced");
    expect(outcome([one, two], [twin], [three])).toBe("misplaced");
    // Two mutants on the same lines and columns of two files are of two spans.
    expect(sharesOutcome([one, { ...one, file: "b" }], [[one], [{ ...one, file: "b" }]])).toBe("whole");
    // Each part of a span tells it from another.
    for (const part of [span(1, 1, 1, 8), span(1, 2, 1, 9), span(1, 1, 2, 9), span(0, 1, 1, 9)]) {
      const other = { ...one, ...part };
      expect(sharesOutcome([one, other], [[one], [other]]), JSON.stringify(part)).toBe("whole");
    }
    expect(sharesOutcome([], [])).toBe("no_lane");
    expect(sharesOutcome([], Array(256).fill([]))).toBe("whole");
    expect(sharesOutcome([], Array(257).fill([]))).toBe("too_many_lanes");
  });

  it("starts a count of lanes from 1 to what one matrix starts, and no other", () => {
    expect([1, 2, 256].map(startedLanes)).toEqual([1, 2, 256]);
    for (const [lanes, why] of [[0, "no_lane"], [-1, "no_lane"], [NaN, "no_lane"], [257, "too_many_lanes"], [Infinity, "too_many_lanes"]]) {
      expect(() => startedLanes(lanes), String(lanes)).toThrow(new Refusal(`${lanes} is not a count of lanes that one matrix starts: ${why}`));
    }
  });

  it("gives no share when an algorithm loses a mutant", () => {
    const losing = (mutants, lanes) => Array.from({ length: lanes }, () => mutants.slice(1));
    expect(() => shareMutants([one, two], 1, losing)).toThrow(new Refusal("the shares of the 1 lane(s) are not the 2 mutant(s) of the change, each once: left_out"));
  });
});

describe("strykerRanges", () => {
  it("gives the span of each mutant once, lines from 1 and columns from 0, as the tool reads a range", () => {
    const wide = listedAt("src/a.ts", 3, span(3, 5, 7, 2));
    expect(strykerRanges({ mutants: [listedAt("src/a.ts", 2), wide, { ...wide, mutator: "Text" }, listedAt("b.ts", 2)] })).toEqual([
      "src/a.ts:2:0-2:8",
      "src/a.ts:3:4-7:1",
      "b.ts:2:0-2:8",
    ]);
  });
});

describe("laneIgnorer", () => {
  const LEFT_OUT = "not of this lane";
  /** A node of the tool's tree: lines from 1, columns from 0. */
  const nodeAt = (startLine, startColumn, endLine, endColumn) => ({ loc: { start: { line: startLine, column: startColumn }, end: { line: endLine, column: endColumn } } });

  it("keeps a node that is a mutant of the share or holds one, and leaves out every other", () => {
    const why = laneIgnorer({ mutants: [listedAt("a", 5, span(5, 3, 6, 4))] });
    for (const node of [nodeAt(1, 0, 9, 2), nodeAt(5, 2, 6, 3), nodeAt(4, 0, 7, 0)]) expect(why("a", node)).toBeUndefined();
    for (const node of [nodeAt(5, 3, 6, 3), nodeAt(5, 2, 6, 2), nodeAt(5, 2, 5, 9), nodeAt(1, 0, 2, 0), nodeAt(7, 0, 8, 0)]) expect(why("a", node)).toBe(LEFT_OUT);
  });

  it("asks a file about its own mutants, and one the share does not name about none", () => {
    const why = laneIgnorer({ mutants: [listedAt("a", 5), listedAt("b", 6), listedAt("a", 7)] });
    const kept = (file) => [5, 6, 7].filter((line) => why(file, nodeAt(line, 0, line, 8)) === undefined);
    expect(["a", "b", "c"].map(kept)).toEqual([[5, 7], [6], []]);
  });
});

describe("reportOfShare", () => {
  it("gives the mutants of the share with what the judge reads of them, drops the others, and counts those the report leaves out", () => {
    const [one, two, three] = [listedAt("a", 1), listedAt("a", 2), listedAt("b", 1)];
    const marked = { ...reportedOf(one, "Ignored"), statusReason: "equivalent: x" };
    const report = { files: { a: { source: "text", mutants: [{ ...marked, id: "7", coveredBy: ["t"] }, reportedOf(two, "Survived")] }, c: { mutants: [reportedOf(one)] } } };
    expect(reportOfShare(report, [one, three])).toEqual({ files: { a: { mutants: [marked] } }, missing: 1 });
    expect(Object.keys(reportOfShare(report, [one]).files.a.mutants[0])).toEqual(["location", "mutatorName", "replacement", "status", "statusReason"]);
    expect(reportOfShare(report, [one, two])).toMatchObject({ files: { a: { mutants: [{ status: "Ignored" }, { status: "Survived" }] } }, missing: 0 });
    // A mutant reported twice is one mutant.
    expect(reportOfShare({ files: { a: { mutants: [reportedOf(one), reportedOf(one)] } } }, [one]).files.a.mutants).toHaveLength(1);
  });
});
