/**
 * Growth of the reader of a request's opening (request-lead.ts), on the
 * inputs a request typed at the terminal can hold: it is read before the
 * operator is asked anything, so its CPU time must grow less than
 * n^GROWTH_EXPONENT_CEILING (growth.ts) over each workload below. The
 * document is parsed for its blocks, and the inline syntax only in the
 * headings and the paragraph it reads; each workload puts its length where
 * one of those reads would be quadratic if it were.
 */
import { describe, expect, it } from "vitest";
import { GROWTH_EXPONENT_CEILING, growthExponent } from "./growth.js";
import { requestLead } from "../request-lead.js";

const grows = (build: (n: number) => string, size: number, label: string) =>
  expect(growthExponent((text: string) => void requestLead(text), build, size, label)).toBeLessThan(GROWTH_EXPONENT_CEILING);

describe("the opening of a request grows less than quadratically", () => {
  it.each([
    ["headings with no text before the paragraph", (n: number) => "#\n".repeat(n) + "Body.", 8_000],
    ["an unclosed front matter of keys", (n: number) => "---\n" + "key: x\n".repeat(n) + "Body.", 8_000],
    ["a front matter of keys", (n: number) => "---\n" + Array.from({ length: n }, (_, i) => `key${i}: x\n`).join("") + "---\nBody.", 8_000],
    ["a front matter of prose", (n: number) => "---\n" + "Goal: x.\n\nMore.\n".repeat(n) + "---\nBody.", 8_000],
    ["a paragraph of unclosed code spans", (n: number) => "`a ".repeat(n), 8_000],
    ["a paragraph of unclosed links", (n: number) => "[a ".repeat(n), 8_000],
    ["a paragraph of unclosed emphasis", (n: number) => "*a _b ".repeat(n), 8_000],
    ["a paragraph of HTML comment openings", (n: number) => "a <!-- ".repeat(n), 8_000],
    ["an unclosed fence", (n: number) => "```\n" + "and also, a, b\n".repeat(n), 8_000],
  ] as const)("on %s", (label, build, size) => {
    grows(build, size, label);
  });
});
