/**
 * The deterministic checks of a PRD: `validate_prd_section` and
 * `validate_prd_document`.
 *
 * Registered here, apart from the composition root, so the contract of the
 * tools is tested through the protocol (validation-tools.test.ts). Section
 * types are validated at the MCP boundary. Each report is paged under
 * MAX_RESPONSE_CHARS (#125, page-validation-report.ts).
 */
import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
/**
 * postcondition: both tools are registered on `server`; their handles are
 *                returned by tool name.
 */
export declare function registerValidationTools(server: McpServer): Record<"validate_prd_section" | "validate_prd_document", RegisteredTool>;
//# sourceMappingURL=validation-tools.d.ts.map