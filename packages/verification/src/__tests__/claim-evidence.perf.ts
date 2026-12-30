// A section may carry any number of claims, each judged on all of it: the section is read once for all of them.
import { expect, it } from "vitest";
import type { SectionType } from "@prd-gen/core";
import { GROWTH_EXPONENT_CEILING, growthExponent } from "../../../validation/src/__tests__/growth.js";
import { extractClaims } from "../claim-extractor.js";

const lines = (line: (i: number) => string) => (n: number) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
it.each<[string, SectionType, (n: number) => string]>([
  ["targets in one section", "performance_requirements", lines((i) => `- p95 < ${i} ms`)],
  ["targets each under its heading", "performance_requirements", lines((i) => `### ${i}\np95 < ${i} ms`)],
  ["targets under no heading of theirs", "performance_requirements", (n) => "p95 < 1 ms\n".repeat(n) + "### a\n".repeat(n)],
  ["risks", "risks", lines((i) => `- a risk ${i}`)],
  ["lines before the first item", "requirements", (n) => "a\n".repeat(n) + "FR-001: b"],
  ["comments never closed", "data_model", (n) => "CREATE TABLE a (" + "/*".repeat(n)],
  ["quotes never closed", "data_model", (n) => "CREATE TABLE a (\n" + "it's\n".repeat(n)],
])("reads %s in linear time", (label, section, text) => {
  expect(growthExponent((input) => extractClaims(section, input), text, 1024, label)).toBeLessThan(GROWTH_EXPONENT_CEILING);
});
