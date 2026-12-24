/**
 * A check of the slice parses each test file once. It asked for the declarations of a file again for each capability
 * the file proves and each marker it carries, and parsing was most of the time of a check, of `pnpm diagrams` and of
 * every case that validates a slice.
 */

import { parseSync } from "vite";
import { expect, it, vi } from "vitest";
import { validateSlice, witnessLine } from "./slice-model.mjs";
import { REPO, SLICE, cap, codes, mark, overlay, vitestImports } from "./test-support.mjs";

vi.mock(import("vite"), async (original) => {
  const vite = await original();
  return { ...vite, parseSync: vi.fn(vite.parseSync) };
});

it("parses the text of a test file once, however many capabilities it proves and checks read it", () => {
  const files = SLICE.capabilities.flatMap((each) => (each.tests ?? []).map((test) => test.path));
  expect(new Set(files).size).toBeLessThan(files.length);
  expect(validateSlice(SLICE, REPO)).toEqual([]);
  const texts = vi.mocked(parseSync).mock.calls.map(([, text]) => text);
  expect(new Set(texts).size).toBe(texts.length);
  expect(new Set(files.map((path) => REPO.read(path))).difference(new Set(texts))).toEqual(new Set());
  expect(validateSlice(SLICE, REPO)).toEqual([]);
  expect(parseSync).toHaveBeenCalledTimes(texts.length);
});

it("reads another text of the same file as another text, and one text in each language", () => {
  const { path } = cap(SLICE, "write-receipts").tests[0];
  const unmarked = REPO.read(path).replace(mark("write-receipts"), "no marker");
  expect(codes(SLICE, overlay({ [path]: unmarked }))).toEqual(["EVIDENCE_TEST_UNMARKED"]);
  expect(codes(SLICE)).toEqual([]);
  // A type annotation is TypeScript: the same text holds a test in one language and does not parse in the other.
  const typed = `${vitestImports}const n: number = 1;\nit("case", () => n);`;
  expect(witnessLine("a.test.ts", typed, "case")).toBe(3);
  expect(witnessLine("a.test.mjs", typed, "case")).toBeUndefined();
  expect(witnessLine("a.test.ts", typed, "case")).toBe(3);
});
