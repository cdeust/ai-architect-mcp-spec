#!/usr/bin/env node
/**
 * calibrate.mjs — calibration harness for a cross-vendor external judge.
 *
 * Admission rule (see README.md): a judge model is only wired into the
 * self-check jury's `diversity_models` slot after it (a) reaches
 * `--min-agreement` (default 0.7) against the 10 known-ground-truth claims
 * in fixtures/ground-truth.json, AND (b) actually returns FAIL on AC-008 —
 * the deliberate contradiction discriminator. Agreement alone is not
 * sufficient: a judge that always returns PASS hits 70% agreement on this
 * fixture (7/10 ground-truth claims are PASS, 2 SPEC-COMPLETE, 1 FAIL) —
 * meeting the default 0.7 threshold while missing the AC-008 contradiction.
 *
 * Precondition: fixtures/ground-truth.json exists and matches the schema
 * documented in its own `provenance` field. Every claim embeds its evidence
 * inline, AC-008 included: its excerpt is the historical pre-correction PRD
 * text, and the file that text was taken from is recorded in
 * `evidence_source` as provenance only — nothing reads it at run time. See
 * `lib/prompt-builder.mjs`'s `resolveClaimEvidence` and
 * `provenance.note_on_ac008`.
 * Postcondition: prints a report (agreement rate, confusion table, AC-008
 * catch flag, per-claim latency) to stdout. Exit code 0 iff at least one
 * claim ran, zero claims errored, agreement over non-skipped claims >=
 * --min-agreement, AND AC-008 returned FAIL (an all-skipped run — no
 * credentials — exits 0 with an explicit "nothing to calibrate" notice,
 * never a false pass or false fail). Exit code 1 iff any claim ran AND
 * (any claim errored OR agreement < threshold OR AC-008 was not caught).
 *
 * Usage:
 *   node calibrate.mjs --provider gemini
 *   node calibrate.mjs --provider mistral --min-agreement 0.8
 */

import { resolveConfig } from "./lib/config.mjs";
import { parseFlags, writeCliError } from "./lib/cli.mjs";
import { isEntry } from "../../bin/is-entry.mjs";
import { runJudge } from "./lib/judge-core.mjs";
import { buildClaimPrompt } from "./lib/prompt-builder.mjs";
import { redact } from "./lib/redact.mjs";
// Imported as a MODULE, not read with `readFileSync`, and the difference is
// the point. Every claim's evidence is posted to a third-party LLM endpoint,
// so a runtime read makes the corpus substitutable at run time — point the
// harness at another path and its contents leave the machine (CodeQL
// js/file-access-to-http). A static import fixes the corpus at the one
// version-controlled artifact the module graph resolves; there is no path
// variable to redirect. Node ≥20.10 supports the `with` attribute unflagged
// (verified on 20.20.2 and 22.x, the CI matrix) — no warning on stderr,
// which judge.mjs's contract depends on staying clean.
import groundTruthFixture from "./fixtures/ground-truth.json" with { type: "json" };

/**
 * Validate and return the statically imported ground-truth fixture.
 *
 * Takes no path: the corpus is the imported module (see the import comment),
 * so there is nothing to point elsewhere. The shape check stays — an import
 * guarantees the file parsed, not that it still holds claims.
 *
 * Postcondition: returns the fixture; throws when it carries no claims.
 */
export function loadGroundTruth() {
  if (!Array.isArray(groundTruthFixture.claims) || groundTruthFixture.claims.length === 0) {
    throw new Error("loadGroundTruth: fixtures/ground-truth.json has no claims");
  }
  return groundTruthFixture;
}

/**
 * Run the calibration sweep. Exported for testing (mocks runJudgeFn).
 *
 * @param {{claims: any[]}} groundTruth
 * @param {import("./lib/config.mjs").Config} config
 * @param {typeof runJudge} runJudgeFn
 */
export async function runCalibration(groundTruth, config, runJudgeFn) {
  const rows = [];
  for (const claim of groundTruth.claims) {
    const prompt = buildClaimPrompt(claim);
    const result = oneClaimResult(await runJudgeFn(config, prompt), claim.claim_id);
    rows.push({ claim, result });
  }
  return rows;
}

/**
 * A calibration prompt asks about one claim, but a model may wrap its answer
 * in a JSON array, which runJudge returns as `verdicts` (issue #119). Read a
 * one-element array that names the requested claim as that claim's
 * `verdict`; any other array is a per-claim error, never a success that
 * summarize() cannot read (Codex review of #326).
 *
 * @param {any} result
 * @param {string} claimId
 * @returns {any}
 */
export function oneClaimResult(result, claimId) {
  if (result.status !== "ok") return result;
  if (!Array.isArray(result.verdicts)) {
    const id = result.verdict?.claim_id;
    return id === undefined || id === claimId
      ? result
      : { status: "error", reason: `expected verdict for ${claimId}, got ${id}` };
  }
  const { verdicts, ...rest } = result;
  if (verdicts.length === 1 && verdicts[0].claim_id === claimId) {
    return { ...rest, verdict: verdicts[0] };
  }
  return {
    status: "error",
    reason: `expected one verdict for ${claimId}, got ${verdicts.length}: ${verdicts.map((v) => v.claim_id).join(", ")}`,
  };
}

/**
 * @param {Array<{claim: any, result: any}>} rows
 */
export function summarize(rows) {
  const scored = rows.filter((r) => r.result.status === "ok");
  const skipped = rows.filter((r) => r.result.status === "skipped");
  const errored = rows.filter((r) => r.result.status === "error");

  const agreements = scored.filter((r) => r.result.verdict.verdict === r.claim.expected_verdict);
  const agreementRate = scored.length > 0 ? agreements.length / scored.length : null;

  /** @type {Record<string, Record<string, number>>} */
  const confusion = {};
  for (const { claim, result } of scored) {
    const expected = claim.expected_verdict;
    const actual = result.verdict.verdict;
    confusion[expected] = confusion[expected] || {};
    confusion[expected][actual] = (confusion[expected][actual] || 0) + 1;
  }

  const ac008Row = rows.find((r) => r.claim.claim_id === "AC-008");
  const ac008Caught =
    ac008Row?.result.status === "ok" ? ac008Row.result.verdict.verdict === "FAIL" : null;

  const latencies = scored.map((r) => r.result.latency_ms);

  return {
    total: rows.length,
    scored: scored.length,
    skipped: skipped.length,
    errored: errored.length,
    agreementRate,
    confusion,
    ac008Caught,
    latencies,
    errors: errored.map((r) => ({ claim_id: r.claim.claim_id, reason: r.result.reason })),
  };
}

function formatReport(summaryObj, threshold) {
  const lines = [];
  lines.push(`External judge calibration report`);
  lines.push(`  claims total:    ${summaryObj.total}`);
  lines.push(`  scored (ok):     ${summaryObj.scored}`);
  lines.push(`  skipped:         ${summaryObj.skipped}`);
  lines.push(`  errored:         ${summaryObj.errored}`);
  lines.push(
    `  agreement rate:  ${summaryObj.agreementRate === null ? "N/A (no scored claims)" : (summaryObj.agreementRate * 100).toFixed(1) + "%"} (threshold ${(threshold * 100).toFixed(0)}%)`,
  );
  lines.push(
    `  AC-008 caught:   ${summaryObj.ac008Caught === null ? "N/A (skipped/errored)" : summaryObj.ac008Caught ? "YES (FAIL)" : "no — did not return FAIL"}`,
  );
  if (summaryObj.latencies.length) {
    const avg = summaryObj.latencies.reduce((a, b) => a + b, 0) / summaryObj.latencies.length;
    lines.push(`  avg latency:     ${avg.toFixed(0)}ms (n=${summaryObj.latencies.length})`);
  }
  lines.push(`  confusion table (expected -> {actual: count}):`);
  for (const [expected, actuals] of Object.entries(summaryObj.confusion)) {
    lines.push(`    ${expected}: ${JSON.stringify(actuals)}`);
  }
  if (summaryObj.errors.length) {
    lines.push(`  errors:`);
    for (const e of summaryObj.errors) lines.push(`    ${e.claim_id}: ${e.reason}`);
  }
  return lines.join("\n");
}

/**
 * Admission gate (see module doc): a judge is admitted iff at least one claim
 * was scored, zero claims errored, agreement meets `threshold`, AND the
 * deliberate contradiction discriminator `AC-008` returned FAIL. A rubber-stamp
 * PASS judge reaches 70% agreement on this fixture (7 PASS, 2 SPEC-COMPLETE,
 * 1 FAIL) — meeting the default 0.7 threshold — and must be refused; a judge
 * whose replies error on other claims cannot pass on AC-008 alone.
 *
 * @param {ReturnType<typeof summarize>} summaryObj
 * @param {number} threshold
 */
export function isAdmitted(summaryObj, threshold) {
  return (
    summaryObj.errored === 0 &&
    summaryObj.agreementRate !== null &&
    summaryObj.agreementRate >= threshold &&
    summaryObj.ac008Caught === true
  );
}

async function main() {
  const flags = parseFlags(process.argv.slice(2), "calibrate");
  const threshold = Number(flags.minAgreement ?? 0.7);
  const config = resolveConfig(flags, process.env);

  const groundTruth = loadGroundTruth();
  const rows = await runCalibration(groundTruth, config, runJudge);
  const summaryObj = summarize(rows);

  process.stdout.write(`${redact(formatReport(summaryObj, threshold), config)}\n`);

  if (summaryObj.skipped === summaryObj.total) {
    process.stdout.write(
      redact(`\nNothing to calibrate — all ${summaryObj.total} claims skipped (no credentials for provider "${config.provider}"). Exiting 0.\n`, config),
    );
    return;
  }

  const admitted = isAdmitted(summaryObj, threshold);
  process.stdout.write(
    redact(`\nAdmission gate: ${admitted ? "PASS" : "FAIL"} (agreement ${summaryObj.agreementRate === null ? "N/A" : (summaryObj.agreementRate * 100).toFixed(1) + "%"} vs threshold ${(threshold * 100).toFixed(0)}%, AC-008 caught: ${summaryObj.ac008Caught === true ? "YES" : "NO"})\n`, config),
  );
  process.exitCode = admitted ? 0 : 1;
}

// Only run main() when invoked directly (not when imported by tests).
if (isEntry(import.meta.url)) {
  main().catch((err) => writeCliError("calibrate.mjs", err));
}
