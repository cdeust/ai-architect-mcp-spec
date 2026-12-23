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
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  awaitsDefineAcceptance, DEFINE_ACCEPTANCE_QUESTION, NextActionSchema, PipelineStateSchema, readDefineHandoff, type PipelineState,
} from "@prd-gen/orchestration";
import { runs } from "../pipeline-runs.js";
import { registerPipelineTools } from "../pipeline-tools.js";
import { readText } from "./helpers/read-text.js";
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
  plan_define_mismatch: "Hosted Plan requires the exact reviewed Define files for this intent, Step, policy and route pair.",
  plan_stage_incomplete: "Hosted Define requires plan_step, prd_context and an accepted, nonblank intent.",
  plan_policy_requires_step: "Policy skills require a planning run.",
  plan_grounding_requires_step: "Codebase observations require a planning run.",
  plan_intent_mismatch: "An accepted intent requires plan_step and the exact feature_description accepted by the host.",
  plan_external_codebase_unsupported: "A planning run connects Architect OS to Spec only: it takes no codebase_path.",
  plan_models_unavailable:
    "Configure PRD_GEN_PLAN_DRAFTER and PRD_GEN_PLAN_REVIEWER (provider/model) with different models for plan drafting and review. " +
    "PRD_GEN_PLAN_VERDICT_CAP, when it is set, is a positive whole number: the most self-check verdicts the operator pays for. Unset, every claim is judged.",
  cortex_mode_unsupported: "A run with plan_step makes no Cortex call (cortex_enabled false); any other run calls Cortex (cortex_enabled true).",
  plan_panel_route_required:
    "This planning run may draft a section whose architecture claims need a second, independent judge: configure PRD_GEN_PLAN_PANEL_REVIEWER (provider/model) with a model other than the drafter's and the reviewer's, or declare a prd_context and request_size that plan no such section.",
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

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const accepted = (feature: string) => ({
  source_sha256: hash("<!-- human draft -->\r\n" + feature),
  feature_sha256: hash(feature),
});

describe("accepted_intent_v1: the host's decision, not a model or file receipt", () => {
  it("requires a complete accepted intent and declared context for hosted Define", async () => {
    configure({});
    const start = { ...PLANNING_START, planning_stage: "define", accepted_intent_v1: accepted(PLANNING_START.feature_description) };
    await refused({ ...start, prd_context: undefined }, "plan_stage_incomplete");
    await refused({ ...start, accepted_intent_v1: undefined }, "plan_stage_incomplete");
    await refused({ ...start, feature_description: "  ", accepted_intent_v1: accepted("  ") }, "plan_stage_incomplete");
    await refused({ ...start, plan_step: undefined }, "plan_intent_mismatch");
    expect((await call("start_pipeline", { ...start, planning_stage: "other" })).isError).toBe(true);
  });

  it("refuses an outdated feature digest or a non-planning request", async () => {
    configure({});
    const accepted_intent_v1 = accepted(PLANNING_START.feature_description);
    await refused({ ...PLANNING_START, accepted_intent_v1, feature_description: "Changed" }, "plan_intent_mismatch");
    await refused({ feature_description: PLANNING_START.feature_description, accepted_intent_v1 }, "plan_intent_mismatch");
  });

  it("does not mistake ready, a partial digest or a file receipt for a decision", async () => {
    configure({});
    for (const accepted_intent_v1 of [
      { status: "ready" }, { source_sha256: hash("draft") },
      { source_sha256: "wrong", feature_sha256: hash(PLANNING_START.feature_description) },
      { ...accepted(PLANNING_START.feature_description), kind: "file_written" },
    ]) {
      const bad = await call("start_pipeline", { ...PLANNING_START, accepted_intent_v1 });
      expect(bad.isError).toBe(true);
    }
  });
});

async function finish(envelope: { run_id: string; action: unknown }, respond: ReturnType<typeof makePlanningHost>) {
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

describe("a Define from Codebase observations", () => {
  const symbol = { qualified_name: "src/reader.ts::read<T>", file_path: "src/reader.ts", match_mode: "exact_name" };
  const grounding = {
    commit: "a".repeat(40), tree: "b".repeat(40),
    producer: { version: "0.15.0", binary_sha256: hash("Codebase") },
    graph_stats: { nodes: 3, edges: 2, communities: 1, processes: 0 },
    matched_symbols: [symbol],
  };
  const start = { ...PLANNING_START, planning_stage: "define", define_grounding_v1: grounding,
    accepted_intent_v1: accepted(PLANNING_START.feature_description) };

  it("binds the exact projection in the draft and scope review, without changing intent or disclosing the graph", async () => {
    configure({});
    const result = await call("start_pipeline", start);
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    const first = body(result) as { run_id: string; action: unknown };
    const digest = hash(JSON.stringify(grounding));
    expect(first).toHaveProperty("state_summary.define_grounding_sha256", digest);
    const host = makePlanningHost();
    const reads = new Set<string>();
    const end = await finish(first, action => {
      if (action.kind === "spawn_subagents" && /^(section_generate_|self_check_scope_coverage_)/.test(action.batch_id)) {
        reads.add(action.batch_id.startsWith("section_") ? "draft" : "review");
        for (const { prompt } of action.invocations) {
          expect(prompt).toContain(JSON.stringify(grounding).replaceAll("<", "\\u003c"));
          expect(prompt).not.toContain("read<T>");
          expect(prompt).toContain("Codebase observations are advisory");
        }
      }
      return host(action);
    });
    expect(end.action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect([...reads]).toEqual(["draft", "review"]);
    const review = await call("get_pipeline_state", { run_id: first.run_id, format: "define_review_v1", plan_step: PLAN_STEP });
    expect(body(review)).toMatchObject({ define_grounding_sha256: digest, accepted_intent_v1: start.accepted_intent_v1 });
    expect(review.content[0]!.text).not.toContain("reader.ts");
    const found = runs.find(first.run_id);
    if (found.kind !== "found" || found.run.action?.kind !== "done") throw new Error("Missing hosted run");
    const request = { ...found.run.state.planning_request, define_grounding_v1: { ...grounding, tree: "c".repeat(40) } };
    runs.keep(PipelineStateSchema.parse({ ...found.run.state, planning_request: request }), found.run.action);
    const changed = await call("get_pipeline_state", { run_id: first.run_id, format: "define_review_v1", plan_step: PLAN_STEP });
    expect(changed.isError).toBe(true);
  });

  it("refuses grounding outside a planning run and rejects unfiltered or incompatible observations", async () => {
    configure({});
    await refused({ feature_description: start.feature_description, define_grounding_v1: grounding }, "plan_grounding_requires_step");
    await refused({ ...start, plan_step: undefined }, "plan_grounding_requires_step");
    for (const bad of [
      { ...start, define_grounding_v1: { ...grounding, tree: "b".repeat(64) } },
      { ...start, define_grounding_v1: { ...grounding, candidate_symbols: [] } },
      { ...start, define_grounding_v1: { ...grounding, matched_symbols: [{ ...symbol, match_mode: "lexical" }] } },
      { ...start, define_grounding_v1: { ...grounding, matched_symbols: [{ ...symbol, file_path: "../outside" }] } },
      { ...start, define_grounding_v1: { ...grounding, matched_symbols: [symbol, symbol] } },
      { ...start, planning_stage: undefined, define_grounding_v1: { ...grounding, matched_symbols: [symbol, symbol] } },
    ]) expect((await call("start_pipeline", bad)).isError).toBe(true);
  });

  it("carries the same observations through a run that asks its operator, up to the reviewed plan", async () => {
    configure({});
    const observed = {
      ...grounding,
      matched_paths: ["src/reader.ts"],
      unresolved_references: [{ reference: "src/gone.ts", reason: "no_path" }],
    };
    const interactive = { ...PLANNING_START, define_grounding_v1: observed };
    const result = await call("start_pipeline", interactive);
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    const first = body(result) as { run_id: string; action: unknown };
    const digest = hash(JSON.stringify(observed));
    expect(first).toHaveProperty("state_summary.define_grounding_sha256", digest);
    expect(first).not.toHaveProperty("state_summary.planning_stage");
    expect(result.content[0]!.text.slice(result.content[0]!.text.indexOf("state_summary"))).not.toContain("unresolved_references");

    const packet = JSON.stringify(observed).replaceAll("<", "\\u003c");
    const answers: string[] = [];
    const held = new Map<string, Set<boolean>>();
    let accepted_question = 0;
    const host = makePlanningHost();
    const end = await finish(first, (action) => {
      if (action.kind === "ask_user" && action.question_id === "define_acceptance") accepted_question++;
      if (action.kind === "spawn_subagents") {
        const role = /^(clarification_compose|section_generate|self_check_scope_coverage|spec_plan_draft|spec_plan_review)/.exec(action.batch_id)?.[0]
          ?? "judge";
        const seen = held.get(role) ?? new Set();
        for (const { prompt } of action.invocations) {
          expect(prompt).not.toContain("read<T>");
          seen.add(prompt.includes(packet));
          // A judge weighs what the operator answered beside what the graph shows.
          if (role === "judge" && prompt.includes("operator_answers")) answers.push(prompt);
        }
        held.set(role, seen);
      }
      return host(action);
    });
    expect(end.action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
    expect(accepted_question).toBe(1);
    for (const role of ["clarification_compose", "section_generate", "self_check_scope_coverage"]) {
      expect([role, [...held.get(role)!]]).toEqual([role, [true]]);
    }
    expect(answers.length).toBeGreaterThan(0);

    const get = (format: string) => call("get_pipeline_state", { run_id: first.run_id, format, plan_step: PLAN_STEP });
    const summary = body(await get("summary"));
    expect(summary).toHaveProperty("state_summary.define_grounding_sha256", digest);
    const reviewed = body(await get("reviewed_plan_v1"));
    expect(reviewed).toMatchObject({ reviewed_plan: { run_id: first.run_id, verdict: { status: "clear" } } });
    expect(body(await get("define_handoff_v1"))).toHaveProperty("handoff.run_id", first.run_id);
    // The hosted receipt is the hosted stage's alone.
    expect(body(await get("define_review_v1"))).toHaveProperty("error.code", "define_review_unavailable");

    // Other observations, or none, are not those the Define was reviewed on: neither it nor its plan is served.
    const found = runs.find(first.run_id);
    if (found.kind !== "found" || found.run.action?.kind !== "done") throw new Error("Missing run");
    for (const define_grounding_v1 of [{ ...observed, tree: "c".repeat(40) }, undefined]) {
      const planning_request = { ...found.run.state.planning_request, define_grounding_v1 };
      runs.keep(PipelineStateSchema.parse({ ...found.run.state, planning_request }), found.run.action);
      expect(body(await get("reviewed_plan_v1"))).toHaveProperty("error.code", "define_not_ready");
    }
  });
});

describe("planning policy on the MCP surface", () => {
  const skill = { name: "dates-iso", text: "Display all dates as ISO 8601.\r\n" };
  const policy_skills = { target_sha256: hash("target"), commit: "d".repeat(40), skills: [skill] };

  it("acknowledges exact policy digests but no policy text, and keeps the private input", async () => {
    configure({});
    const start = await call("start_pipeline", { ...PLANNING_START, policy_skills });
    expect(start.isError).toBeFalsy();
    const envelope = body(start) as { run_id: string; action: unknown };
    expect(envelope).toHaveProperty("state_summary.policy_skills",
      { ...policy_skills, skills: [{ name: skill.name, sha256: hash(skill.text) }] });
    expect(JSON.stringify(body(start).state_summary)).not.toContain("Display all dates");
    const full = await call("get_pipeline_state", { run_id: envelope.run_id, format: "full" });
    expect(body(full)).toHaveProperty("state.planning_request.policy_skills", policy_skills);
    const { tools } = await client.listTools();
    expect(tools.find(t => t.name === "start_pipeline")!.inputSchema.properties?.policy_skills)
      .toMatchObject({ type: "object", description:
        "For plan_step only: ordered repository policy data supplied by the caller, not verified by Spec against Git." });
    const { action } = await finish(envelope, makePlanningHost());
    expect(action).toMatchObject({ kind: "done", outcome: { status: "needs_attention" } });
  });

  it.each([undefined, "define"])("binds policy digests on planning stage %s", async planning_stage => {
    configure({});
    const accepted_intent_v1 = accepted(PLANNING_START.feature_description);
    const start = await call("start_pipeline", { ...PLANNING_START, policy_skills, planning_stage, accepted_intent_v1 });
    const answer = makePlanningHost();
    const { run_id, action } = await finish(body(start) as { run_id: string; action: unknown }, request => {
      const result = answer(request);
      if (result.kind === "subagent_batch_result" && result.batch_id === "section_generate_acceptance_criteria") {
        for (const response of result.responses) {
          response.raw_text = response.raw_text!.replace("AC-001: ", "AC-001: [policy:dates-iso] Display dates as YYYY-MM-DD. ");
        }
      }
      return result;
    });
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    const get = (format: string) => call("get_pipeline_state", { run_id, format, plan_step: PLAN_STEP });
    expect(body(await get("define_handoff_v1"))).toHaveProperty("handoff.run_id", run_id);
    const evidence = await get("define_review_v1");
    if (planning_stage) {
      expect(body(evidence)).toMatchObject({
        run_id, accepted_intent_v1, step: PLAN_STEP,
        policy_skills: { ...policy_skills, skills: [{ name: skill.name, sha256: hash(skill.text) }] },
      });
      expect(evidence.content[0]!.text).not.toContain("Display all dates");
      expect(body(await get("reviewed_plan_v1"))).toHaveProperty("error.code", "define_not_accepted");
      return;
    }
    expect(body(evidence)).toHaveProperty("error.code", "define_review_unavailable");
    expect(body(await get("reviewed_plan_v1"))).toHaveProperty("reviewed_plan.policy_skills.commit", policy_skills.commit);
    for (const format of ["verified_plan_v1", "implementation_review_v1"]) {
      const refused = await get(format);
      expect(refused.isError).toBe(true);
      expect(refused.content[0]?.type).toBe("text");
      expect(body(refused)).toEqual({ error: {
        code: "policy_reviewed_plan_required", message: "This run binds repository policies. Request reviewed_plan_v1.",
      } });
    }
  });

  it("reads a state whose undroppable part is over the budget by the pages of the whole state", async () => {
    configure({});
    const start = await call("start_pipeline", { ...PLANNING_START, policy_skills });
    const { run_id } = body(start) as { run_id: string };
    const saved = runs.find(run_id);
    if (saved.kind !== "found" || !saved.run.action) throw Error("The new run was not kept");
    const { state, action } = saved.run;
    const large = { ...state, feature_description: "x".repeat(250_000) };
    runs.keep(large, action);
    const get = (args: Record<string, unknown>) => call("get_pipeline_state", args);
    // No page was asked for: the reply is the first one all the same, and not a refusal.
    const { value, pages } = await readText(get, { run_id, format: "full" });
    expect(value).toEqual(JSON.parse(JSON.stringify(large)));
    expect(pages).toBe(3);
    for (const format of ["action", "summary"]) {
      const result = await get({ run_id, format });
      expect(result.isError).toBeFalsy();
      expect(result.content[0]!.text.length).toBeLessThanOrEqual(100_000);
    }
    // At the end of the text there is no page left to give.
    const past = await get({ run_id, format: "full", text_offset: JSON.stringify(large).length });
    expect(past.isError).toBe(true);
    expect(past.content[0]!.text).toMatch(/text_offset \d+ out of range/);
  });

  it("starts with a policy longer than one response, whole", async () => {
    configure({});
    const skills = Array.from({ length: 40 }, (_, i) => ({ name: "iso-" + i, text: "x".repeat(16_385) }));
    const started = await call("start_pipeline", { ...PLANNING_START, policy_skills: { ...policy_skills, skills } });
    expect(started.isError, started.content[0]?.text).toBeFalsy();
    const { run_id } = body(started) as { run_id: string };
    const { value } = await readText(get => call("get_pipeline_state", get), { run_id, format: "full", text_offset: 0 });
    expect(value).toHaveProperty("planning_request.policy_skills.skills", skills);
  });

  it("refuses policies outside planning and malformed policies before any invocation", async () => {
    configure({});
    await refused({ feature_description: "Dates", policy_skills }, "plan_policy_requires_step");
    for (const patch of [{ skills: [] }, { skills: [skill, skill] }, { commit: "main" }, { path: "local" }]) {
      expect((await call("start_pipeline", { ...PLANNING_START, policy_skills: { ...policy_skills, ...patch } })).isError)
        .toBe(true);
    }
  });
});

describe("start_pipeline for a planning run", () => {
  it("publishes plan_step and cortex_enabled with what they mean", async () => {
    const { tools } = await client.listTools();
    const start = tools.find((tool) => tool.name === "start_pipeline")!;
    const properties = start.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(properties.reviewed_define_v1).toMatchObject({
      type: "object", required: ["define_handoff_v1", "define_review_v1"],
      description: "Start Plan alone from the host-accepted Define. Supply both exact compact JSON files with terminal LF, plan_step and accepted_intent_v1. The host verifies the Git merge.",
    });
    expect(properties.accepted_intent_v1?.description).toBe(
      "For plan_step only: host attestation of the accepted source revision and exact UTF-8 feature_description. No raw draft or path.");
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

  // architect-os rehearsal of 2026-12-18 (run_mxs9z72x_027i9g): without a panel route, a standard feature run drafted
  // for ten paid minutes before its self-check stopped on architecture_panel_route_required. The plan says it at start.
  it.each([
    ["a standard feature", { request_size: "standard" }],
    ["a feature of undeclared size", { request_size: undefined }],
    ["an undeclared kind, which may be an incident", { prd_context: undefined }],
  ])("refuses %s without a panel reviewer, before any action", async (_name, change) => {
    configure({});
    const before = runs.inFlightCount();
    await refused({ ...PLANNING_START, ...change }, "plan_panel_route_required");
    expect(runs.inFlightCount()).toBe(before);
  });

  // A tiny feature plans no such section: every other case of this file starts one without a panel reviewer.
  it("takes the panel reviewer from the server's environment, and starts a standard feature with it", async () => {
    configure({ PRD_GEN_PLAN_PANEL_REVIEWER: routeEnv(panel) });
    const { state } = await startedState({ ...PLANNING_START, request_size: "standard" });
    expect(state.planning_request).toEqual({ step: PLAN_STEP, drafter, reviewer, panel_reviewer: panel, verdict_cap: PLANNING_VERDICT_CAP });
  });

  it.each([["unset", undefined], ["empty", ""]])("judges every claim when the verdict cap is %s", async (_name, value) => {
    configure({ PRD_GEN_PLAN_VERDICT_CAP: value });
    const { state } = await startedState(PLANNING_START);
    expect(state.planning_request).toStrictEqual({ step: PLAN_STEP, drafter, reviewer });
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
  async function drive(named?: Parameters<typeof makePlanningHost>[0], start: Record<string, unknown> = PLANNING_START) {
    configure({});
    const respond = makePlanningHost(named);
    const started = await call("start_pipeline", start);
    expect(started.isError, started.content[0]?.text).toBeFalsy();
    const envelope = body(started) as { run_id: string; action: unknown };
    if (start.planning_stage) expect(envelope).toHaveProperty("state_summary.planning_stage", "define");
    else expect(envelope).not.toHaveProperty("state_summary.planning_stage");
    if (start.accepted_intent_v1) expect(envelope).toHaveProperty("state_summary.accepted_intent_v1", start.accepted_intent_v1);
    else expect(envelope).not.toHaveProperty("state_summary.accepted_intent_v1");
    return finish(envelope, respond);
  }

  async function reviewedDefineFiles() {
    const accepted_intent_v1 = accepted(PLANNING_START.feature_description);
    const { run_id } = await drive(undefined, { ...PLANNING_START, planning_stage: "define", accepted_intent_v1 });
    const read = async (format: string) => {
      const result = await call("get_pipeline_state", { run_id, format, plan_step: PLAN_STEP });
      expect(result.isError).toBeFalsy();
      return result.content[0]!.text + "\n";
    };
    return {
      ...PLANNING_START, accepted_intent_v1,
      reviewed_define_v1: { define_handoff_v1: await read("define_handoff_v1"), define_review_v1: await read("define_review_v1") },
    };
  }

  it("starts a fresh Plan with only the exact hosted files and independently reviews that Plan", async () => {
    const start = await reviewedDefineFiles();
    const { define_handoff_v1, define_review_v1 } = start.reviewed_define_v1;
    const source = JSON.parse(define_review_v1);
    const find = runs.find.bind(runs);
    const isolated = vi.spyOn(runs, "find").mockImplementation(id =>
      id === source.run_id ? { kind: "unknown" } : find(id));
    try {
      const result = await call("start_pipeline", start);
      expect(result.isError, result.content[0]?.text).toBeFalsy();
      const first = body(result) as { run_id: string; action: unknown };
      expect(first.run_id).not.toBe(source.run_id);
      expect(first).toHaveProperty("state_summary.planning_stage", "plan");
      expect(first.action).toMatchObject({ kind: "spawn_subagents", batch_id: expect.stringMatching(/^spec_plan_draft_/) });
      const get = (format: string) => call("get_pipeline_state", { run_id: first.run_id, format, plan_step: PLAN_STEP });
      expect(body(await get("reviewed_plan_v1"))).toHaveProperty("error.code", "plan_review_required");
      const batches: string[] = [];
      const host = makePlanningHost();
      const { action } = await finish(first, request => {
        if (request.kind !== "spawn_subagents") throw new Error("Unexpected hosted action " + request.kind);
        batches.push(request.batch_id);
        return host(request);
      });
      expect(batches).toEqual([expect.stringMatching(/^spec_plan_draft_/), expect.stringMatching(/^spec_plan_review_/)]);
      expect(action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
      expect((await get("define_handoff_v1")).content[0]!.text + "\n").toBe(define_handoff_v1);
      expect(body(await get("reviewed_plan_v1"))).toMatchObject({
        reviewed_plan: { run_id: source.run_id, define_sha256: hash(define_handoff_v1), verdict: { status: "clear" } },
        define_review: source.define_review,
      });
      expect((await get("define_review_v1")).isError).toBe(true);
      for (const format of ["verified_plan_v1", "implementation_review_v1"]) {
        const refused = await get(format);
        expect(refused.isError).toBe(true);
        expect(body(refused)).toEqual({ error: {
          code: "reviewed_plan_required", message: "Hosted Plan serves only reviewed_plan_v1.",
        } });
      }
    } finally { isolated.mockRestore(); }
  });

  it("rejects a partial, foreign or conflicting hosted Plan before dispatch", async () => {
    const start = await reviewedDefineFiles();
    const before = runs.inFlightCount();
    const { define_handoff_v1, define_review_v1 } = start.reviewed_define_v1;
    for (const change of [
      { accepted_intent_v1: undefined },
      { accepted_intent_v1: { ...start.accepted_intent_v1, source_sha256: hash("other") } },
      { plan_step: "other" }, { planning_stage: "define" },
      { feature_description: " ", accepted_intent_v1: accepted(" "), reviewed_define_v1: {
        define_handoff_v1, define_review_v1: JSON.stringify({ ...JSON.parse(define_review_v1), accepted_intent_v1: accepted(" ") }) + "\n",
      } },
      { reviewed_define_v1: { define_handoff_v1, define_review_v1: define_review_v1.trimEnd() } },
      { reviewed_define_v1: { define_handoff_v1: "not JSON", define_review_v1 } },
      { plan_step: undefined, accepted_intent_v1: undefined, cortex_enabled: undefined },
      { define_grounding_v1: {
        commit: "a".repeat(40), tree: "b".repeat(40), producer: { version: "0.15.0", binary_sha256: hash("Codebase") },
        graph_stats: { nodes: 3, edges: 2, communities: 1, processes: 0 },
        matched_symbols: [{ qualified_name: "src/a.ts::a", file_path: "src/a.ts", match_mode: "exact_name" }],
      } },
    ]) await refused({ ...start, ...change }, "plan_define_mismatch");
    await refused({ ...start, feature_description: "Changed" }, "plan_intent_mismatch");
    const missing = await call("start_pipeline", { ...start, reviewed_define_v1: { define_handoff_v1 } });
    expect(missing.isError).toBe(true);
    expect(runs.inFlightCount()).toBe(before);
  });

  it("dispatches no panel for Plan and withholds a proposal if its independent review fails", async () => {
    const start = await reviewedDefineFiles();
    const result = await call("start_pipeline", { ...start, request_size: "standard" });
    expect(result.isError).toBeFalsy();
    const host = makePlanningHost();
    const { run_id, action } = await finish(body(result) as { run_id: string; action: unknown }, request => {
      const reply = host(request);
      if (reply.kind === "subagent_batch_result" && reply.batch_id.startsWith("spec_plan_review_")) {
        reply.responses[0]!.raw_text = "{}";
      }
      return reply;
    });
    expect(action).toMatchObject({ kind: "done", outcome: { status: "needs_attention" } });
    expect(body(await call("get_pipeline_state", { run_id, format: "reviewed_plan_v1", plan_step: PLAN_STEP })))
      .toHaveProperty("error.code", "plan_review_required");
  });

  it("refuses a hosted checkpoint with missing inputs, decisions or a Plan", async () => {
    const accepted_intent_v1 = accepted(PLANNING_START.feature_description);
    const { run_id } = await drive(undefined, { ...PLANNING_START, planning_stage: "define", accepted_intent_v1 });
    const found = runs.find(run_id);
    if (found.kind !== "found") throw new Error("Missing hosted run");
    const parsed = PipelineStateSchema.parse(found.run.state);
    const invalid = [
      { planning_request: { ...parsed.planning_request, accepted_intent_v1: undefined } },
      { feature_description: "  ", planning_request: { ...parsed.planning_request, accepted_intent_v1: accepted("  ") } },
      { prd_context: null }, { semantic_review_requested: undefined },
      { clarifications: [{ round: 1, question: "Context?", answer: "Changed", asked_at: "now" }] },
      { accepted_define: { define_sha256: hash("proposal") } }, { planning: { input_sha256: hash("draft") } },
    ];
    for (const change of invalid) {
      expect(PipelineStateSchema.safeParse({ ...parsed, ...change }).error?.issues.map(issue => issue.message))
        .toEqual(["Hosted Define requires a complete accepted intent, context and review, without operator answers or a Plan."]);
    }
  });

  it("requires the review reply bound to the ledger for the hosted companion", async () => {
    const accepted_intent_v1 = accepted(PLANNING_START.feature_description);
    const { run_id } = await drive(undefined, { ...PLANNING_START, accepted_intent_v1, planning_stage: "define" });
    const found = runs.find(run_id);
    if (found.kind !== "found") throw new Error("Missing hosted run");
    const { state, action } = found.run;
    if (action?.kind !== "done") throw new Error("Missing completion");
    const model_receipts = state.model_receipts!.map(receipt =>
      receipt.invocation_id.startsWith("self_check_scope_") ? { ...receipt, reply_sha256: undefined } : receipt);
    for (const change of [{ model_receipts }, { passed_define: undefined }]) {
      runs.keep({ ...state, ...change }, action);
      const review = await call("get_pipeline_state", { run_id, format: "define_review_v1", plan_step: PLAN_STEP });
      expect(review.isError).toBe(true);
      expect(body(review)).toEqual({ error: {
        code: "define_review_unavailable", message: "A clear hosted Define review for this Step is required.",
      } });
    }
  });

  it("keeps the original source revision through the full independent Plan replay", async () => {
    const accepted_intent_v1 = accepted(PLANNING_START.feature_description);
    const { run_id, action } = await drive(undefined, { ...PLANNING_START, accepted_intent_v1 });
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    const full = await call("get_pipeline_state", { run_id, format: "full" });
    const state = PipelineStateSchema.parse(body(full).state);
    expect(state.verification_policy).toBeNull();
    expect(state.passed_define?.accepted_intent_v1).toEqual(accepted_intent_v1);
    expect(state.planning_request?.accepted_intent_v1).toEqual(accepted_intent_v1);
    expect(state.feature_description).toBe(PLANNING_START.feature_description);
    const stale = PipelineStateSchema.safeParse({ ...state, feature_description: state.feature_description + " " });
    expect(stale.error?.issues.map((issue) => issue.message)).toEqual([
      "PipelineState: feature_description differs from the accepted intent.",
    ]);
    const changed = { ...accepted_intent_v1, source_sha256: hash("same text, different source") };
    const planning_request = { ...state.planning_request!, accepted_intent_v1: changed };
    expect(readDefineHandoff({ ...state, planning_request }, null)).toHaveProperty("error.code", "define_not_ready");
    const reviewed = await call("get_pipeline_state", { run_id, format: "reviewed_plan_v1", plan_step: PLAN_STEP });
    expect(body(reviewed)).toHaveProperty("reviewed_plan.verdict.status", "clear");
  });

  // spec-slice: intent-artifact (docs/diagrams/spec-slice.json: this test proves the capability)
  it("exports a verified intent.md receipt alongside 01-prd.md on accepted_intent_v1 runs and omits it on legacy runs", async () => {
    async function driveRecordingWrites(start: Record<string, unknown>) {
      configure({});
      const written = new Map<string, string>();
      const baseHost = makePlanningHost();
      const envelope = body(await call("start_pipeline", start)) as { run_id: string; action: unknown };
      const done = await finish(envelope, action => {
        if (action.kind === "write_file") written.set(action.path, action.content);
        return baseHost(action);
      });
      return { ...done, written };
    }

    const accepted_intent_v1 = accepted(PLANNING_START.feature_description);
    const acceptedRun = await driveRecordingWrites({ ...PLANNING_START, accepted_intent_v1 });
    expect(acceptedRun.action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    const intentPath = `prd-output/${acceptedRun.run_id.slice(0, 8)}/intent.md`;
    expect(acceptedRun.written.has(intentPath)).toBe(true);
    const intentText = acceptedRun.written.get(intentPath)!;
    expect(intentText).toContain(`Run ID: ${acceptedRun.run_id}`);
    expect(intentText).toContain(`Source SHA-256: ${accepted_intent_v1.source_sha256}`);
    expect(intentText).toContain(`Feature SHA-256: ${accepted_intent_v1.feature_sha256}`);
    expect(intentText).toContain(PLANNING_START.feature_description);
    expect(intentText).toContain("### clarification:1:1");
    const full = await call("get_pipeline_state", { run_id: acceptedRun.run_id, format: "full" });
    expect((body(full) as { state: PipelineState }).state.written_files).toContain(intentPath);

    const legacyRun = await driveRecordingWrites(PLANNING_START);
    expect(legacyRun.action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect([...legacyRun.written.keys()].some(path => path.endsWith("intent.md"))).toBe(false);
  });

  it("never carries the benchmark's arm that reuses a reviewed prefix of the Define, even asked for by name", async () => {
    const { run_id } = await drive(undefined, { ...PLANNING_START, define_revision_experiment: "reuse-reviewed-prefix-v1" });
    const found = runs.find(run_id);
    if (found.kind !== "found") throw new Error("The run was not kept");
    expect(found.run.state).toMatchObject({ current_step: "complete", planning_request: { step: PLAN_STEP } });
    expect(found.run.state).not.toHaveProperty("define_revision_experiment");
  });

  it("serves the Define and no plan format while the operator's acceptance waits, then the same Define at done", async () => {
    configure({});
    const respond = makePlanningHost();
    let envelope = body(await call("start_pipeline", PLANNING_START)) as { run_id: string; action: unknown };
    const { run_id } = envelope;
    for (let turn = 0; turn < 300 && !awaitsDefineAcceptance(NextActionSchema.parse(envelope.action)); turn++) {
      const action = NextActionSchema.parse(envelope.action);
      if (action.kind === "done" || action.kind === "failed") throw new Error(`The run ended before the pause: ${action.kind}`);
      envelope = body(await call("submit_action_result", { run_id, result: respond(action) })) as typeof envelope;
    }
    expect(envelope.action).toEqual(DEFINE_ACCEPTANCE_QUESTION);
    const define = await call("get_pipeline_state", { run_id, format: "define_handoff_v1" });
    expect(define.isError).toBe(false);
    expect(body(define)).toHaveProperty("handoff.run_id", run_id);
    for (const format of ["reviewed_plan_v1", "verified_plan_v1", "implementation_review_v1"]) {
      const refused = await call("get_pipeline_state", { run_id, format, plan_step: PLAN_STEP });
      expect(refused.isError, format).toBe(true);
      expect(body(refused), format).toEqual({ error: {
        code: "define_not_accepted", message: "The operator has not accepted this Define: no Plan is drafted or served from it.",
      } });
    }
    const accepted = await call("submit_action_result", { run_id,
      result: { kind: "user_answer", question_id: "define_acceptance", selected: ["accept"], freeform: "" } });
    expect(body(accepted)).toHaveProperty("action.purpose", "draft");
    const { action } = await finish(body(accepted) as typeof envelope, respond);
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
    expect((await call("get_pipeline_state", { run_id, format: "define_handoff_v1" })).content[0]!.text).toBe(define.content[0]!.text);
  });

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

const EXPECTED_IMPACT_SHA256 = "4d0b69a61ab7b556f945b355c70f7385af0495c6fc6d7cd53d7cbafce5f2e3f1";

function impactFixture() {
  return JSON.parse(readFileSync(
    new URL("../../../../docs/codebase-impact-native-pair.fixture.json", import.meta.url), "utf8",
  ));
}

it("acknowledges exact Codebase impact and exposes it separately without running a model", async () => {
  configure({});
  const capacity = vi.spyOn(runs, "inFlightCount");
  capacity.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValueOnce(0);
  try {
    const { expected: snapshot, evidence, different_snapshot: differentSnapshot } = impactFixture();
    const start = await call("start_pipeline", { ...PLANNING_START, impact_evidence_v1: { expected: snapshot, evidence } });
    expect(start.isError).not.toBe(true);
    const envelope = body(start);
    expect(envelope).toHaveProperty("state_summary.impact_evidence_v1_sha256", EXPECTED_IMPACT_SHA256);
    const view = await call("get_pipeline_state", { run_id: envelope.run_id, format: "plan_impact_context_v1", plan_step: PLAN_STEP });
    expect(view.isError).not.toBe(true);
    expect(body(view)).toMatchObject({ run_id: envelope.run_id, step: PLAN_STEP, impact: {
      evidence_sha256: EXPECTED_IMPACT_SHA256,
      provenance: "supplied_not_attested", approval_binding: "none", facts: evidence.facts, coverage: evidence.coverage,
    } });
    const noContext = await call("get_pipeline_state", { run_id: envelope.run_id, format: "plan_impact_context_v1", plan_step: "other-step" });
    expect(noContext.isError).toBe(true);
    expect(body(noContext)).toStrictEqual({
      error: { code: "plan_impact_unavailable", message: "No applicable impact context for this run and Step." },
    });
    const other = await call("start_pipeline", { ...PLANNING_START,
      impact_evidence_v1: { expected: differentSnapshot, evidence } });
    expect(other.isError).toBe(true);
    expect(body(other)).toHaveProperty("error.code", "plan_impact_not_applicable");
    expect(body(other)).not.toHaveProperty("run_id");
    const ordinary = await call("start_pipeline", PLANNING_START);
    const ordinaryEnvelope = body(ordinary);
    expect(ordinaryEnvelope).not.toHaveProperty("state_summary.impact_evidence_v1_sha256");
    expect(ordinaryEnvelope.action).toStrictEqual(envelope.action);
    const absent = await call("get_pipeline_state", {
      run_id: ordinaryEnvelope.run_id, format: "plan_impact_context_v1", plan_step: PLAN_STEP,
    });
    expect(absent.isError).toBe(true);
    expect(body(absent)).toStrictEqual({
      error: { code: "plan_impact_unavailable", message: "No applicable impact context for this run and Step." },
    });
  } finally {
    capacity.mockRestore();
  }
});


it.each(["stale", "unknown"])("declines a Codebase analysis with %s freshness", async freshness => {
  configure({});
  const capacity = vi.spyOn(runs, "inFlightCount").mockReturnValueOnce(0);
  try {
    const { expected, evidence } = impactFixture();
    const result = await call("start_pipeline", {
      ...PLANNING_START,
      impact_evidence_v1: { expected, evidence: { ...evidence, coverage: { ...evidence.coverage, freshness } } },
    });
    expect(result.isError).toBe(true);
    expect(body(result)).toStrictEqual({
      error: { code: "plan_impact_not_applicable", message: "Impact evidence requires a planning run with the matching fresh snapshot and scope." },
    });
  } finally {
    capacity.mockRestore();
  }
});

it("continues an ordinary PRD start without a Plan impact context", async () => {
  configure({});
  const capacity = vi.spyOn(runs, "inFlightCount").mockReturnValueOnce(0);
  try {
    const ordinary = await call("start_pipeline", {
      feature_description: PLANNING_START.feature_description, prd_context: "feature", skip_preflight: true,
    });
    expect(ordinary.isError).not.toBe(true);
    const envelope = body(ordinary);
    expect(envelope).not.toHaveProperty("state_summary.impact_evidence_v1_sha256");
    const noImpact = await call("get_pipeline_state", {
      run_id: envelope.run_id, format: "plan_impact_context_v1", plan_step: PLAN_STEP,
    });
    expect(noImpact.isError).toBe(true);
    expect(body(noImpact)).toStrictEqual({
      error: { code: "plan_impact_unavailable", message: "No applicable impact context for this run and Step." },
    });
  } finally {
    capacity.mockRestore();
  }
});

it("keeps each ordinary Run's impact context with its own snapshot and Step", async () => {
  configure({});
  const capacity = vi.spyOn(runs, "inFlightCount").mockReturnValue(0);
  try {
    const { expected, evidence, different_snapshot: differentSnapshot } = impactFixture();
    const secondStep = "catalog-review";
    const secondEvidence = {
      coverage: { checked_files: 5, epistemic: "lower-bound", freshness: "fresh", incomplete: 2, truncated: true },
      facts: [{ caller: "billing.mjs::quote", target: differentSnapshot.symbol }],
      producer: { binary_sha256: evidence.producer.binary_sha256, version: evidence.producer.version },
      snapshot: {
        commit: differentSnapshot.commit,
        paths: [...differentSnapshot.paths].sort(),
        symbol: differentSnapshot.symbol,
        tree: differentSnapshot.tree,
      },
      version: evidence.version,
    };
    const first = await call("start_pipeline", {
      ...PLANNING_START, impact_evidence_v1: { expected, evidence },
    });
    const second = await call("start_pipeline", {
      ...PLANNING_START, plan_step: secondStep,
      impact_evidence_v1: { expected: differentSnapshot, evidence: secondEvidence },
    });
    const plain = await call("start_pipeline", { ...PLANNING_START, plan_step: secondStep });
    expect([first, second, plain].map(result => result.isError === true)).toStrictEqual([false, false, false]);
    const one = body(first);
    const two = body(second);
    const three = body(plain);
    expect(new Set([one.run_id, two.run_id, three.run_id]).size).toBe(3);
    const firstDigest = EXPECTED_IMPACT_SHA256;
    const secondDigest = hash(JSON.stringify(secondEvidence));
    expect(secondDigest).not.toBe(firstDigest);
    expect(one).toHaveProperty("state_summary.impact_evidence_v1_sha256", firstDigest);
    expect(two).toHaveProperty("state_summary.impact_evidence_v1_sha256", secondDigest);
    expect(three).not.toHaveProperty("state_summary.impact_evidence_v1_sha256");
    for (const [run, step, digest, supplied] of [
      [two, secondStep, secondDigest, secondEvidence],
      [one, PLAN_STEP, firstDigest, evidence],
    ] as const) {
      const result = await call("get_pipeline_state", {
        run_id: run.run_id, plan_step: step, format: "plan_impact_context_v1",
      });
      expect(result.isError).not.toBe(true);
      expect(body(result)).toStrictEqual({
        run_id: run.run_id, step,
        impact: { ...supplied, evidence_sha256: digest, provenance: "supplied_not_attested", approval_binding: "none" },
      });
    }
    const without = await call("get_pipeline_state", {
      run_id: three.run_id, plan_step: secondStep, format: "plan_impact_context_v1",
    });
    expect(without.isError).toBe(true);
    expect(body(without)).toStrictEqual({
      error: { code: "plan_impact_unavailable", message: "No applicable impact context for this run and Step." },
    });
  } finally {
    capacity.mockRestore();
  }
});
