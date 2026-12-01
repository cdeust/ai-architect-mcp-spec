/**
 * A planning run through `step()`: the runner routes every model action of
 * the run, refuses a reply whose receipt does not match the route the caller
 * dispatched, and the automatic Define gate drafts and reviews the plan
 * before it completes. The Define read keeps its own outcome; the run's
 * outcome carries the Plan review's reasons after it.
 *
 * Both routes come from one provider (owner decision of 2026-11-30): each
 * receipt names the served model and the host session, and a session serves
 * one model across the run.
 *
 * The MCP surface does not start a planning run or carry receipts yet, so
 * these tests drive the reducer directly.
 */
import { describe, expect, it } from "vitest";
import {
  makeCannedDispatcher, NextActionSchema, PipelineStateSchema, readDefineHandoff, readReviewedPlan, step, newPipelineState,
  type ActionResult, type NextAction, type PipelineState,
} from "../index.js";
import { refusedPlanRoute, ROUTE_REFUSED, routePlanAction, routeReceipts } from "../plan-routing.js";
import { reviewSemanticCoverage } from "../semantic-review.js";
import { REMEMBER_CORRELATION_ID } from "../handlers/finalize.js";
import { PLAN_DRAFT_REFUSED, PLAN_REVIEW_REFUSED } from "../reviewed-plan.js";
import type { PlanModel, PlanReceipt } from "../types/plan-review.js";

const drafter = { provider: "anthropic", model: "claude-opus-5-5" } as const;
const reviewer = { provider: "anthropic", model: "claude-sonnet-5" } as const;
/** An honest host answers each model in a session of its own. */
const served = (route: PlanModel, session_id = "session-" + route.model): PlanReceipt => ({ ...route, session_id });
const drafted = served(drafter);
const judged = served(reviewer);
const planning_request = { step: "delivery", drafter, reviewer };
const run_id = "run_plan_review";
type Batch = Extract<NextAction, { kind: "spawn_subagents" }>;

function gateState(): PipelineState {
  const sections = [
    ["requirements", "- FR-001: Keep the validated commit."],
    ["acceptance_criteria", "- AC-001: Verify the saved commit (FR-001)."],
    ["testing", "Replay AC-001 against the same commit."],
  ] as const;
  return {
    ...newPipelineState({ run_id, feature_description: "Verify the delivery", planning_request }),
    current_step: "implementation_gate",
    written_files: [`prd-output/${run_id}/01-prd.md`],
    sections: sections.map(([section_type, content]) => ({
      section_type, content, status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [],
      draft_receipt: drafted,
    })),
    pending_completion: {
      summary: "Self-check complete.",
      artifacts: [],
      outcome: { status: "passed", reasons: [] },
      verification: {
        claims_evaluated: 2, distribution_suspicious: false, total_subjective_claims: 0,
        distribution: { PASS: 2, FAIL: 0, INCONCLUSIVE: 0, "NEEDS-RUNTIME": 0, "SPEC-COMPLETE": 0 },
        judge_verdicts: ["FR-001", "AC-001"].map(claim_id => ({
          claim_id, judge: { kind: "genius", name: "dijkstra" }, verdict: "PASS",
          confidence: 0.9, rationale: "Synthetic evidence.", caveats: [],
        })),
      },
    },
  };
}

function reply(action: Batch, raw: unknown, model_receipt?: unknown): ActionResult {
  return {
    kind: "subagent_batch_result", batch_id: action.batch_id,
    responses: [{ invocation_id: action.invocations[0]!.invocation_id, raw_text: JSON.stringify(raw), model_receipt }],
  };
}

/** The scope review answered by the reviewing route, as the self-check leaves it. */
function scopeReviewed(): PipelineState {
  const state = gateState();
  const { action } = reviewSemanticCoverage(state, undefined);
  if (action?.kind !== "spawn_subagents") throw new Error("Expected the scope review");
  const clear = { status: "clear", citations: [] };
  return reviewSemanticCoverage(state, reply(action, { scope_creep: clear, missing_edge_case: clear }, judged)).state;
}

function batch(out: { action: NextAction }): Batch {
  if (out.action.kind !== "spawn_subagents") throw new Error(`Expected a model action, got ${out.action.kind}`);
  return out.action;
}

const proposal = {
  step: "delivery", objective: "Verify the saved commit.", verification: "Replay AC-001.", acceptance_ids: ["AC-001"],
};

function toReview() {
  const drafting = step({ state: scopeReviewed() });
  const draft = batch(drafting);
  const reviewing = step({ state: drafting.state, result: reply(draft, proposal, drafted), dispatched: draft });
  return { drafting, draft, reviewing, review: batch(reviewing) };
}

function complete(state: PipelineState) {
  const written = step({ state });
  if (written.action.kind !== "write_file") throw new Error("Expected the verification report");
  const recorded = step({ state: written.state, result: {
    kind: "file_written", path: written.action.path, bytes: Buffer.byteLength(written.action.content),
  } });
  expect(recorded.action).toMatchObject({ kind: "call_cortex_tool", correlation_id: REMEMBER_CORRELATION_ID });
  return { report: written.action.content, done: step({ state: recorded.state, result: {
    kind: "tool_result", correlation_id: REMEMBER_CORRELATION_ID, success: true,
  } }) };
}

describe("the automatic Define gate of a planning run", () => {
  it("drafts and reviews the plan under their routes, then completes with the reviewed plan", () => {
    const { draft, reviewing, review } = toReview();
    expect(draft).toMatchObject({ purpose: "draft", invocations: [{ model: drafter.model, model_route: drafter }] });
    expect(review).toMatchObject({ purpose: "judge", invocations: [{ model: reviewer.model, model_route: reviewer }] });
    const plan_sha256 = reviewing.state.planning!.proposal && JSON.parse(review.invocations[0]!.prompt.split("\n\n")[1]!).plan.plan_sha256;
    const verdict = { plan_sha256, status: "clear", findings: [] };
    const settled = step({ state: reviewing.state, result: reply(review, verdict, judged), dispatched: review });
    expect(settled.action.kind).toBe("write_file");
    if (settled.action.kind !== "write_file") return;
    expect(settled.action.content).toContain("## Independent Plan Review\n\nThe independently reviewed proposal is clear.\n");

    const { done } = complete(settled.state);
    expect(done.action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
    const define = readDefineHandoff(done.state, done.action);
    if (!("handoff" in define)) throw new Error("Expected the Define");
    expect(readReviewedPlan(done.state, define.handoff, "delivery")).toMatchObject({
      reviewed_plan: { plan_sha256, proposal, drafter: drafted, reviewer: judged, verdict },
    });
  });

  it("completes with the review's reasons after Define's, and Define stays readable", () => {
    const { reviewing, review } = toReview();
    const plan_sha256 = JSON.parse(review.invocations[0]!.prompt.split("\n\n")[1]!).plan.plan_sha256;
    const verdict = { plan_sha256, status: "needs_attention", findings: [{ acceptance_id: "AC-001", detail: "Which commit?" }] };
    const settled = step({ state: reviewing.state, result: reply(review, verdict, judged), dispatched: review });
    const reason = "plan_review: needs_attention AC-001: Which commit?";
    const { report, done } = complete(settled.state);
    expect(report).toContain(`## Independent Plan Review\n\n- ${reason}\n\n`);
    expect(report).not.toContain("The independently reviewed proposal is clear.");
    expect(done.action).toMatchObject({ kind: "done", outcome: { status: "needs_attention", reasons: [reason] } });
    const define = readDefineHandoff(done.state, done.action);
    expect(define).toHaveProperty("handoff.run_id", run_id);
    if (!("handoff" in define) || done.action.kind !== "done") throw new Error("Expected the Define");
    expect(readReviewedPlan(done.state, define.handoff, "delivery")).toHaveProperty("error.code", "plan_review_required");
    // The done action must report exactly Define's outcome with the review's reasons.
    for (const outcome of [
      { status: "passed" as const, reasons: [] },
      { status: "needs_attention" as const, reasons: [] },
      { status: "needs_attention" as const, reasons: [reason, "Another."] },
      undefined,
    ]) {
      expect(readDefineHandoff(done.state, { ...done.action, outcome })).toHaveProperty("error.code", "define_not_ready");
    }
    const failedDefine = { ...done.state, pending_completion: { ...done.state.pending_completion!,
      outcome: { status: "needs_attention" as const, reasons: [] } } };
    expect(readDefineHandoff(failedDefine, { ...done.action, outcome: { status: "needs_attention", reasons: [reason] } }))
      .toHaveProperty("error.code", "define_not_ready");
  });

  it("stops the plan when the reviewer's verdict is refused, and reports why", () => {
    const { reviewing, review } = toReview();
    const settled = step({ state: reviewing.state, result: reply(review, { status: "clear" }, judged), dispatched: review });
    const { report, done } = complete(settled.state);
    expect(report).toContain(`- ${PLAN_REVIEW_REFUSED}`);
    expect(done.action).toMatchObject({ outcome: { status: "needs_attention", reasons: [PLAN_REVIEW_REFUSED] } });
  });

  it("refuses a reply whose receipt names another route than the one dispatched", () => {
    const { draft, drafting } = toReview();
    for (const receipt of [undefined, judged, drafter, served({ ...drafter, model: "claude-haiku-5" }), { ...drafted, session_id: "" },
      served(drafter, judged.session_id)]) {
      const out = step({ state: drafting.state, result: reply(draft, proposal, receipt), dispatched: draft });
      expect(out.action).toEqual({
        kind: "failed", step: "implementation_gate",
        reason: "The authorized model route was unavailable or its receipt did not match. Check the configured account and quota.",
      });
      expect(out.action).toEqual({ kind: "failed", step: "implementation_gate", reason: ROUTE_REFUSED
      });
      expect(out.state.current_step).toBe("complete");
      expect(out.state.error_kinds.at(-1)).toBe("upstream_failure");
      expect(out.messages).toEqual([]);
    }
  });

  it("refuses the review in the drafter's session, whether or not the caller keeps the dispatch", () => {
    const { reviewing, review } = toReview();
    const plan_sha256 = JSON.parse(review.invocations[0]!.prompt.split("\n\n")[1]!).plan.plan_sha256;
    const verdict = { plan_sha256, status: "clear", findings: [] };
    const sameSession = reply(review, verdict, served(reviewer, drafted.session_id));
    expect(step({ state: reviewing.state, result: sameSession, dispatched: review }).action)
      .toEqual({ kind: "failed", step: "implementation_gate", reason: ROUTE_REFUSED });
    const unsaved = step({ state: reviewing.state, result: sameSession });
    expect(unsaved.state.planning?.error).toBe(PLAN_REVIEW_REFUSED);
    // Another session of the reviewer's model, from the drafter's provider, is read.
    const fresh = step({ state: reviewing.state, result: reply(review, verdict, served(reviewer, "session-fresh")), dispatched: review });
    expect(fresh.state.planning).toMatchObject({ verdict, review_receipt: served(reviewer, "session-fresh") });
  });

  it("judges the route only in a planning run", () => {
    const { draft, drafting } = toReview();
    const legacy = { ...drafting.state, planning_request: undefined };
    const out = step({ state: legacy, result: reply(draft, proposal, judged), dispatched: draft });
    expect(out.action.kind).not.toBe("failed");
  });
});

describe("routes of a planning run's model actions", () => {
  const invocation = { invocation_id: "a", subagent_type: "t", description: "d", prompt: "p", isolation: "none" as const };
  const panel = { provider: "anthropic", model: "claude-haiku-5" } as const;
  const state = newPipelineState({ run_id, feature_description: "Verify the delivery", planning_request });

  it("routes judges to the reviewer and every other model action to the drafter, unless already routed", () => {
    for (const purpose of ["draft", "review", "implement", "test", "pr", "probe"] as const) {
      expect(routePlanAction({ kind: "spawn_subagents", purpose, batch_id: "b", invocations: [{ ...invocation, model: "haiku" }] },
        planning_request)).toEqual({ kind: "spawn_subagents", purpose, batch_id: "b",
        invocations: [{ ...invocation, model: drafter.model, model_route: drafter }] });
    }
    const judged = routePlanAction({ kind: "spawn_subagents", purpose: "judge", batch_id: "b",
      invocations: [invocation, { ...invocation, invocation_id: "c", model_route: panel }] }, planning_request);
    expect(judged).toMatchObject({ invocations: [
      { invocation_id: "a", model: reviewer.model, model_route: reviewer },
      { invocation_id: "c", model: panel.model, model_route: panel },
    ] });
    const other: NextAction = { kind: "emit_message", message: "m", level: "info" };
    expect(routePlanAction(other, planning_request)).toBe(other);
  });

  const routed: Batch = { kind: "spawn_subagents", purpose: "judge", batch_id: "b", invocations: [
    { ...invocation, model_route: reviewer }, { ...invocation, invocation_id: "c", model_route: panel },
  ] };
  const answers = (...responses: Array<{ invocation_id: string; model_receipt?: unknown; error?: string }>): ActionResult =>
    ({ kind: "subagent_batch_result", batch_id: "b", responses: responses.map(r => ({ raw_text: "{}", ...r })) });
  const good = [{ invocation_id: "a", model_receipt: judged }, { invocation_id: "c", model_receipt: served(panel) }];

  it("accepts one matching reply per routed invocation, and returns its receipts", () => {
    expect(refusedPlanRoute(state, routed, answers(...good))).toBe(false);
    expect(refusedPlanRoute(state, routed, answers(good[1]!, good[0]!))).toBe(false);
    expect(routeReceipts(state, routed, answers(good[1]!, good[0]!))).toEqual([judged, served(panel)]);
  });

  it("refuses a session that served another model earlier in the run, and accepts one that served the same model", () => {
    const sections = [{ section_type: "overview" as const, status: "passed" as const, attempt: 1, violation_count: 0,
      last_violations: [], attempt_log: [], draft_receipt: drafted }];
    const kept = [
      { sections }, { judge_receipts: [served(drafter)] }, { semantic_review: { digest: "a".repeat(64), reviewer: drafted } },
      { planning: { input_sha256: "a".repeat(64), draft_receipt: drafted } },
      { planning: { input_sha256: "a".repeat(64), review_receipt: drafted } },
    ];
    for (const change of kept) {
      const earlier = { ...state, ...change };
      expect(refusedPlanRoute(earlier, routed, answers(good[0]!, { invocation_id: "c", model_receipt: served(panel, drafted.session_id) })))
        .toBe(true);
      expect(refusedPlanRoute(earlier, routed, answers(...good))).toBe(false);
    }
    const reviewed = { ...state, judge_receipts: [judged] };
    expect(refusedPlanRoute(reviewed, routed, answers(...good))).toBe(false);
  });

  it.each([
    ["a missing reply", answers(good[0]!)],
    ["an extra reply", answers(...good, { invocation_id: "z", model_receipt: reviewer })],
    ["two replies to one invocation", answers(good[0]!, good[0]!)],
    ["a reply with an error", answers(good[0]!, { ...good[1]!, error: "quota" })],
    ["a reply without a receipt", answers(good[0]!, { invocation_id: "c" })],
    ["a receipt without a session", answers(good[0]!, { invocation_id: "c", model_receipt: panel })],
    ["a reply from the other judge's route", answers(good[0]!, { invocation_id: "c", model_receipt: judged })],
    ["two judges' models in one session", answers(good[0]!, { invocation_id: "c", model_receipt: served(panel, judged.session_id) })],
  ])("refuses %s", (_, result) => {
    expect(refusedPlanRoute(state, routed, result)).toBe(true);
    expect(routeReceipts(state, routed, result)).toBe("refused");
  });

  it("refuses a routed batch with an unrouted invocation, and judges nothing else", () => {
    const partial: Batch = { ...routed, invocations: [routed.invocations[0]!, { ...invocation, invocation_id: "u" }] };
    expect(refusedPlanRoute(state, partial, answers(good[0]!))).toBe(true);
    const unrouted: Batch = { ...routed, invocations: [invocation] };
    expect(refusedPlanRoute(state, unrouted, answers({ invocation_id: "a" }))).toBe(false);
    // Nothing judged returns no receipt: the caller keeps none.
    for (const [dispatched, result] of [
      [unrouted, answers({ invocation_id: "a" })], [routed, { ...answers(), batch_id: "other" }],
      [routed, { kind: "file_written", path: "p", bytes: 0 }], [routed, undefined], [null, answers(...good)],
      [undefined, answers(...good)], [{ kind: "emit_message", message: "m", level: "info" }, answers(...good)],
    ] as Array<[NextAction | null | undefined, ActionResult | undefined]>) {
      expect(routeReceipts(state, dispatched, result)).toEqual([]);
    }
    expect(refusedPlanRoute(state, routed, { ...answers(), batch_id: "other" })).toBe(false);
    expect(refusedPlanRoute(state, routed, { kind: "file_written", path: "p", bytes: 0 })).toBe(false);
    expect(refusedPlanRoute(state, routed, undefined)).toBe(false);
    expect(refusedPlanRoute(state, null, answers(...good))).toBe(false);
    expect(refusedPlanRoute(state, undefined, answers(...good))).toBe(false);
    expect(refusedPlanRoute(state, { kind: "emit_message", message: "m", level: "info" }, answers(...good))).toBe(false);
  });
});

/**
 * A whole tiny planning run under the canned host, which answers each model
 * action with the receipt `receipt` gives it. The Define drafts and the two
 * Plan replies are written here; the scope review answers clear.
 */
type Receipt = (action: Batch, invocation: Batch["invocations"][number]) => unknown;

function run(planning: typeof planning_request | undefined, receipt: Receipt, keepsDispatch = true,
  alter: (result: ActionResult, action: Batch) => ActionResult = result => result) {
  const canned = makeCannedDispatcher({ freeform_answer: "ok", graph_path: "/tmp/plan-review-run/graph" });
  const drafts: Record<string, string> = {
    section_generate_requirements: "- FR-001: Keep the validated commit.",
    section_generate_acceptance_criteria: "- AC-001: Verify the saved commit (FR-001).",
    section_generate_testing: "Replay AC-001 against the same commit.",
  };
  let state = newPipelineState({ run_id, feature_description: "Add OAuth login to the web app", skip_preflight: true,
    request_size: "tiny", semantic_review: true, ...(planning ? { planning_request: planning } : {}) });
  let result: ActionResult | undefined;
  let dispatched: NextAction | null = null;
  const actions: NextAction[] = [];
  for (let i = 0; i < 100; i++) {
    const out = step(keepsDispatch ? { state, result, dispatched } : { state, result });
    state = out.state;
    actions.push(out.action);
    if (out.action.kind === "done" || out.action.kind === "failed") return { state, actions, last: out.action };
    dispatched = out.action;
    result = answer(out.action, canned, drafts);
    if (result?.kind === "subagent_batch_result" && out.action.kind === "spawn_subagents") {
      const sent = out.action.invocations;
      result = { ...result, responses: result.responses.map(r => {
        const invocation = sent.find(item => item.invocation_id === r.invocation_id)!;
        return { ...r, model_receipt: receipt(out.action as Batch, invocation) };
      }) };
      result = alter(result, out.action);
    }
  }
  throw new Error("The run did not finish");
}

function answer(action: NextAction, canned: ReturnType<typeof makeCannedDispatcher>, drafts: Record<string, string>): ActionResult | undefined {
  if (action.kind !== "spawn_subagents") return canned(action);
  const text = (raw_text: string) => ({ kind: "subagent_batch_result" as const, batch_id: action.batch_id,
    responses: [{ invocation_id: action.invocations[0]!.invocation_id, raw_text }] });
  if (drafts[action.batch_id]) return text(drafts[action.batch_id]!);
  if (action.batch_id.startsWith("self_check_scope_coverage_")) {
    const clear = { status: "clear", citations: [] };
    return text(JSON.stringify({ scope_creep: clear, missing_edge_case: clear }));
  }
  if (action.batch_id.startsWith("spec_plan_")) {
    const data = JSON.parse(action.invocations[0]!.prompt.split("\n\n").slice(1).join("\n\n"));
    return text(JSON.stringify(action.purpose === "draft"
      ? { step: "delivery", objective: "Verify the commit.", verification: "Replay it.", acceptance_ids: ["AC-001"] }
      : { plan_sha256: data.plan.plan_sha256, status: "clear", findings: [] }));
  }
  return canned(action);
}

describe("a whole planning run", () => {
  const honest: Receipt = (_, invocation) => invocation.model_route && served(invocation.model_route);

  it("routes every model action, drafts and reviews the plan, and completes with it", () => {
    const { state, actions, last } = run(planning_request, honest);
    expect(last).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
    const models = actions.filter((a): a is Batch => a.kind === "spawn_subagents");
    for (const action of models) {
      const route = action.purpose === "judge" ? reviewer : drafter;
      expect(action.invocations.map(item => [item.model, item.model_route])).toEqual(action.invocations.map(() => [route.model, route]));
    }
    expect(models.map(a => a.batch_id).filter(id => id.startsWith("spec_plan_")).map(id => id.split("_")[2]))
      .toEqual(["draft", "review"]);
    const passed = state.sections.filter(section => section.status === "passed");
    expect(passed.map(section => section.draft_receipt)).toEqual(passed.map(() => drafted));
    expect(passed.length).toBeGreaterThan(0);
    expect(state.semantic_review?.reviewer).toEqual(judged);
    expect(state.judge_receipts?.length).toBeGreaterThan(0);
    expect(state.judge_receipts).toEqual(state.judge_receipts!.map(() => judged));
    const define = readDefineHandoff(state, last);
    if (!("handoff" in define)) throw new Error("Expected the Define");
    expect(readReviewedPlan(state, define.handoff, "delivery")).toMatchObject({ reviewed_plan: { drafter: drafted, reviewer: judged } });
  });

  it("leaves every action of a run without a planning request as it was", () => {
    const { state, actions, last } = run(undefined, () => judged);
    expect(last).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(state).not.toHaveProperty("judge_receipts");
    const planned = run(planning_request, honest).actions;
    const strip = (action: NextAction) => action.kind === "spawn_subagents"
      ? { ...action, batch_id: action.batch_id.replace(/_[a-f0-9]{64}$/, ""), invocations: action.invocations.map(
        ({ model_route: _route, model: _model, prompt: _prompt, invocation_id, ...rest }) => ({ ...rest, invocation_id: invocation_id.replace(/_[a-f0-9]{64}$/, "") })) }
      : action.kind === "write_file" || action.kind === "done" ? action.kind : action;
    expect(actions.some(a => a.kind === "spawn_subagents" && a.invocations.some(item => item.model_route))).toBe(false);
    expect(actions.map(strip)).toEqual(planned.filter(a => !(a.kind === "spawn_subagents" && a.batch_id.startsWith("spec_plan_"))).map(strip));
  });

  it.each([
    ["a section draft", "draft", "section_generate_"],
    ["the scope review", "judge", "self_check_scope_coverage_"],
    ["the judge panel", "judge", "self_check_verify"],
    ["the Plan draft", "draft", "spec_plan_draft_"],
    ["the Plan review", "judge", "spec_plan_review_"],
  ])("stops the run when %s is answered under another route", (_, purpose, prefix) => {
    const swapped: Receipt = (action, invocation) =>
      action.batch_id.startsWith(prefix) ? served(purpose === "judge" ? drafter : reviewer) : honest(action, invocation);
    const { last } = run(planning_request, swapped);
    expect(last).toMatchObject({ kind: "failed", reason: expect.stringContaining("receipt did not match") });
  });

  it.each([
    ["a section draft", "draft", "section_generate_", "The section lacks a receipt from the configured drafting model"],
    ["the scope review", "judge", "self_check_scope_coverage_", "semantic_review: current, complete scope and edge-case evidence is required"],
    ["the judge panel", "judge", "self_check_verify", ROUTE_REFUSED],
    ["the Plan draft", "draft", "spec_plan_draft_", PLAN_DRAFT_REFUSED],
    ["the Plan review", "judge", "spec_plan_review_", PLAN_REVIEW_REFUSED],
  ])("refuses %s answered under another route even when the caller keeps no dispatch", (_, purpose, prefix, reason) => {
    const swapped: Receipt = (action, invocation) =>
      action.batch_id.startsWith(prefix) ? served(purpose === "judge" ? drafter : reviewer) : honest(action, invocation);
    const { state, last } = run(planning_request, swapped, false);
    expect(last.kind === "done" ? last.outcome?.status : last.kind).not.toBe("passed");
    expect(JSON.stringify(state)).toContain(reason);
  });

  it.each([
    ["the scope review", "self_check_scope_coverage_", "semantic_review: current, complete scope and edge-case evidence is required"],
    ["the judge panel", "self_check_verify", ROUTE_REFUSED],
    ["the Plan review", "spec_plan_review_", PLAN_REVIEW_REFUSED],
  ])("refuses %s answered in the drafter's session even when the caller keeps no dispatch", (_, prefix, reason) => {
    const sameSession: Receipt = (action, invocation) =>
      action.batch_id.startsWith(prefix) ? served(invocation.model_route!, drafted.session_id) : honest(action, invocation);
    const { state, last } = run(planning_request, sameSession, false);
    expect(last.kind === "done" ? last.outcome?.status : last.kind).not.toBe("passed");
    expect(JSON.stringify(state)).toContain(reason);
  });

  it.each([["section_generate_"], ["spec_plan_draft_"]])("refuses a draft by %s in a reviewer's session", prefix => {
    const sameSession: Receipt = (action, invocation) =>
      action.batch_id.startsWith(prefix) ? served(drafter, judged.session_id) : honest(action, invocation);
    const { last } = run(planning_request, sameSession);
    expect(last.kind === "done" ? last.outcome?.status : last.kind).not.toBe("passed");
  });

  it("completes when every reply of a role comes from a new session", () => {
    let count = 0;
    const fresh: Receipt = (_, invocation) => invocation.model_route && served(invocation.model_route, "session-" + count++);
    expect(run(planning_request, fresh).last).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
  });

  it("refuses a section draft batch that carries more than its one reply", () => {
    const doubled = (result: ActionResult, action: Batch) => result.kind === "subagent_batch_result" &&
      action.batch_id === "section_generate_overview"
      ? { ...result, responses: [{ ...result.responses[0]!, invocation_id: "extra", raw_text: "Another draft." }, ...result.responses] } : result;
    const { state, last } = run(planning_request, honest, false, doubled);
    expect(state.sections.find(section => section.section_type === "overview")).toMatchObject({ status: "failed" });
    expect(JSON.stringify(state)).toContain("The section lacks a receipt from the configured drafting model");
    expect(last.kind === "done" ? last.outcome?.status : last.kind).not.toBe("passed");
    // A run without a planning request reads its own reply among others, as before.
    const legacy = run(undefined, () => undefined, false, doubled);
    expect(legacy.state.sections.find(section => section.section_type === "overview")).toMatchObject({ status: "passed" });
    expect(legacy.state.sections.find(section => section.section_type === "overview")?.content).not.toBe("Another draft.");
    expect(legacy.state.sections.every(section => section.draft_receipt === undefined)).toBe(true);
  });

  const overview = (change: object) => (result: ActionResult, action: Batch) =>
    result.kind === "subagent_batch_result" && action.batch_id === "section_generate_overview"
      ? { ...result, responses: [{ ...result.responses[0]!, ...change }] } : result;

  it.each([
    ["answers another invocation", { invocation_id: "other" }, "The section lacks a receipt from the configured drafting model", true],
    ["answers another invocation", { invocation_id: "other" }, "Subagent returned empty draft", false],
    ["has no text", { raw_text: undefined }, "Subagent returned empty draft", true],
    ["has only blanks", { raw_text: " \n " }, "Subagent returned empty draft", false],
    ["reports an error", { error: "quota" }, "Subagent returned empty draft", false],
  ])("fails a section whose single reply %s (planning run: %#)", (_, change, reason, planning) => {
    const { state } = run(planning ? planning_request : undefined, honest, false, overview(change));
    expect(state.sections.find(section => section.section_type === "overview")).toMatchObject({ status: "failed" });
    expect(JSON.stringify(state.errors)).toContain(reason);
  });

  it("writes no Plan review section in a run without a planning request", () => {
    const { actions } = run(undefined, () => undefined);
    const report = actions.find((a): a is Extract<NextAction, { kind: "write_file" }> =>
      a.kind === "write_file" && a.content.includes("## Section Statuses & Violations"))!;
    const lines = report.content.split("\n");
    expect(lines[lines.indexOf("## Section Statuses & Violations") - 1]).toBe("");
    expect(lines[lines.indexOf("## Section Statuses & Violations") - 2]).not.toBe("");
    expect(report.content).not.toContain("Independent Plan Review");
  });
});

describe("the saved dispatch of a planning run", () => {
  it("reads a Plan reply only when the dispatch the caller saved is the one derived", () => {
    const { draft, drafting } = toReview();
    const other = { ...draft, invocations: [{ ...draft.invocations[0]!, model: "other" }] };
    const out = step({ state: drafting.state, result: reply(draft, proposal, drafted), dispatched: other });
    expect(out.action).toEqual(draft);
  });

  it("keeps the routes when a routed action is saved and read back", () => {
    const { draft } = toReview();
    expect(NextActionSchema.parse(draft)).toEqual(draft);
  });

  it("keeps the planning state when a checkpoint is saved and read back", () => {
    const { reviewing } = toReview();
    expect(PipelineStateSchema.parse(reviewing.state)).toEqual(reviewing.state);
  });

  it("refuses a Define read of a planning run whose retained outcome is gone", () => {
    const { reviewing, review } = toReview();
    const plan_sha256 = JSON.parse(review.invocations[0]!.prompt.split("\n\n")[1]!).plan.plan_sha256;
    const settled = step({ state: reviewing.state, result: reply(review, { plan_sha256, status: "clear", findings: [] }, judged), dispatched: review });
    const { done } = complete(settled.state);
    expect(readDefineHandoff(done.state, done.action)).toHaveProperty("handoff");
    const pending = done.state.pending_completion!;
    for (const pending_completion of [null, { ...pending, outcome: undefined }]) {
      expect(readDefineHandoff({ ...done.state, pending_completion }, done.action)).toHaveProperty("error.code", "define_not_ready");
    }
  });
});
