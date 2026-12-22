/** The division of one model action's room among the sections it embeds: numbers chosen by hand, no action built. */
import { describe, expect, it } from "vitest";
import { excess, roomOf, type Reader } from "../section-room.js";

/** A judge of three sections: 700 characters, one share each, two for a claim, one kept for a repair: shares of 116. */
const judge: Reader = { room: 700, embeds: [1, 1, 1], repeats: 2, beside: Infinity, kept: 1 };
/** The drafter that revises the second of three sections: it embeds the first once, its own three times, and keeps two shares of 100. */
const drafter: Reader = { room: 600, embeds: [1, 3, 0], repeats: 0, beside: 600, kept: 2 };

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
    expect(roomOf({ ...judge, beside: 550 }, [400, 0, 0], 1)).toBe(34);
    expect(roomOf({ ...judge, beside: 670 }, [400, 0, 0], 1)).toBe(61);
  });
});

describe("what sections exceed", () => {
  it("is counted with every repeat, a written claim cheaper than the one measured giving its room back", () => {
    expect(excess(drafter, [100, 100, undefined])).toBe(0);
    expect(excess(drafter, [101, 100, undefined])).toBe(1);
    expect(excess(drafter, [100, 101, undefined])).toBe(3);
    expect(excess({ ...judge, beside: 720 }, [604, 0, 0])).toBe(0);
    expect(excess({ ...judge, beside: 720 }, [605, 0, 0])).toBe(1);
    // A judge without a claim is not asked.
    expect(excess(judge, [10_000, 0, 0])).toBe(0);
  });

  it("divides no room below zero, and none for a reader that embeds no section", () => {
    const full: Reader = { ...drafter, room: -10, beside: -10 };
    expect(excess(full, [undefined, undefined, undefined])).toBe(10);
    expect(roomOf(full, [0, undefined, undefined], 0)).toBe(-10);
    const first: Reader = { room: -5, embeds: [0, 0], repeats: 0, beside: -5, kept: 0 };
    expect(excess(first, [undefined, undefined])).toBe(5);
    expect(excess({ ...first, room: 5, beside: 5 }, [undefined, undefined])).toBe(0);
  });
});
