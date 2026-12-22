/**
 * What each profile leaves of the built server: index.ts, which is not
 * imported here, holds the table of the tools a profile disables and the
 * prompts describe. A tool a profile excludes is neither listed nor called,
 * and neither is a prompt that asks for one.
 */
import type { GetPromptResult, ListPromptsResult, ListToolsResult } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROMPT_STEP_TOOLS } from "../mcp-prompts.js";
import { isAllowed, PROFILES, VERIFIER_TOOL_NAMES, type ToolProfile } from "../tool-profiles.js";
import { startStdioServer, type StdioServer } from "./stdio-server.js";

const servers = {} as Record<ToolProfile, StdioServer>;

beforeAll(async () => {
  // Each is kept as soon as it starts, so that afterAll closes it when another does not.
  const started = await Promise.allSettled(PROFILES.map(async (profile) => {
    servers[profile] = await startStdioServer(undefined, { args: ["--profile", profile] });
  }));
  for (const each of started) if (each.status === "rejected") throw each.reason;
});

afterAll(async () => {
  await Promise.all(Object.values(servers).map((server) => server.close()));
});

describe.each(PROFILES.filter((profile) => profile !== "full"))("the %s profile", (profile) => {
  it("lists the tools it allows, and refuses a call of any other", async () => {
    const every = await servers.full.listTools();
    expect(every).toHaveLength(16);
    expect(await servers[profile].listTools()).toEqual(every.filter((tool) => isAllowed(profile, tool)));
    for (const tool of every.filter((name) => !isAllowed(profile, name))) {
      expect(await servers[profile].call(tool, {}), tool).toEqual({ isError: true, text: expect.stringContaining(`${tool} disabled`) });
    }
  });

  it("lists the prompts whose every step it allows", async () => {
    const { prompts } = await servers[profile].requestResult("prompts/list", {}) as ListPromptsResult;
    expect(prompts.map(({ name }) => name)).toEqual(
      Object.entries(PROMPT_STEP_TOOLS).filter(([, steps]) => steps.every((tool) => isAllowed(profile, tool))).map(([name]) => name));
  });
});

it("answers a validation under the verifier profile, which allows no other tool", async () => {
  expect(await servers.verifier.listTools()).toEqual([...VERIFIER_TOOL_NAMES]);
  const { isError, text } = await servers.verifier.call("validate_prd_section", { content: "- FR-001: Stop when asked.", section_type: "requirements" });
  expect([isError, JSON.parse(text).sectionType]).toEqual([false, "requirements"]);
});

it("describes each step of a prompt in the words its tool advertises", async () => {
  const { tools } = await servers.full.requestResult("tools/list", {}) as ListToolsResult;
  const { messages: [message] } = await servers.full.requestResult("prompts/get", { name: "verify_prd_document", arguments: { run_id: "run_1" } }) as GetPromptResult;
  const body = message!.content.type === "text" ? message!.content.text : "";
  for (const step of PROMPT_STEP_TOOLS.verify_prd_document!) {
    const description = tools.find(({ name }) => name === step)!.description!;
    expect(body).toContain(`\`${step}\` — ${description.split(". ")[0]}`);
  }
});
