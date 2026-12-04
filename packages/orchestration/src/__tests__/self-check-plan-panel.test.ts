/**
 * The self-check judge panel of a planning run: every judge answers under the
 * reviewer's route, and the second judge of an architecture claim under the
 * panel reviewer's; a run without a panel reviewer stops before judging an
 * architecture claim twice under one model. Phase B reads judge replies only
 * from the routes Phase A dispatched, whether or not the caller kept that
 * action.
 */
import { describe, expect, it } from "vitest";
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { step, type ActionResult, type NextAction } from "../index.js";
import { routeRefusedReason } from "../plan-routing.js";
import type { PlanModel } from "../types/plan-review.js";
import { selfCheckState } from "./verify-budget-fixture.js";

// One provider for every role (owner decision of 2026-11-30): three models, each in its own session.
const drafter = { provider: "anthropic", model: "claude-opus-5-5" } as const;
const reviewer = { provider: "anthropic", model: "claude-sonnet-5" } as const;
const panel_reviewer = { provider: "anthropic", model: "claude-haiku-5" } as const;
const served = (route: PlanModel | undefined, session_id = "session-" + route?.model) => route && { ...route, session_id };
const plan = { step: "delivery", drafter, reviewer, verdict_cap: 20 };
type Batch = Extract<NextAction, { kind: "spawn_subagents" }>;

function panel(architecture: boolean, request: object = { ...plan, panel_reviewer }) {
  const base = selfCheckState(2, architecture, { planning_request: request as typeof plan });
  // The sections were drafted in the drafter's session, which the run's ledger kept.
  const sectionDraft = served(drafter, "session-drafted")!;
  const state = { ...base, model_receipts: base.sections.map(section =>
    ({ invocation_id: "section_generate_" + section.section_type, ...sectionDraft })) };
  const out = step({ state });
  if (out.action.kind !== "spawn_subagents") throw new Error(`Expected the judge panel, got ${out.action.kind}`);
  return { state: out.state, action: out.action };
}

function routesOf(action: Batch, claim: string) {
  return action.invocations.filter(item => claimIdsInJudgePrompt(item.prompt).includes(claim)).map(item => [item.model, item.model_route]);
}

function verdicts(action: Batch, receipt: (invocation: Batch["invocations"][number]) => unknown): ActionResult {
  return {
    kind: "subagent_batch_result", batch_id: action.batch_id,
    responses: action.invocations.map(item => ({
      invocation_id: item.invocation_id, model_receipt: receipt(item),
      raw_text: JSON.stringify(claimIdsInJudgePrompt(item.prompt).map(claim_id => ({
        claim_id, verdict: "PASS", rationale: "Checked.", caveats: [], confidence: 0.9,
      }))),
    })),
  };
}

describe("the judge panel of a planning run", () => {
  it("routes an architecture claim's two judges to the reviewer and the panel reviewer, and other claims to the reviewer", () => {
    const { action } = panel(true);
    expect(routesOf(action, "ARCH-HEXAGONAL")).toEqual(expect.arrayContaining([
      [reviewer.model, reviewer], [panel_reviewer.model, panel_reviewer],
    ]));
    expect(routesOf(action, "ARCH-HEXAGONAL")).toHaveLength(2);
    expect(routesOf(action, "FR-001")).toEqual([[reviewer.model, reviewer]]);
  });

  it("stops before judging an architecture claim twice without a panel reviewer", () => {
    const out = step({ state: selfCheckState(2, true, { planning_request: plan }) });
    expect(out.action).toEqual({
      kind: "failed", step: "self_check",
      reason: "architecture_panel_route_required: configure a second independent review model for the architecture panel.",
    });
    expect(out.state.current_step).toBe("complete");
  });

  it("needs no panel reviewer when no architecture claim is judged twice", () => {
    const { action } = panel(false, plan);
    expect(action.invocations.map(item => item.model_route)).toEqual(action.invocations.map(() => reviewer));
  });

  it("records every verdict of a run without a panel reviewer under the reviewer's model, not the configured judge model", () => {
    const { state, action } = panel(false, plan);
    expect(state.verify_budget?.judge_model ?? "haiku").not.toBe(reviewer.model);
    const out = step({ state, result: verdicts(action, item => served(item.model_route)), dispatched: action });
    const recorded = out.state.pending_completion?.verification?.judge_verdicts ?? [];
    expect(recorded.filter(v => v.judge.kind !== "rule").length).toBeGreaterThan(0);
    for (const v of recorded.filter(v => v.judge.kind !== "rule")) expect(v.model).toBe(reviewer.model);
  });

  it("keeps a run without a planning request on its configured judge models", () => {
    const out = step({ state: selfCheckState(2, true) });
    if (out.action.kind !== "spawn_subagents") throw new Error("Expected the judge panel");
    expect(out.action.invocations.some(item => item.model_route)).toBe(false);
    expect(new Set(out.action.invocations.map(item => item.model))).toEqual(new Set(["haiku", "sonnet"]));
  });

  it("reads the panel's verdicts when each judge answered under its route", () => {
    const { state, action } = panel(true);
    const out = step({ state, result: verdicts(action, item => served(item.model_route)), dispatched: action });
    expect(out.action.kind).not.toBe("failed");
    // The run's ledger keeps the earlier receipts and adds one per judge reply.
    expect(out.state.model_receipts!.map(({ reply_sha256: _, ...entry }) => entry)).toEqual([...state.model_receipts!,
      ...action.invocations.map(item => ({ invocation_id: item.invocation_id, ...served(item.model_route) }))]);
    expect(out.state.pending_completion?.verification?.judge_verdicts?.map(v => v.verdict)).toEqual(["PASS", "PASS", "PASS", "PASS"]);
  });

  it.each([
    ["no receipt", () => undefined, "receipt_missing"],
    ["a receipt without a session", (item: Batch["invocations"][number]) => item.model_route, "receipt_malformed"],
    ["the drafter's receipt", () => served(drafter), "route_mismatch"],
    ["the other judge's route", (item: Batch["invocations"][number]) =>
      served(item.model_route?.model === panel_reviewer.model ? reviewer : item.model_route), "route_mismatch"],
    ["the two judges' models in one session", (item: Batch["invocations"][number]) => served(item.model_route, "session-judges"),
      "session_shared"],
    ["a judge in the session of a section's drafter", (item: Batch["invocations"][number]) =>
      served(item.model_route, item.model_route?.model === panel_reviewer.model ? "session-drafted" : undefined), "session_shared"],
  ] as const)("stops the run on a verdict with %s, and names the cause", (_, receipt, cause) => {
    const { state, action } = panel(true);
    const out = step({ state, result: verdicts(action, receipt), dispatched: action });
    expect(out.action).toEqual({ kind: "failed", step: "self_check", reason: routeRefusedReason(cause) });
    expect(out.state.error_kinds.at(-1)).toBe("upstream_failure");
  });

  it("stops the run on verdicts without the saved dispatch", () => {
    const { state, action } = panel(true);
    expect(step({ state, result: verdicts(action, item => served(item.model_route)) }).action)
      .toEqual({ kind: "failed", step: "self_check", reason: routeRefusedReason("dispatch_missing") });
  });

  it.each([
    ["an extra judge", (action: Batch) => [...action.invocations, { ...action.invocations[0]!, invocation_id: "self_check_judge_extra" }]],
    ["a renamed judge", (action: Batch) => [{ ...action.invocations[0]!, invocation_id: "self_check_judge_other" }, ...action.invocations.slice(1)]],
  ])("refuses a saved panel with %s that the self-check did not dispatch", (_, invocations) => {
    const { state, action } = panel(true);
    const forged: Batch = { ...action, invocations: invocations(action) };
    const out = step({ state, result: verdicts(forged, item => served(item.model_route)), dispatched: forged });
    expect(out.action).toEqual({ kind: "failed", step: "self_check", reason: routeRefusedReason("route_mismatch") });
  });

  it("refuses a saved panel whose judges' routes were swapped, even when each answered under the route it names", () => {
    const { state, action } = panel(true);
    // Both routes are a judge's, so the role holds; the exact route of each invocation does not.
    const swap = (route: PlanModel | undefined) => route?.model === panel_reviewer.model ? reviewer : panel_reviewer;
    const forged: Batch = { ...action, invocations: action.invocations.map(item =>
      ({ ...item, model: swap(item.model_route).model, model_route: swap(item.model_route) })) };
    const out = step({ state, result: verdicts(forged, item => served(item.model_route)), dispatched: forged });
    expect(out.action).toEqual({ kind: "failed", step: "self_check", reason: routeRefusedReason("route_mismatch") });
  });

  it("reads a legacy run's verdicts without receipts", () => {
    const out = step({ state: selfCheckState(2, true) });
    if (out.action.kind !== "spawn_subagents") throw new Error("Expected the judge panel");
    const next = step({ state: out.state, result: verdicts(out.action, () => undefined) });
    expect(next.action.kind).not.toBe("failed");
  });

  // 28 FR claims judged once + 1 architecture claim judged twice = 30 verdicts.
  it.each([[30], [31]])("judges every claim of a planning run whose verdict cap is %i, never sampling", (verdict_cap) => {
    const state = selfCheckState(28, true, { planning_request: { ...plan, panel_reviewer, verdict_cap } });
    const out = step({ state: { ...state, semantic_review_requested: true as const } });
    if (out.action.kind !== "spawn_subagents") throw new Error(`Expected the judge panel, got ${JSON.stringify(out.action)}`);
    expect(out.state.verification_plan!.claim_ids).toHaveLength(30);
    expect(out.state.verification_plan!.sampled).toBe(false);
  });

  it("stops a planning run whose claims need more verdicts than its cap, naming both numbers", () => {
    const state = selfCheckState(28, true, { planning_request: { ...plan, panel_reviewer, verdict_cap: 29 } });
    const out = step({ state: { ...state, semantic_review_requested: true as const } });
    expect(out.action).toEqual({
      kind: "failed", step: "self_check",
      reason: "review_budget_exceeded: 30 judge verdicts exceed the configured cap of 29",
    });
  });

  it("requires a panel reviewer only for an architecture claim judged twice", () => {
    const budget = { judges_per_claim: 2, architecture_judges_per_claim: 1, invocation_cap: 20,
      judge_model: "haiku", judge_effort: "low" as const, diversity_models: ["haiku", "sonnet"] };
    const twice = step({ state: selfCheckState(2, false, { planning_request: plan, verify_budget: budget }) });
    expect(twice.action.kind).toBe("spawn_subagents");
    const base = selfCheckState(1, true, { planning_request: plan, verify_budget: budget });
    const twoArchitectureClaims = { ...base, sections: base.sections.map(section => section.section_type === "technical_specification"
      ? { ...section, content: section.content + "\nThe adapters follow ports and adapters." } : section) };
    const out = step({ state: twoArchitectureClaims });
    if (out.action.kind !== "spawn_subagents") throw new Error(`Expected the judge panel, got ${JSON.stringify(out.action)}`);
    const claims = out.action.invocations.flatMap(item => claimIdsInJudgePrompt(item.prompt)).filter(id => id.startsWith("ARCH-"));
    expect(new Set(claims).size).toBe(2);
  });
});
