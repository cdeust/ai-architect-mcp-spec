#!/usr/bin/env node
/**
 * check-doc-claims.mjs — fail when a number the docs advertise stops being true.
 *
 * The distribution and OpenSSF files publish the count. Check those copies
 * and any README claims on every Pipeline run, not only before a release.
 *
 * Usage:
 *   node scripts/check-doc-claims.mjs                    # run the suite, then verify
 *   node scripts/check-doc-claims.mjs --report report.json # reuse a successful suite's JSON
 *   node scripts/check-doc-claims.mjs --fix               # rewrite stale claims
 *
 * The actual count comes from vitest's own JSON reporter rather than from
 * anything this script counts itself, so the number in the docs and the number
 * the suite reports have a single source.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

/** Files that quote the test count and each required field or minimum claim count. */
const CLAIM_FILES = [
  ["README.md", 0],
  ["package.json", 1],
  ["manifest.json", 1],
  [".claude-plugin/marketplace.json", 1],
  [".claude-plugin/plugin.json", 1],
  // The OpenSSF answers quote the count twice (test / test_most). Those are
  // read by bestpractices.dev off the default branch and become a public
  // assurance claim, which is the strongest reason of all to keep them true.
  [".bestpractices.json", ["test_justification", "test_most_justification"]],
];

/** Every phrasing the count appears in. `%d` stands in for the number. */
const PATTERNS = [
  /(\bTests-)(\d+)(_passing\b)/g,
  /(\balt="?)(\d+)( passing\b)/g,
  /(\b)(\d+)( tests\b)/g,
];

function countFromReport(path) {
  const report = JSON.parse(readFileSync(path, "utf8"));
  if (
    report?.success !== true ||
    !Number.isSafeInteger(report.numTotalTests) ||
    report.numTotalTests <= 0
  ) {
    throw new Error("expected a successful Vitest report with a positive integer numTotalTests");
  }
  return report.numTotalTests;
}

function actualTestCount(reportPath) {
  if (reportPath !== undefined) return countFromReport(reportPath);
  const dir = mkdtempSync(join(tmpdir(), "doc-claims-"));
  const out = join(dir, "results.json");
  try {
    // `vitest run` exits non-zero when a test fails. A drifted doc claim is
    // not the thing to report in that case, and a raw ENOENT/exec stack tells
    // the reader nothing — say plainly that the count could not be established
    // and let the test failure itself be the finding.
    try {
      execFileSync("pnpm", ["vitest", "run", "--reporter=json", `--outputFile=${out}`], {
        stdio: ["ignore", "ignore", "inherit"],
      });
    } catch {
      throw new Error("the test suite did not pass, so the authoritative test count is unknown");
    }
    return countFromReport(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function missingClaims(file, before, claims, required) {
  if (typeof required === "number") {
    return claims < required
      ? [`${file}: expected at least ${required} test count claim(s), found ${claims}`]
      : [];
  }
  let published;
  try {
    published = JSON.parse(before);
  } catch {
    return [`${file}: expected valid JSON for published test count claims`];
  }
  return required
    .filter((field) => {
      const value = published?.[field];
      return typeof value !== "string" || !PATTERNS.some((pattern) => value.search(pattern) >= 0);
    })
    .map((field) => `${file}: ${field}: expected a test count claim`);
}

function main() {
  let fix;
  let expected;
  try {
    const { values } = parseArgs({
      options: { fix: { type: "boolean" }, report: { type: "string" } },
    });
    fix = values.fix;
    expected = actualTestCount(values.report);
  } catch (error) {
    console.error(`Cannot check documented test count: ${error.message}`);
    process.exitCode = 2;
    return;
  }

  const drifted = [];
  const missing = [];
  const updates = new Map();

  for (const [file, requiredClaims] of CLAIM_FILES) {
    const before = readFileSync(file, "utf8");
    let after = before;
    let claims = 0;
    for (const pattern of PATTERNS) {
      after = after.replace(pattern, (whole, lead, num, tail) => {
        claims++;
        if (Number(num) === expected) return whole;
        drifted.push(`${file}: claims ${num}, suite has ${expected}`);
        return `${lead}${expected}${tail}`;
      });
    }
    missing.push(...missingClaims(file, before, claims, requiredClaims));
    if (after !== before) updates.set(file, after);
  }

  if (missing.length > 0) {
    console.error("Missing published test count claims:\n" + missing.join("\n"));
    process.exitCode = 1;
    return;
  }

  if (drifted.length === 0) {
    console.log(`doc claims OK — every quoted test count is ${expected}`);
    return;
  }

  if (fix) {
    for (const [file, after] of updates) writeFileSync(file, after);
    console.log(`updated ${drifted.length} stale claim(s) to ${expected}`);
    return;
  }

  console.error("Documented test count has drifted from the suite:\n");
  for (const d of new Set(drifted)) console.error(`  ${d}`);
  console.error("\nRun `pnpm check:docs --fix` to correct them.");
  process.exitCode = 1;
}

main();
