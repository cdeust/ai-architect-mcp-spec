/**
 * Claim extractor — turns a PRD section's markdown into a list of atomic Claims.
 *
 * Per-section-type extractors apply regex/structural parsing rules. Output
 * Claims have stable IDs (FR-001, AC-005, NFR-LATENCY-1, ...) so consensus
 * decisions can be cross-referenced.
 *
 * No LLM calls. No semantic understanding. The judges do that.
 */

import type { SectionType, Claim } from "@prd-gen/core";
import { AC_LINE_RE, FR_LINE_RE, parseClaimDefinition } from "./claim-definition.js";

// No local ClaimType alias: every extractor accumulates into `const claims:
// Claim[]`, so TypeScript already checks each `claim_type` literal against
// the union at the push site.

interface ExtractContext {
  readonly section_type: SectionType;
  readonly content: string;
}

type Extractor = (ctx: ExtractContext) => readonly Claim[];

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * A markdown heading always starts a new unit of content — no claim's
 * evidence window may cross one. Used as a generic boundary in addition to
 * any type-specific `boundaryRe` (see `snippet` below).
 */
const HEADING_RE = /^\s{0,3}#{1,6}\s/;

/**
 * precondition:  `content` is the full section text; `line` is the matched
 *                text of the CURRENT claim (its full source line, for the
 *                line-anchored extractors that call this — see call sites).
 *                `boundaryRe`, when given, is the SAME line-anchored regex
 *                the caller used to find claims of this kind (e.g.
 *                AC_LINE_RE for acceptance criteria) — any other line
 *                matching it marks the start of a NEIGHBORING claim.
 * postcondition: returns a contiguous slice of `content`'s lines, at most
 *                `before` lines before and `after` lines after the line
 *                matching `line`, but NEVER crossing a markdown heading or
 *                (when `boundaryRe` is given) a neighboring claim's start
 *                line — so one claim's evidence can never contain another
 *                claim's text. Root fix for the AC-009/AC-010 leak
 *                documented in claim-tier.ts's module doc: a fixed-size
 *                window that ignored claim boundaries used to bleed the
 *                next bullet's wording into the current claim's evidence.
 */
function snippet(
  content: string,
  line: string,
  before = 2,
  after = 2,
  boundaryRe?: RegExp,
): string {
  const lines = content.split(/\r?\n/);
  const idx = lines.findIndex((l) => l.trim() === line.trim());
  return idx === -1 ? line : snippetAt(lines, idx, before, after, boundaryRe);
}

/** snippet's window around the line at `idx` of `lines` (the same bounds, the same boundaries). */
function snippetAt(
  lines: readonly string[],
  idx: number,
  before: number,
  after: number,
  boundaryRe?: RegExp,
): string {
  // `boundaryRe` may carry the /g flag (e.g. SP_TOTAL_RE, matched elsewhere
  // via matchAll): reset lastIndex before each probe so a global regex's
  // internal search cursor from a previous line can't suppress a match on
  // this one (RegExp.prototype.test is stateful across calls when /g is set).
  const isBoundary = (l: string): boolean => {
    if (HEADING_RE.test(l)) return true;
    if (boundaryRe === undefined) return false;
    boundaryRe.lastIndex = 0;
    return boundaryRe.test(l);
  };

  // invariant: [start, idx) contains no boundary line; terminates because
  // the loop only ever narrows `start` upward and stops at idx-before or
  // the nearest preceding boundary, whichever is closer to idx.
  let start = Math.max(0, idx - before);
  for (let i = idx - 1; i >= start; i--) {
    if (isBoundary(lines[i])) {
      start = i + 1;
      break;
    }
  }

  // invariant: (idx, end) contains no boundary line; terminates for the
  // symmetric reason.
  let end = Math.min(lines.length, idx + after + 1);
  for (let i = idx + 1; i < end; i++) {
    if (isBoundary(lines[i])) {
      end = i;
      break;
    }
  }

  return lines.slice(start, end).join("\n");
}

function* matchAllLines(re: RegExp, content: string): Generator<RegExpMatchArray> {
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(re);
    if (m) yield m;
  }
}

// ─── FR / requirements and AC / acceptance criteria ────────────────────────────

function definitionClaims(
  { content, section_type }: ExtractContext,
  boundary: RegExp,
  claim_type: Claim["claim_type"],
  label: string,
): Claim[] {
  const claims: Claim[] = [];
  const lines = content.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const definition = parseClaimDefinition(line, boundary);
    if (!definition) continue;
    claims.push({
      claim_id: definition.id,
      claim_type,
      text: label + ": " + definition.text,
      evidence: snippetAt(lines, index, 2, 2, boundary),
      source_section: section_type,
    });
  }
  return claims;
}

const extractRequirements: Extractor = (ctx) =>
  definitionClaims(ctx, FR_LINE_RE, "fr_traceability", "Functional requirement");

const extractAcceptanceCriteria: Extractor = (ctx) =>
  definitionClaims(ctx, AC_LINE_RE, "acceptance_criteria_completeness", "Acceptance criterion");

// ─── NFR / performance ──────────────────────────────────────────────────────

const NFR_PATTERNS: Array<{ re: RegExp; subtype: string }> = [
  { re: /\b(?:p\d{2}|p99|p95|p50)\s*[<>=≤≥]+\s*(\d+(?:\.\d+)?\s*(?:ms|s|µs|us))/gi, subtype: "LATENCY" },
  { re: /\b(\d+(?:\.\d+)?\s*(?:rps|req\/s|qps|requests?\/(?:sec|second)))/gi, subtype: "THROUGHPUT" },
  { re: /\b(\d+(?:\.\d+)?\s*fps)/gi, subtype: "FRAMERATE" },
  { re: /\b(\d+(?:\.\d+)?\s*(?:GB|MB|TB|KB)\b)/gi, subtype: "STORAGE" },
];

const extractPerformance: Extractor = ({ content, section_type }) => {
  const claims: Claim[] = [];
  for (const { re, subtype } of NFR_PATTERNS) {
    let counter = 0;
    for (const m of content.matchAll(re)) {
      counter += 1;
      claims.push({
        claim_id: `NFR-${subtype}-${counter.toString().padStart(2, "0")}`,
        claim_type: "performance",
        text: `Performance target: ${m[0]}`,
        evidence: snippet(content, m[0], 1, 1),
        source_section: section_type,
      });
    }
  }
  return claims;
};

// ─── Architecture / technical_specification ─────────────────────────────────

const ARCH_PATTERNS: ReadonlyArray<{ re: RegExp; label: string }> = [
  { re: /ports?[\s\-]?(?:and|\/)?[\s\-]?adapters?/i, label: "ports-and-adapters" },
  { re: /clean\s+architecture/i, label: "clean-architecture" },
  { re: /hexagonal/i, label: "hexagonal" },
  { re: /domain[\s-]+driven\s+design|\bDDD\b/i, label: "ddd" },
  { re: /event[\s-]+driven/i, label: "event-driven" },
  { re: /micro[\s-]?services?/i, label: "microservices" },
  { re: /repository\s+pattern/i, label: "repository-pattern" },
  { re: /CQRS/i, label: "cqrs" },
];

const extractArchitecture: Extractor = ({ content, section_type }) => {
  const claims: Claim[] = [];
  for (const { re, label } of ARCH_PATTERNS) {
    if (re.test(content)) {
      const m = content.match(re)!;
      claims.push({
        claim_id: `ARCH-${label.toUpperCase()}`,
        claim_type: "architecture",
        text: `Architecture pattern claim: ${label}`,
        evidence: snippet(content, m[0], 3, 3),
        source_section: section_type,
      });
    }
  }
  return claims;
};

// ─── Security ───────────────────────────────────────────────────────────────

const SECURITY_KEYWORDS = [
  "authentication", "authorization", "encryption", "secrets", "PII",
  "OAuth", "JWT", "TLS", "AES", "SHA", "hash", "token", "session",
];

const extractSecurity: Extractor = ({ content, section_type }) => {
  const claims: Claim[] = [];
  const lower = content.toLowerCase();
  let counter = 0;
  for (const kw of SECURITY_KEYWORDS) {
    if (lower.includes(kw.toLowerCase())) {
      counter += 1;
      claims.push({
        claim_id: `SEC-${counter.toString().padStart(2, "0")}-${kw.toUpperCase()}`,
        claim_type: "security",
        text: `Security claim involving ${kw}`,
        evidence: extractParagraphContaining(content, kw),
        source_section: section_type,
      });
    }
  }
  return claims;
};

function extractParagraphContaining(content: string, keyword: string): string {
  const lower = content.toLowerCase();
  const lowerKw = keyword.toLowerCase();
  const idx = lower.indexOf(lowerKw);
  if (idx === -1) return content.slice(0, 400);
  const start = Math.max(0, content.lastIndexOf("\n\n", idx));
  let end = content.indexOf("\n\n", idx);
  if (end === -1) end = Math.min(content.length, idx + 400);
  return content.slice(start, end).trim();
}

// ─── Data model ─────────────────────────────────────────────────────────────

/**
 * A data-model claim starts at a standalone CREATE header and ends at the
 * first semicolon (the existing evidence grammar, not a SQL parser). The
 * input is partitioned by a forward iterator over semicolons; each complete
 * segment is searched once, and an unterminated suffix cannot emit a claim.
 * No cursor is shared across documents or consumers.
 */
export function* dataModelStatements(content: string) {
  let from = 0;
  let counter = 0;
  for (const { index: semi } of content.matchAll(/;/g)) {
    const m = /\bCREATE\s+(?:TABLE|TYPE|ENUM|INDEX|VIEW)\s+(\w+)/i.exec(content.slice(from, semi));
    const end = semi + 1;
    if (m) {
      const name = m[1];
      counter += 1;
      yield { id: `DDL-${counter.toString().padStart(2, "0")}-${name.toUpperCase()}`, name, start: from + m.index, end };
    }
    from = end;
  }
}

function extractDataModel({ content, section_type }: ExtractContext): Claim[] {
  return Array.from(dataModelStatements(content), ({ id, name, start, end }) => ({
    claim_id: id,
    claim_type: "data_model",
    text: `Schema definition: ${name}`,
    evidence: content.slice(start, Math.min(end, start + 600)),
    source_section: section_type,
  }));
}

// ─── Tests ──────────────────────────────────────────────────────────────────

/**
 * A function declaration: `func`, `def`, `fn` or `function`, then its name and
 * `(`. The keywords are those of Go and Swift, Python, Rust and JavaScript, so
 * they are matched with their case (`DEF` declares nothing). The name is
 * captured whole and judged by `isTestName`, so the pattern reads each name
 * once (linear); `\w*Test\w*` inside the pattern backtracked over a long name
 * holding `Test` with no `(` after it. `it` and `test` are not keywords: they
 * are words of prose ("it tests (1) login") and JavaScript calls
 * (`it("…", …)`), which declare no function.
 */
const FUNCTION_DECLARATION_RE = /\b(?:func|def|fn|function)\s+(\w+)\s*\(/g;

/** A class of the ASCII characters `\w` reads in a name, by char code; NaN (past the end of a name) is in none. */
type CharClass = (code: number) => boolean;
const isUpper: CharClass = (code) => code >= 65 && code <= 90;
const isLower: CharClass = (code) => code >= 97 && code <= 122;
const isDigit: CharClass = (code) => code >= 48 && code <= 57;
const WORD_CLASSES: readonly CharClass[] = [isUpper, isLower, isDigit];

/** The class of `name[i]`; undefined for any other character and past the end of `name`. */
function charClass(name: string, i: number): CharClass | undefined {
  const code = name.charCodeAt(i);
  return WORD_CLASSES.find((inClass) => inClass(code));
}

/**
 * The end of the run of `inClass` that starts at `i`. No class holds NaN,
 * which charCodeAt reads past the end of `name`, so the run stops at the end
 * of `name` at the latest.
 */
function runEnd(name: string, i: number, inClass: CharClass): number {
  let end = i;
  while (inClass(name.charCodeAt(end))) end += 1;
  return end;
}

/**
 * The words of an identifier: its parts between `_`, each cut where its case
 * or a digit starts a word (`myTestHelper` → my, Test, Helper; `XCTest2` →
 * XC, Test, 2; `TEST_LOGIN` → TEST, LOGIN). A run of capitals followed by a
 * lower-case letter gives its last capital to the next word (`XCTest`). One
 * left-to-right pass, no regular expression: a name is model text of any
 * length, and the pattern this replaces (`[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+`,
 * the same words) was flagged by CodeQL js/polynomial-redos (#596) though
 * measured linear in V8; the scan is linear by construction, whatever the
 * engine. Each pass moves i forward and runEnd stops at the end of `name`,
 * so i reaches name.length exactly and never passes it.
 */
export function identifierWords(name: string): string[] {
  const words: string[] = [];
  let i = 0;
  while (i !== name.length) {
    const start = i;
    const inClass = charClass(name, i);
    if (!inClass) {
      i += 1;
      continue;
    }
    i = runEnd(name, i, inClass);
    if (inClass === isUpper && isLower(name.charCodeAt(i))) {
      i = i - start > 1 ? i - 1 : runEnd(name, i, isLower);
    }
    words.push(name.slice(start, i));
  }
  return words;
}

/** The words that name a test: `test` or `tests`, all lower case, capitalized or all upper case (`TESTS`, not `TESTs`). */
const TEST_WORDS: ReadonlySet<string> = new Set(["test", "tests", "Test", "Tests", "TEST", "TESTS"]);

/**
 * A test's name: one of its words (identifierWords) is `test`, in any of
 * the three cases TEST_WORDS names, or `tests`: `test`, `test_login`,
 * `testRefresh`, `TestLogin`, `myTestHelper`, `login_test`, `TEST_LOGIN`,
 * `TESTS_LOGIN`, `loginTESTS`, `test1`. A word that only holds the letters is not one: `latest`,
 * `attestation`, `contestWinner`, `protest`, `testimonial`, `testing`.
 */
function isTestName(name: string): boolean {
  return identifierWords(name).some((word) => TEST_WORDS.has(word));
}

/** A test function declared in `text`: its name, the declaration text and its offset. */
export interface TestFunctionMatch {
  readonly name: string;
  readonly text: string;
  readonly index: number;
}

/** The test function declarations of `text`, in order (claim-spans.ts reads the same ones, so the IDs agree). */
export function testFunctionMatches(text: string): TestFunctionMatch[] {
  const found: TestFunctionMatch[] = [];
  for (const m of text.matchAll(FUNCTION_DECLARATION_RE)) {
    if (isTestName(m[1])) found.push({ name: m[1], text: m[0], index: m.index! });
  }
  return found;
}

/** The ID of the test claim at `index` (0-based) of a section, named `name`. */
export function testClaimId(index: number, name: string): string {
  return `TEST-${(index + 1).toString().padStart(3, "0")}-${name.slice(0, 32)}`;
}

/**
 * One claim per test declaration, its evidence as snippet(content, text, 2, 4)
 * gives it: the lines are split, and each first line indexed by its trimmed
 * text, once per section rather than once per declaration, so a section of n
 * declarations is read in linear time. A declaration's text starts at its
 * keyword and ends at its `(`, so it is already trimmed.
 */
const extractTests: Extractor = ({ content, section_type }) => {
  const lines = content.split(/\r?\n/);
  const firstLine = new Map<string, number>();
  lines.forEach((line, index) => {
    const key = line.trim();
    if (!firstLine.has(key)) firstLine.set(key, index);
  });
  return testFunctionMatches(content).map(({ name, text }, index) => {
    const idx = firstLine.get(text);
    return {
      claim_id: testClaimId(index, name),
      claim_type: "test_coverage",
      text: `Test function: ${name}`,
      evidence: idx === undefined ? text : snippetAt(lines, idx, 2, 4),
      source_section: section_type,
    };
  });
};

// ─── Risks ──────────────────────────────────────────────────────────────────

const RISK_LINE_RE = /^\s*(?:-|\*)\s*(?:\*\*Risk\*\*[:|]?\s*)?(.+?(?:risk|failure|hazard|threat|attack|vulnerab).+)$/i;

const extractRisks: Extractor = ({ content, section_type }) => {
  const claims: Claim[] = [];
  let counter = 0;
  for (const m of matchAllLines(RISK_LINE_RE, content)) {
    counter += 1;
    claims.push({
      claim_id: `RISK-${counter.toString().padStart(2, "0")}`,
      claim_type: "risk",
      text: m[1].trim(),
      evidence: snippet(content, m[0], 2, 2, RISK_LINE_RE),
      source_section: section_type,
    });
  }
  return claims;
};

// ─── Story-point arithmetic ─────────────────────────────────────────────────

const SP_TOTAL_RE = /total\s*[:|=]\s*(\d+)\s*(?:sp|story\s*points?)?/gi;

const extractStoryPoints: Extractor = ({ content, section_type }) => {
  const claims: Claim[] = [];
  let counter = 0;
  for (const m of content.matchAll(SP_TOTAL_RE)) {
    counter += 1;
    claims.push({
      claim_id: `SP-TOTAL-${counter.toString().padStart(2, "0")}`,
      claim_type: "story_point_arithmetic",
      text: `Story-point total claim: ${m[0]}`,
      evidence: snippet(content, m[0], 2, 2, SP_TOTAL_RE),
      source_section: section_type,
    });
  }
  return claims;
};

// ─── Dispatch ───────────────────────────────────────────────────────────────

/**
 * The sections whose claims can be typed "architecture": extractArchitecture
 * reads these alone (EXTRACTORS_BY_SECTION). Such a claim is judged by two
 * models, so a planning run that plans one of these sections needs its panel
 * reviewer before it starts (plansArchitectureClaims, orchestration
 * section-plan.ts), not when its self-check reaches the claim (#484).
 */
export const ARCHITECTURE_CLAIM_SECTIONS: readonly SectionType[] = ["technical_specification"];

const EXTRACTORS_BY_SECTION: Partial<Record<SectionType, readonly Extractor[]>> = {
  requirements: [extractRequirements],
  user_stories: [extractStoryPoints],
  technical_specification: [extractArchitecture],
  acceptance_criteria: [extractAcceptanceCriteria],
  data_model: [extractDataModel],
  api_specification: [extractRequirements], // FR-style endpoint claims
  security_considerations: [extractSecurity],
  performance_requirements: [extractPerformance],
  testing: [extractTests],
  test_code: [extractTests],
  risks: [extractRisks],
  timeline: [extractStoryPoints],
};

export function extractClaims(
  sectionType: SectionType,
  content: string,
): readonly Claim[] {
  const extractors = EXTRACTORS_BY_SECTION[sectionType] ?? [];
  const claims: Claim[] = [];
  for (const ex of extractors) {
    claims.push(...ex({ section_type: sectionType, content }));
  }
  return dedupeById(claims);
}

export function extractClaimsFromDocument(
  sections: ReadonlyArray<{ type: SectionType; content: string }>,
): readonly Claim[] {
  const claims: Claim[] = [];
  for (const s of sections) {
    claims.push(...extractClaims(s.type, s.content));
  }
  return dedupeById(claims);
}

function dedupeById(claims: readonly Claim[]): readonly Claim[] {
  const seen = new Map<string, Claim>();
  for (const c of claims) {
    if (!seen.has(c.claim_id)) seen.set(c.claim_id, c);
  }
  return Array.from(seen.values());
}

export {
  HEADING_RE,
  FR_LINE_RE,
  AC_LINE_RE,
  NFR_PATTERNS,
  ARCH_PATTERNS,
  SECURITY_KEYWORDS,
  RISK_LINE_RE,
  SP_TOTAL_RE,
};
