/** A text of any length is read by pages: the slices along next_offset, joined, are the text. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { pagedReply, pageText, type TextPage } from "../text-page.js";

const RUN = "run_mwemwsre_a3bsp0";

describe("pageText", () => {
  it("gives a text back whole, in full pages that each say where they stand", () => {
    // Quotes, line ends and surrogate pairs: none is cut and each counts for what it takes in JSON.
    const text = Array.from({ length: 900 }, (_, n) => `line ${n} "quoted" 🙂\n`).join("");
    const text_sha256 = createHash("sha256").update(text).digest("hex");
    const pages: TextPage[] = [];
    for (let offset: number | null = 0; offset !== null; offset = pages.at(-1)!.__page.next_offset) {
      const page = pageText(RUN, text, offset, 2_000) as TextPage;
      const size = JSON.stringify(page).length;
      expect(page).toEqual({ run_id: RUN, text: text.slice(offset, offset + page.text.length), __page: {
        offset, count: page.text.length, total: text.length, text_sha256, final_chars: size, budget_chars: 2_000,
        next_offset: offset + page.text.length < text.length ? offset + page.text.length : null,
      } });
      expect(size).toBeLessThanOrEqual(2_000);
      expect(page.text.isWellFormed()).toBe(true);
      pages.push(page);
    }
    expect(pages.map((page) => page.text).join("")).toBe(text);
    expect(Math.min(...pages.slice(0, -1).map(({ __page }) => __page.final_chars))).toBeGreaterThan(1_990);
  });

  it.each([
    [-1, "is not a non-negative integer"], [0.5, "is not a non-negative integer"], [Number.NaN, "is not a non-negative integer"],
    [Number.POSITIVE_INFINITY, "is not a non-negative integer"],
    [5, "out of range: the reply has 5 UTF-16 code units"], [6, "out of range: the reply has 5 UTF-16 code units"],
  ])("refuses the offset %s of a text of five characters: %s", (offset, why) => {
    expect(pageText(RUN, "hello", offset)).toEqual({ error: `text_offset ${offset} ${why}` });
  });

  it("reads the last character", () => {
    expect(pageText(RUN, "hello", 4)).toMatchObject({ text: "o", __page: { count: 1, next_offset: null } });
  });
});

describe("pagedReply", () => {
  const read = (reply: Parameters<typeof pagedReply>[1], offset?: number) => {
    const { content, isError } = pagedReply(RUN, reply, offset);
    return { text: content[0]!.text, isError };
  };

  it("answers a text one response holds as it is, and a longer one by its first page", () => {
    const full = "x".repeat(100_000);
    expect(read({ text: full })).toEqual({ text: full, isError: false });
    const { text, isError } = read({ text: `${full}y` });
    expect(isError).toBe(false);
    expect(JSON.parse(text)).toMatchObject({ run_id: RUN, __page: { offset: 0, total: 100_001 } });
  });

  it("answers a reply served whole, or refused, whatever its length", () => {
    const text = "x".repeat(100_001);
    expect(read({ text, whole: true })).toEqual({ text, isError: false });
    expect(read({ text, isError: true }, 0)).toEqual({ text, isError: true });
  });

  it("answers the page asked for, of a short text and of one served whole, and refuses an offset past the end", () => {
    expect(JSON.parse(read({ text: "hello", whole: true }, 1).text)).toMatchObject({ text: "ello", __page: { offset: 1 } });
    expect(read({ text: "hello" }, 5)).toEqual({ isError: true, text: expect.stringContaining("text_offset 5 out of range") });
  });
});
