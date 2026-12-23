/**
 * A planning run whose independent review refuses its Define, over the MCP
 * surface, in process (the production registerPipelineTools behind an MCP
 * client, as planning-surface.test.ts reaches it).
 *
 * The shape is the one the real planning runs of 2026-12-01 left
 * (architect-os end-to-end runs 3 and 4): every section passed, every claim
 * judged by the reviewing route, and one or more criteria judged FAIL. The
 * host is the planning host of the other surface tests; this file only makes
 * its judges refuse a criterion of the recorded document, and its drafter
 * return the recorded draft with that criterion corrected.
 */
import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextActionSchema, type ActionResult, type NextAction } from "@prd-gen/orchestration";
import { registerPipelineTools } from "../pipeline-tools.js";
import { makePlanningHost, PLANNING_ENV, PLANNING_START } from "./fixtures/planning-host.js";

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
type Envelope = { run_id: string; action: unknown };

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

/** The criterion the judges refuse, as the recorded document drafts it, and the reviewer's reason. */
const REFUSED = "AC-002";
const REFUSED_LINE = "- AC-002: Given `--until ci`, the command ends after CI before any publication (FR-002).";
const REASON = "The criterion does not say what the command prints when it stops, so the stop cannot be told from a failure.";

type Verdict = { claim_id: string; verdict: string; rationale: string };

/**
 * The planning host, whose judges give `REFUSED` a FAIL while the document
 * they read holds `refused`. The drafter of a revision rewords the criterion
 * after its first words, never the reviewer's objection.
 */
function refusingHost(refused = REFUSED_LINE): (action: NextAction) => ActionResult {
  const host = makePlanningHost();
  let revision = 0;
  return (action) => {
    const result = host(action);
    if (action.kind === "spawn_subagents" && action.batch_id === "section_generate_acceptance_criteria" &&
        result.kind === "subagent_batch_result" && action.invocations[0]!.prompt.includes("<revision>")) {
      const reworded = REFUSED_LINE.replace("publication", `publication, attempt ${++revision}`);
      return { ...result, responses: result.responses.map((response) =>
        ({ ...response, raw_text: response.raw_text!.replace(REFUSED_LINE, reworded) })) };
    }
    if (action.kind !== "spawn_subagents" || !action.batch_id.startsWith("self_check_verify") ||
        result.kind !== "subagent_batch_result") return result;
    return {
      ...result,
      responses: result.responses.map((response, index) => ({
        ...response,
        raw_text: JSON.stringify((JSON.parse(response.raw_text!) as Verdict[]).map((verdict) =>
          verdict.claim_id === REFUSED && action.invocations[index]!.prompt.includes(refused)
            ? { ...verdict, verdict: "FAIL", rationale: REASON } : verdict)),
      })),
    };
  };
}

/** Start a planning run and drive it with `respond` until `stop` holds for the pending action. */
async function driveUntil(respond: (action: NextAction) => ActionResult, stop: (action: NextAction) => boolean,
  start: Record<string, unknown> = PLANNING_START) {
  for (const [name, value] of Object.entries(PLANNING_ENV)) vi.stubEnv(name, value);
  let envelope = body(await call("start_pipeline", start)) as Envelope;
  const { run_id } = envelope;
  const seen: NextAction[] = [];
  for (let turn = 0; turn < 300; turn++) {
    const action = NextActionSchema.parse(envelope.action);
    seen.push(action);
    if (stop(action) || action.kind === "done" || action.kind === "failed") return { run_id, action, seen };
    const result = await call("submit_action_result", { run_id, result: respond(action) });
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    envelope = body(result) as Envelope;
  }
  throw new Error("The planning run never reached the action");
}

it("returns the refused criterion to the hosted action reader without granting a Define", async () => {
  const sha = createHash("sha256").update(PLANNING_START.feature_description).digest("hex");
  const { run_id, action, seen } = await driveUntil(refusingHost("- AC-002: Given `--until ci`"), () => false, {
    ...PLANNING_START, planning_stage: "define", accepted_intent_v1: { source_sha256: sha, feature_sha256: sha },
  });
  const page = body(await call("get_pipeline_state", { run_id, format: "action", invocation_offset: 0 }));
  // Its drafter repaired from the review once; the same finding came back, and with it the host's turn.
  expect(seen.filter((done) => done.kind === "write_file" && done.path.includes("10-verification-report"))).toHaveLength(2);
  const diagnostic = { blocked_claims: [
    { claim_type: "acceptance_criteria_completeness", claim_id: REFUSED, ordinal: expect.any(Number), verdict: "FAIL" },
  ] };
  expect(action).toMatchObject({ kind: "done", outcome: { status: "needs_attention" } });
  expect(action).toHaveProperty("define_refusal_v1", diagnostic);
  expect(page.action).toHaveProperty("define_refusal_v1", diagnostic);
  const refused = await call("get_pipeline_state", { run_id, format: "define_handoff_v1" });
  expect(refused.isError).toBe(true);
});

describe("a planning run whose review refuses a criterion (the shape of the real runs 3 and 4)", () => {
  it("asks the operator about the finding after its report, instead of ending", async () => {
    const { action, seen } = await driveUntil(refusingHost(), (pending) => pending.kind === "ask_user" &&
      pending.question_id !== "clarification_answer" && pending.question_id !== "clarification_continue");
    // The review ran in full and its report was written, as in the real runs.
    expect(seen.at(-2)).toMatchObject({ kind: "write_file", path: expect.stringMatching(/\/10-verification-report\.md$/) });
    // The real runs ended here: { kind: "done", outcome: { status: "needs_attention",
    // reasons: ["N claim(s) carry a blocked verdict (FAIL): …", "The current verification policy requires attention."] } }.
    expect(action.kind, JSON.stringify(action).slice(0, 400)).toBe("ask_user");
    if (action.kind !== "ask_user") return;
    expect(action.question_id).toMatch(/^define_finding_[a-f0-9]{64}$/);
    expect(action.header).toBe(`Review finding 1 of 1: ${REFUSED} FAIL`);
    expect(action.description).toContain(REFUSED_LINE.slice("- AC-002: ".length));
    expect(action.description).toContain(REASON);
    expect(action.options?.map(({ label }) => label)).toEqual(["Repair from the review", "Stop"]);
    expect(action.multi_select).toBe(false);
  });

  it("serves no Define while the finding is open, and ends as the real runs did when the operator stops", async () => {
    const { run_id, action } = await driveUntil(refusingHost(), (pending) => pending.kind === "ask_user" &&
      pending.question_id.startsWith("define_finding_"));
    if (action.kind !== "ask_user") throw new Error(`Expected the question, got ${action.kind}`);
    const pending = await call("get_pipeline_state", { run_id, format: "define_handoff_v1" });
    expect(pending.isError).toBe(true);
    expect(body(pending)).toHaveProperty("error.code", "define_not_pending");

    const stopped = await call("submit_action_result", {
      run_id, result: { kind: "user_answer", question_id: action.question_id, selected: ["Stop"] },
    });
    const ended = { kind: "done", outcome: { status: "needs_attention", reasons: [
      `1 claim(s) carry a blocked verdict (FAIL): ${REFUSED}.`, "The current verification policy requires attention.",
    ] } };
    expect(body(stopped)).toMatchObject({ current_step: "complete", action: ended });
    // A finished run answers a later submission with the same end: an answer cannot reopen it.
    const later = await call("submit_action_result", {
      run_id, result: { kind: "user_answer", question_id: action.question_id, selected: [], freeform: "Print the stop." },
    });
    expect(body(later)).toMatchObject({ current_step: "complete", action: ended });
    const refused = await call("get_pipeline_state", { run_id, format: "define_handoff_v1" });
    expect(refused.isError).toBe(true);
    expect(body(refused)).toHaveProperty("error.code", "define_not_ready");
  });
});
