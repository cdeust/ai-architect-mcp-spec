/**
 * The MCP surface of a planning run, in process: start_pipeline's plan_step
 * and cortex_enabled with the routes of the server's environment, the
 * receipts submit_action_result keeps, and get_pipeline_state's
 * reviewed_plan_v1. An MCP client over an in-memory transport reaches the
 * production registerPipelineTools, so the published schemas (which strip
 * an undeclared field) are on the path. The same surface as architect-os
 * reads it from the built bundle: aos-planning-negotiation-stdio.test.ts.
 */
import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextActionSchema, type PipelineState } from "@prd-gen/orchestration";
import { registerPipelineTools } from "../pipeline-tools.js";
import { drafter, makePlanningHost, panel, PLAN_STEP, PLANNING_ENV, PLANNING_START, PLANNING_VERDICT_CAP, reviewer, routeEnv } from "./fixtures/planning-host.js";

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
  try {
    return (await client.callTool({ name, arguments: args })) as ToolResult;
  } catch (error) {
    throw new Error(`${name} did not answer: ${(error as Error).message}`, { cause: error });
  }
}

// A case here drives a planning run over an in-memory transport, in this process. Two bounds already hold it: each
// call is bounded by the SDK client's request timeout (DEFAULT_REQUEST_TIMEOUT_MSEC, 60 s,
// @modelcontextprotocol/sdk dist/esm/shared/protocol.d.ts), named here with the tool that never answered, and a
// drive is bounded by its count of turns (300). The 120 s each case also carried repeated them over the host's
// clock, so the cases have no wall-clock bound of their own. Measured on 2026-12-10, three runs each, two
// workers: a drive takes at most 0.19 s alone and 0.52 s with four CPU burners.
vi.setConfig({ testTimeout: 0 });


const body = (result: ToolResult) => JSON.parse(result.content[0]!.text) as Record<string, unknown>;

function configure(env: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries({ ...PLANNING_ENV, PRD_GEN_PLAN_PANEL_REVIEWER: undefined, ...env })) {
    vi.stubEnv(name, value);
  }
}

const REFUSALS = {
  plan_external_codebase_unsupported: "A planning run connects Architect OS to Spec only: it takes no codebase_path.",
  plan_models_unavailable:
    "Configure PRD_GEN_PLAN_DRAFTER and PRD_GEN_PLAN_REVIEWER (provider/model) with different models for plan drafting and review, and PRD_GEN_PLAN_VERDICT_CAP (a positive whole number) for its self-check verdicts.",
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
  return { run_id, state: (body(full) as { state: PipelineState }).state };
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
    if (planning) expect(state.planning_request).toEqual({ step: PLAN_STEP, drafter, reviewer, verdict_cap: PLANNING_VERDICT_CAP });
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
    ["no verdict cap", { PRD_GEN_PLAN_VERDICT_CAP: undefined }],
    ["a verdict cap of zero", { PRD_GEN_PLAN_VERDICT_CAP: "0" }],
    ["a verdict cap with a sign", { PRD_GEN_PLAN_VERDICT_CAP: "+30" }],
    ["a verdict cap with a leading zero", { PRD_GEN_PLAN_VERDICT_CAP: "030" }],
    ["a fractional verdict cap", { PRD_GEN_PLAN_VERDICT_CAP: "30.5" }],
    ["a verdict cap with a space", { PRD_GEN_PLAN_VERDICT_CAP: " 30" }],
    ["a verdict cap with a trailing space", { PRD_GEN_PLAN_VERDICT_CAP: "30 " }],
    ["a verdict cap past the safe integers", { PRD_GEN_PLAN_VERDICT_CAP: "9007199254740992" }],
  ])("refuses a planning run with %s configured", async (_name, env) => {
    configure(env);
    await refused(PLANNING_START, "plan_models_unavailable");
  });

  it("takes the panel reviewer from the server's environment", async () => {
    configure({ PRD_GEN_PLAN_PANEL_REVIEWER: routeEnv(panel) });
    const { state } = await startedState(PLANNING_START);
    expect(state.planning_request).toEqual({ step: PLAN_STEP, drafter, reviewer, panel_reviewer: panel, verdict_cap: PLANNING_VERDICT_CAP });
  });

  it("takes a verdict cap of any number of digits", async () => {
    configure({ PRD_GEN_PLAN_VERDICT_CAP: "120" });
    const { state } = await startedState(PLANNING_START);
    expect(state.planning_request?.verdict_cap).toBe(120);
  });

  it("ignores routes for a run without plan_step", async () => {
    configure({ PRD_GEN_PLAN_DRAFTER: undefined });
    const { state } = await startedState({ feature_description: "Add a copy button", skip_preflight: true });
    expect(state.planning_request).toBeUndefined();
  });
});

describe("a planning run driven over MCP", () => {
  /** Drive a started planning run with the host until its end; the submissions carry the receipts. */
  async function drive(named?: Parameters<typeof makePlanningHost>[0]) {
    configure({});
    const respond = makePlanningHost(named);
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
  });

  /** The reviewed plan a driven run serves, as the wire carries it, and the digest of its proposal recomputed. */
  async function servedPlan(named?: Parameters<typeof makePlanningHost>[0]) {
    const { run_id } = await drive(named);
    const result = await call("get_pipeline_state", { run_id, format: "reviewed_plan_v1", plan_step: PLAN_STEP });
    expect(result.isError).toBe(false);
    const text = result.content[0]!.text;
    const plan = (JSON.parse(text) as { reviewed_plan: { proposal: Record<string, unknown>; proposal_sha256: string } }).reviewed_plan;
    return { text, plan, digest: createHash("sha256").update(JSON.stringify(plan.proposal) + "\n").digest("hex") };
  }

  it("carries the drafter's files and risks through reviewed_plan_v1 unchanged, in the drafted key order", async () => {
    const named = { files: ["packages/a/src/x.ts", "docs/b.md"], risks: ["The receipt is replayed.", "A path drifts."] };
    const { text, plan, digest } = await servedPlan(named);
    expect(Object.keys(plan.proposal)).toEqual(["step", "objective", "verification", "acceptance_ids", "files", "risks"]);
    expect(plan.proposal).toMatchObject(named);
    // A consumer recomputes the digest from the proposal as served (architect-os reviewedProposal): it holds.
    expect(plan.proposal_sha256).toBe(digest);
    expect(text).toContain('"files":["packages/a/src/x.ts","docs/b.md"],"risks":["The receipt is replayed.","A path drifts."]}');
  });

  it("serves a proposal without files or risks with neither key, as before them", async () => {
    const { plan, digest } = await servedPlan();
    expect(Object.keys(plan.proposal)).toEqual(["step", "objective", "verification", "acceptance_ids"]);
    expect(plan.proposal_sha256).toBe(digest);
  });
});
