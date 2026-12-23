import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cannedInvoke } from "../real-run/canned-ports.js";
import { parseClaudeResult } from "../real-run/claude-result.js";
import { evaluateArm, evaluateSuite, type PassCriteria } from "../real-run/eval-gate.js";
import { parsePlan } from "../real-run/plan-file.js";
import { observedReceipt, runBench } from "../real-run/run-bench.js";
import { finishRecord } from "../real-run/run-record.js";
import { makeCannedDispatcher, newPipelineState, step, type ActionResult, type NextAction } from "@prd-gen/orchestration";
import type { Invocation, Row, RunRecord } from "../real-run/types.js";
import { harness, tempDirectory } from "./real-run-cli-harness.js";

// A case that computes much, in this process, waits for nothing outside it: Vitest's default of 5 s cannot end it and
// would only read how fast the host is (docs/design/no-admitted-failure.md).
const NO_CLOCK = 0;

function loadPromptEvalsPlan() {
  return JSON.parse(readFileSync(new URL("../../real-run/plans/prompt-evals.json", import.meta.url), "utf8"));
}

function passingRecord(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    measurement_scope: "test",
    rows: [],
    section_content: { count: 2, total_characters: 100, min_characters: 40, has_duplicates: false },
    sections: [
      { section_type: "overview", status: "passed", attempt: 1, violation_count: 0, content: "## overview\n\nSummary." },
      { section_type: "requirements", status: "passed", attempt: 1, violation_count: 0, content: "## requirements\n\n- FR-001: Auth." },
    ],
    totals: {
      invocations: 2, errors: 0, unmetered_calls: 0,
      input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0,
      duration_ms: 1, cost_usd: 0,
    },
    per_purpose: {},
    batches: 1,
    steps: 5,
    wall_time_ms: 10,
    terminal: { kind: "done", summary: "ok", artifacts: [], outcome: { status: "passed", reasons: [] } },
    quality: {
      outcome: { status: "passed", reasons: [] },
      hard_output_score: 0.9,
      distribution: null,
    },
    planning_eval: {
      define_review_invoked: true,
      define_review_clear: true,
      plan_draft_invoked: true,
      plan_review_invoked: true,
      plan_review_clear: true,
    },
    ...overrides,
  };
}

describe("prompt-evals harness and pass-rate gate", () => {
  // spec-slice: model-evals (docs/diagrams/spec-slice.json: this test proves the capability)
  it("evaluates PRD and planning runs (Define review, Plan drafter and reviewer) against pass criteria and gates on pass rate", async () => {
    // 1. Committed eval plan parses cleanly and rejects invalid planning/threshold configs.
    const raw = loadPromptEvalsPlan();
    const arms = parsePlan(raw);
    expect(arms.map(a => a.name)).toEqual(["prd-standard", "planning-define-and-plan"]);
    expect(arms[0].plan.min_pass_rate).toBe(1);
    expect(arms[1].plan.planning).toMatchObject({
      step: "delivery",
      drafter: { provider: "anthropic", model: "claude-sonnet-4-6" },
      reviewer: { provider: "anthropic", model: "claude-opus-4-6" },
    });

    const sameModel = structuredClone(raw);
    sameModel.arms[1].planning.reviewer.model = sameModel.arms[1].planning.drafter.model;
    expect(() => parsePlan(sameModel)).toThrow(/distinct models/);

    const badPassRate = structuredClone(raw);
    badPassRate.min_pass_rate = 1.5;
    expect(() => parsePlan(badPassRate)).toThrow(/min_pass_rate/);

    const negativePassRate = structuredClone(raw);
    negativePassRate.min_pass_rate = -0.1;
    expect(() => parsePlan(negativePassRate)).toThrow(/min_pass_rate/);

    const needsAttentionPlan = structuredClone(raw);
    needsAttentionPlan.arms[0].pass_criteria.expected_outcome = "needs_attention";
    expect(parsePlan(needsAttentionPlan)[0].plan.pass_criteria?.expected_outcome).toBe("needs_attention");
    needsAttentionPlan.arms[0].pass_criteria.expected_outcome = "";
    expect(() => parsePlan(needsAttentionPlan)).toThrow(/expected_outcome/);

    // 2. Dry-run executes both PRD and full planning runs (Define review + Plan drafter + Plan reviewer).
    const prdRecord = await runBench(arms[0].plan, { invoke: cannedInvoke, clock: () => 0, record: () => {} });
    expect(prdRecord.planning_eval).toBeUndefined();
    expect(evaluateArm(prdRecord, arms[0].plan.pass_criteria!)).toEqual({ passed: true, failures: [] });

    // 2b. Negative discriminator: heading-only Overview draft exports no body, so require_non_empty_sections fails.
    const headingOnlyOverview = await runBench(arms[0].plan, {
      clock: () => 0,
      record: () => {},
      invoke: async (inv, settings, row) => {
        if (inv.invocation_id === "section_generate_overview") {
          return { ...(await cannedInvoke(inv, settings, row)), text: "## Overview" };
        }
        return cannedInvoke(inv, settings, row);
      },
    });
    const headingOnlyEval = evaluateArm(headingOnlyOverview, arms[0].plan.pass_criteria!);
    expect(headingOnlyEval.passed).toBe(false);
    expect(headingOnlyEval.failures).toContain("exported sections are missing or empty");

    const planningRecord = await runBench(arms[1].plan, { invoke: cannedInvoke, clock: () => 0, record: () => {} });
    expect(planningRecord.planning_eval).toEqual({
      define_review_invoked: true,
      define_review_clear: true,
      plan_draft_invoked: true,
      plan_review_invoked: true,
      plan_review_clear: true,
    });
    expect(evaluateArm(planningRecord, arms[1].plan.pass_criteria!)).toEqual({ passed: true, failures: [] });

    // 3. Negative discriminator: when the Plan reviewer refuses a plan, the planning eval fails closed.
    const refusedPlanRecord = await runBench(arms[1].plan, {
      clock: () => 0,
      record: () => {},
      invoke: async (inv, settings, row) => {
        if (row.batch_id.startsWith("spec_plan_review_")) {
          const data = JSON.parse(inv.prompt.slice(inv.prompt.indexOf("\n\n") + 2)) as { plan: { plan_sha256: string } };
          return {
            ...(await cannedInvoke(inv, settings, row)),
            text: JSON.stringify({
              plan_sha256: data.plan.plan_sha256,
              status: "blocked",
              findings: [{ acceptance_id: "AC-001", detail: "Missing verification step for OAuth callback." }],
            }),
          };
        }
        return cannedInvoke(inv, settings, row);
      },
    });
    expect(refusedPlanRecord.planning_eval).toEqual({
      define_review_invoked: true,
      define_review_clear: true,
      plan_draft_invoked: true,
      plan_review_invoked: true,
      plan_review_clear: false,
    });
    const refusedEval = evaluateArm(refusedPlanRecord, arms[1].plan.pass_criteria!);
    expect(refusedEval.passed).toBe(false);
    expect(refusedEval.failures).toContain("outcome is needs_attention, expected passed");
    expect(refusedEval.failures).toContain("Independent Plan review did not yield a clear reviewed plan");

    // 4. Negative discriminator: when Define scope review flags scope creep, define_review_clear is false.
    const scopeCreepRecord = await runBench(arms[1].plan, {
      clock: () => 0,
      record: () => {},
      invoke: async (inv, settings, row) => {
        if (row.batch_id.startsWith("self_check_scope_coverage_")) {
          return {
            ...(await cannedInvoke(inv, settings, row)),
            text: JSON.stringify({
              scope_creep: {
                status: "finding",
                citations: [
                  { source_id: "answer-0", quote: "one identity provider, Google" },
                  { source_id: "section-1", quote: "The system supports OAuth login via Google and GitHub." },
                ],
              },
              missing_edge_case: { status: "clear", citations: [] },
            }),
          };
        }
        return cannedInvoke(inv, settings, row);
      },
    });
    expect(scopeCreepRecord.planning_eval?.define_review_invoked).toBe(true);
    expect(scopeCreepRecord.planning_eval?.define_review_clear).toBe(false);
    expect(scopeCreepRecord.planning_eval?.plan_review_clear).toBe(false);
    // The finding is asked as a repair question, as a judge's refusal is; this plan registers no answer to it.
    expect(scopeCreepRecord.terminal).toEqual({
      kind: "stopped", reason: expect.stringMatching(/^unregistered question: define_finding_[a-f0-9]{64}$/),
    });
    expect(scopeCreepRecord.quality.outcome).toBeNull();
    expect(evaluateArm(scopeCreepRecord, arms[1].plan.pass_criteria!).passed).toBe(false);

    // 5. Suite pass-rate gate computes exact rate and fails closed on empty or below-threshold suites.
    expect(evaluateSuite([], 0)).toEqual({
      passed: 0, total: 0, pass_rate: 0, min_pass_rate: 0, gate_passed: false, arms: [],
    });
    const half = evaluateSuite([
      { name: "prd", evaluation: { passed: true, failures: [] } },
      { name: "plan", evaluation: refusedEval },
    ], 0.5);
    expect(half.passed).toBe(1);
    expect(half.total).toBe(2);
    expect(half.pass_rate).toBe(0.5);
    expect(half.gate_passed).toBe(true);
    expect(evaluateSuite(half.arms, 0.8).gate_passed).toBe(false);
  }, NO_CLOCK);

  it("enforces every PassCriteria failure mode deterministically", () => {
    const strict: PassCriteria = {
      expected_outcome: "passed",
      min_hard_output_score: 0.8,
      require_non_empty_sections: true,
      require_no_duplicate_sections: true,
      require_define_review: true,
      require_reviewed_plan: true,
    };

    expect(evaluateArm(passingRecord(), strict)).toEqual({ passed: true, failures: [] });
    expect(evaluateArm(passingRecord({ quality: { outcome: { status: "passed", reasons: [] }, hard_output_score: 0.8, distribution: null } }), strict).passed).toBe(true);
    // When min_hard_output_score is omitted, a null score does not fail; when set to 0, null still fails.
    expect(evaluateArm(passingRecord({
      quality: { outcome: { status: "passed", reasons: [] }, hard_output_score: null, distribution: null },
    }), { expected_outcome: "passed" })).toEqual({ passed: true, failures: [] });
    expect(evaluateArm(passingRecord({
      quality: { outcome: { status: "passed", reasons: [] }, hard_output_score: null, distribution: null },
    }), { min_hard_output_score: 0 })).toEqual({
      passed: false,
      failures: ["hard_output_score is null, below 0"],
    });

    expect(evaluateArm(passingRecord({ terminal: { kind: "stopped", reason: "max_steps" } }), strict).failures)
      .toContain("terminal kind is stopped, expected done");

    expect(evaluateArm(passingRecord({
      totals: { ...passingRecord().totals, errors: 2 },
    }), strict).failures).toContain("2 invocation error(s)");

    expect(evaluateArm(passingRecord({
      quality: { outcome: null, hard_output_score: null, distribution: null },
    }), strict).failures).toEqual([
      "outcome is none, expected passed",
      "hard_output_score is null, below 0.8",
    ]);

    expect(evaluateArm(passingRecord({
      quality: { outcome: { status: "passed", reasons: [] }, hard_output_score: 0.79, distribution: null },
    }), strict).failures).toEqual(["hard_output_score is 0.79, below 0.8"]);

    expect(evaluateArm(passingRecord({ sections: [] }), strict).failures)
      .toEqual(["exported sections are missing or empty"]);

    expect(evaluateArm(passingRecord({
      sections: [
        { section_type: "overview", status: "passed", attempt: 1, violation_count: 0, content: "## overview\n\nSummary." },
        { section_type: "requirements", status: "failed", attempt: 3, violation_count: 1, content: "## requirements\n\nNonempty failed draft." },
      ],
    }), { min_hard_output_score: 0.8, require_non_empty_sections: true }).failures)
      .toEqual(["exported sections are missing or empty"]);

    expect(evaluateArm(passingRecord({
      sections: [
        { section_type: "overview", status: "passed", attempt: 1, violation_count: 0, content: "   \n\t  " },
      ],
    }), strict).failures).toEqual(["exported sections are missing or empty"]);

    expect(evaluateArm(passingRecord({
      sections: [
        { section_type: "overview", status: "passed", attempt: 1, violation_count: 0, content: "## Overview" },
      ],
    }), strict).failures).toEqual(["exported sections are missing or empty"]);

    expect(evaluateArm(passingRecord({
      sections: [
        { section_type: "overview", status: "passed", attempt: 1, violation_count: 0, content: null },
      ],
      section_content: { count: 2, total_characters: 10, min_characters: 0, has_duplicates: true },
    }), strict).failures).toEqual([
      "exported sections are missing or empty",
      "exported sections contain duplicate content",
    ]);

    expect(evaluateArm(passingRecord({ planning_eval: undefined }), strict).failures).toEqual([
      "Define scope/edge-case review was not invoked",
      "Plan drafter and reviewer were not both invoked",
    ]);

    expect(evaluateArm(passingRecord({
      planning_eval: {
        define_review_invoked: true,
        define_review_clear: false,
        plan_draft_invoked: true,
        plan_review_invoked: false,
        plan_review_clear: false,
      },
    }), strict).failures).toEqual([
      "Define scope/edge-case review was not clear",
      "Plan drafter and reviewer were not both invoked",
    ]);
  });

  it("runs prompt-evals.json through runCli --dry-run, reports the Eval gate, and exits 1 when criteria fail", async () => {
    const out = await tempDirectory("prompt-evals-cli-");
    try {
      const passDir = join(out, "pass");
      const ok = await harness({}).run("--dry-run", "--plan", "real-run/plans/prompt-evals.json", "--out", passDir);
      expect(ok.status, ok.stderr).toBe(0);
      expect(ok.stdout).toContain("Eval gate: PASS (2/2, 100.0% >= 100.0%)");
      const summary = readFileSync(join(passDir, "summary.md"), "utf8");
      expect(summary).toContain("\n\n## Eval gate\n\nEval gate: PASS (2/2, 100.0% >= 100.0%)\n");
      expect(summary).not.toContain("eval criteria failed");

      // Failing multiple criteria via custom loadArms: CLI reports FAIL with "; "-joined reasons and exits 1.
      const failDir = join(out, "fail");
      const raw = loadPromptEvalsPlan();
      raw.arms[0].pass_criteria.expected_outcome = "passed";
      raw.arms[0].pass_criteria.min_hard_output_score = 0.99;
      delete raw.min_pass_rate;
      const fail = await harness({}, { loadArms: async () => parsePlan(raw) }).run(
        "--dry-run", "--plan", "ignored.json", "--out", failDir,
      );
      expect(fail.status).toBe(1);
      expect(fail.stdout).toContain("Eval gate: FAIL (1/2, 50.0% >= 100.0%)");
      const failSummary = readFileSync(join(failDir, "summary.md"), "utf8");
      expect(failSummary).toContain(
        "prd-standard: eval criteria failed (outcome is needs_attention, expected passed; hard_output_score is 0.85, below 0.99).",
      );

      // Explicit min_pass_rate (including 0) with no pass_criteria must still fail closed (0/0) and exit 1.
      const zeroCriteriaDir = join(out, "zero-criteria");
      const zeroCriteriaPlan = loadPromptEvalsPlan();
      zeroCriteriaPlan.min_pass_rate = 0;
      delete zeroCriteriaPlan.pass_criteria;
      for (const arm of zeroCriteriaPlan.arms) delete arm.pass_criteria;
      const zeroCriteria = await harness({}, { loadArms: async () => parsePlan(zeroCriteriaPlan) }).run(
        "--dry-run", "--plan", "ignored.json", "--out", zeroCriteriaDir,
      );
      expect(zeroCriteria.status).toBe(1);
      expect(zeroCriteria.stdout).toContain("Eval gate: FAIL (0/0, 0.0% >= 0.0%)");

      // Budget-skipped arm with pass_criteria counts as failed in the gate denominator (never misleading PASS 1/1).
      const skippedArmDir = join(out, "skipped-arm");
      const skippedPlan = loadPromptEvalsPlan();
      skippedPlan.arms[1].limits = { max_cost_usd: 0 };
      const skippedRes = await harness({}, { loadArms: async () => parsePlan(skippedPlan) }).run(
        "--dry-run", "--plan", "ignored.json", "--out", skippedArmDir,
      );
      expect(skippedRes.status).toBe(1);
      expect(skippedRes.stdout).toContain("Eval gate: FAIL (1/2, 50.0% >= 100.0%)");
      const skippedSummary = readFileSync(join(skippedArmDir, "summary.md"), "utf8");
      expect(skippedSummary).toContain(
        "planning-define-and-plan: eval criteria failed (planning-define-and-plan: skipped because",
      );

      // Budget-skipped arm WITHOUT pass_criteria and WITHOUT min_pass_rate must NOT emit an Eval gate.
      const skippedNoGateDir = join(out, "skipped-no-gate");
      const skippedNoGatePlan = loadPromptEvalsPlan();
      delete skippedNoGatePlan.min_pass_rate;
      delete skippedNoGatePlan.pass_criteria;
      for (const arm of skippedNoGatePlan.arms) delete arm.pass_criteria;
      skippedNoGatePlan.arms[1].limits = { max_cost_usd: 0 };
      const skippedNoGate = await harness({}, { loadArms: async () => parsePlan(skippedNoGatePlan) }).run(
        "--dry-run", "--plan", "ignored.json", "--out", skippedNoGateDir,
      );
      expect(skippedNoGate.status).toBe(1);
      expect(skippedNoGate.stdout).not.toContain("Eval gate:");
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  }, NO_CLOCK);

  it("tracks planning_eval invocation flags accurately on early stop and validates done terminal disagreement", async () => {
    const raw = loadPromptEvalsPlan();
    const planningArm = parsePlan(raw)[1].plan;

    // Stopped after 1 invocation: none of define review, plan draft, or plan review were invoked.
    const early = await runBench(
      { ...planningArm, limits: { ...planningArm.limits, max_invocations: 1 } },
      { invoke: cannedInvoke, clock: () => 0, record: () => {} },
    );
    expect(early.planning_eval).toEqual({
      define_review_invoked: false,
      define_review_clear: false,
      plan_draft_invoked: false,
      plan_review_invoked: false,
      plan_review_clear: false,
    });

    // Stopped right after Define scope review (before plan draft/review): only define_review_invoked is true.
    const afterDefine = await runBench(
      { ...planningArm, limits: { ...planningArm.limits, max_invocations: 13 } },
      { invoke: cannedInvoke, clock: () => 0, record: () => {} },
    );
    expect(afterDefine.planning_eval?.define_review_invoked).toBe(true);
    expect(afterDefine.planning_eval?.plan_draft_invoked).toBe(false);
    expect(afterDefine.planning_eval?.plan_review_invoked).toBe(false);

    // Exact canned-ports formatting for routed acceptance_criteria and testing drafts.
    const route = { provider: "anthropic" as const, model: "claude-sonnet-4-6" };
    const stubRow = { batch_id: "section_generate" } as Row;
    const acInv: Invocation = {
      invocation_id: "section_generate_acceptance_criteria", description: "ac", prompt: "",
      subagent_type: "engineer", isolation: "none", purpose: "draft", model_route: route,
    };
    const testInv: Invocation = {
      invocation_id: "section_generate_testing", description: "testing", prompt: "",
      subagent_type: "engineer", isolation: "none", purpose: "draft", model_route: route,
    };
    expect((await cannedInvoke(acInv, undefined, stubRow)).text).toBe([
      "## acceptance_criteria",
      "",
      "- AC-001: A user with valid Google credentials can sign in (FR-001).",
      "- AC-002: Session tokens are stored in HttpOnly cookies (FR-002).",
    ].join("\n"));
    expect((await cannedInvoke(testInv, undefined, stubRow)).text).toBe([
      "## testing",
      "",
      "Verify AC-001 with valid Google OAuth login and AC-002 with HttpOnly session cookie assertions.",
    ].join("\n"));

    // finishRecord passes `done` terminal into readDefineHandoff so a disagreeing done outcome invalidates define_review_clear.
    let passedState = newPipelineState({
      run_id: "run_disagree",
      feature_description: planningArm.description,
      prd_context: planningArm.prd_context,
      request_size: planningArm.request_size,
      planning_request: planningArm.planning,
    });
    const canned = makeCannedDispatcher();
    let result: ActionResult | undefined;
    let dispatched: NextAction | null = null;
    let doneAction: Extract<NextAction, { kind: "done" }> | undefined;
    for (let i = 0; i < planningArm.limits.max_steps; i++) {
      const out = step({ state: passedState, result, dispatched });
      passedState = out.state;
      dispatched = out.action;
      if (out.action.kind === "done") {
        doneAction = out.action;
        break;
      }
      if (out.action.kind === "spawn_subagents") {
        const responses = await Promise.all(
          out.action.invocations.map(async inv => {
            const reply = await cannedInvoke(
              { ...inv, purpose: out.action.purpose },
              undefined,
              { ...stubRow, batch_id: out.action.batch_id, invocation_id: inv.invocation_id },
            );
            return {
              invocation_id: inv.invocation_id,
              raw_text: reply.text,
              ...(inv.model_route && { model_receipt: { ...inv.model_route, session_id: `eval-${inv.model_route.model}` } }),
            };
          }),
        );
        result = { kind: "subagent_batch_result", batch_id: out.action.batch_id, responses };
      } else {
        result = canned(out.action);
      }
    }
    expect(doneAction).toBeDefined();
    const agreed = finishRecord(passedState, doneAction!, [], 1, 0, 1);
    expect(agreed.planning_eval?.define_review_clear).toBe(true);
    const disagreed = finishRecord(
      passedState,
      { ...doneAction!, outcome: { status: "needs_attention", reasons: [] } },
      [], 1, 0, 1,
    );
    expect(disagreed.planning_eval?.define_review_clear).toBe(false);
    const stoppedRec = finishRecord(passedState, { kind: "stopped", reason: "max_steps" }, [], 1, 0, 1);
    expect(stoppedRec.planning_eval?.define_review_clear).toBe(true);
  });

  it("derives live planning receipts strictly from observed model and session evidence and rejects non-as-emitted planning policies", async () => {
    const raw = loadPromptEvalsPlan();
    const planningArm = parsePlan(raw)[1].plan;

    // parsePlan refuses a planning arm with a named policy that could override drafter/reviewer models.
    const badPolicy = loadPromptEvalsPlan();
    badPolicy.arms[1].policy = "eval";
    expect(() => parsePlan(badPolicy)).toThrow(/Planning arm planning-define-and-plan requires policy "as-emitted"/);

    // parsePlan accepts optional panel_reviewer when distinct from both drafter and reviewer, and refuses collisions.
    const withPanel = loadPromptEvalsPlan();
    withPanel.arms[1].planning.panel_reviewer = { provider: "anthropic", model: "claude-haiku-4-5" };
    expect(parsePlan(withPanel)[1].plan.planning?.panel_reviewer).toEqual({
      provider: "anthropic", model: "claude-haiku-4-5",
    });
    const panelMatchesDrafter = loadPromptEvalsPlan();
    panelMatchesDrafter.arms[1].planning.panel_reviewer = { provider: "anthropic", model: "claude-sonnet-4-6" };
    expect(() => parsePlan(panelMatchesDrafter)).toThrow(/distinct models/);
    const panelMatchesReviewer = loadPromptEvalsPlan();
    panelMatchesReviewer.arms[1].planning.panel_reviewer = { provider: "anthropic", model: "claude-opus-4-6" };
    expect(() => parsePlan(panelMatchesReviewer)).toThrow(/distinct models/);

    // parseClaudeResult preserves session_id when present, omits key when absent, and refuses empty session_id.
    const fixture = JSON.parse(readFileSync(new URL("./fixtures/claude-cli-result.json", import.meta.url), "utf8"));
    const withoutSession = parseClaudeResult(JSON.stringify(fixture));
    expect(withoutSession.session_id).toBeUndefined();
    expect(Object.hasOwn(withoutSession, "session_id")).toBe(false);
    expect(parseClaudeResult(JSON.stringify({ ...fixture, session_id: "sess-123" })).session_id).toBe("sess-123");
    expect(() => parseClaudeResult(JSON.stringify({ ...fixture, session_id: "" }))).toThrow();

    // Direct boundary checks for observedReceipt: fail closed on missing model, session_id, usage, or multi-model.
    const baseUsage = {
      input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0,
      cost_usd: 0, duration_ms: 1, model_reported: "claude-opus-4-6",
    };
    const routedInv: Invocation = {
      invocation_id: "spec_plan_review_1", description: "review", prompt: "",
      subagent_type: "architect", isolation: "none", purpose: "judge",
      model_route: { provider: "anthropic", model: "claude-opus-4-6" },
    };
    expect(observedReceipt(routedInv, { text: "", usage: null, session_id: "s1" })).toBeUndefined();
    expect(observedReceipt(routedInv, { text: "", usage: { ...baseUsage, per_model: { a: {} } }, session_id: "s1" })).toBeUndefined();
    expect(observedReceipt(routedInv, { text: "", usage: { ...baseUsage, model_reported: "" }, session_id: "s1" })).toBeUndefined();
    expect(observedReceipt(routedInv, { text: "", usage: baseUsage })).toBeUndefined();
    expect(observedReceipt(routedInv, { text: "", usage: baseUsage, session_id: "s1" })).toEqual({
      provider: "anthropic", model: "claude-opus-4-6", session_id: "s1",
    });

    // Canned fallback path attaches synthetic receipt iff model_route is present.
    const route = { provider: "anthropic" as const, model: "claude-sonnet-4-6" };
    const overviewInv: Invocation = {
      invocation_id: "section_generate_overview", description: "overview", prompt: "",
      subagent_type: "engineer", isolation: "none", purpose: "draft",
    };
    expect((await cannedInvoke(overviewInv)).model_receipt).toBeUndefined();
    expect((await cannedInvoke({ ...overviewInv, model_route: route })).model_receipt).toEqual({
      ...route, session_id: "canned-claude-sonnet-4-6",
    });

    // Live-style port helper: strips canned model_receipt and returns observed usage.model_reported + session_id.
    const makeObservedPort = (opts: {
      overrideReviewerModel?: string;
      omitSessionId?: boolean;
      multiModelReviewer?: boolean;
      nullUsageReviewer?: boolean;
    }) => ({
      invoke: async (inv: Invocation, settings: { model: string; effort: "session" | "low" | "medium" | "high" }, row: Row) => {
        const base = await cannedInvoke(inv, settings, row);
        const isReview = row.batch_id.startsWith("spec_plan_review_");
        const model = isReview && opts.overrideReviewerModel
          ? opts.overrideReviewerModel
          : (inv.model_route?.model ?? settings.model);
        const usage = isReview && opts.nullUsageReviewer
          ? null
          : {
              ...base.usage,
              model_reported: model,
              ...(isReview && opts.multiModelReviewer && { per_model: { [model]: { costUSD: 0 }, other: { costUSD: 0 } } }),
            };
        return {
          text: base.text,
          usage,
          ...(opts.omitSessionId && isReview ? {} : { session_id: `live-${model}` }),
        };
      },
      clock: () => 0,
      record: () => {},
    });

    // Matching observed model + distinct live sessions -> planning arm passes.
    const okLive = await runBench(planningArm, makeObservedPort({}));
    expect(okLive.planning_eval?.plan_review_clear).toBe(true);
    expect(evaluateArm(okLive, planningArm.pass_criteria!).passed).toBe(true);

    // Mismatched observed reviewer model -> reducer refuses receipt and planning arm fails.
    const wrongModel = await runBench(planningArm, makeObservedPort({ overrideReviewerModel: "claude-sonnet-4-6" }));
    expect(wrongModel.planning_eval?.plan_review_clear).toBe(false);
    expect(evaluateArm(wrongModel, planningArm.pass_criteria!).passed).toBe(false);

    // Missing session_id on reviewer -> fail closed.
    const missingSession = await runBench(planningArm, makeObservedPort({ omitSessionId: true }));
    expect(missingSession.planning_eval?.plan_review_clear).toBe(false);

    // Multi-model per_model usage on reviewer -> fail closed (ambiguous single model).
    const multiModel = await runBench(planningArm, makeObservedPort({ multiModelReviewer: true }));
    expect(multiModel.planning_eval?.plan_review_clear).toBe(false);

    // Null usage on reviewer -> fail closed.
    const nullUsage = await runBench(planningArm, makeObservedPort({ nullUsageReviewer: true }));
    expect(nullUsage.planning_eval?.plan_review_clear).toBe(false);
  });
});
