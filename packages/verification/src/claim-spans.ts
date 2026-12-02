/**
 * Verbatim source-span extraction for claims produced by `claim-extractor.ts`.
 *
 * Uses the exact same patterns and IDs as `claim-extractor.ts`, without
 * deduplicating by claim_id, so id-free revision freezing can hold every
 * accepted span verbatim and forbid every refused span across rounds.
 */
import type { SectionType } from "@prd-gen/core";
import {
  ARCH_PATTERNS,
  HEADING_RE,
  NFR_PATTERNS,
  SECURITY_KEYWORDS,
  SP_TOTAL_RE,
} from "./claim-extractor.js";

const FR_LINE_RE = /^(?:[-*|][ \t]*)?(FR-\d{3,})[ \t]*[|:\-–—][ \t]*([^\s|])/i;
const AC_LINE_RE = /^(?:[-*|][ \t]*)?(AC-\d{3,})[ \t]*[|:\-–—][ \t]*([^\s|])/i;
const RISK_BULLET_RE = /^[-*][ \t]/;
const RISK_KW_RE = /risk|failure|hazard|threat|attack|vulnerab/i;
const DDL_START_RE = /\bCREATE\s+(?:TABLE|TYPE|ENUM|INDEX|VIEW)\s+(\w+)/gi;
const TEST_FN_START_RE = /\b(?:func|def|fn|it|test)[ \t]+(\w+)\(/gi;

export interface ClaimSpan {
  readonly claim_id: string;
  readonly section_type: SectionType;
  readonly span: string;
}

const isTableRow = (line: string): boolean => line.trimStart().startsWith("|");
const isFence = (line: string): boolean => line.trimStart().startsWith("```");
const isListItem = (line: string): boolean => /^[-*+]\s/.test(line.trimStart());
const leadingIndent = (line: string): number => line.length - line.trimStart().length;

function lineIndexAtOffset(content: string, offset: number): number {
  return content.slice(0, offset).split(/\r?\n/).length - 1;
}

/** Full source span of a table row, or a list/line item plus its more-indented continuations. */
function lineItemSpan(lines: readonly string[], index: number): string {
  if (isTableRow(lines[index])) return lines[index];
  const baseIndent = leadingIndent(lines[index]);
  let end = index + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() === "" || HEADING_RE.test(line) || leadingIndent(line) <= baseIndent) break;
    end += 1;
  }
  return lines.slice(index, end).join("\n");
}

/** Full source span of a match inside a table row, list item, or prose paragraph. */
function unitSpanAtLine(lines: readonly string[], index: number): string {
  if (isTableRow(lines[index])) return lines[index];
  if (isListItem(lines[index])) return lineItemSpan(lines, index);
  const isBreak = (line: string): boolean =>
    line.trim() === "" || HEADING_RE.test(line) || isTableRow(line) || isListItem(line) || isFence(line);
  let start = index;
  while (start > 0 && !isBreak(lines[start - 1])) start -= 1;
  let end = index + 1;
  while (end < lines.length && !isBreak(lines[end])) end += 1;
  return lines.slice(start, end).join("\n");
}

function hasTestFnStart(line: string): boolean {
  TEST_FN_START_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TEST_FN_START_RE.exec(line)) !== null) {
    if (/test/i.test(m[1])) return true;
  }
  return false;
}

/** Full source block of a test function starting at `index`. */
function testBlockSpan(lines: readonly string[], index: number): string {
  let end = index + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() === "" || isFence(line) || HEADING_RE.test(line) || hasTestFnStart(line)) break;
    end += 1;
  }
  return lines.slice(index, end).join("\n");
}

function prefixedIdSpans(section_type: SectionType, content: string, lineRe: RegExp): ClaimSpan[] {
  const lines = content.split(/\r?\n/);
  const spans: ClaimSpan[] = [];
  for (let index = 0; index < lines.length; index++) {
    const m = lineRe.exec(lines[index].trimStart());
    if (!m) continue;
    spans.push({ claim_id: m[1].toUpperCase(), section_type, span: lineItemSpan(lines, index) });
  }
  return spans;
}

function riskSpans(section_type: SectionType, content: string): ClaimSpan[] {
  const lines = content.split(/\r?\n/);
  const spans: ClaimSpan[] = [];
  let counter = 0;
  for (let index = 0; index < lines.length; index++) {
    const trimmed = lines[index].trimStart();
    if (!RISK_BULLET_RE.test(trimmed) || !RISK_KW_RE.test(trimmed)) continue;
    counter += 1;
    spans.push({
      claim_id: `RISK-${counter.toString().padStart(2, "0")}`,
      section_type,
      span: lineItemSpan(lines, index),
    });
  }
  return spans;
}

function performanceSpans(section_type: SectionType, content: string): ClaimSpan[] {
  const lines = content.split(/\r?\n/);
  const spans: ClaimSpan[] = [];
  for (const { re, subtype } of NFR_PATTERNS) {
    let counter = 0;
    for (const m of content.matchAll(re)) {
      counter += 1;
      spans.push({
        claim_id: `NFR-${subtype}-${counter.toString().padStart(2, "0")}`,
        section_type,
        span: unitSpanAtLine(lines, lineIndexAtOffset(content, m.index!)),
      });
    }
  }
  return spans;
}

function architectureSpans(section_type: SectionType, content: string): ClaimSpan[] {
  const lines = content.split(/\r?\n/);
  const spans: ClaimSpan[] = [];
  for (const { re, label } of ARCH_PATTERNS) {
    const m = content.match(re);
    if (m) {
      spans.push({
        claim_id: `ARCH-${label.toUpperCase()}`,
        section_type,
        span: unitSpanAtLine(lines, lineIndexAtOffset(content, m.index!)),
      });
    }
  }
  return spans;
}

function securitySpans(section_type: SectionType, content: string): ClaimSpan[] {
  const lines = content.split(/\r?\n/);
  const lower = content.toLowerCase();
  const spans: ClaimSpan[] = [];
  let counter = 0;
  for (const kw of SECURITY_KEYWORDS) {
    const idx = lower.indexOf(kw.toLowerCase());
    if (idx !== -1) {
      counter += 1;
      spans.push({
        claim_id: `SEC-${counter.toString().padStart(2, "0")}-${kw.toUpperCase()}`,
        section_type,
        span: unitSpanAtLine(lines, lineIndexAtOffset(content, idx)),
      });
    }
  }
  return spans;
}

function dataModelSpans(section_type: SectionType, content: string): ClaimSpan[] {
  const lines = content.split(/\r?\n/);
  const spans: ClaimSpan[] = [];
  let counter = 0;
  for (const m of content.matchAll(DDL_START_RE)) {
    const semi = content.indexOf(";", m.index! + m[0].length);
    if (semi === -1) break;
    counter += 1;
    const start = lineIndexAtOffset(content, m.index!);
    const end = lineIndexAtOffset(content, semi);
    spans.push({
      claim_id: `DDL-${counter.toString().padStart(2, "0")}-${m[1].toUpperCase()}`,
      section_type,
      span: lines.slice(start, end + 1).join("\n"),
    });
  }
  return spans;
}

function testSpans(section_type: SectionType, content: string): ClaimSpan[] {
  const lines = content.split(/\r?\n/);
  const spans: ClaimSpan[] = [];
  let counter = 0;
  for (const m of content.matchAll(TEST_FN_START_RE)) {
    if (!/test/i.test(m[1])) continue;
    counter += 1;
    spans.push({
      claim_id: `TEST-${counter.toString().padStart(3, "0")}-${m[1].slice(0, 32)}`,
      section_type,
      span: testBlockSpan(lines, lineIndexAtOffset(content, m.index!)),
    });
  }
  return spans;
}

function storyPointSpans(section_type: SectionType, content: string): ClaimSpan[] {
  const lines = content.split(/\r?\n/);
  const spans: ClaimSpan[] = [];
  let counter = 0;
  for (const m of content.matchAll(SP_TOTAL_RE)) {
    counter += 1;
    spans.push({
      claim_id: `SP-TOTAL-${counter.toString().padStart(2, "0")}`,
      section_type,
      span: unitSpanAtLine(lines, lineIndexAtOffset(content, m.index!)),
    });
  }
  return spans;
}

export function extractClaimSpans(sectionType: SectionType, content: string): readonly ClaimSpan[] {
  switch (sectionType) {
    case "requirements":
    case "api_specification":
      return prefixedIdSpans(sectionType, content, FR_LINE_RE);
    case "acceptance_criteria":
      return prefixedIdSpans(sectionType, content, AC_LINE_RE);
    case "risks":
      return riskSpans(sectionType, content);
    case "performance_requirements":
      return performanceSpans(sectionType, content);
    case "technical_specification":
      return architectureSpans(sectionType, content);
    case "security_considerations":
      return securitySpans(sectionType, content);
    case "data_model":
      return dataModelSpans(sectionType, content);
    case "testing":
    case "test_code":
      return testSpans(sectionType, content);
    case "user_stories":
    case "timeline":
      return storyPointSpans(sectionType, content);
    default:
      return [];
  }
}

export function extractClaimSpansFromDocument(
  sections: ReadonlyArray<{ type: SectionType; content: string }>,
): readonly ClaimSpan[] {
  return sections.flatMap((s) => extractClaimSpans(s.type, s.content));
}
