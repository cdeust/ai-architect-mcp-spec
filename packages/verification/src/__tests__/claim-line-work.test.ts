import { describe, expect, it } from "vitest";
import { extractClaims } from "../claim-extractor.js";
import { extractClaimSpans } from "../claim-spans.js";

// Observe actual split input lengths inside the synchronous production calls. A RegExp VM
// counter does not see JS slicing a growing prefix and splitting it at every declaration.
function splitWork<T>(read: () => T): { result: T; units: number } {
  const split = String.prototype.split;
  let units = 0;
  try {
    String.prototype.split = function (this: string, ...args: Parameters<typeof split>) {
      units += this.length;
      return Reflect.apply(split, this, args);
    };
    return { result: read(), units };
  } finally { String.prototype.split = split; }
}

describe("test claim line assembly counts the input it scans", () => {
  it.each([32, 64, 128])("bounds both readers to disjoint line passes for %i declarations", (n) => {
    const names = Array.from({ length: n }, (_, i) => "test_" + String(i).padStart(3, "0"));
    const blocks = names.map(name => `def ${name}():\r\n    pass`);
    const section = blocks.join("\r\n");
    const ids = names.map((name, i) => `TEST-${String(i + 1).padStart(3, "0")}-${name}`);
    const claims = splitWork(() => extractClaims("testing", section));
    const spans = splitWork(() => extractClaimSpans("testing", section));
    expect(claims.result.map(row => row.claim_id)).toEqual(ids);
    expect(spans.result.map(row => row.claim_id)).toEqual(ids);
    expect(spans.result.map(row => row.span)).toEqual(blocks.map(block => block.replace("\r\n", "\n")));
    // One whole-section split per reader; the extra splits used for span positions may
    // cover the section at most once more. A prefix recount breaks this bound.
    for (const { units } of [claims, spans]) expect(units).toBeLessThanOrEqual(2 * section.length);
  });
  it("counts scanned units, not number of calls", () => {
    expect(splitWork(() => ["ab\nc", "d\ne"].map(text => text.split("\n"))).units).toBe(7);
  });
});
