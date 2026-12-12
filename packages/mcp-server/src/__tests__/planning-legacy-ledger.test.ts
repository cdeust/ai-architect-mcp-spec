/**
 * A planning run finished by a version that kept no reply digests
 * (reply_sha256) is read through get_pipeline_state: its Define, which passed
 * on its own evidence, is still served with what derives from it; its Plan
 * review is not. The defect this pins answered define_not_ready to all four
 * formats, since the server returns the Define's refusal before it reads the
 * plan (get-pipeline-state.ts). The earlier ledger is simulated by removing
 * the digests from a run this version finished.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextActionSchema, type NextAction, type PipelineState } from "@prd-gen/orchestration";
import { registerPipelineTools } from "../pipeline-tools.js";
import { runs } from "../pipeline-runs.js";
import { makePlanningHost, PLAN_STEP, PLANNING_ENV, PLANNING_START } from "./fixtures/planning-host.js";

let client: Client;
beforeAll(async () => {
  const server = new McpServer({ name: "test", version: "0" });
  registerPipelineTools(server);
  const [c, s] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "c", version: "0" });
  await Promise.all([server.connect(s), client.connect(c)]);
});
afterAll(async () => { await client.close(); });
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

const body = (r: ToolResult) => JSON.parse(r.content[0]!.text) as Record<string, unknown>;

async function drive() {
  for (const [k, v] of Object.entries({ ...PLANNING_ENV, PRD_GEN_PLAN_PANEL_REVIEWER: undefined })) vi.stubEnv(k, v);
  const respond = makePlanningHost();
  let env = body(await call("start_pipeline", PLANNING_START)) as { run_id: string; action: unknown };
  for (let t = 0; t < 300; t++) {
    const action = NextActionSchema.parse(env.action);
    if (action.kind === "done" || action.kind === "failed") return { run_id: env.run_id, action };
    env = body(await call("submit_action_result", { run_id: env.run_id, result: respond(action) })) as typeof env;
  }
  throw new Error("never ended");
}

describe("get_pipeline_state on a planning run finished before reply digests", () => {
  it("serves define_handoff_v1 and verified_plan_v1, refuses reviewed_plan_v1, and passes the Define gate of implementation_review_v1", async () => {
    const { run_id, action } = await drive();
    expect(action.kind).toBe("done");
    const found = runs.find(run_id);
    if (found.kind !== "found") throw new Error("Expected the finished run");
    const state = found.run.state as PipelineState;
    const legacy = { ...state, model_receipts: state.model_receipts!.map(({ reply_sha256: _digest, ...entry }) => entry) } as PipelineState;
    const read = async (format: string) => {
      const reply = await call("get_pipeline_state", { run_id, format, plan_step: PLAN_STEP, review_id: "rev-1" });
      return { isError: reply.isError, body: body(reply) };
    };
    const current = await read("define_handoff_v1");
    expect(current.isError).toBe(false);
    expect((await read("reviewed_plan_v1")).body).toHaveProperty("reviewed_plan");
    runs.keep(legacy, found.run.action as NextAction);
    expect(await read("define_handoff_v1")).toEqual(current);
    const verified = await read("verified_plan_v1");
    expect(verified.isError).toBe(false);
    expect(verified.body).toHaveProperty("verified_plan");
    expect((await read("reviewed_plan_v1")).body).toHaveProperty("error.code", "plan_review_required");
    // Without a review authority configured the review stops there, after the Define was read.
    expect((await read("implementation_review_v1")).body).toHaveProperty("error.code", "review_authority_unavailable");
  });
});
