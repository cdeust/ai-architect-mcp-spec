import type { McpServer, RegisteredTool, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SectionTypeSchema } from "@prd-gen/core";
import { planSectionVerification, planDocumentVerification } from "@prd-gen/verification";
import { BOUNDED_RESULT } from "../bounded-result.js";
import { PLAN_PAGING_DESCRIPTION, planPageResult } from "../page-plan-response.js";

// ─── plan_section_verification ─────────────────────────────────────────────

const planSectionInput = () => ({
  section_type: SectionTypeSchema,
  content: z.string(),
  codebase_excerpts: z.array(z.string()).default([]),
  memory_excerpts: z.array(z.string()).default([]),
  request_offset: z.number().int().min(0).default(0),
});

const handlePlanSection: ToolCallback<ReturnType<typeof planSectionInput>> =
  async ({ section_type, content, codebase_excerpts, memory_excerpts, request_offset }) => {
    const plan = planSectionVerification(section_type, content, {
      codebase_excerpts,
      memory_excerpts,
      include_prd_excerpt: true,
    });
    return planPageResult(plan, request_offset);
  };

// ─── plan_document_verification ────────────────────────────────────────────

const planDocumentInput = () => ({
  sections: z
    .array(
      z.object({
        type: SectionTypeSchema,
        content: z.string(),
      }),
    )
    .min(1),
  codebase_excerpts: z.array(z.string()).default([]),
  memory_excerpts: z.array(z.string()).default([]),
  request_offset: z.number().int().min(0).default(0),
});

const handlePlanDocument: ToolCallback<ReturnType<typeof planDocumentInput>> =
  async ({ sections, codebase_excerpts, memory_excerpts, request_offset }) => {
    const plan = planDocumentVerification(sections, {
      codebase_excerpts,
      memory_excerpts,
      include_prd_excerpt: true,
    });
    return planPageResult(plan, request_offset);
  };

export function registerPlanVerificationTools(server: McpServer): Record<
  "plan_section_verification" | "plan_document_verification", RegisteredTool
> {
  const planSectionVerificationTool = server.registerTool(
    "plan_section_verification",
    {
      description:
        "Extract claims from a PRD section and select judges. Returns JudgeRequest[] the host must execute via Agent tool in parallel. " +
        PLAN_PAGING_DESCRIPTION,
      inputSchema: planSectionInput(),
      annotations: { readOnlyHint: true },
      _meta: BOUNDED_RESULT,
    },
    handlePlanSection,
  );
  const planDocumentVerificationTool = server.registerTool(
    "plan_document_verification",
    {
      description:
        "Same as plan_section_verification but across all sections of a document. " +
        PLAN_PAGING_DESCRIPTION,
      inputSchema: planDocumentInput(),
      annotations: { readOnlyHint: true },
      _meta: BOUNDED_RESULT,
    },
    handlePlanDocument,
  );
  return {
    plan_section_verification: planSectionVerificationTool,
    plan_document_verification: planDocumentVerificationTool,
  };
}
