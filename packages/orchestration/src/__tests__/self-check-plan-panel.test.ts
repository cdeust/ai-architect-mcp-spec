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
import { ROUTE_REFUSED } from "../plan-routing.js";
import type { PlanModel } from "../types/plan-review.js";
import { selfCheckState } from "./verify-budget-fixture.js";

const drafter = { provider: "openai", model: "gpt-astra" } as const;
const reviewer = { provider: "google", model: "gemini-argon" } as const;
const panel_reviewer = { provider: "anthropic", model: "claude-panel" } as const;
const plan = { step: "delivery", drafter, reviewer };
type Batch = Extract<NextAction, { kind: "spawn_subagents" }>;

function panel(architecture: boolean, request: object = { ...plan, panel_reviewer }) {
  const state = selfCheckState(2, architecture, { planning_request: request as typeof plan });
  const out = step({ state });
  if (out.action.kind !== "spawn_subagents") throw new Error(`Expected the judge panel, got ${out.action.kind}`);
  return { state: out.state, action: out.action };
}

function routesOf(action: Batch, claim: string) {
  return action.invocations.filter(item => claimIdsInJudgePrompt(item.prompt).includes(claim)).map(item => [item.model, item.model_route]);
}

function verdicts(action: Batch, receipt: (invocation: Batch["invocations"][number]) => PlanModel | undefined): ActionResult {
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

  it("keeps a run without a planning request on its configured judge models", () => {
    const out = step({ state: selfCheckState(2, true) });
    if (out.action.kind !== "spawn_subagents") throw new Error("Expected the judge panel");
    expect(out.action.invocations.some(item => item.model_route)).toBe(false);
    expect(new Set(out.action.invocations.map(item => item.model))).toEqual(new Set(["haiku", "sonnet"]));
  });

  it("reads the panel's verdicts when each judge answered under its route", () => {
    const { state, action } = panel(true);
    const out = step({ state, result: verdicts(action, item => item.model_route) });
    expect(out.action.kind).not.toBe("failed");
    expect(out.state.pending_completion?.verification?.judge_verdicts?.map(v => v.verdict)).toEqual(["PASS", "PASS", "PASS", "PASS"]);
  });

  it.each([
    ["no receipt", () => undefined],
    ["the drafter's receipt", () => drafter],
    ["the other judge's route", (item: Batch["invocations"][number]) =>
      item.model_route?.model === panel_reviewer.model ? reviewer : item.model_route],
  ])("stops the run on a verdict with %s, without the saved dispatch", (_, receipt) => {
    const { state, action } = panel(true);
    const out = step({ state, result: verdicts(action, receipt) });
    expect(out.action).toEqual({ kind: "failed", step: "self_check", reason: ROUTE_REFUSED });
    expect(out.state.error_kinds.at(-1)).toBe("upstream_failure");
  });

  it("reads a legacy run's verdicts without receipts", () => {
    const out = step({ state: selfCheckState(2, true) });
    if (out.action.kind !== "spawn_subagents") throw new Error("Expected the judge panel");
    const next = step({ state: out.state, result: verdicts(out.action, () => undefined) });
    expect(next.action.kind).not.toBe("failed");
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
