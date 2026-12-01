/**
 * The MCP surface of a planning run, in process: start_pipeline's plan_step
 * and cortex_enabled with the routes of the server's environment, the
 * receipts submit_action_result keeps, and get_pipeline_state's
 * reviewed_plan_v1. An MCP client over an in-memory transport reaches the
 * production registerPipelineTools, so the published schemas (which strip
 * an undeclared field) are on the path. The same surface as architect-os
 * reads it from the built bundle: aos-planning-negotiation-stdio.test.ts.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as orchestration from "@prd-gen/orchestration";
import { MAX_RESPONSE_CHARS, newPipelineState, NextActionSchema } from "@prd-gen/orchestration";
import { registerPipelineTools } from "../pipeline-tools.js";
import { RUNS_DIR, RunFiles } from "../run-files.js";
import { drafter, makePlanningHost, panel, PLAN_STEP, PLANNING_ENV, PLANNING_START, reviewer, routeEnv } from "./fixtures/planning-host.js";

vi.mock("@prd-gen/orchestration", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@prd-gen/orchestration")>();
  return { ...actual, readReviewedPlanReply: vi.fn(actual.readReviewedPlanReply) };
});

let client: Client;

beforeAll(async () => {
  const server = new McpServer({ name: "test", version: "0" });
  registerPipelineTools(server);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "c", version: "0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
});

afterAll(async () => {
  await client.close();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

const body = (result: ToolResult) => JSON.parse(result.content[0]!.text) as Record<string, unknown>;

function configure(env: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries({ ...PLANNING_ENV, PRD_GEN_PLAN_PANEL_REVIEWER: undefined, ...env })) {
    vi.stubEnv(name, value);
  }
}

const REFUSALS = {
  plan_external_codebase_unsupported: "A planning run connects Architect OS to Spec only: it takes no codebase_path.",
  plan_models_unavailable:
    "Configure PRD_GEN_PLAN_DRAFTER and PRD_GEN_PLAN_REVIEWER (provider/model) with different models for plan drafting and review.",
  cortex_mode_unsupported: "A run with plan_step makes no Cortex call (cortex_enabled false); any other run calls Cortex (cortex_enabled true).",
} as const;

async function refused(args: Record<string, unknown>, code: keyof typeof REFUSALS) {
  const result = await call("start_pipeline", args);
  expect(result.isError).toBe(true);
  expect(body(result)).toEqual({ error: { code, message: REFUSALS[code] } });
}

/** The state a start makes, read back. */
async function startedState(args: Record<string, unknown>) {
  const result = await call("start_pipeline", args);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  const { run_id } = body(result) as { run_id: string };
  const full = await call("get_pipeline_state", { run_id, format: "full" });
  return { run_id, state: (body(full) as { state: orchestration.PipelineState }).state };
}

describe("start_pipeline for a planning run", () => {
  it("publishes plan_step and cortex_enabled with what they mean", async () => {
    const { tools } = await client.listTools();
    const start = tools.find((tool) => tool.name === "start_pipeline")!;
    const properties = start.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(properties.plan_step).toEqual({
      type: "string", pattern: "^[a-z][a-z0-9-]{0,31}$",
      description: "Draft a plan for the named architect-os Step and have it reviewed independently. The drafting and reviewing routes are the server's PRD_GEN_PLAN_DRAFTER and PRD_GEN_PLAN_REVIEWER (provider/model). Takes no codebase_path.",
    });
    expect(properties.cortex_enabled).toEqual({
      type: "boolean",
      description: "Whether the run calls Cortex (probe, memory recall, remember). A run started with plan_step never calls Cortex and takes only false; any other run takes only true. Omitted, it follows the kind of run.",
    });
    const state = tools.find((tool) => tool.name === "get_pipeline_state")!;
    expect((state.inputSchema.properties as Record<string, { enum?: string[] }>).format!.enum).toContain("reviewed_plan_v1");
    expect(state.description).toContain(
      "format:'reviewed_plan_v1' returns, for plan_step, the plan a run started with plan_step drafted, its independent clear review " +
      "and the clear scope and edge-case review of its Define, each role named by provider and model. ");
  });

  it.each([
    ["plan_step, Cortex off", { cortex_enabled: false }, true],
    ["plan_step, Cortex unsaid", {}, true],
    ["no plan_step, Cortex on", { plan_step: undefined, cortex_enabled: true }, false],
    ["no plan_step, Cortex unsaid", { plan_step: undefined }, false],
  ])("starts a run with %s", async (_name, change, planning) => {
    configure({});
    const { state } = await startedState({ ...PLANNING_START, ...change, cortex_enabled: undefined, ...change });
    if (planning) expect(state.planning_request).toEqual({ step: PLAN_STEP, drafter, reviewer });
    else expect(state.planning_request).toBeUndefined();
  });

  it.each([
    ["plan_step with Cortex on", { cortex_enabled: true }, "cortex_mode_unsupported"],
    ["Cortex off without plan_step", { plan_step: undefined, cortex_enabled: false }, "cortex_mode_unsupported"],
    ["plan_step on a codebase", { codebase_path: "/fixtures/elsewhere" }, "plan_external_codebase_unsupported"],
  ] as const)("refuses %s", async (_name, change, code) => {
    configure({});
    await refused({ ...PLANNING_START, ...change }, code);
  });

  it.each([
    ["no drafter", { PRD_GEN_PLAN_DRAFTER: undefined }],
    ["no reviewer", { PRD_GEN_PLAN_REVIEWER: undefined }],
    ["a route without a model", { PRD_GEN_PLAN_DRAFTER: "openai" }],
    ["a route of three parts", { PRD_GEN_PLAN_REVIEWER: "anthropic/claude-opus-5-5/extra" }],
    ["an unknown provider", { PRD_GEN_PLAN_DRAFTER: "acme/gpt-6.2-sol" }],
    ["one model for both roles", { PRD_GEN_PLAN_REVIEWER: routeEnv({ ...reviewer, model: drafter.model }) }],
    ["a panel route of three parts", { PRD_GEN_PLAN_PANEL_REVIEWER: "google/gemini-3-pro/extra" }],
    ["a panel under the reviewer's model", { PRD_GEN_PLAN_PANEL_REVIEWER: routeEnv({ ...panel, model: reviewer.model }) }],
  ])("refuses a planning run with %s configured", async (_name, env) => {
    configure(env);
    await refused(PLANNING_START, "plan_models_unavailable");
  });

  it("takes the panel reviewer from the server's environment", async () => {
    configure({ PRD_GEN_PLAN_PANEL_REVIEWER: routeEnv(panel) });
    const { state } = await startedState(PLANNING_START);
    expect(state.planning_request).toEqual({ step: PLAN_STEP, drafter, reviewer, panel_reviewer: panel });
  });

  it("ignores routes for a run without plan_step", async () => {
    configure({ PRD_GEN_PLAN_DRAFTER: undefined });
    const { state } = await startedState({ feature_description: "Add a copy button", skip_preflight: true });
    expect(state.planning_request).toBeUndefined();
  });
});

describe("a planning run driven over MCP", () => {
  /** Drive a started planning run with the host until its end; the submissions carry the receipts. */
  async function drive() {
    configure({});
    const respond = makePlanningHost();
    let envelope = body(await call("start_pipeline", PLANNING_START)) as { run_id: string; action: unknown };
    const { run_id } = envelope;
    for (let turn = 0; turn < 300; turn++) {
      const action = NextActionSchema.parse(envelope.action);
      if (action.kind === "done" || action.kind === "failed") return { run_id, action };
      const result = await call("submit_action_result", { run_id, result: respond(action) });
      expect(result.isError, result.content[0]?.text).toBeFalsy();
      envelope = body(result) as typeof envelope;
    }
    throw new Error("The planning run never ended");
  }

  it("keeps each receipt and the action it answers, and serves the reviewed plan", async () => {
    const { run_id, action } = await drive();
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
    const result = await call("get_pipeline_state", { run_id, format: "reviewed_plan_v1", plan_step: PLAN_STEP });
    expect(result.isError).toBe(false);
    const reply = body(result) as { reviewed_plan: Record<string, unknown>; define_review: Record<string, unknown> };
    expect(reply.reviewed_plan).toMatchObject({ run_id, drafter, reviewer, verdict: { status: "clear", findings: [] } });
    expect(reply.define_review).toMatchObject({ version: 1, drafter, reviewer, define_sha256: reply.reviewed_plan.define_sha256 });
    // verified_plan_v1 is unchanged by a planning run.
    const verified = await call("get_pipeline_state", { run_id, format: "verified_plan_v1", plan_step: PLAN_STEP });
    expect(verified.isError).toBe(false);
    expect(body(verified)).toHaveProperty("verified_plan.run_id", run_id);

    const other = await call("get_pipeline_state", { run_id, format: "reviewed_plan_v1", plan_step: "another" });
    expect(other.isError).toBe(true);
    expect(body(other)).toEqual({ error: { code: "plan_review_required", message: "The requested plan lacks a current independent clear review." } });
  }, 120_000);
});

/** A run without plan_step whose Define is ready, as get-pipeline-state-action-format.test.ts saves it. */
function saveReadyDefine(run_id: string) {
  const sections = [
    ["requirements", "- FR-001: Keep a receipt."],
    ["acceptance_criteria", "- AC-001: Find the receipt (FR-001)."],
    ["testing", "Replay AC-001."],
  ] as const;
  new RunFiles(RUNS_DIR).write({
    ...newPipelineState({ run_id, feature_description: "Keep receipts" }),
    current_step: "implementation_gate",
    sections: sections.map(([section_type, content]) => ({
      section_type, content, status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [],
    })),
    pending_completion: {
      summary: "Passed", artifacts: [], outcome: { status: "passed", reasons: [] },
      verification: {
        claims_evaluated: 2, distribution_suspicious: false, total_subjective_claims: 0,
        distribution: { PASS: 2, FAIL: 0, INCONCLUSIVE: 0, "NEEDS-RUNTIME": 0, "SPEC-COMPLETE": 0 },
        judge_verdicts: ["FR-001", "AC-001"].map(claim_id => ({
          claim_id, judge: { kind: "genius", name: "dijkstra" }, verdict: "PASS", confidence: 0.9, rationale: "Synthetic.", caveats: [],
        })),
      },
    },
  }, {
    kind: "ask_user", question_id: "implementation_gate", header: "Implement?",
    description: "Decide", multi_select: false, options: [{ label: "PRD only" }, { label: "Implement" }],
  });
}

describe("get_pipeline_state reviewed_plan_v1", () => {
  it("refuses a run started without plan_step, whose Define is served", async () => {
    saveReadyDefine("run_reviewed_none");
    const define = await call("get_pipeline_state", { run_id: "run_reviewed_none", format: "define_handoff_v1" });
    expect(define.isError, define.content[0]?.text).toBe(false);
    const result = await call("get_pipeline_state", { run_id: "run_reviewed_none", format: "reviewed_plan_v1", plan_step: PLAN_STEP });
    expect(result.isError).toBe(true);
    expect(body(result)).toEqual({ error: { code: "plan_review_required", message: "The requested plan lacks a current independent clear review." } });
  });

  it.each([MAX_RESPONSE_CHARS, MAX_RESPONSE_CHARS + 1])("bounds the complete reply at %s chars", async (size) => {
    saveReadyDefine("run_reviewed_size");
    const filler = (n: number) => ({ reviewed_plan: { filler: "x".repeat(n) } });
    const reply = filler(size - JSON.stringify(filler(0)).length) as unknown as ReturnType<typeof orchestration.readReviewedPlanReply>;
    vi.mocked(orchestration.readReviewedPlanReply).mockReturnValueOnce(reply);
    const result = await call("get_pipeline_state", { run_id: "run_reviewed_size", format: "reviewed_plan_v1", plan_step: PLAN_STEP });
    if (size > MAX_RESPONSE_CHARS) {
      expect(result.isError).toBe(true);
      expect(body(result)).toEqual({ error: { code: "plan_response_too_large", message: "The complete verified plan exceeds the MCP response budget." } });
    } else {
      expect(result.isError).toBe(false);
      expect(result.content[0]!.text).toHaveLength(MAX_RESPONSE_CHARS);
    }
  });
});
