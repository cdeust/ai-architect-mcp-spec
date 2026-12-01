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
 * One deliberate difference: each reply's `model_receipt` carries the host
 * session (`session_id`) beside the route, as the Plan review's independence
 * rule requires (owner decision of 2026-11-30, types/plan-review.ts:16-31 of
 * the orchestration package). architect-os's receipt (spec-pipeline.ts:58-61)
 * is aligned on that side.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { makeCannedDispatcher, type ActionResult, type NextAction } from "@prd-gen/orchestration";
import fixture from "./fixtures/define-delivery-command.json";

const PLUGIN_ROOT = join(__dirname, "..", "..", "..", "..");
const BUNDLE = join(PLUGIN_ROOT, "mcp-server", "index.js");

// architect-os specPlanningConfig requires the two routes to differ (spec-pipeline.ts:94-99).
const drafter = { provider: "openai", model: "gpt-6.2-sol" } as const;
const reviewer = { provider: "anthropic", model: "claude-opus-5-5" } as const;
const routeEnv = ({ provider, model }: { provider: string; model: string }) => `${provider}/${model}`;
const PLAN_STEP = "delivery";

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

/** drive-spec.ts:243-253: the start architect-os sends, Cortex off. */
const START = {
  feature_description: fixture.request.feature_description,
  plan_step: PLAN_STEP,
  prd_context: fixture.request.prd_context,
  request_size: fixture.request.request_size,
  cortex_enabled: false,
};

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

/** The data of a Plan action's prompt: the JSON after the instructions (reviewed-plan.ts planAction). */
function promptData(prompt: string) {
  return JSON.parse(prompt.slice(prompt.indexOf("\n\n") + 2)) as {
    define: { acceptance: Array<{ id: string }> };
    plan?: { plan_sha256: string };
  };
}

/** A host that answers every model in a session of its own, and the operator from the fixture. */
function makeHost() {
  const drafts: Readonly<Record<string, string>> = fixture.drafts;
  const canned = makeCannedDispatcher({
    fake_section_draft: (section) => section === "testing"
      ? "Replay AC-001 with a failed check, AC-002 with a CI-only stop, and AC-003 with an already published ref whose ruleset failed."
      : drafts[section]!,
  });
  let answered = 0;
  const reply = (batch: Extract<NextAction, { kind: "spawn_subagents" }>, text: (invocation: { invocation_id: string; prompt: string }) => string) => ({
    kind: "subagent_batch_result" as const,
    batch_id: batch.batch_id,
    responses: batch.invocations.map((invocation) => ({
      invocation_id: invocation.invocation_id,
      raw_text: text(invocation),
      model_receipt: { ...invocation.model_route!, session_id: "session-" + invocation.model_route!.model },
    })),
  });
  return (action: NextAction): ActionResult => {
    if (action.kind === "ask_user" && action.question_id === "clarification_answer") {
      const turn = fixture.clarifications[answered++];
      if (!turn) throw new Error("Unrecorded question " + action.question_id);
      return { kind: "user_answer", question_id: action.question_id, selected: [], freeform: turn.answer };
    }
    if (action.kind === "write_file") {
      return { kind: "file_written", path: action.path, bytes: Buffer.byteLength(action.content) };
    }
    if (action.kind !== "spawn_subagents") {
      const answer = canned(action);
      if (!answer) throw new Error("Unexpected action " + action.kind);
      return answer;
    }
    if (action.batch_id.startsWith("clarification_compose_")) {
      const turn = fixture.clarifications[answered];
      return reply(action, () => JSON.stringify({ question: turn!.question, options: null }));
    }
    if (action.batch_id.startsWith("self_check_scope_coverage_")) {
      const clear = { status: "clear", citations: [] };
      return reply(action, () => JSON.stringify({ scope_creep: clear, missing_edge_case: clear }));
    }
    if (action.batch_id.startsWith("spec_plan_draft_")) {
      return reply(action, ({ prompt }) => JSON.stringify({
        step: PLAN_STEP, objective: "Deliver the verified commit.", verification: "Replay each acceptance criterion.",
        acceptance_ids: promptData(prompt).define.acceptance.map(({ id }) => id),
      }));
    }
    if (action.batch_id.startsWith("spec_plan_review_")) {
      return reply(action, ({ prompt }) => JSON.stringify({ plan_sha256: promptData(prompt).plan!.plan_sha256, status: "clear", findings: [] }));
    }
    const canned_result = canned(action);
    if (canned_result?.kind !== "subagent_batch_result") throw new Error("Unhandled model action " + action.batch_id);
    const texts = new Map(canned_result.responses.map((response) => [response.invocation_id, response.raw_text ?? ""]));
    return reply(action, ({ invocation_id }) => texts.get(invocation_id)!);
  };
}

describe("architect-os starts a reviewed planning run on the built bundle", () => {
  it("offers both projections and a boolean cortex_enabled before any start", async () => {
    const { client } = await connect();
    await expect(negotiateStartup(client)).resolves.toBeUndefined();
  }, 60_000);

  it("starts the run architect-os asks for: one text part with a run_id", async () => {
    const producer = await connect();
    await negotiateStartup(producer.client);
    const { run_id } = JSON.parse(await producer.call("start_pipeline", START)) as { run_id: string };
    expect(specRunId.safeParse(run_id).success, run_id).toBe(true);
    await expect(pendingAction(producer, run_id)).resolves.toMatchObject({ kind: "spawn_subagents", purpose: "probe" });
  }, 60_000);

  it.each([
    ["a planning run that asks for Cortex", { ...START, cortex_enabled: true }, "cortex_mode_unsupported"],
    ["a run without plan_step that refuses Cortex", { ...START, plan_step: undefined }, "cortex_mode_unsupported"],
    ["a planning run on a codebase", { ...START, codebase_path: "/tmp/elsewhere" }, "plan_external_codebase_unsupported"],
  ])("refuses %s", async (_name, args, code) => {
    const producer = await connect();
    await expect(producer.call("start_pipeline", args)).rejects.toThrow(`"code":"${code}"`);
  }, 60_000);

  it.each([
    ["no drafter", { PRD_GEN_PLAN_DRAFTER: "" }],
    ["a route of three parts", { PRD_GEN_PLAN_REVIEWER: "anthropic/claude/extra" }],
    ["one model for both roles", { PRD_GEN_PLAN_REVIEWER: routeEnv({ ...reviewer, model: drafter.model }) }],
  ])("refuses to start a planning run with %s configured", async (_name, env) => {
    const producer = await connect(env);
    await expect(producer.call("start_pipeline", START)).rejects.toThrow('"code":"plan_models_unavailable"');
  }, 60_000);

  it("drives the run to done and serves a reviewed plan architect-os accepts", async () => {
    const producer = await connect();
    await negotiateStartup(producer.client);
    const { run_id } = JSON.parse(await producer.call("start_pipeline", START)) as { run_id: string };
    const respond = makeHost();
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
  }, 180_000);
});
