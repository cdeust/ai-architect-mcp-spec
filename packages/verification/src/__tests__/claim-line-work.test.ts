import { describe, expect, it } from "vitest";
import { extractClaims } from "../claim-extractor.js";
import { extractClaimSpans } from "../claim-spans.js";

// A regexp VM counter does not see JS slicing a growing prefix, splitting it
// at every declaration or scanning names by character. Count those operations
// only inside the synchronous production calls, before any assertion runs.
function textWork<T>(read: () => T) {
  const { split, slice, charCodeAt } = String.prototype;
  let splitUnits = 0, slicedUnits = 0, characterReads = 0;
  try {
    // Proxy forwards both String.split overloads, including Symbol.split.
    String.prototype.split = new Proxy(split, {
      apply(target, text: string, args) {
        splitUnits += text.length;
        return Reflect.apply(target, text, args);
      },
    });
    String.prototype.slice = function (this: string, ...args: Parameters<typeof slice>) {
      const part = Reflect.apply(slice, this, args);
      slicedUnits += part.length;
      return part;
    };
    String.prototype.charCodeAt = function (this: string, index: number) {
      characterReads++;
      return charCodeAt.call(this, index);
    };
    const result = read();
    return { result, splitUnits, slicedUnits, characterReads };
  } finally { Object.assign(String.prototype, { split, slice, charCodeAt }); }
}

// The former 8,000-declaration growth test used n/4, n/2, n and 2n (growth.ts).
// Keep its full range as well as the small examples of the regexp step test.
const LARGE = [2_000, 4_000, 8_000, 16_000];

describe("test claim line assembly counts the input it scans", () => {
  it.each([32, 64, 128, ...LARGE])("bounds both readers to disjoint line passes for %i declarations", (n) => {
    const names = Array.from({ length: n }, (_, i) => "test_" + String(i).padStart(3, "0"));
    const blocks = names.map(name => `def ${name}():\r\n    pass`);
    const section = blocks.join("\r\n");
    const ids = names.map((name, i) => `TEST-${String(i + 1).padStart(3, "0")}-${name}`);
    const claims = textWork(() => extractClaims("testing", section));
    const spans = textWork(() => extractClaimSpans("testing", section));
    expect(claims.result.map(row => row.claim_id)).toEqual(ids);
    expect(spans.result.map(row => row.claim_id)).toEqual(ids);
    expect(spans.result.map(row => row.span)).toEqual(blocks.map(block => block.replace("\r\n", "\n")));
    // One whole-section split per reader; the extra splits and slices used for
    // span positions may cover the section once more. A prefix recount breaks
    // the bound even if it starts only on large documents. Identifier pieces
    // and ID suffixes fit inside one more section on these declarations.
    for (const work of [claims, spans]) {
      expect(work.splitUnits).toBeLessThanOrEqual(2 * section.length);
      expect(work.slicedUnits).toBeLessThanOrEqual(2 * section.length);
      expect(work.characterReads).toBeLessThanOrEqual(section.length);
    }
  });

  it.each(LARGE)("bounds scans of long identifiers at size %i", n => {
    for (const name of ["A".repeat(4 * n) + "a", "Aa".repeat(2 * n)]) {
      const section = `func ${name}()`;
      const work = textWork(() => extractClaims("testing", section));
      expect(work.result).toEqual([]);
      // identifierWords reads the character class and a run with lookahead:
      // each 'Aa' pair costs six reads and a single run costs fewer per letter.
      expect(work.characterReads).toBeLessThanOrEqual(3 * name.length);
      expect(work.slicedUnits).toBeLessThanOrEqual(name.length);
    }
  });

  it("counts scanned units, not number of calls, and restores the original methods", () => {
    const { split, slice, charCodeAt } = String.prototype;
    const work = textWork(() => ["ab\nc", "d\ne"].map(text => [text.split("\n"), text.slice(1), text.charCodeAt(0)]));
    expect(work).toMatchObject({ splitUnits: 7, slicedUnits: 5, characterReads: 2 });
    expect(() => textWork(() => { throw new Error("read failed"); })).toThrow("read failed");
    expect(String.prototype.split).toBe(split);
    expect(String.prototype.slice).toBe(slice);
    expect(String.prototype.charCodeAt).toBe(charCodeAt);
  });
});
