/**
 * Judge-panel budget gate — direct unit tests against `handleSelfCheck` via
 * `step()`, WITHOUT driving the full pipeline (unlike
 * self-check-fires-mismatch.test.ts's `driveToPhaseA`). Constructing
 * `PipelineState` directly with `current_step: "self_check"` and
 * claim-rich sections is faster and keeps each test scoped to exactly the
 * budget-gate behavior under test.
 *
 * Covers (engineer task B1/B2, 2026-07-15):
 *   - default panel size: 1 judge/claim, 2 for architecture claims
 *   - model/effort present on every judge invocation
 *   - no cap by default: every claim is judged, whatever their number
 *   - an operator's cap, once passed, emits ask_user with the 3 budget options
 *   - deterministic sampling (repeat calls produce the identical set;
 *     every claim_type present in the plan is covered)
 *   - a host-skipped judge (response.error set) maps to INCONCLUSIVE
 *     without failing the run (B2)
 *
 * source: measured e2e run run_mrlqa0aj_u2rh15 (2026-07-15) — 89 uncapped
 * judge invocations under the session model in one spawn_subagents batch.
 */

import { selfCheckState } from "./verify-budget-fixture.js";
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { expectOptionRetry } from "./expect-option-retry.js";
import { describe, it, expect } from "vitest";
import {
  step,
  type ActionResult,
  type PipelineState,
} from "../index.js";
import { VERIFY_BUDGET_QUESTION_ID } from "../handlers/protocol-ids.js";
import { planPanelBudget } from "../handlers/self-check-dispatch.js";
import {
  VERIFY_BUDGET_OPTION_SAMPLE,
  VERIFY_BUDGET_OPTION_FULL,
  VERIFY_BUDGET_OPTION_SKIP,
  DEFAULT_VERIFY_BUDGET,
  sampleWithinCap,
  assignJudgeModels,
} from "../handlers/self-check-verify-budget.js";
import type { JudgeRequest } from "@prd-gen/core";

// A case that computes much, in this process, waits for nothing outside it: Vitest's default of 5 s cannot end it and
// would only read how fast the host is (docs/design/no-admitted-failure.md).
const NO_CLOCK = { timeout: 0 };

const VERIFY_BATCH_ID = "self_check_verify";

// ─── Fixtures ───────────────────────────────────────────────────────────────

const CAP = 20;
/** A document of `fr_count` requirements and one architecture claim whose operator allows CAP judge verdicts. */
const capped = (fr_count: number) => selfCheckState(fr_count, true, { verify_budget: { ...DEFAULT_VERIFY_BUDGET, invocation_cap: CAP } });

function dispatchAction(state: PipelineState, result?: ActionResult) {
  return step({ state, result });
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("self-check judge-panel budget gate", () => {
  it("dispatches 1 judge/claim by default, 2 for an architecture claim", () => {
    // 2 FR claims + 1 architecture claim: 2*1 + 1*2 = 4 verdicts requested.
    const state = selfCheckState(2, true);
    const out = dispatchAction(state);

    expect(out.action.kind).toBe("spawn_subagents");
    if (out.action.kind !== "spawn_subagents") throw new Error("unreachable");
    expect(out.action.batch_id).toBe(VERIFY_BATCH_ID);
    // One invocation per (judge, model) batch (issue #119): the two FR claims
    // share one judge and one model; the architecture claim's two judges run
    // under two models. 4 (judge × claim) pairs travel in 3 prompts.
    expect(out.action.invocations).toHaveLength(3);
    const promptedClaims = out.action.invocations.flatMap((inv) => claimIdsInJudgePrompt(inv.prompt));
    expect(promptedClaims.slice().sort()).toEqual(["ARCH-HEXAGONAL", "ARCH-HEXAGONAL", "FR-001", "FR-002"]);
    // Each prompt embeds the PRD once, whatever the number of its claims.
    for (const inv of out.action.invocations) {
      expect(inv.prompt.split("<prd_excerpt>").length - 1).toBe(1);
    }

    // The snapshot's parallel claim_ids/judges arrays are the direct
    // evidence of panel size per claim — count occurrences per claim_id.
    const snapshot = out.state.verification_plan;
    expect(snapshot).not.toBeNull();
    const countsByClaim = new Map<string, number>();
    for (const id of snapshot!.claim_ids) {
      countsByClaim.set(id, (countsByClaim.get(id) ?? 0) + 1);
    }
    expect(countsByClaim.get("FR-001")).toBe(1);
    expect(countsByClaim.get("FR-002")).toBe(1);
    expect(countsByClaim.get("ARCH-HEXAGONAL")).toBe(2);
  });

  it("sets effort on every judge invocation; model uniform for non-architecture, diversified for architecture", () => {
    const state = selfCheckState(2, true);
    const out = dispatchAction(state);

    expect(out.action.kind).toBe("spawn_subagents");
    if (out.action.kind !== "spawn_subagents") throw new Error("unreachable");
    expect(out.action.invocations.length).toBeGreaterThan(0);
    for (const inv of out.action.invocations) {
      expect(inv.effort).toBe(DEFAULT_VERIFY_BUDGET.judge_effort);
      expect(inv.model).toBeDefined();
    }

    // Non-architecture (FR-*) invocations dispatch under diversity_models[0]
    // (the "standard subjective claims keep 1 haiku judge" default).
    const claimsOf = (inv: (typeof out.action.invocations)[number]) => claimIdsInJudgePrompt(inv.prompt);
    const frInvocations = out.action.invocations.filter((inv) =>
      claimsOf(inv).some((id) => id.startsWith("FR-")),
    );
    expect(frInvocations).toHaveLength(1);
    expect(claimsOf(frInvocations[0])).toEqual(["FR-001", "FR-002"]);
    for (const inv of frInvocations) {
      expect(inv.model).toBe(DEFAULT_VERIFY_BUDGET.diversity_models[0]);
    }

    // The architecture claim's 2 judges cycle through diversity_models —
    // one distinct model per slot, not the single judge_model default.
    const archInvocations = out.action.invocations.filter((inv) =>
      claimsOf(inv).some((id) => id.startsWith("ARCH-")),
    );
    expect(archInvocations).toHaveLength(2);
    expect(archInvocations.map((inv) => inv.model)).toEqual(
      DEFAULT_VERIFY_BUDGET.diversity_models,
    );
  });
});

describe("self-check judge-panel budget gate — model-diversity slots (arXiv:2602.11865 mitigation)", () => {
  it("assignJudgeModels: architecture claims cycle diversity_models per judge slot; other claims use diversity_models[0]", () => {
    const requests: JudgeRequest[] = [
      {
        judge: { kind: "genius", name: "aristotle" },
        claim: { claim_id: "FR-001", claim_type: "fr_traceability", text: "t", evidence: "e" },
        context: { codebase_excerpts: [], memory_excerpts: [] },
      },
      {
        judge: { kind: "genius", name: "liskov" },
        claim: { claim_id: "ARCH-001", claim_type: "architecture", text: "t", evidence: "e" },
        context: { codebase_excerpts: [], memory_excerpts: [] },
      },
      {
        judge: { kind: "genius", name: "simon" },
        claim: { claim_id: "ARCH-001", claim_type: "architecture", text: "t", evidence: "e" },
        context: { codebase_excerpts: [], memory_excerpts: [] },
      },
      {
        judge: { kind: "genius", name: "alexander" },
        claim: { claim_id: "ARCH-001", claim_type: "architecture", text: "t", evidence: "e" },
        context: { codebase_excerpts: [], memory_excerpts: [] },
      },
    ];
    const models = assignJudgeModels(requests, DEFAULT_VERIFY_BUDGET);
    expect(models[0]).toBe(DEFAULT_VERIFY_BUDGET.diversity_models[0]); // FR-001, slot 0
    expect(models[1]).toBe(DEFAULT_VERIFY_BUDGET.diversity_models[0]); // ARCH-001 slot 0
    expect(models[2]).toBe(DEFAULT_VERIFY_BUDGET.diversity_models[1]); // ARCH-001 slot 1
    // Cycles back to slot 0's model when architecture_judges_per_claim
    // exceeds diversity_models.length.
    expect(models[3]).toBe(DEFAULT_VERIFY_BUDGET.diversity_models[0]); // ARCH-001 slot 2
  });

  it("diversity slots count toward invocation_cap; every claim keeps >= 1 judge before ask_user fires", () => {
    // 18 FR claims (18*1) + 1 architecture claim (1*2) = 20 == cap exactly —
    // no gate fires; the architecture claim's 2 diversity-model slots were
    // already counted in the 20, not added on top of it.
    const state = capped(18);
    const out = dispatchAction(state);
    expect(out.action.kind).toBe("spawn_subagents");
    if (out.action.kind !== "spawn_subagents") throw new Error("unreachable");
    expect(out.state.verification_plan!.claim_ids).toHaveLength(20);
    // The 20 verdicts travel in one prompt per (judge, model) batch: the 18
    // FR claims in one, the architecture claim's two judges in one each.
    expect(out.action.invocations).toHaveLength(3);

    // Every distinct claim_id present in the dispatched snapshot has at
    // least 1 judge — reduceJudgeRequests' invariant (limits >= 1).
    const snapshot = out.state.verification_plan!;
    const counts = new Map<string, number>();
    for (const id of snapshot.claim_ids) counts.set(id, (counts.get(id) ?? 0) + 1);
    expect(counts.size).toBe(19); // 18 FR + 1 ARCH
    for (const count of counts.values()) expect(count).toBeGreaterThanOrEqual(1);
  });
});

describe("self-check judge-panel without a cap", () => {
  it("judges each of a thousand claims, and asks nobody", NO_CLOCK, () => {
    for (const semantic_review_requested of [undefined, true as const]) {
      const out = dispatchAction({ ...selfCheckState(1_000, true), semantic_review_requested });
      if (out.action.kind !== "spawn_subagents") throw new Error(JSON.stringify(out.action));
      const asked = out.action.invocations.flatMap(({ prompt }) => claimIdsInJudgePrompt(prompt));
      expect(asked).toHaveLength(1_002);
      expect(new Set(asked).size).toBe(1_001);
      expect(out.state.verification_plan).toMatchObject({ sampled: false });
    }
  });
});

describe("self-check judge-panel budget gate — over-cap decisions", () => {
  it("refuses to exceed the configured cap or ask an operator during automatic review", () => {
    const state = { ...capped(28), semantic_review_requested: true as const };
    const out = dispatchAction(state);
    expect(out.action).toEqual({
      kind: "failed", step: "self_check",
      reason: "review_budget_exceeded: 30 judge verdicts exceed the configured cap of 20",
    });
    expect(out.state.current_step).toBe("complete");
    expect(out.state.verification_plan).toBeNull();
  });

  it("emits ask_user with the 3 budget options when the reduced count exceeds the cap", () => {
    // 28 FR claims (28*1) + 1 architecture claim (1*2) = 30 > cap (20) —
    // mirrors the e2e run_mrlqa0aj_u2rh15 scenario (29 claims).
    const state = capped(28);
    const out = dispatchAction(state);

    expect(out.action.kind).toBe("ask_user");
    if (out.action.kind !== "ask_user") throw new Error("unreachable");
    expect(out.action.question_id).toBe(VERIFY_BUDGET_QUESTION_ID);
    expect(out.action.options).not.toBeNull();
    const labels = out.action.options!.map((o) => o.label);
    expect(labels).toEqual([
      VERIFY_BUDGET_OPTION_SAMPLE,
      VERIFY_BUDGET_OPTION_FULL,
      VERIFY_BUDGET_OPTION_SKIP,
    ]);
    // No batch was dispatched — verification_plan stays null until the
    // gate is answered.
    expect(out.state.verification_plan).toBeNull();
  });

  it("'Reduced sample' answer dispatches a batch within the cap, covering every claim type", () => {
    const state = capped(28);
    const gated = dispatchAction(state);
    expect(gated.action.kind).toBe("ask_user");

    const answer: ActionResult = {
      kind: "user_answer",
      question_id: VERIFY_BUDGET_QUESTION_ID,
      selected: [VERIFY_BUDGET_OPTION_SAMPLE],
    };
    const out = dispatchAction(gated.state, answer);

    expect(out.action.kind).toBe("spawn_subagents");
    if (out.action.kind !== "spawn_subagents") throw new Error("unreachable");
    expect(out.state.verification_plan!.claim_ids.length).toBeLessThanOrEqual(
      CAP,
    );
    expect(out.state.verification_plan?.sampled).toBe(true);
    const claimIds = out.state.verification_plan!.claim_ids;
    expect(claimIds.some((id) => id.startsWith("FR-"))).toBe(true);
    expect(claimIds.some((id) => id.startsWith("ARCH-"))).toBe(true);

    // The reply is read against the sample that was asked, not against every claim.
    const { action } = out;
    const read = dispatchAction(out.state, { kind: "subagent_batch_result", batch_id: action.batch_id,
      responses: action.invocations.map(({ invocation_id, prompt }) => ({ invocation_id, raw_text: JSON.stringify(
        claimIdsInJudgePrompt(prompt).map((claim_id) => ({ claim_id, verdict: "PASS", rationale: "Checked.", caveats: [], confidence: 1 }))) })) });
    const verdicts = read.state.pending_completion!.verification!.judge_verdicts!;
    expect(verdicts.map(({ claim_id }) => claim_id)).toEqual(claimIds);
    expect(verdicts.every(({ verdict }) => verdict === "PASS")).toBe(true);
  });
});

describe("self-check judge-panel budget gate — 'Full fleet' / 'Skip' decisions", () => {
  it("'Full fleet' answer dispatches the full reduced (uncapped) set", () => {
    const state = capped(28);
    const gated = dispatchAction(state);

    const answer: ActionResult = {
      kind: "user_answer",
      question_id: VERIFY_BUDGET_QUESTION_ID,
      selected: [VERIFY_BUDGET_OPTION_FULL],
    };
    const out = dispatchAction(gated.state, answer);

    expect(out.action.kind).toBe("spawn_subagents");
    if (out.action.kind !== "spawn_subagents") throw new Error("unreachable");
    // 28 FR claims * 1 + 1 architecture claim * 2 = 30, above the cap —
    // "Full fleet" bypasses the cap (but NOT the per-claim reduction).
    expect(out.state.verification_plan!.claim_ids).toHaveLength(30);
    expect(out.state.verification_plan?.sampled).toBe(false);
  });

  it("'Skip verification' answer finalizes with zero verdicts, no batch dispatched", () => {
    const state = capped(28);
    const gated = dispatchAction(state);

    const answer: ActionResult = {
      kind: "user_answer",
      question_id: VERIFY_BUDGET_QUESTION_ID,
      selected: [VERIFY_BUDGET_OPTION_SKIP],
    };
    const out = dispatchAction(gated.state, answer);

    // finalize() sets pending_completion + advances to implementation_gate,
    // whose ask_user is the next substantive action the runner coalesces to.
    expect(out.action.kind).not.toBe("failed");
    expect(out.state.verification_plan).toBeNull();
    expect(out.state.pending_completion?.verification?.claims_evaluated).toBe(0);
  });
});

/**
 * Drive the budget gate to a "Reduced sample" dispatch. Extracted so the
 * Phase B mismatch test body (below) stays under the §4.2 50-line function
 * cap (craftsmanship-checker.sh FUNCTION_TOO_LONG).
 *
 * postcondition: verification_plan.sampled === true; invocations.length > 1
 *                (so the mismatch test can drop one and still have signal).
 */
function dispatchSampledBatch() {
  const state = capped(28);
  const gated = dispatchAction(state);
  expect(gated.action.kind).toBe("ask_user");

  const sampleAnswer: ActionResult = {
    kind: "user_answer",
    question_id: VERIFY_BUDGET_QUESTION_ID,
    selected: [VERIFY_BUDGET_OPTION_SAMPLE],
  };
  const dispatched = dispatchAction(gated.state, sampleAnswer);
  expect(dispatched.action.kind).toBe("spawn_subagents");
  if (dispatched.action.kind !== "spawn_subagents") throw new Error("unreachable");
  expect(dispatched.state.verification_plan?.sampled).toBe(true);
  return dispatched;
}

/**
 * Build a Phase B batch whose invocation_ids diverge from the sampled
 * snapshot: drop the FIRST sampled invocation's response (missing id) and
 * inject one bogus id that was never dispatched (extra id).
 */
function buildMismatchedResponses(
  sampledInvocations: readonly { readonly invocation_id: string }[],
) {
  const responses = sampledInvocations
    .slice(1) // drop index 0 — simulates a missing response
    .map((inv) => ({
      invocation_id: inv.invocation_id,
      raw_text: JSON.stringify({
        verdict: "PASS",
        rationale: "phase-B mismatch-test judge response",
        caveats: [],
        confidence: 0.75,
      }),
    }));
  responses.push({
    // Extra id never present in the dispatched invocation set.
    invocation_id: "self_check_judge_9999",
    raw_text: JSON.stringify({
      verdict: "PASS",
      rationale: "response for an invocation_id nobody dispatched",
      caveats: [],
      confidence: 0.75,
    }),
  });
  return responses;
}

describe("self-check judge-panel budget gate — Phase B degradation (follow-up, e2e run_mrlqa0aj_u2rh15)", () => {
  it(
    "Phase B mismatch fallback: sampled snapshot + a batch response whose " +
      "invocation_ids don't exactly match (extra/missing) degrades " +
      "deterministically — missing responses become INCONCLUSIVE, extra " +
      "responses are ignored (no crash, no double-count)",
    () => {
      const dispatched = dispatchSampledBatch();
      const sampledInvocations = dispatched.action.invocations;
      expect(sampledInvocations.length).toBeGreaterThan(1);
      const sampledCount = dispatched.state.verification_plan!.claim_ids.length;

      const batchResult: ActionResult = {
        kind: "subagent_batch_result",
        batch_id: dispatched.action.batch_id,
        responses: buildMismatchedResponses(sampledInvocations),
      };

      const out = dispatchAction(dispatched.state, batchResult);

      // No crash — the run still reaches a non-"failed" action.
      expect(out.action.kind).not.toBe("failed");

      const verification = out.state.pending_completion?.verification;
      expect(verification).toBeDefined();

      // No double-count: claims_evaluated is bounded by the SAMPLED claim
      // count, never inflated by the bogus extra invocation_id (which has no
      // corresponding entry in the snapshot and is simply never looked up).
      expect(verification!.claims_evaluated).toBeLessThanOrEqual(sampledCount);
      expect(verification!.claims_evaluated).toBeGreaterThan(0);

      // The missing response (index 0's claim) resolves to INCONCLUSIVE,
      // never silently dropped and never crashing the aggregation.
      expect(verification!.distribution.INCONCLUSIVE).toBeGreaterThanOrEqual(1);

      // verification_plan snapshot is cleared after Phase B, same as every
      // other Phase B exit path (idempotent re-entry guard).
      expect(out.state.verification_plan).toBeNull();
    },
  );
});

describe("self-check judge-panel budget gate — sampling determinism & host-skip degradation", () => {
  it("sampleWithinCap is deterministic and covers every distinct claim_type", () => {
    const claimTypes = [
      "fr_traceability",
      "fr_traceability",
      "fr_traceability",
      "architecture",
      "architecture",
      "performance",
    ] as const;
    const requests: JudgeRequest[] = claimTypes.map((claim_type, i) => ({
      judge: { kind: "genius", name: "fermi" },
      claim: {
        claim_id: `C-${i}`,
        claim_type,
        text: "t",
        evidence: "e",
      },
      context: { codebase_excerpts: [], memory_excerpts: [] },
    }));

    const cap = 3;
    const first = sampleWithinCap(requests, cap);
    const second = sampleWithinCap(requests, cap);

    expect(first).toEqual(second); // deterministic replay
    expect(first.length).toBe(cap);
    const coveredTypes = new Set(first.map((r) => r.claim.claim_type));
    expect(coveredTypes).toEqual(new Set(["fr_traceability", "architecture", "performance"]));
    expect([sampleWithinCap(requests, requests.length), sampleWithinCap(requests, undefined)]).toEqual([requests, requests]);
  });

  it("a host-skipped judge (response.error set) maps to INCONCLUSIVE without failing the run", () => {
    // Small under-cap scenario so Phase A dispatches immediately.
    const state = selfCheckState(2, false);
    const dispatched = dispatchAction(state);
    expect(dispatched.action.kind).toBe("spawn_subagents");
    if (dispatched.action.kind !== "spawn_subagents") throw new Error("unreachable");

    // Every judge was skipped by the host (e.g. budget/quota exhaustion) —
    // no raw_text, only `error`.
    const batchResult: ActionResult = {
      kind: "subagent_batch_result",
      batch_id: dispatched.action.batch_id,
      responses: dispatched.action.invocations.map((inv) => ({
        invocation_id: inv.invocation_id,
        error: "host skipped this judge invocation",
      })),
    };

    const out = dispatchAction(dispatched.state, batchResult);

    expect(out.action.kind).not.toBe("failed");
    const verification = out.state.pending_completion?.verification;
    expect(verification).toBeDefined();
    expect(verification!.claims_evaluated).toBe(2); // 2 FR claims, 1 judge each
    expect(verification!.distribution.INCONCLUSIVE).toBe(2);
    expect(verification!.distribution.FAIL).toBe(0);
  });
});

it("names the cap and the verdicts asked in the question and in its options", () => {
  const { action } = step({ state: capped(22) });
  expect(action).toMatchObject({ kind: "ask_user", description: expect.stringContaining(`above the ${CAP}-verdict budget.`) });
  if (action.kind !== "ask_user") throw new Error(action.kind);
  expect(action.options!.map(({ description }) => description).slice(0, 2)).toEqual([
    `Sample down to ${CAP} verdicts, covering every claim type at least once.`,
    "Request all 24 verdicts despite the budget (explicit override).",
  ]);
});

it("judges a planning run under the cap of its request, else under the one of the run", () => {
  const budget = { ...DEFAULT_VERIFY_BUDGET, invocation_cap: CAP };
  const reviewer = { model: "opus", effort: "high" };
  const planned = (verdict_cap?: number) => ({ ...capped(1), planning_request: { step: "delivery", drafter: reviewer, reviewer, verdict_cap } }) as unknown as PipelineState;
  expect(planPanelBudget(capped(1), budget).invocation_cap).toBe(CAP);
  expect(planPanelBudget(planned(), budget).invocation_cap).toBe(CAP);
  expect(planPanelBudget(planned(3), budget).invocation_cap).toBe(3);
  expect(planPanelBudget(planned(), DEFAULT_VERIFY_BUDGET).invocation_cap).toBeUndefined();
});

it.each(["not full", "don't skip", "full", "skip", "", undefined, "unknown"])(
  "repeats the budget question without dispatching for %s", (freeform) => {
    const issued = step({ state: capped(22) });
    const out = step({ state: issued.state, result: { kind: "user_answer", question_id: VERIFY_BUDGET_QUESTION_ID, selected: [], freeform } });
    expectOptionRetry(out.action, issued.action);
    expect(out.state.verification_plan).toBeNull();
  },
);

it("accepts the complete typed skip label only when the budget question is offered", () => {
  const result: ActionResult = {
    kind: "user_answer", question_id: VERIFY_BUDGET_QUESTION_ID, selected: [], freeform: " SKIP   verification ",
  };
  const gated = step({ state: capped(22) });
  const skipped = step({ state: gated.state, result });
  expect(skipped.state.pending_completion?.verification?.claims_evaluated).toBe(0);
  const underCap = step({ state: capped(2), result });
  expect(underCap.action).toMatchObject({ kind: "spawn_subagents", batch_id: VERIFY_BATCH_ID });
});
