/** The division of one model action's room among the sections it embeds: numbers chosen by hand, no action built. */
import { describe, expect, it } from "vitest";
import { excess, overrunOf, reads, roomOf, type Reader } from "../section-room.js";

/** A judge of three sections: 700 characters, one share each, two for a claim, one kept for a repair: shares of 116. */
const judge: Reader = { room: 700, embeds: [true, true, true], repeats: [2, 2, 2], repeated: -Infinity, kept: 1 };
/** The drafter that revises the second of three sections: it embeds the first once, holds its own three times, and keeps two shares of 100. */
const drafter: Reader = { room: 600, embeds: [true, false, false], repeats: [0, 3, 0], repeated: 0, kept: 2 };

describe("the room a section may take", () => {
  it("is what the even shares of the sections to come, and what is kept, leave", () => {
    // 700 - 116 kept - 2 x 116 to come = 352, of which a claim repeats two thirds.
    expect(roomOf(judge, [0, undefined, undefined], 0)).toBe(117);
    expect(roomOf(drafter, [0, undefined, undefined], 0)).toBe(100);
    // The section before it took 40: 600 - 200 - 40, embedded three times.
    expect(roomOf(drafter, [40, 0, undefined], 1)).toBe(120);
  });

  it("leaves beside it the costliest claim: one written, or that of a section to come", () => {
    // 700 - 116 kept - 400 - 116 to come = 68, less than the 232 of the claim to come.
    expect(roomOf(judge, [400, 0, undefined], 1)).toBe(68 - 232);
    // Nothing to come: 700 - 116 - 400 = 184, beside a written claim of 150, or of 30.
    expect(roomOf({ ...judge, repeated: 150 }, [400, 0, 0], 1)).toBe(34);
    expect(roomOf({ ...judge, repeated: 30 }, [400, 0, 0], 1)).toBe(61);
  });
});

describe("what sections exceed", () => {
  it("is counted with every repeat, a written claim cheaper than the one measured giving its room back", () => {
    expect(excess(drafter, [100, undefined, undefined])).toBe(0);
    expect(excess(drafter, [101, undefined, undefined])).toBe(1);
    // Its own section written: what it takes as measured, whatever its size.
    expect(excess({ ...drafter, repeated: 300 }, [100, 170, undefined])).toBe(0);
    expect(excess({ ...drafter, repeated: 301 }, [100, 170, undefined])).toBe(1);
    expect(excess({ ...judge, repeated: -20 }, [604, 0, 0])).toBe(0);
    expect(excess({ ...judge, repeated: -20 }, [605, 0, 0])).toBe(1);
    // A judge without a claim is not asked.
    expect(excess(judge, [10_000, 0, 0])).toBe(0);
  });

  it("divides no room below zero, and none for a reader that embeds no section", () => {
    const full: Reader = { ...drafter, room: -10 };
    expect(excess(full, [undefined, undefined, undefined])).toBe(10);
    expect(roomOf(full, [0, undefined, undefined], 0)).toBe(-10);
    const first: Reader = { room: -5, embeds: [false, false], repeats: [0, 0], repeated: 0, kept: 0 };
    expect(excess(first, [undefined, undefined])).toBe(5);
    expect(excess({ ...first, room: 5 }, [undefined, undefined])).toBe(0);
  });

  it("is told to a section by what each of its characters costs the reader", () => {
    // 60 over: the section embedded loses as many; the one that costs 300 for its 150 characters loses half.
    const over = { ...drafter, repeated: 300 };
    expect(overrunOf(over, [160, 150, undefined], 0)).toBe(60);
    expect(overrunOf(over, [160, 150, undefined], 1)).toBe(30);
    expect(overrunOf(over, [161, 150, undefined], 1)).toBe(31);
    // Over without it, as when the draft is empty: the whole of it.
    expect(overrunOf(drafter, [460, 0, undefined], 1)).toBe(60);
  });

  it("is asked of the readers that hold the section, embedded or repeated", () => {
    expect([0, 1, 2].map((at) => reads(drafter, at))).toEqual([true, true, false]);
  });
});
