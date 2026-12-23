import type { CrossRefValidationResult } from "@prd-gen/core";
import { ownerOf, standsUnder } from "./stated-dependencies.js";

/**
 * Deterministic cross-reference graph validator (NEW — fixes LLM-only self-check).
 * Builds a directed graph of all PRD identifiers and validates structural integrity.
 *
 * This replaces the LLM self-assessment for referential integrity checks.
 * Pure regex extraction + graph algorithms. Zero LLM calls.
 */

const ID_PATTERNS: Record<string, RegExp> = {
  FR: /\bFR-(\d+)\b/g,
  AC: /\bAC-(\d+)\b/g,
  US: /\bUS-(\d+)\b/g,
  STORY: /\bSTORY-(\d+)\b/g,
  TEST: /\bTEST-(\d+)\b/g,
  OQ: /\bOQ-(\d+)\b/g,
  RISK: /\bRISK-(\d+)\b/g,
  NFR: /\bNFR-(\d+)\b/g,
};

interface IdOccurrence {
  id: string;
  type: string;
  section: string;
  isDefinition: boolean;
}

function extractIds(content: string, sectionName: string): IdOccurrence[] {
  const occurrences: IdOccurrence[] = [];

  for (const [type, pattern] of Object.entries(ID_PATTERNS)) {
    const regex = new RegExp(pattern.source, pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(content)) !== null) {
      const id = match[0];
      // A definition is when the ID appears at the start of a row or heading
      const lineStart = content.lastIndexOf("\n", match.index) + 1;
      const linePrefix = content.slice(lineStart, match.index).trim();
      const isDefinition =
        linePrefix === "" || linePrefix === "|" || linePrefix.startsWith("#");

      occurrences.push({ id, type, section: sectionName, isDefinition });
    }
  }

  return occurrences;
}

const DEPENDENT_ID = /\b(?:FR|US|STORY|AC)-\d+\b/g;
/** An identifier that opens its line, after the marks of a heading, a list item, a cell or emphasis. */
const OPENING_ID = /^[\s#>|*_+-]*(?:\d+[.)]\s+)?[*_`]*((?:FR|US|STORY|AC)-\d+)\b/;

/** The name of no item. No text gives it, so nothing depends on it. */
// Stryker disable next-line StringLiteral: equivalent: an owner that nothing depends on closes no cycle, whatever its name.
const NOBODY = "";

/**
 * Adds to `adjacency` what each "Depends on" of `content` names, under the
 * item it is written for: the last identifier before it on its line, else the
 * item the text stands under, however long its description is. That item is
 * the last one that opened a line since the last heading, else the last one
 * named since then. Until 2026-12-23 it was looked for in the 200 characters
 * before the line, so a longer description lost the dependency, and the cycle.
 * What a text that stands under no item depends on closes no cycle.
 */
function addDependencies(content: string, adjacency: Map<string, Set<string>>): void {
  const items = { on_line: NOBODY, opened: NOBODY, named: NOBODY, nobody: NOBODY };
  for (const line of content.split(/\r?\n/)) {
    const heading = /^ {0,3}#{1,6}\s/.test(line);
    const opens = OPENING_ID.exec(line)?.[1] ?? NOBODY;
    if (heading) items.named = NOBODY;
    items.opened = { this: opens, none: NOBODY, same: items.opened }[standsUnder({ heading, opensItem: opens !== NOBODY })];
    for (const match of line.matchAll(/Depends\s*(?:On|on)([^|]*)/g)) {
      items.on_line = line.slice(0, match.index).match(DEPENDENT_ID)?.at(-1) ?? NOBODY;
      const owner = items[ownerOf({
        onLine: items.on_line !== NOBODY,
        opened: items.opened !== NOBODY,
        // Stryker disable next-line ConditionalExpression: equivalent: when no item was named, the last one that was is nobody.
        named: items.named !== NOBODY,
      })];
      const dependencies = adjacency.get(owner) ?? new Set();
      for (const [id] of match[1].matchAll(DEPENDENT_ID)) dependencies.add(id);
      adjacency.set(owner, dependencies);
    }
    items.named = line.match(DEPENDENT_ID)?.at(-1) ?? items.named;
  }
}

function detectCycles(adjacency: Map<string, Set<string>>): string[][] {
  const cycles: string[][] = [];
  const visited = new Set<string>();
  const inStack = new Set<string>();

  function dfs(node: string, path: string[]): void {
    if (inStack.has(node)) {
      const cycleStart = path.indexOf(node);
      if (cycleStart >= 0) {
        cycles.push(path.slice(cycleStart));
      }
      return;
    }
    if (visited.has(node)) return;

    visited.add(node);
    inStack.add(node);
    path.push(node);

    for (const neighbor of adjacency.get(node) ?? []) {
      dfs(neighbor, [...path]);
    }

    inStack.delete(node);
  }

  for (const node of adjacency.keys()) {
    if (!visited.has(node)) {
      dfs(node, []);
    }
  }

  return cycles;
}

function checkNumberingContinuity(
  ids: string[],
  prefix: string,
): Array<{ prefix: string; expected: number; actual: number }> {
  const gaps: Array<{ prefix: string; expected: number; actual: number }> = [];
  const numbers = ids
    .filter((id) => id.startsWith(`${prefix}-`))
    .map((id) => parseInt(id.split("-")[1], 10))
    .filter((n) => !isNaN(n))
    .sort((a, b) => a - b);

  for (let i = 1; i < numbers.length; i++) {
    if (numbers[i] !== numbers[i - 1] + 1) {
      gaps.push({
        prefix,
        expected: numbers[i - 1] + 1,
        actual: numbers[i],
      });
    }
  }

  return gaps;
}

/**
 * Validate cross-references across all PRD sections.
 */
export function validateCrossReferences(
  sections: ReadonlyArray<{ name: string; content: string }>,
): CrossRefValidationResult {
  // Extract all IDs from all sections
  const allOccurrences: IdOccurrence[] = [];
  for (const section of sections) {
    allOccurrences.push(...extractIds(section.content, section.name));
  }

  // Build definition and reference sets
  const definitions = new Set<string>();
  const references = new Map<string, string[]>(); // id -> sections where referenced

  for (const occ of allOccurrences) {
    if (occ.isDefinition) {
      definitions.add(occ.id);
    }
    const refs = references.get(occ.id) ?? [];
    refs.push(occ.section);
    references.set(occ.id, refs);
  }

  // Check for dangling references (referenced but never defined)
  const danglingReferences = [...references.entries()]
    .filter(([id]) => !definitions.has(id))
    .map(([id, sections]) => ({
      id,
      referencedIn: sections.join(", "),
      type: id.split("-")[0],
    }));

  // Check for orphan definitions (defined but never referenced elsewhere)
  const orphanNodes = [...definitions]
    .filter((id) => {
      const refs = references.get(id) ?? [];
      // Orphan = only appears in one section (its definition)
      return new Set(refs).size <= 1;
    })
    .map((id) => ({
      id,
      type: id.split("-")[0],
      reason: "Defined but not referenced in other sections",
    }));

  const adjacency = new Map<string, Set<string>>();
  for (const section of sections) addDependencies(section.content, adjacency);
  const cycles = detectCycles(adjacency);

  // Check numbering continuity
  const allDefinedIds = [...definitions];
  const numberingGaps = [
    ...checkNumberingContinuity(allDefinedIds, "FR"),
    ...checkNumberingContinuity(allDefinedIds, "AC"),
    ...checkNumberingContinuity(allDefinedIds, "US"),
    ...checkNumberingContinuity(allDefinedIds, "NFR"),
  ];

  // Check duplicate IDs
  const idCounts = new Map<string, number>();
  for (const occ of allOccurrences.filter((o) => o.isDefinition)) {
    idCounts.set(occ.id, (idCounts.get(occ.id) ?? 0) + 1);
  }
  const duplicateIds = [...idCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id);

  const isValid =
    danglingReferences.length === 0 &&
    cycles.length === 0 &&
    duplicateIds.length === 0;

  return {
    danglingReferences,
    orphanNodes,
    cycles,
    numberingGaps,
    duplicateIds,
    isValid,
  };
}
