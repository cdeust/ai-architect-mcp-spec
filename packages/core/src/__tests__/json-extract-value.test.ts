import { describe, it, expect, vi } from "vitest";
import { extractJsonObject, extractJsonValue } from "../utils/json-extract.js";

describe("extractJsonValue", () => {
  it("returns the array when it opens before any object", () => {
    expect(extractJsonValue('Here:\n```json\n[{"a": 1}, {"b": [2]}]\n```\ndone')).toEqual([{ a: 1 }, { b: [2] }]);
  });

  it("returns the object when it opens first, its inner arrays included", () => {
    expect(extractJsonValue('{"caveats": ["x]"], "n": 1} trailing [9]')).toEqual({ caveats: ["x]"], n: 1 });
  });

  it("throws when the text holds no JSON array or object", () => {
    expect(() => extractJsonValue("no json here")).toThrow(/no JSON array or object/);
  });

  it("throws when nothing balances", () => {
    expect(() => extractJsonValue('[{"a": 1')).toThrow(/unbalanced JSON/);
  });

  it("stops at a bracket that never closes, so a cut array is not read as its first object", () => {
    expect(() => extractJsonValue('[{"a": 1}')).toThrow(/unbalanced JSON array/);
  });

  // Linear, by the two facts that make it so, not by a duration: each candidate it parses starts past the end of the
  // one before (the slices are disjoint, so every character is parsed at most once), and the first bracket that
  // never closes ends the search (no rescan from each later opening). This case timed one sample against 2 s.
  it("stays linear on a long reply of unclosed and unparseable brackets", () => {
    const parse = vi.spyOn(JSON, "parse");
    try {
      expect(() => extractJsonValue("[x]".repeat(1_000))).toThrow();
      expect(parse.mock.calls.map(([text]) => text).join("")).toBe("[x]".repeat(1_000));
      parse.mockClear();
      expect(() => extractJsonValue("{".repeat(1_000) + "[1]")).toThrow(/unbalanced JSON object/);
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it("leaves extractJsonObject reading the first object past a leading array", () => {
    expect(extractJsonObject('[1] {"verdict": "PASS"}')).toEqual({ verdict: "PASS" });
  });
});

describe("extractJsonValue skips a bracket of the prose (review note 1 of #325)", () => {
  it("reads the object after a bracketed identifier", () => {
    expect(extractJsonValue('Verdict for [AC-001]: {"verdict": "PASS"}')).toEqual({ verdict: "PASS" });
  });

  it("reads the array after a stray brace", () => {
    expect(extractJsonValue('Use {braces} sparingly. [{"claim_id": "A"}]')).toEqual([{ claim_id: "A" }]);
  });

  it("still reports the failure when no candidate parses", () => {
    expect(() => extractJsonValue("see [note] and {aside}")).toThrow();
  });
});

describe("extractJsonValue with a shape filter (review note 3 of #326)", () => {
  const isList = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "object" && x !== null);

  it("skips a span that parses but that the filter refuses", () => {
    expect(extractJsonValue('See [1] and [ ]: [{"claim_id": "A"}]', isList)).toEqual([{ claim_id: "A" }]);
  });

  it("throws, naming the shape, when every span is refused", () => {
    expect(() => extractJsonValue("only [1] here", isList)).toThrow(/expected shape/);
  });
});
