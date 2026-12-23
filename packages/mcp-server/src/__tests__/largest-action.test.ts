/**
 * An action of MODEL_ACTION_MAX_CHARS characters is the largest whose page
 * fits one response: MAX_RESPONSE_CHARS less what the page of
 * `get_pipeline_state(format:"action")` adds to one invocation, at its most
 * (ACTION_PAGE_CHARS). A batch of judges is divided at that size. An action
 * that cannot be divided (one prompt that holds a long request) is asked
 * whatever its size: its page is served whole, or by pages of its text.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ACTION_PAGE_CHARS, largestActionChars, MAX_RESPONSE_CHARS, MODEL_ACTION_MAX_CHARS, NextActionSchema, SpawnSubagentsActionSchema,
  type SpawnSubagentsAction,
} from "@prd-gen/orchestration";
import { boundEnvelopeResponse } from "../bound-envelope-action.js";
import { pageLastAction, type ActionPage } from "../page-action-response.js";
import { generateRunId, runs } from "../pipeline-runs.js";
import { registerPipelineTools } from "../pipeline-tools.js";
import { readText } from "./helpers/read-text.js";
import { drafter, makePlanningHost, PLANNING_ENV, PLANNING_START } from "./fixtures/planning-host.js";

/** An action with every field an invocation may have, of `chars` characters of compact JSON. */
function fullestAction(chars: number): SpawnSubagentsAction {
  const action = (prompt: string): SpawnSubagentsAction => ({
    kind: "spawn_subagents",
    invocations: [{
      invocation_id: "i", subagent_type: "s", description: "d", prompt, isolation: "none",
      model: drafter.model, model_route: drafter, effort: "high",
    }],
    batch_id: "b",
    purpose: "draft",
  });
  return action("x".repeat(chars - JSON.stringify(action("")).length));
}

const wire = (value: unknown): string => JSON.stringify(value, null, 2);

/** The longest id generateRunId can give: the last instant a Date holds, and a fraction of six digits or more. */
function longestRunId(): string {
  const now = vi.spyOn(Date, "now").mockReturnValue(8.64e15);
  const random = vi.spyOn(Math, "random").mockReturnValue(Math.PI / 4);
  try {
    return generateRunId();
  } finally {
    now.mockRestore();
    random.mockRestore();
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ACTION_PAGE_CHARS", () => {
  it("is what a page adds to an action with every field, under the longest run id and the largest numbers", () => {
    const action = fullestAction(1_000);
    const served = pageLastAction(longestRunId(), action, { invocation_offset: 0, content_offset: 0 }) as ActionPage;
    const widest: ActionPage = {
      ...served,
      __page: {
        ...served.__page,
        offset: Number.MAX_SAFE_INTEGER, total: Number.MAX_SAFE_INTEGER, next_offset: Number.MAX_SAFE_INTEGER,
        final_chars: MAX_RESPONSE_CHARS,
      },
    };
    expect(served.run_id).toMatch(/^run_[0-9a-z]{11}_[0-9a-z]{6}$/);
    expect(wire(widest).length - JSON.stringify(action).length).toBe(ACTION_PAGE_CHARS);
    expect(MODEL_ACTION_MAX_CHARS).toBe(MAX_RESPONSE_CHARS - ACTION_PAGE_CHARS);
  });

  it("counts every field the contract gives an action and an invocation", () => {
    const { invocations, ...batch } = fullestAction(1_000);
    const shape = SpawnSubagentsActionSchema.shape;
    expect(["invocations", ...Object.keys(batch)].sort()).toEqual(Object.keys(shape).sort());
    expect(Object.keys(invocations[0]!).sort()).toEqual(Object.keys(shape.invocations.element.shape).sort());
  });
});

describe("a model action", () => {
  it("is whole on its page, whatever the messages of the envelope that shed its prompt", () => {
    const action = fullestAction(MODEL_ACTION_MAX_CHARS);
    const text = "A long message. ".repeat(1_000);
    const response = boundEnvelopeResponse({
      run_id: longestRunId(), current_step: "section_generation", state_summary: {}, action, messages: Array.from({ length: 5 }, () => ({ level: "info", text })),
    });
    const [shed] = (response.action as { invocations: Array<{ prompt: unknown }> }).invocations;
    expect(shed!.prompt).toMatchObject({ omitted: true });
    const page = pageLastAction(longestRunId(), action, { invocation_offset: 0, content_offset: 0 }) as ActionPage;
    expect(page.action).toEqual(action);
    expect(wire(page).length).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
  });

  describe("of a run", () => {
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

    async function call(name: string, args: Record<string, unknown>): Promise<string> {
      const result = await client.callTool({ name, arguments: args }) as { content: Array<{ text: string }> };
      return result.content[0]!.text;
    }

    /** The composition of a question on a request of `chars` characters: the first model action that holds it. */
    async function asked(chars: number) {
      for (const [name, value] of Object.entries({ ...PLANNING_ENV, PRD_GEN_PLAN_PANEL_REVIEWER: undefined })) vi.stubEnv(name, value);
      const policy_skills = { target_sha256: "a".repeat(64), commit: "b".repeat(40), skills: [{ name: "dates-iso", text: "ISO 8601." }] };
      const start = JSON.parse(await call("start_pipeline", { ...PLANNING_START, feature_description: "x".repeat(chars), policy_skills }));
      const { run_id } = start as { run_id: string };
      const result = makePlanningHost()(NextActionSchema.parse(kept(run_id)));
      const { action } = JSON.parse(await call("submit_action_result", { run_id, result })) as { action: SpawnSubagentsAction };
      return { run_id, action };
    }

    function kept(run_id: string) {
      const found = runs.find(run_id);
      if (found.kind !== "found") throw new Error("The run was not kept");
      return found.run.action;
    }

    it.each([["at", 0], ["one character past", 1], ["five times", 4 * MODEL_ACTION_MAX_CHARS]])(
      "is asked %s MODEL_ACTION_MAX_CHARS, and read whole", async (_name, past) => {
        const room = MODEL_ACTION_MAX_CHARS - largestActionChars((await asked(1)).action);
        const { run_id, action } = await asked(1 + room + past);
        expect(action.invocations[0]!.prompt).toMatchObject({ omitted: true });
        const text = await call("get_pipeline_state", { run_id, format: "action" });
        const page = JSON.parse(text) as ActionPage;
        expect(page.action).toEqual(kept(run_id));
        expect(JSON.stringify(page.action)).toHaveLength(MODEL_ACTION_MAX_CHARS + past);
        expect(page.__page).toMatchObject({ offset: 0, count: 1, total: 1, next_offset: null });
        if (past === 0) expect(text.length).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
        // The same page, for a host that takes no result over the budget.
        const paged = await readText(async (args) => ({ content: [{ type: "text", text: await call("get_pipeline_state", args) }] }),
          { run_id, format: "action", text_offset: 0 });
        expect(paged.text).toBe(text);
      });
  });
});
