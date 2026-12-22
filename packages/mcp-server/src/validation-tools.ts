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
import { SectionTypeSchema } from "@prd-gen/core";
import { validateDocument, validateSection } from "@prd-gen/validation";
import { z } from "zod";
import { BOUNDED_RESULT } from "./bounded-result.js";
import { REPORT_PAGING_DESCRIPTION, reportPageResult } from "./page-validation-report.js";
import { KnownSymbolsSchema, withSymbolCheck } from "./symbol-check.js";

/** Page of a validation report: see page-validation-report.ts (#125). */
const ItemOffsetSchema = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe("Index of the first report item (violations, then unresolved symbols) of the page to return");

const declared = { annotations: { readOnlyHint: true }, _meta: BOUNDED_RESULT };

/**
 * postcondition: both tools are registered on `server`; their handles are
 *                returned by tool name.
 */
export function registerValidationTools(server: McpServer): Record<"validate_prd_section" | "validate_prd_document", RegisteredTool> {
  const section = server.registerTool(
    "validate_prd_section",
    {
      ...declared,
      description:
        "Run deterministic Hard Output Rules validation on a single PRD section. Returns violations found — zero LLM calls, pure regex/parsing." +
        REPORT_PAGING_DESCRIPTION,
      inputSchema: {
        content: z.string().describe("The markdown content of the PRD section"),
        section_type: SectionTypeSchema.describe("The type of PRD section being validated"),
        known_symbols: KnownSymbolsSchema,
        item_offset: ItemOffsetSchema,
      },
    },
    async ({ content, section_type, known_symbols, item_offset }) =>
      reportPageResult(withSymbolCheck(validateSection(content, section_type), content, known_symbols), item_offset),
  );
  const document = server.registerTool(
    "validate_prd_document",
    {
      ...declared,
      description:
        "Run full document validation including cross-section checks (SP arithmetic, AC numbering, FR-AC coverage, test traceability). Returns comprehensive validation report." +
        REPORT_PAGING_DESCRIPTION,
      inputSchema: {
        sections: z
          .array(z.object({ type: SectionTypeSchema.describe("Section type"), content: z.string().describe("Section content") }))
          .describe("Array of PRD sections to validate"),
        known_symbols: KnownSymbolsSchema,
        item_offset: ItemOffsetSchema,
      },
    },
    async ({ sections, known_symbols, item_offset }) =>
      reportPageResult(withSymbolCheck(validateDocument(sections), sections.map(({ content }) => content), known_symbols), item_offset),
  );
  return { validate_prd_section: section, validate_prd_document: document };
}
