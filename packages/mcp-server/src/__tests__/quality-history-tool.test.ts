/**
 * MCP contract of `get_quality_history`, over a real MCP Client and an
 * in-memory transport against the production registration: a history of any
 * length is read by pages, each score once, whatever is recorded meanwhile.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import type { EvidenceRepository, RecordedQualityScore } from "@prd-gen/core";
import { registerQualityHistoryTool } from "../quality-history-tool.js";

interface Page {
  readonly records: readonly RecordedQualityScore[];
  readonly __page: { readonly count: number; readonly total: number; readonly next_before: number | null; readonly final_chars: number; readonly budget_chars: number };
}

const score = (id: number, prdId = `run_${id}`) => ({
  id, prdId, prdContext: "feature", rulesChecked: 9, rulesPassed: 8, criticalViolations: 0, totalScore: 0.9, auditFlagsRaised: null,
}) as RecordedQualityScore;

/** A store of `ids` that answers as the SQL of EvidenceRepository does, and the row limits it was asked for. */
function store(ids: number[], record: (id: number) => RecordedQualityScore = score) {
  const limits: number[] = [];
  const repo = {
    getQualityHistory(limit: number, before = Number.MAX_SAFE_INTEGER) {
      limits.push(limit);
      return ids.filter((id) => id < before).sort((a, b) => b - a).slice(0, limit).map((id) => record(id));
    },
    qualityScoreCount: () => ids.length,
  };
  return { ids, limits, repo: repo as unknown as EvidenceRepository };
}

let client: Client | undefined;
afterEach(async () => client?.close());

async function connect(repository: () => EvidenceRepository | null) {
  const server = new McpServer({ name: "test", version: "0" });
  registerQualityHistoryTool(server, repository);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "c", version: "0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const call = async (args: Record<string, unknown> = {}) => {
    const { content, isError = false } = (await client!.callTool({ name: "get_quality_history", arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
    return { text: content[0]!.text, type: content[0]!.type, isError };
  };
  const page = async (args?: Record<string, unknown>) => {
    const { text, isError } = await call(args);
    expect(isError, text).toBe(false);
    const read = JSON.parse(text) as Page;
    expect(read.__page).toMatchObject({ count: read.records.length, final_chars: text.length, budget_chars: 100_000 });
    expect(text.length).toBeLessThanOrEqual(100_000);
    return read;
  };
  return { call, page };
}

const range = (count: number) => Array.from({ length: count }, (_, n) => n + 1);

describe("get_quality_history, over MCP", () => {
  it("is registered read-only, with what it answers and how its pages are followed", async () => {
    await connect(() => null);
    const [tool] = (await client!.listTools()).tools;
    expect(tool).toMatchObject({
      name: "get_quality_history",
      description: "Get historical PRD quality scores from the evidence repository, newest first, by pages: " +
        "{records, __page: {count, total, next_before}}. While next_before is not null, call again with before: next_before.",
      annotations: { readOnlyHint: true },
      _meta: { "anthropic/maxResultSizeChars": 100_000 },
    });
    expect(tool.inputSchema.properties).toEqual({
      limit: expect.objectContaining({ type: "integer", minimum: 1, default: 20, description: "How many records to return, as far as one response holds them" }),
      before: expect.objectContaining({ type: "integer", minimum: 1, description: "The next_before of the page before; absent for the newest records" }),
    });
  });

  it("says that the store is unavailable, as an error", async () => {
    const { call } = await connect(() => null);
    expect(await call()).toEqual({ type: "text", isError: true, text: expect.stringMatching(/^\{"error":"Evidence repository unavailable .*see stderr\)"\}$/) });
  });

  it("answers the newest twenty, or as many as asked, and where the next page starts", async () => {
    const { page } = await connect(() => store(range(50)).repo);
    const first = await page();
    expect(first.records).toEqual(range(50).reverse().slice(0, 20).map((id) => score(id)));
    expect(first.__page).toMatchObject({ total: 50, next_before: 31 });
    expect((await page({ limit: 1 })).records).toEqual([score(50)]);
    expect((await page({ limit: 30, before: 31 })).__page).toMatchObject({ count: 30, next_before: null });
    expect((await page({ limit: 29, before: 31 })).__page).toMatchObject({ count: 29, next_before: 2 });
  });

  it("answers an empty page for an empty history, and past its oldest score", async () => {
    const { page } = await connect(() => store([]).repo);
    expect(await page()).toMatchObject({ records: [], __page: { count: 0, total: 0, next_before: null } });
    const { page: past } = await connect(() => store([5, 6]).repo);
    expect(await past({ before: 5 })).toMatchObject({ records: [], __page: { count: 0, total: 2, next_before: null } });
  });

  it("reads three thousand scores once each, by full pages, while others are recorded", async () => {
    const { ids, repo } = store(range(3_000));
    const { page } = await connect(() => repo);
    const read: number[] = [];
    let before: number | null | undefined;
    const sizes: number[] = [];
    while (before !== null) {
      const next: Page = await page({ limit: 1_000_000, ...(before !== undefined && { before }) });
      read.push(...next.records.map(({ id }) => id));
      sizes.push(next.__page.final_chars);
      before = next.__page.next_before;
      ids.push(ids.length + 1);
    }
    expect(read).toEqual(range(3_000).reverse());
    // Every page but the last is full: one record more would not have fitted.
    const record = JSON.stringify(score(3_000)).length + 1;
    expect(sizes.length).toBeGreaterThan(2);
    expect(Math.min(...sizes.slice(0, -1))).toBeGreaterThan(100_000 - record);
  });

  it("answers one record that no response holds, and reads no more rows than a page of the shortest ones", async () => {
    const { limits, repo } = store([1, 2], (id) => score(id, "x".repeat(200_000)));
    const { call } = await connect(() => repo);
    const { text } = await call({ limit: 1_000_000 });
    expect((JSON.parse(text) as Page).records.map(({ id }) => id)).toEqual([2]);
    const shortest = `{"id":0,"prdId":"","prdContext":"","rulesChecked":0,"rulesPassed":0,"criticalViolations":0,"totalScore":0,"auditFlagsRaised":0}`;
    expect(limits[0]).toBe(Math.ceil(100_000 / shortest.length));
  });
});
