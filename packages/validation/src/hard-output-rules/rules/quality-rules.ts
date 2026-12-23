import type {
  HardOutputRuleViolation,
  SectionType,
} from "@prd-gen/core";
import {
  makeAdvisoryViolation,
  makeViolation,
} from "./helpers.js";
import { linesOutsideFences } from "./fenced-blocks.js";
import { sectionTables } from "./section-tables.js";
import { isUnanswered } from "./table-findings.js";
import { isOnItself, isSaidOf } from "../../stated-dependencies.js";

/**
 * What the self-reference rule reads in a statement, in the order of the text:
 * a work item, a word that makes what follows a dependency, the end of a
 * sentence, what joins such a word to the text before it, what may stand
 * between the two, and any other text or sign. An identifier is read whole: `FR-1` is
 * not in `FR-10`.
 */
const STATEMENT_PARTS =
  /\b(?<id>(?:STORY|US|EPIC|N?FR)-\d+)\b|\b(?<word>depends[ \t]+on|blocked[ \t]+by|requires)\b|(?<stop>[.;](?=\s))|(?<shares>,|\b(?:and|or|but)\b)|\b(?<relative>which|that)\b|\b(?<between>is|are|also|then|it|this)\b|(?<text>\w+)|\S/gi;

/** An item, a dependency word, what a sentence begins with when that is no item, or the end of a sentence. */
interface DependencyToken {
  readonly id?: string;
  readonly word?: string;
  readonly text?: string;
  /** What stands before it, and joins a dependency word to the one before. */
  readonly link?: "shares" | "relative";
}

function dependencyTokens(statement: string): DependencyToken[] {
  // Stryker disable next-line ArrayDeclaration: equivalent: any other token ends a sentence that says nothing.
  const tokens: DependencyToken[] = [];
  let link: DependencyToken["link"];
  // Stryker disable next-line BooleanLiteral: equivalent: before the first sentence no item was named that its text could take the place of.
  let begins = true;
  for (const { groups } of statement.matchAll(STATEMENT_PARTS)) {
    const { id, word, stop, shares, relative, between, text } = groups!;
    if ((id ?? word ?? stop ?? (begins ? text : undefined)) !== undefined) {
      tokens.push({ id: id?.toUpperCase(), word, text, link });
      begins = stop !== undefined;
    }
    if (shares !== undefined) link = "shares";
    else if (relative !== undefined) link = "relative";
    else if (between === undefined) link = undefined;
  }
  return tokens;
}

/**
 * The identifiers `statement` makes depend on themselves: a dependency word is
 * said of the item, and the item is named after it, in one sentence. Which
 * item a word is said of, and which mention is a dependency, is read from a
 * proved table (stated-dependencies.ts). A sentence that begins with its word
 * ("Depends on: FR-001.", "It requires FR-001.") speaks of the item the
 * statement opens with. The text is walked once, whatever its length.
 *
 * Until 2026-12-23 an item named before some dependency word and again after
 * it was refused, so that of two items that need the same third one, the third
 * was said to depend on itself.
 */
function selfDependencies(statement: string): Set<string> {
  const found = new Set<string>();
  const tokens = dependencyTokens(statement);
  const opening = tokens.find(({ id, word }) => (id ?? word) !== undefined)?.id;
  /** The items that the last dependency word is said of. */
  const needing = new Set<string | undefined>();
  let nearest: string | undefined;
  // Stryker disable next-line BooleanLiteral: equivalent: nothing needs an item before a word is said of it.
  let first = false;
  let hasWord = false;
  tokens.forEach(({ id, word, text, link }, at) => {
    if (word !== undefined) {
      const clause = { shares: link === "shares" && hasWord, relative: link === "relative" };
      const saidOfNearest = isSaidOf({ ...clause, nearest: true, before: needing.has(nearest) });
      if (!isSaidOf({ ...clause, nearest: false, before: true })) needing.clear();
      if (saidOfNearest) needing.add(nearest);
      first = hasWord = true;
    } else if (id !== undefined) {
      const next = tokens[at + 1];
      if (isOnItself({ needs: needing.has(id), first, opens: next?.word !== undefined && next.link === undefined })) found.add(id);
      nearest = id;
      first = false;
    } else if (text !== undefined) {
      nearest = undefined;
    } else {
      nearest = opening;
      needing.clear();
      hasWord = false;
    }
  });
  return found;
}

/** A table row whose first cell holds one identifier and nothing else, and the rest of the row. */
const WORK_ITEM_ROW = /^\s*\|\s*(?<id>(?:STORY|US|EPIC|FR)-\d+)\s*\|(?<rest>.*)/;

// Rule 2: No Self-Referencing Dependencies
//
// A row/sentence "references itself" only when the SAME identifier appears
// twice within ONE row (markdown table) or ONE prose sentence — not across
// row or paragraph boundaries.
//
// source: bug found 2026-04-26 during the wiki-grooming PRD run: a pattern
// whose classes matched newlines flagged a row for the "Depends On" cell of a
// later one. Until 2026-12-23 the two names also had to stand within 200
// characters of the dependency word, and were compared as text, so a
// dependency of FR-1 on FR-10 was reported.
export function checkNoSelfReferencingDeps(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  const violations: HardOutputRuleViolation[] = [];
  const reported = new Set<string>();
  const report = (id: string, message: string, text: string) => {
    reported.add(id);
    violations.push(makeViolation("no_self_referencing_deps", sectionType, message, text));
  };

  const lines = linesOutsideFences(content);
  for (const statement of lines.flatMap((line) => line.split("|"))) {
    for (const id of selfDependencies(statement)) report(id, `${id} references itself in dependencies`, statement.trim());
  }

  // Markdown-table row: | <ID> | ... | <SAME ID> | ... |, on one physical line.
  for (const line of lines) {
    const { id, rest } = WORK_ITEM_ROW.exec(line)?.groups ?? {};
    if (id === undefined || reported.has(id)) continue;
    if (rest!.match(/\b[A-Z]+-\d+\b/g)?.includes(id)) report(id, `${id} appears to reference itself in table row`, id);
  }

  return violations;
}

// Rule 10: Metrics Disclaimer
export function checkMetricsDisclaimer(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  const lowered = content.toLowerCase();

  const hasMetrics =
    lowered.includes("reasoning") && lowered.includes("metric");
  if (!hasMetrics) return [];

  const hasDisclaimer =
    lowered.includes("model-projected") ||
    lowered.includes("projected") ||
    lowered.includes("not independent") ||
    lowered.includes("disclaimer");

  if (!hasDisclaimer) {
    return [
      makeViolation(
        "metrics_disclaimer",
        sectionType,
        "Verification metrics found without 'model-projected' disclaimer",
      ),
    ];
  }

  return [];
}

// Rule 15: Honest Verification Verdicts
export function checkHonestVerificationVerdicts(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  // The old class was `[:<≤<=]`, which CodeQL flagged for the repeated `<`
  // (js/regex/duplicate-in-character-class). The duplicate was the fossil of a
  // real bug, not a typo to dedupe: a character class is a SET of single
  // characters, so writing `<=` inside one asks for `<` (again) and `=`, never
  // the two-character operator. `p95 <= 200` — the ordinary way to write a
  // latency NFR — therefore never matched, and this whole rule silently
  // stopped applying to the documents that need it most. Spelling the operator
  // as an alternation matches what was meant: `:`, `≤`, `=`, `<`, and `<=`.
  const nfrPattern =
    /NFR-\d+|(?:p95|p99|latency|throughput|response\s+time)\s*(?:[:≤=]|<=?)\s*\d+/gi;
  if (!nfrPattern.test(content)) return [];

  // A verdict is a canonical upper-case token anywhere, or any casing right
  // after a `Verdict:` label. The pattern used to carry a blanket `i` flag,
  // which counted the English verb ("requests pass through the gateway") as a
  // PASS verdict; with that noise in the count, the rule needed at least two
  // verdicts before firing, and a single PASS on a latency claim escaped it
  // (#118). A labelled `Verdict: Pass` or `Verdict: Spec-Complete` still counts.
  const verdictPattern =
    /\b(?:PASS|SPEC-COMPLETE|NEEDS-RUNTIME|INCONCLUSIVE|FAIL)\b/gi;
  const verdictLabel = /\bverdict\s*[:=]\s*$/i;
  const verdicts: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = verdictPattern.exec(content)) !== null) {
    const token = match[0];
    const isCanonical = token === token.toUpperCase();
    const lineStart = content.lastIndexOf("\n", match.index) + 1;
    const isLabelled = verdictLabel.test(content.slice(lineStart, match.index));
    if (isCanonical || isLabelled) verdicts.push(token.toUpperCase());
  }

  if (verdicts.length === 0) return [];

  const hasOnlyPass = verdicts.every((v) => v === "PASS");
  if (hasOnlyPass) {
    return [
      makeViolation(
        "honest_verification_verdicts",
        sectionType,
        `All ${verdicts.length} verdicts are PASS despite NFR performance claims that require runtime measurement — use SPEC-COMPLETE or NEEDS-RUNTIME for unverified metrics`,
        `Verdicts: ${verdicts.length}x PASS, 0x SPEC-COMPLETE/NEEDS-RUNTIME`,
      ),
    ];
  }

  return [];
}

// Document-Level Rule 15: Cross-Section Verdict Honesty
export function checkDocumentVerificationVerdicts(
  sections: ReadonlyArray<{ type: SectionType; content: string }>,
): HardOutputRuleViolation[] {
  const perfSections = sections.filter(
    (s) => s.type === "performance_requirements",
  );
  const testSections = sections.filter((s) => s.type === "testing");

  if (perfSections.length === 0) return [];

  const perfContent = perfSections.map((s) => s.content).join("\n\n");
  const testContent = testSections.map((s) => s.content).join("\n\n");
  const combinedContent = perfContent + "\n\n" + testContent;

  return checkHonestVerificationVerdicts(
    combinedContent,
    "performance_requirements",
  );
}

// Rule 23: Risk Mitigation Completeness
export function checkRiskMitigationCompleteness(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  // Until issue #512 any row that named a risk and an action was the header,
  // and the last cell of every other row of the section its mitigation: a table
  // of owners, or an empty `Owner` cell, was refused as an empty mitigation.
  const names = (cell: string, words: readonly string[]) => words.some((word) => cell.toLowerCase().includes(word));
  const PLACEHOLDER_MITIGATIONS = new Set(["", "-", "n/a", "na", "tbd", "todo", "none"]);

  return sectionTables(content).filter(({ header }) => header.some((cell) => names(cell, ["risk", "threat"]))).flatMap(({ header, rows }) => {
    const actionsOf = (row: readonly string[]) => row.filter((_, at) => names(header[at]!, ["mitigation", "response", "action"]));
    return rows.filter((row) => isUnanswered(actionsOf(row), (cell) => !PLACEHOLDER_MITIGATIONS.has(cell.toLowerCase()))).map((row) => makeViolation(
      "risk_mitigation_completeness",
      sectionType,
      `Risk '${row[0]}' has empty or placeholder mitigation`,
      `Mitigation: ${actionsOf(row)[0] || "(empty)"}`,
    ));
  });
}

// Rule 24: Deployment Rollback Plan
export function checkDeploymentRollbackPlan(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  const lowered = content.toLowerCase();
  const rollbackKeywords = [
    "rollback",
    "roll back",
    "undo",
    "revert",
    "restore",
    "fallback",
  ];

  const hasRollbackPlan = rollbackKeywords.some((k) => lowered.includes(k));

  if (!hasRollbackPlan) {
    return [
      makeAdvisoryViolation(
        "deployment_rollback_plan",
        sectionType,
        "Deployment section lacks a rollback/restore strategy — every deployment must have a recovery plan",
      ),
    ];
  }

  return [];
}
