/**
 * The scores recorded for finished runs: `get_quality_history`.
 *
 * Registered here, apart from the composition root, so the contract of the
 * tool is tested through the protocol (quality-history-tool.test.ts).
 */
import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { EvidenceRepository } from "@prd-gen/core";
import { z } from "zod";
import { BOUNDED_RESULT } from "./bounded-result.js";
import { qualityHistoryPage } from "./quality-history-page.js";

const UNAVAILABLE = JSON.stringify({
  error: "Evidence repository unavailable (better-sqlite3 not loaded, or the database could not be opened; see stderr)",
});

/**
 * precondition:  `repository` gives the store of the scores, null when this
 *                machine cannot open one.
 * postcondition: `get_quality_history` is registered on `server`; its handle
 *                is returned.
 */
export function registerQualityHistoryTool(server: McpServer, repository: () => EvidenceRepository | null): RegisteredTool {
  return server.registerTool(
    "get_quality_history",
    {
      description:
        "Get historical PRD quality scores from the evidence repository, newest first, by pages: " +
        "{records, __page: {count, total, next_before}}. While next_before is not null, call again with before: next_before.",
      inputSchema: {
        limit: z.number().int().min(1).default(20).describe("How many records to return, as far as one response holds them"),
        before: z.number().int().min(1).optional().describe("The next_before of the page before; absent for the newest records"),
      },
      annotations: { readOnlyHint: true },
      _meta: BOUNDED_RESULT,
    },
    async ({ limit, before }) => {
      const repo = repository();
      return repo
        ? { content: [{ type: "text" as const, text: qualityHistoryPage(repo, { limit, before }) }] }
        : { content: [{ type: "text" as const, text: UNAVAILABLE }], isError: true };
    },
  );
}
