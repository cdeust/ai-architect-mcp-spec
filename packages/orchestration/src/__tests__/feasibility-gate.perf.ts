/**
 * Growth of the statement of a request (featureStatement), read before the
 * operator is asked anything, on the request typed at the terminal: it has
 * no bound, and the handler is synchronous, so a quadratic read blocks the
 * MCP process. Its CPU time must grow less than n^GROWTH_EXPONENT_CEILING
 * (growth.ts) up to 64,000 and up to 1,000,000 characters.
 *
 * source: the reviews of Spec #489 (Codex P2, Claude note 1): the word
 * before a period was read by an unanchored regex over the text before it
 * (1.3 s at 32,000 characters, 5 s at 64,000 on Node 20), and each period
 * of a chain of abbreviations cut and read the line again.
 */
import { describe, expect, it } from "vitest";
import { GROWTH_EXPONENT_CEILING, growthExponent } from "../../../validation/src/__tests__/growth.js";
import { featureStatement } from "../handlers/feasibility-gate.js";

/** A text of about `n` characters, `unit` repeated. */
const repeated = (unit: string) => (n: number) => unit.repeat(Math.max(1, Math.floor(n / unit.length)));

const WORKLOADS = [
  // One word of letters that ends in a digit before its period: the regex tried each of its starts.
  ["one long word before a period", (n: number) => "x".repeat(n) + "1. Then more."],
  // The word a period ends is read backward once, however long.
  ["one long word that a period ends", (n: number) => "x".repeat(n) + ". Then more."],
  // Each period ends no sentence: each read the line before it again.
  ["a chain of abbreviations", repeated("vs. ")],
  // Each capital abbreviation is followed by a small letter: each read the line after it again.
  ["a chain of capital abbreviations", repeated("E.U. x ")],
] as const;

describe.each([
  ["64,000", 32_000],
  ["1,000,000", 500_000],
])("the statement of a request grows less than quadratically, up to %s characters", (_, size) => {
  it.each(WORKLOADS)("on %s", (label, build) => {
    expect(growthExponent((text: string) => void featureStatement(text), build, size, label)).toBeLessThan(GROWTH_EXPONENT_CEILING);
  }, 300_000);
});
