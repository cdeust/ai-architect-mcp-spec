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
import { PRDContextSchema, SectionTypeSchema, type PRDContext, type SectionType } from "@prd-gen/core";
import { SECTIONS_BY_CONTEXT } from "@prd-gen/orchestration";
import { applicableDocumentRules, validateDocument, validateSection } from "@prd-gen/validation";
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

const PRDKindSchema = PRDContextSchema.optional().describe(
  "The kind of the PRD. A cross-section check that only a section this kind does not have can satisfy is left out, unless the document holds that section: a proposal or a poc has no testing section, so its criteria name no test. Without it, every check applies.",
);

/**
 * The document-level rules a PRD of kind `context` that holds sections of
 * `types` is held to: every rule when its kind is not told. A section it
 * holds counts beside those of its kind: a `tiny` run plans a testing
 * section for a proposal, whose plan has none.
 */
const rulesOf = (context: PRDContext | undefined, types: readonly SectionType[]) =>
  applicableDocumentRules(context ? [...SECTIONS_BY_CONTEXT[context], ...types] : SectionTypeSchema.options);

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
        prd_context: PRDKindSchema,
        known_symbols: KnownSymbolsSchema,
        item_offset: ItemOffsetSchema,
      },
    },
    async ({ sections, prd_context, known_symbols, item_offset }) =>
      reportPageResult(withSymbolCheck(validateDocument(sections, rulesOf(prd_context, sections.map(({ type }) => type))), sections.map(({ content }) => content), known_symbols), item_offset),
  );
  return { validate_prd_section: section, validate_prd_document: document };
}
