/**
 * The scores recorded for finished runs: `get_quality_history`.
 *
 * Registered here, apart from the composition root, so the contract of the
 * tool is tested through the protocol (quality-history-tool.test.ts).
 */
import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { EvidenceRepository } from "@prd-gen/core";
/**
 * precondition:  `repository` gives the store of the scores, null when this
 *                machine cannot open one.
 * postcondition: `get_quality_history` is registered on `server`; its handle
 *                is returned.
 */
export declare function registerQualityHistoryTool(server: McpServer, repository: () => EvidenceRepository | null): RegisteredTool;
//# sourceMappingURL=quality-history-tool.d.ts.map