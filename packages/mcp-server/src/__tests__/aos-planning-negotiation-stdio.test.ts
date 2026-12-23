/**
 * architect-os's side of the planning link, played against the built plugin
 * bundle (`mcp-server/index.js`, the file architect-os pins and starts).
 *
 * Every call, field and check below mirrors architect-os's host-side reader
 * (cdeust/architect-os at f1a9619b):
 *   - tools/define/src/infrastructure/prd-gen.ts:76-102 starts the bundle
 *     with `node <bundle>`, cwd = the host's home and this environment;
 *   - prd-gen.ts:118-131 refuses a producer whose get_pipeline_state
 *     `format` enum lacks define_handoff_v1 or reviewed_plan_v1, or whose
 *     start_pipeline `cortex_enabled` is not `type: "boolean"`;
 *   - prd-gen.ts:135-146 refuses any answer that is not one text part;
 *   - tools/define/src/application/drive-spec.ts:243-253 starts the run;
 *     drive-spec.ts:55-96 reads each pending action page by page
 *     (`specActionPage`, packages/contracts/src/spec-pipeline.ts:21-54);
 *     drive-spec.ts:306-327 reads define_handoff_v1 (+ LF) and
 *     reviewed_plan_v1 at `done`, checks the routes, then
 *     tools/define/src/application/verified-proposal.ts:44-70 checks the
 *     bindings, through parseReviewedPlanReply
 *     (packages/contracts/src/plan.ts:61-115).
 *
 * Two deliberate differences, both the Plan review's independence rule
 * (owner decision of 2026-11-30, types/plan-review.ts:16-31 of the
 * orchestration package), on which architect-os is being aligned:
 *   - each reply's `model_receipt` carries the host session (`session_id`)
 *     beside the route (architect-os spec-pipeline.ts:57-61 sends the route);
 *   - the mirror of parseReviewedPlanReply below requires distinct models,
 *     not distinct providers (architect-os plan.ts:101-104 and
 *     spec-pipeline.ts:94-99 also require distinct providers). The routes of
 *     this test meet both rules.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ActionResult, NextAction } from "@prd-gen/orchestration";
import { drafter, makePlanningHost, panel, PLAN_STEP, PLANNING_START as START, PLANNING_VERDICT_CAP, reviewer, routeEnv } from "./fixtures/planning-host.js";

// Each request of the SDK client is bounded by its default request timeout (DEFAULT_REQUEST_TIMEOUT_MSEC, 60 s,
// @modelcontextprotocol/sdk dist/esm/shared/protocol.d.ts), the guard of a real producer that may never answer,
// and the transport fails it when the producer exits. A case has no wall-clock bound of its own: the 60 to 240 s
// it carried timed the host.
vi.setConfig({ testTimeout: 0 });

const PLUGIN_ROOT = join(__dirname, "..", "..", "..", "..");
const BUNDLE = join(PLUGIN_ROOT, "mcp-server", "index.js");


// --- Mirrors of architect-os's schemas -------------------------------------------------
// packages/contracts/src/spec-pipeline.ts:3-54
const specRoute = z.strictObject({
  provider: z.enum(["openai", "google", "anthropic"]),
  model: z.string().regex(/^[a-z0-9][a-z0-9._:-]*$/),
});
const id = z.string().min(1);
const specInvocation = z.object({
  invocation_id: id, subagent_type: id, description: z.string(), prompt: z.string().min(1), model: id,
  model_route: specRoute, isolation: z.literal("none"), effort: z.enum(["low", "medium", "high"]).optional(),
});
const specHostAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("spawn_subagents"), purpose: z.enum(["draft", "judge", "review", "probe"]), batch_id: id,
    invocations: z.array(specInvocation).min(1) }),
  z.object({ kind: z.literal("ask_user"), question_id: id, header: z.string(), description: z.string(),
    options: z.array(z.object({ label: id, description: z.string().optional() })).nullable(),
    multi_select: z.boolean().default(false) }),
  z.object({ kind: z.literal("write_file"), path: id, content: z.string() }),
  z.object({ kind: z.literal("done"), summary: z.string(),
    outcome: z.object({ status: z.enum(["passed", "needs_attention"]), reasons: z.array(z.string()) }) }),
  z.object({ kind: z.literal("failed"), reason: z.string(), step: id }),
]);
const specRunId = z.string().regex(/^run_[a-z0-9]+_[a-z0-9]+$/);
const offset = z.number().int().nonnegative();
const specActionPage = z.object({
  run_id: specRunId, action: specHostAction,
  __page: z.object({ offset, count: offset, total: offset, next_offset: offset.nullable() }),
});
// packages/contracts/src/plan.ts:61-105
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const planActor = specRoute;
const asWritten = z.string().refine((text) => text.trim().length > 0);
const clearAxis = z.strictObject({
  status: z.literal("clear"),
  citations: z.array(z.strictObject({ source_id: asWritten, quote: asWritten })),
});
const planReview = z.strictObject({
  reviewed_plan: z.strictObject({
    version: z.literal(1), run_id: z.string(), define_sha256: sha, proposal_sha256: sha, plan_sha256: sha,
    proposal: z.strictObject({ step: asWritten, objective: asWritten, verification: asWritten,
      acceptance_ids: z.array(asWritten).min(1) }),
    drafter: planActor, reviewer: planActor,
    verdict: z.strictObject({ plan_sha256: sha, status: z.literal("clear"), findings: z.tuple([]) }),
  }),
  define_review: z.strictObject({
    version: z.literal(1), define_sha256: sha, input_sha256: sha, drafter: planActor, reviewer: planActor,
    axes: z.strictObject({ scope_creep: clearAxis, missing_edge_case: clearAxis }),
  }),
}).refine(({ reviewed_plan: plan, define_review: define }) =>
  plan.drafter.model !== plan.reviewer.model && define.drafter.model !== define.reviewer.model &&
  plan.define_sha256 === define.define_sha256 && plan.verdict.plan_sha256 === plan.plan_sha256);

const digest = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
const jsonFile = (value: unknown) => JSON.stringify(value) + "\n";

// --- architect-os's transport (prd-gen.ts:76-146) -----------------------------------------
interface Producer {
  readonly client: Client;
  call(name: string, args: Record<string, unknown>): Promise<string>;
}

const opened: Array<{ transport: StdioClientTransport; home: string }> = [];
afterEach(async () => {
  for (const { transport, home } of opened.splice(0)) {
    await transport.close();
    rmSync(home, { recursive: true, force: true });
  }
});

async function connect(env: Record<string, string> = {}): Promise<Producer> {
  const home = mkdtempSync(join(tmpdir(), "prd-gen-aos-planning-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BUNDLE],
    cwd: home,
    env: {
      HOME: home, USERPROFILE: home, TMPDIR: home, TMP: home, TEMP: home,
      PRD_GEN_SKILL_CONFIG: join(PLUGIN_ROOT, "packages", "skill", "skill-config.json"),
      PRD_GEN_PLAN_DRAFTER: routeEnv(drafter),
      PRD_GEN_PLAN_REVIEWER: routeEnv(reviewer),
      PRD_GEN_PLAN_VERDICT_CAP: String(PLANNING_VERDICT_CAP),
      ...env,
    },
    stderr: "ignore",
  });
  opened.push({ transport, home });
  const client = new Client({ name: "architect-os-planning", version: "0.1.0" });
  await client.connect(transport);
  return {
    client,
    async call(name, args) {
      const response = await client.request({ method: "tools/call", params: { name, arguments: args } }, CallToolResultSchema);
      const part = response.content[0];
      // prd-gen.ts:140-142
      if (response.isError || response.content.length !== 1 || part?.type !== "text") {
        throw new Error(`SPEC_TOOL_REFUSED: ${name}: ${part?.type === "text" ? part.text : ""}`);
      }
      return part.text;
    },
  };
}

/** prd-gen.ts:118-131: the producer's capabilities, read before any start. */
async function negotiateStartup(client: Client) {
  const { tools } = await client.listTools();
  const projection = tools.find((tool) => tool.name === "get_pipeline_state");
  const format = projection?.inputSchema.properties?.["format"] as Record<string, unknown> | undefined;
  const formats = format?.["enum"];
  if (!Array.isArray(formats) || !formats.includes("define_handoff_v1") || !formats.includes("reviewed_plan_v1")) {
    throw new Error("SPEC_REVIEWED_PROJECTION_UNAVAILABLE");
  }
  const start = tools.find((tool) => tool.name === "start_pipeline");
  const cortex = start?.inputSchema.properties?.["cortex_enabled"] as Record<string, unknown> | undefined;
  if (cortex?.["type"] !== "boolean") throw new Error("SPEC_OPTIONAL_CORTEX_UNAVAILABLE");
}


/** drive-spec.ts:55-96: the whole pending action, page by page. */
async function pendingAction(producer: Producer, run_id: string) {
  const request = async (invocation_offset: number) =>
    specActionPage.parse(JSON.parse(await producer.call("get_pipeline_state", { run_id, format: "action", invocation_offset })));
  const page = await request(0);
  expect(page.run_id).toBe(run_id);
  if (page.action.kind !== "spawn_subagents") {
    expect(page.__page.next_offset).toBeNull();
    return page.action;
  }
  const invocations = [...page.action.invocations];
  let paging = page.__page;
  while (paging.next_offset !== null) {
    expect(paging.next_offset).toBe(invocations.length);
    const next = await request(paging.next_offset);
    if (next.action.kind !== "spawn_subagents") throw new Error("SPEC_ACTION_PAGE_CHANGED");
    expect(next.action.batch_id).toBe(page.action.batch_id);
    invocations.push(...next.action.invocations);
    paging = next.__page;
  }
  expect(invocations).toHaveLength(page.__page.total);
  return { ...page.action, invocations };
}

describe("architect-os starts a reviewed planning run on the built bundle", () => {
  it("offers both projections and a boolean cortex_enabled before any start", async () => {
    const { client } = await connect();
    await expect(negotiateStartup(client)).resolves.toBeUndefined();
  });

  it("echoes both host digests for corrected UTF-8 bytes and neither for legacy text", async () => {
    const producer = await connect();
    const feature_description = "# Intent: Résumé\n\n## Constraint\n\nLocal only.";
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const accepted_intent_v1 = {
      source_sha256: hash("<!-- human draft -->\r\n" + feature_description),
      feature_sha256: hash(feature_description),
    };
    const artifact = { ...START, feature_description, accepted_intent_v1 };
    const start = JSON.parse(await producer.call("start_pipeline", artifact));
    expect(start).toHaveProperty("state_summary.accepted_intent_v1", accepted_intent_v1);
    const legacy = JSON.parse(await producer.call("start_pipeline", START));
    expect(legacy).not.toHaveProperty("state_summary.accepted_intent_v1");
    await expect(producer.call("start_pipeline", { ...artifact, feature_description: "Changed" }))
      .rejects.toThrow('"code":"plan_intent_mismatch"');
  });

  it("starts the run architect-os asks for: one text part with a run_id", async () => {
    const producer = await connect();
    await negotiateStartup(producer.client);
    const { run_id } = JSON.parse(await producer.call("start_pipeline", START)) as { run_id: string };
    expect(specRunId.safeParse(run_id).success, run_id).toBe(true);
    await expect(pendingAction(producer, run_id)).resolves.toMatchObject({ kind: "spawn_subagents", purpose: "probe" });
  });

  it.each([
    ["a planning run that asks for Cortex", { ...START, cortex_enabled: true }, "cortex_mode_unsupported"],
    ["a run without plan_step that refuses Cortex", { ...START, plan_step: undefined }, "cortex_mode_unsupported"],
    ["a planning run on a codebase", { ...START, codebase_path: "/tmp/elsewhere" }, "plan_external_codebase_unsupported"],
  ])("refuses %s", async (_name, args, code) => {
    const producer = await connect();
    await expect(producer.call("start_pipeline", args)).rejects.toThrow(`"code":"${code}"`);
  });

  it.each([
    ["no drafter", { PRD_GEN_PLAN_DRAFTER: "" }],
    ["a route of three parts", { PRD_GEN_PLAN_REVIEWER: "anthropic/claude/extra" }],
    ["one model for both roles", { PRD_GEN_PLAN_REVIEWER: routeEnv({ ...reviewer, model: drafter.model }) }],
    ["a verdict cap of zero", { PRD_GEN_PLAN_VERDICT_CAP: "0" }],
  ])("refuses to start a planning run with %s configured", async (_name, env) => {
    const producer = await connect(env);
    await expect(producer.call("start_pipeline", START)).rejects.toThrow('"code":"plan_models_unavailable"');
  });

  it("starts a planning run with no verdict cap configured, which bounds no verdict", async () => {
    const producer = await connect({ PRD_GEN_PLAN_VERDICT_CAP: "" });
    const { run_id } = JSON.parse(await producer.call("start_pipeline", START)) as { run_id: string };
    const { state } = JSON.parse(await producer.call("get_pipeline_state", { run_id, format: "full" }));
    expect(state.planning_request).toMatchObject({ step: PLAN_STEP });
    expect(state.planning_request).not.toHaveProperty("verdict_cap");
  });

  it("carries only the two Git files between two independent stdio servers", async () => {
    const accepted_intent_v1 = { feature_sha256: digest(START.feature_description), source_sha256: digest("intent.md") };
    const start = { ...START, accepted_intent_v1 };
    const define = await connect();
    const first = JSON.parse(await define.call("start_pipeline", { ...start, planning_stage: "define" }));
    const answer = makePlanningHost();
    let action: NextAction = first.action;
    while (action.kind !== "done") {
      if (action.kind !== "spawn_subagents" && action.kind !== "write_file") throw Error("Unexpected Define action " + action.kind);
      action = JSON.parse(await define.call("submit_action_result", { run_id: first.run_id, result: answer(action) })).action;
    }
    expect(action.outcome?.status).toBe("passed");
    const file = async (format: string) => await define.call("get_pipeline_state", {
      run_id: first.run_id, format, plan_step: PLAN_STEP,
    }) + "\n";
    const define_handoff_v1 = await file("define_handoff_v1");
    const define_review_v1 = await file("define_review_v1");
    await define.client.close();

    // connect gives each process an empty HOME. No checkpoint is shared.
    const plan = await connect();
    const request = { ...start, reviewed_define_v1: { define_handoff_v1, define_review_v1 } };
    const second = JSON.parse(await plan.call("start_pipeline", request));
    const sibling = JSON.parse(await plan.call("start_pipeline", request));
    expect(second.state_summary.planning_stage).toBe("plan");
    expect(second.run_id).not.toBe(first.run_id);
    expect(sibling.run_id).not.toBe(second.run_id);
    const respond = makePlanningHost();
    const submit = async (run_id: string, result: ActionResult) =>
      JSON.parse(await plan.call("submit_action_result", { run_id, result })).action;
    action = second.action;
    let other: NextAction = sibling.action;
    for (const prefix of ["spec_plan_draft_", "spec_plan_review_"]) {
      if (action.kind !== "spawn_subagents" || other.kind !== "spawn_subagents") throw Error("Expected Plan actions");
      expect(action.batch_id.startsWith(prefix)).toBe(true);
      expect(other.batch_id.startsWith(prefix)).toBe(true);
      expect(other.batch_id).not.toBe(action.batch_id);
      expect(other.invocations[0]!.invocation_id).toBe(other.batch_id);
      expect(action.invocations[0]!.invocation_id).toBe(action.batch_id);
      // A late answer from the other run cannot advance this one, even for an identical proposal.
      const reply = respond(action);
      expect(await submit(sibling.run_id, reply)).toEqual(other);
      other = await submit(sibling.run_id, respond(other));
      action = await submit(second.run_id, reply);
    }
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
    expect(other).toEqual(action);
    const published = async (run_id: string) => plan.call("get_pipeline_state", {
      run_id, format: "reviewed_plan_v1", plan_step: PLAN_STEP,
    });
    const text = await published(second.run_id);
    expect(await published(sibling.run_id)).toBe(text);
    const result = planReview.parse(JSON.parse(text));
    expect(result.reviewed_plan).toMatchObject({ run_id: first.run_id, define_sha256: digest(define_handoff_v1) });
    expect(result.define_review).toEqual(JSON.parse(define_review_v1).define_review);
  });

  it.each([
    ["without a panel reviewer", {}],
    ["with a panel reviewer", { PRD_GEN_PLAN_PANEL_REVIEWER: routeEnv(panel) }],
  ])("drives the run %s to done and serves a reviewed plan architect-os accepts", async (_name, env) => {
    const producer = await connect(env);
    await negotiateStartup(producer.client);
    const { run_id } = JSON.parse(await producer.call("start_pipeline", START)) as { run_id: string };
    const respond = makePlanningHost();
    const kinds = new Set<string>();
    for (let turn = 0; turn < 300; turn++) {
      const action = await pendingAction(producer, run_id);
      kinds.add(action.kind === "spawn_subagents" ? `${action.kind}/${action.purpose}` : action.kind);
      if (action.kind === "failed") throw new Error(`Run failed at ${action.step}: ${action.reason}`);
      if (action.kind === "done") {
        expect(action.outcome, action.summary).toEqual({ status: "passed", reasons: [] });
        // drive-spec.ts:309-327 and verified-proposal.ts:44-70.
        const define = (await producer.call("get_pipeline_state", { run_id, format: "define_handoff_v1" })) + "\n";
        const text = await producer.call("get_pipeline_state", { run_id, format: "reviewed_plan_v1", plan_step: PLAN_STEP });
        const parsed = planReview.parse(JSON.parse(text));
        const { reviewed_plan: plan, define_review: scope } = parsed;
        expect([plan.drafter, plan.reviewer, scope.drafter, scope.reviewer]).toEqual([drafter, reviewer, drafter, reviewer]);
        const binding = { version: plan.version, run_id, define_sha256: digest(define), proposal_sha256: digest(jsonFile(plan.proposal)) };
        expect(JSON.parse(define)).toMatchObject({ handoff: { run_id } });
        expect(plan).toMatchObject({ proposal: { step: PLAN_STEP }, ...binding, plan_sha256: digest(jsonFile(binding)) });
        expect(kinds).toEqual(new Set(["spawn_subagents/probe", "spawn_subagents/draft", "spawn_subagents/judge",
          "ask_user", "write_file", "done"]));
        return;
      }
      const result = respond(action as NextAction);
      const ack = JSON.parse(await producer.call("submit_action_result", { run_id, result })) as { run_id: string };
      expect(ack.run_id).toBe(run_id);
    }
    throw new Error("The planning run never reached done");
  });
});

/**
 * A Define its review refuses, as architect-os drives it: the refusal comes
 * back as a question on the path `plan:spec resume` answers, the operator
 * answers it, the Define is drafted again and judged again, and the run ends
 * reviewed. The host below keeps what architect-os's host keeps
 * (drive-spec.ts and planning-journal.ts at d2759727):
 *   - an action as `specHostAction` parses it, which drops any field it does
 *     not name (spec-pipeline.ts:25-33);
 *   - a batch it has journaled is never run again: a pending batch whose
 *     bytes equal an earlier one is SPEC_ACKNOWLEDGED_BATCH_REISSUED
 *     (drive-spec.ts:304-309);
 *   - an artifact is never rewritten with other bytes: SPEC_ARTIFACT_CONFLICT
 *     (planning-journal.ts:153-157), under the names artifactPath accepts
 *     (drive-spec.ts:241-251).
 * The judges and the drafter are the planning host's; this test only makes
 * the judges refuse one criterion of the recorded document while the
 * document holds it as recorded, and the drafter return that criterion
 * corrected in its revision.
 */
describe("architect-os drives a Define its review refuses through one revision", () => {
  const REFUSED_LINE = "- AC-002: Given `--until ci`, the command ends after CI before any publication (FR-002).";
  const REVISED_LINE = "- AC-002: Given `--until ci`, the command ends after CI before any publication and prints `stopped before publication` (FR-002).";
  const REASON = "The criterion does not say what the command prints when it stops, so the stop cannot be told from a failure.";
  const ANSWER = "It prints `stopped before publication` on standard output and exits 0.";
  const actionDigest = (value: unknown) => digest(JSON.stringify(value));
  type Verdict = { claim_id: string; verdict: string; rationale: string };

  /** The planning host, with the one refusal and the one correction of this test. */
  function revisingHost(refusal = "FAIL") {
    const host = makePlanningHost();
    return (action: NextAction) => {
      if (action.kind === "spawn_subagents" && action.batch_id === "section_generate_acceptance_criteria" &&
          action.invocations[0]!.prompt.includes("<revision>")) {
        const { prompt, invocation_id, model_route } = action.invocations[0]!;
        const block = prompt.slice(prompt.indexOf("<revision>\n"), prompt.indexOf("\n</revision>"));
        const { previous } = JSON.parse(block.split("\n").at(-1)!) as { previous: string };
        return {
          kind: "subagent_batch_result" as const, batch_id: action.batch_id,
          responses: [{ invocation_id, raw_text: previous.replace(REFUSED_LINE, REVISED_LINE),
            model_receipt: { ...model_route!, session_id: "session-" + model_route!.model } }],
        };
      }
      const result = host(action);
      if (action.kind !== "spawn_subagents" || !action.batch_id.startsWith("self_check_verify") ||
          result.kind !== "subagent_batch_result") return result;
      return {
        ...result,
        responses: result.responses.map((response, index) => ({
          ...response,
          raw_text: JSON.stringify((JSON.parse(response.raw_text!) as Verdict[]).map((verdict) =>
            verdict.claim_id === "AC-002" && action.invocations[index]!.prompt.includes(REFUSED_LINE)
              ? { ...verdict, verdict: refusal, rationale: REASON } : verdict)),
        })),
      };
    };
  }

  const hosted = {
    ...START, planning_stage: "define",
    define_grounding_v1: {
      commit: "a".repeat(40), tree: "b".repeat(40),
      producer: { version: "0.15.0", binary_sha256: "c".repeat(64) },
      graph_stats: { nodes: 2, edges: 1, communities: 1, processes: 0 },
      matched_symbols: [{ qualified_name: "billing.ts::total", file_path: "billing.ts", match_mode: "verbatim" }],
    },
    accepted_intent_v1: { source_sha256: digest(START.feature_description), feature_sha256: digest(START.feature_description) },
  };

  async function hostedDefine(respond: ReturnType<typeof makePlanningHost>) {
    const producer = await connect();
    const start = JSON.parse(await producer.call("start_pipeline", hosted));
    expect(start.state_summary.planning_stage).toBe("define");
    expect(start.state_summary.define_grounding_sha256).toBe(digest(JSON.stringify(hosted.define_grounding_v1)));
    const { run_id } = start as { run_id: string };
    const seen = new Set<string>();
    const batches: string[] = [];
    const messages: string[] = [];
    let report = "";
    for (;;) {
      const action = await pendingAction(producer, run_id);
      if (action.kind === "failed") throw new Error(action.reason);
      if (action.kind === "done") {
        expect(batches).toContainEqual(expect.stringMatching(/^self_check_verify/));
        expect(batches).toContainEqual(expect.stringMatching(/^self_check_scope_coverage_/));
        expect(report).toBeTruthy();
        expect(messages).toContain("Hosted Define uses the accepted intent without clarification.");
        return { producer, run_id, report, outcome: action.outcome };
      }
      if (action.kind === "ask_user") throw new Error(action.question_id);
      const key = actionDigest(action);
      expect(seen.has(key), "Repeated action").toBe(false);
      seen.add(key);
      if (action.kind === "spawn_subagents") {
        expect(action.batch_id).not.toMatch(/^(clarification_compose_|spec_plan_)/);
        batches.push(action.batch_id);
      } else if (action.path.endsWith("10-verification-report.md")) report = action.content;
      const ack = JSON.parse(await producer.call("submit_action_result", { run_id, result: respond(action as NextAction) }));
      messages.push(...ack.messages.map(({ text }: { text: string }) => text));
    }
  }

  it("hosted Define ends with a reviewed handoff and never grants Plan authority", async () => {
    const { producer, run_id, outcome } = await hostedDefine(makePlanningHost());
    expect(outcome).toEqual({ status: "passed", reasons: [] });
    const read = (format: string) => producer.call("get_pipeline_state", { run_id, format, plan_step: PLAN_STEP });
    const define = await read("define_handoff_v1");
    expect(JSON.parse(define)).toHaveProperty("handoff.run_id", run_id);
    const review = JSON.parse(await read("define_review_v1"));
    const clear = { status: "clear", citations: [] };
    expect(review).toEqual({
      run_id, step: PLAN_STEP, accepted_intent_v1: hosted.accepted_intent_v1,
      define_grounding_sha256: digest(JSON.stringify(hosted.define_grounding_v1)),
      define_review: {
        version: 1, define_sha256: digest(define + "\n"), input_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        drafter, reviewer, axes: { scope_creep: clear, missing_edge_case: clear },
      },
    });
    await expect(producer.call("get_pipeline_state", { run_id, format: "define_review_v1", plan_step: "other" }))
      .rejects.toThrow('"code":"define_review_unavailable"');
    for (const format of ["verified_plan_v1", "reviewed_plan_v1", "implementation_review_v1"]) {
      await expect(read(format)).rejects.toThrow('"code":"define_not_accepted"');
    }
    const { state } = JSON.parse(await read("full"));
    expect(state.clarifications).toEqual([]);
    expect(state.verification_policy).toMatchObject({ block_on: ["FAIL", "INCONCLUSIVE"], min_subjective_sampled_ratio: 1 });
    expect(state.accepted_define).toBeUndefined();
    expect(state.planning).toBeUndefined();
  });

  it("replays the same grounded omission in two independent Define runs without granting a handoff", async () => {
    async function replay() {
      const prompts: string[][] = [];
      const host = makePlanningHost();
      const { producer, run_id, report, outcome } = await hostedDefine(action => {
        const result = host(action);
        if (action.kind !== "spawn_subagents") return result;
        prompts.push(action.invocations.map(invocation => invocation.prompt));
        if (!action.batch_id.startsWith("self_check_scope_coverage_") ||
            result.kind !== "subagent_batch_result") return result;
        expect(action.invocations[0]!.prompt).toContain("billing.ts::total");
        const finding = {
          scope_creep: { status: "clear", citations: [] },
          missing_edge_case: { status: "finding", citations: [{ source_id: "request", quote: "a commit already prepared" }] },
        };
        return { ...result, responses: result.responses.map(r => ({ ...r, raw_text: JSON.stringify(finding) })) };
      });
      expect(outcome.status).toBe("needs_attention");
      expect(report).toContain("missing_edge_case");
      // This drafter answers each revision with the refused text: the run ends on the section it left unrepaired.
      expect(prompts.flat().some(prompt => prompt.includes("<revision>"))).toBe(true);
      expect(outcome.reasons[0]).toBe("1 section(s) failed validation");
      for (const format of ["define_handoff_v1", "define_review_v1"]) {
        await expect(producer.call("get_pipeline_state", { run_id, format, plan_step: PLAN_STEP }))
          .rejects.toThrow('"code":"define_document_invalid"');
      }
      return { run_id, outcome, prompts };
    }
    const first = await replay();
    const second = await replay();
    expect(second.run_id).not.toBe(first.run_id);
    expect(second.outcome).toEqual(first.outcome);
    expect(second.prompts).toEqual(first.prompts);
  });

  it.each(["FAIL", "INCONCLUSIVE"])("hosted Define repairs %s from the review and serves the revision", async refusal => {
    const { producer, run_id, report, outcome } = await hostedDefine(revisingHost(refusal));
    expect(outcome).toEqual({ status: "passed", reasons: [] });
    expect(report).toContain(REASON);
    const read = (format: string) => producer.call("get_pipeline_state", { run_id, format, plan_step: PLAN_STEP });
    const define = await read("define_handoff_v1");
    expect(define).toContain("prints `stopped before publication`");
    expect(JSON.parse(await read("define_review_v1"))).toHaveProperty("define_review.define_sha256", digest(define + "\n"));
  });

  it("asks about the finding, takes the operator's answer, and serves the Define and the plan of the revision", async () => {
    const producer = await connect();
    await negotiateStartup(producer.client);
    const { run_id } = JSON.parse(await producer.call("start_pipeline", START)) as { run_id: string };
    const respond = revisingHost();
    const submit = async (result: unknown) => {
      const ack = JSON.parse(await producer.call("submit_action_result", { run_id, result })) as { run_id: string };
      expect(ack.run_id).toBe(run_id);
    };
    const batches = new Set<string>();
    const artifacts = new Map<string, string>();
    const questions: Array<Extract<z.infer<typeof specHostAction>, { kind: "ask_user" }>> = [];
    const order: string[] = [];

    for (let turn = 0; turn < 400; turn++) {
      const action = await pendingAction(producer, run_id);
      if (action.kind === "failed") throw new Error(`Run failed at ${action.step}: ${action.reason}`);
      if (action.kind === "done") {
        expect(action.outcome, action.summary).toEqual({ status: "passed", reasons: [] });
        break;
      }
      if (action.kind === "spawn_subagents") {
        // drive-spec.ts:304-309: an earlier matching batch cannot run again.
        const sha = actionDigest(action);
        expect(batches.has(sha), `SPEC_ACKNOWLEDGED_BATCH_REISSUED: ${action.batch_id}`).toBe(false);
        batches.add(sha);
        order.push(action.batch_id.replace(/_[a-f0-9]{64}$/, ""));
      }
      if (action.kind === "write_file") {
        // drive-spec.ts:241-251, then planning-journal.ts:153-157.
        const parts = action.path.split("/");
        expect(parts.slice(0, 2), action.path).toEqual(["prd-output", run_id.slice(0, 8)]);
        expect(parts).toHaveLength(3);
        expect(parts[2]).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
        expect(artifacts.get(parts[2]!) ?? action.content, `SPEC_ARTIFACT_CONFLICT: ${parts[2]}`).toBe(action.content);
        artifacts.set(parts[2]!, action.content);
        order.push(parts[2]!);
      }
      if (action.kind === "ask_user" && action.question_id.startsWith("define_finding_")) {
        // What the producer serves is what architect-os keeps: no field of the question is outside its schema.
        const served = JSON.parse(await producer.call("get_pipeline_state", { run_id, format: "action", invocation_offset: 0 })) as { action: unknown };
        expect(served.action).toEqual(action);
        questions.push(action);
        order.push("define_finding");
        // An answer under the id of another finding of this review is no answer: the same question is still pending.
        await submit({ kind: "user_answer", question_id: "define_finding_" + "0".repeat(64), selected: [], freeform: ANSWER });
        expect(await pendingAction(producer, run_id)).toEqual(action);
        // No Define is served while the finding is open.
        await expect(producer.call("get_pipeline_state", { run_id, format: "define_handoff_v1" })).rejects.toThrow('"code":"define_not_pending"');
        // drive-spec.ts:354-359: the operator's answer file becomes this result.
        await submit({ kind: "user_answer", question_id: action.question_id, selected: [], freeform: ANSWER });
        continue;
      }
      await submit(respond(action as NextAction));
    }

    // One question, about the refused criterion, with the reviewer's reason and no way to pass the Define.
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({
      question_id: expect.stringMatching(/^define_finding_[a-f0-9]{64}$/),
      header: "Review finding 1 of 1: AC-002 FAIL",
      options: [{ label: "Repair from the review" }, { label: "Stop" }],
      multi_select: false,
    });
    expect(questions[0]!.description).toContain(REFUSED_LINE.slice("- AC-002: ".length));
    expect(questions[0]!.description).toContain(`FAIL (genius:borges, ${reviewer.model}): ${REASON}`);

    // The round: the first document and its report, the question, then every section again, the files of the
    // revision under their own names, its scope review, its judges, the Plan, and its report.
    const firstReview = order.indexOf("define_finding");
    expect(order.slice(firstReview - 1)).toEqual([
      "10-verification-report.md", "define_finding",
      "section_generate_overview", "section_generate_requirements", "section_generate_acceptance_criteria", "section_generate_testing",
      "jira_generation_tickets",
      "01-prd.rev1.md", "05-testing.rev1.md", "07-jira-tickets.rev1.md", "00-run-notes.rev1.md",
      "self_check_scope_coverage", "self_check_verify", "spec_plan_draft", "spec_plan_review",
      "10-verification-report.rev1.md",
    ]);
    expect(artifacts.get("01-prd.md")).toContain(REFUSED_LINE);
    expect(artifacts.get("01-prd.rev1.md")).toContain(REVISED_LINE);
    expect(artifacts.get("01-prd.rev1.md")).not.toContain(REFUSED_LINE);
    expect(artifacts.get("10-verification-report.rev1.md")).toContain(
      `Review of the first document:\n- AC-002 (FAIL, genius:borges, ${reviewer.model}): answered by the operator (clarification:5:5)\n`);

    // drive-spec.ts:322-346 and verified-proposal.ts:44-70: the Define and the reviewed plan served are the revision's.
    const define = (await producer.call("get_pipeline_state", { run_id, format: "define_handoff_v1" })) + "\n";
    const handoff = (JSON.parse(define) as { handoff: { run_id: string; acceptance: Array<{ id: string; text: string }> } }).handoff;
    expect(handoff.run_id).toBe(run_id);
    expect(handoff.acceptance.find(({ id }) => id === "AC-002")?.text).toBe(REVISED_LINE.slice("- AC-002: ".length));
    const text = await producer.call("get_pipeline_state", { run_id, format: "reviewed_plan_v1", plan_step: PLAN_STEP });
    const { reviewed_plan: plan, define_review: scope } = planReview.parse(JSON.parse(text));
    expect([plan.drafter, plan.reviewer, scope.drafter, scope.reviewer]).toEqual([drafter, reviewer, drafter, reviewer]);
    const binding = { version: plan.version, run_id, define_sha256: digest(define), proposal_sha256: digest(jsonFile(plan.proposal)) };
    expect(plan).toMatchObject({ proposal: { step: PLAN_STEP }, ...binding, plan_sha256: digest(jsonFile(binding)) });
    expect(scope.define_sha256).toBe(digest(define));
  });
});

/**
 * The operator accepts the Define before its Plan is drafted, as architect-os
 * drives the pause: it reads the pending question and its page digest
 * (`__page.action_sha256`, to which its answer file is bound, drive-spec.ts),
 * reads the Define with `define_handoff_v1`, then answers `accept` or `stop`.
 */
describe("architect-os accepts the Define before the Plan is drafted", () => {
  const QUESTION = {
    kind: "ask_user", question_id: "define_acceptance", header: "Accept the specification?",
    description: "The independent review passed this specification; read it with get_pipeline_state format define_handoff_v1, " +
      "then accept it to draft the Plan from it unchanged, or stop to end the run.",
    options: [
      { label: "accept", description: "Draft the Plan from this specification" },
      { label: "stop", description: "End this run; the specification is not accepted" },
    ],
    multi_select: false,
  };
  const answer = (selected: string[], question_id = "define_acceptance") => ({ kind: "user_answer", question_id, selected, freeform: "" });

  /** A planning run driven by the planning host up to the pause. */
  async function toPause() {
    const producer = await connect();
    await negotiateStartup(producer.client);
    const { run_id } = JSON.parse(await producer.call("start_pipeline", START)) as { run_id: string };
    const respond = makePlanningHost();
    const submit = async (result: unknown) =>
      JSON.parse(await producer.call("submit_action_result", { run_id, result })) as { run_id: string; messages?: Array<{ text: string }> };
    const seen: string[] = [];
    for (let turn = 0; turn < 300; turn++) {
      const action = await pendingAction(producer, run_id);
      if (action.kind === "ask_user" && action.question_id === "define_acceptance") return { producer, run_id, respond, submit, seen };
      if (action.kind === "done" || action.kind === "failed") throw new Error(`The run ended before the pause: ${JSON.stringify(action)}`);
      seen.push(action.kind === "spawn_subagents" ? action.batch_id : action.kind);
      await submit(respond(action as NextAction));
    }
    throw new Error("The planning run never paused");
  }

  const page = async (producer: Producer, run_id: string) =>
    JSON.parse(await producer.call("get_pipeline_state", { run_id, format: "action", invocation_offset: 0 })) as
      { action: unknown; __page: { action_sha256: string } };

  it("serves the Define while it waits, drafts the Plan only after accept, and serves the same Define at done", async () => {
    const { producer, run_id, respond, submit, seen } = await toPause();
    expect(seen.some((id) => id.startsWith("spec_plan_"))).toBe(false);
    const first = await page(producer, run_id);
    expect(first.action).toEqual(QUESTION);
    // The digest architect-os binds its answer file to: SHA-256 of the question's compact JSON, the same on every read.
    expect(first.__page.action_sha256).toBe(digest(JSON.stringify(QUESTION)));
    const shown = await producer.call("get_pipeline_state", { run_id, format: "define_handoff_v1" });
    expect(JSON.parse(shown)).toMatchObject({ handoff: { run_id } });
    for (const format of ["reviewed_plan_v1", "verified_plan_v1", "implementation_review_v1"]) {
      await expect(producer.call("get_pipeline_state", { run_id, format, plan_step: PLAN_STEP })).rejects.toThrow('"code":"define_not_accepted"');
    }
    // An answer under another question's id is not read: the same question waits, with a warning that names why.
    const unread = await submit(answer(["accept"], "implementation_gate"));
    expect(JSON.stringify(unread)).toContain("define_acceptance: the answer is not selected");
    expect((await page(producer, run_id)).__page.action_sha256).toBe(first.__page.action_sha256);

    await submit(answer(["accept"]));
    const draft = await pendingAction(producer, run_id);
    expect(draft).toMatchObject({ kind: "spawn_subagents", purpose: "draft", batch_id: expect.stringMatching(/^spec_plan_draft_/) });
    // A second accept, with no pause pending, changes nothing: the draft is still the pending action.
    await submit(answer(["accept"]));
    expect(await pendingAction(producer, run_id)).toEqual(draft);

    for (let turn = 0; turn < 50; turn++) {
      const action = await pendingAction(producer, run_id);
      if (action.kind === "failed") throw new Error(`Run failed at ${action.step}: ${action.reason}`);
      if (action.kind === "done") {
        expect(action.outcome, action.summary).toEqual({ status: "passed", reasons: [] });
        const define = await producer.call("get_pipeline_state", { run_id, format: "define_handoff_v1" });
        expect(define).toBe(shown);
        const { reviewed_plan: plan } = planReview.parse(JSON.parse(
          await producer.call("get_pipeline_state", { run_id, format: "reviewed_plan_v1", plan_step: PLAN_STEP })));
        expect(plan.define_sha256).toBe(digest(shown + "\n"));
        return;
      }
      await submit(respond(action as NextAction));
    }
    throw new Error("The planning run never reached done");
  });

  it("ends the run failed on stop, drafts no Plan, and answers a later accept with the same failure", async () => {
    const { producer, run_id, submit } = await toPause();
    await submit(answer(["stop"]));
    const failed = { kind: "failed", step: "implementation_gate", reason: "define_declined" };
    expect(await pendingAction(producer, run_id)).toEqual(failed);
    await submit(answer(["accept"]));
    expect(await pendingAction(producer, run_id)).toEqual(failed);
    await expect(producer.call("get_pipeline_state", { run_id, format: "define_handoff_v1" })).rejects.toThrow('"code":"define_not_pending"');
    await expect(producer.call("get_pipeline_state", { run_id, format: "reviewed_plan_v1", plan_step: PLAN_STEP }))
      .rejects.toThrow('"code":"define_not_pending"');
  });
});
