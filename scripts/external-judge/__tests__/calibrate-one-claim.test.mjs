import { test } from "node:test";
import assert from "node:assert/strict";
import { isAdmitted, oneClaimResult, summarize } from "../calibrate.mjs";

const ok = (extra) => ({ status: "ok", model: "m", provider: "p", latency_ms: 1, ...extra });
const v = (claim_id, verdict = "PASS") => ({ claim_id, verdict, rationale: "r", caveats: [], confidence: 0.5 });

// Codex review of #326: runJudge returns `verdicts` when a model wraps its
// answer in an array; calibration reads one claim per prompt.
test("oneClaimResult: a one-element array naming the claim becomes its verdict", () => {
  const out = oneClaimResult(ok({ verdicts: [v("AC-008", "FAIL")] }), "AC-008");
  assert.equal(out.status, "ok");
  assert.equal(out.verdict.verdict, "FAIL");
  assert.equal(out.verdicts, undefined);
});

test("oneClaimResult: any other array is a per-claim error", () => {
  assert.match(oneClaimResult(ok({ verdicts: [v("AC-001")] }), "AC-008").reason, /expected one verdict for AC-008, got 1: AC-001/);
  assert.equal(oneClaimResult(ok({ verdicts: [v("AC-008"), v("AC-009")] }), "AC-008").status, "error");
  assert.equal(oneClaimResult(ok({ verdicts: [] }), "AC-008").status, "error");
});

test("oneClaimResult: leaves a matching or ID-less single verdict, a skip and an error unchanged, and rejects a mismatched single claim_id", () => {
  const single = ok({ verdict: v(undefined) });
  assert.equal(oneClaimResult(single, "AC-008"), single);
  const matching = ok({ verdict: v("AC-008", "FAIL") });
  assert.equal(oneClaimResult(matching, "AC-008"), matching);
  const mismatched = oneClaimResult(ok({ verdict: v("AC-001", "FAIL") }), "AC-008");
  assert.equal(mismatched.status, "error");
  assert.match(mismatched.reason, /expected verdict for AC-008, got AC-001/);
  const skipped = { status: "skipped", reason: "no key" };
  assert.equal(oneClaimResult(skipped, "AC-008"), skipped);
});

test("isAdmitted: refuses a run that meets agreement when single AC-008 verdict names another claim", () => {
  const rows = [
    { claim: { claim_id: "AC-001", expected_verdict: "PASS" }, result: oneClaimResult(ok({ verdict: v("AC-001", "PASS") }), "AC-001") },
    { claim: { claim_id: "AC-002", expected_verdict: "PASS" }, result: oneClaimResult(ok({ verdict: v("AC-002", "PASS") }), "AC-002") },
    { claim: { claim_id: "AC-008", expected_verdict: "FAIL" }, result: oneClaimResult(ok({ verdict: v("AC-001", "FAIL") }), "AC-008") },
  ];
  const s = summarize(rows);
  assert.equal(s.agreementRate, 1);
  assert.equal(s.ac008Caught, null);
  assert.equal(isAdmitted(s, 0.7), false);
});

test("summarize: reads normalized rows without crashing", () => {
  const rows = [
    { claim: { claim_id: "AC-008", expected_verdict: "FAIL" }, result: oneClaimResult(ok({ verdicts: [v("AC-008", "FAIL")] }), "AC-008") },
    { claim: { claim_id: "AC-001", expected_verdict: "PASS" }, result: oneClaimResult(ok({ verdicts: [v("X")] }), "AC-001") },
  ];
  const s = summarize(rows);
  assert.equal(s.scored, 1);
  assert.equal(s.errored, 1);
  assert.equal(s.ac008Caught, true);
});

test("isAdmitted: requires zero errors, agreement threshold, and AC-008 contradiction catch", () => {
  // Rubber-stamp PASS judge hits 70% agreement (7/10 PASS in ground-truth.json) — meeting the 0.7 default — while missing AC-008; must be refused.
  assert.equal(isAdmitted({ errored: 0, agreementRate: 0.7, ac008Caught: false }, 0.7), false);
  assert.equal(isAdmitted({ errored: 0, agreementRate: 0.9, ac008Caught: false }, 0.7), false);
  assert.equal(isAdmitted({ errored: 0, agreementRate: 0.7, ac008Caught: null }, 0.7), false);
  assert.equal(isAdmitted({ errored: 0, agreementRate: 0.7, ac008Caught: true }, 0.7), true);
  assert.equal(isAdmitted({ errored: 0, agreementRate: 0.69, ac008Caught: true }, 0.7), false);
  assert.equal(isAdmitted({ errored: 0, agreementRate: null, ac008Caught: true }, 0.7), false);
  // A judge that errors on other claims and only scores AC-008 FAIL (100% of scored) must be refused.
  assert.equal(isAdmitted({ errored: 1, agreementRate: 1, ac008Caught: true }, 0.7), false);
});
