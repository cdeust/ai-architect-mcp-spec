import { z } from "zod";
import { AcceptanceIdSchema, HandoffTicketsSchema, unknownTicketCriterion } from "./jira-tickets.js";
import { readableLine, readableText } from "./readable-text.js";

const RequirementId = z.string().regex(/^(?:FR|NFR)-\d{1,9}$/);
export function hasDefineStatementText(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text.replace(/(?<![\w-])(?:FR|NFR)-\d{1,9}(?![\w-])/g, ""));
}

// What the operator approves is what the model that builds the change reads: no character either could miss (readable-text.ts).
const Statement = readableText(z.string()).refine(hasDefineStatementText, "The definition states nothing in prose.");

/**
 * The issue of identifiers defined more than once, naming each of them, so
 * that a drafter told of it knows which definition to remove.
 */
function uniqueIds(items: readonly { id: string }[], ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { id } of items) {
    if (seen.has(id)) repeated.add(id);
    seen.add(id);
  }
  if (repeated.size > 0) {
    ctx.addIssue({ code: "custom", message: `Define identifiers must be unique: ${[...repeated].join(", ")}.` });
  }
}

/**
 * The requirements of a Define: at least one, each defined once. A drafted
 * requirements section is held to it before the acceptance criteria exist
 * (orchestration define-draft.ts), and the whole Define below.
 */
export const DefineRequirementsSchema = z.array(z.strictObject({ id: RequirementId, text: Statement })).min(1)
  .superRefine(uniqueIds);

/** Closed, data-only contract at the Define boundary. */
export const DefineHandoffV1Schema = z.strictObject({
  version: z.literal(1),
  // The run is named on both pages of the approval and in the brief (architect-os §282): one line, the same class refused.
  run_id: readableLine(z.string().min(1)),
  requirements: DefineRequirementsSchema,
  acceptance: z.array(z.strictObject({
    id: AcceptanceIdSchema,
    text: Statement,
    requirement_ids: z.array(RequirementId).min(1),
  })).min(1).superRefine(uniqueIds),
  tickets: HandoffTicketsSchema.optional(),
}).superRefine(({ requirements, acceptance, tickets }, ctx) => {
  const allRequirements = new Set(requirements.map(({ id }) => id));
  const allAcceptance = new Set(acceptance.map(({ id }) => id));
  const covered = new Set<string>();
  for (const { id, requirement_ids } of acceptance) {
    if (new Set(requirement_ids).size !== requirement_ids.length) {
      ctx.addIssue({ code: "custom", message: `${id} repeats a requirement reference.` });
    }
    for (const requirement of requirement_ids) {
      if (!allRequirements.has(requirement)) {
        ctx.addIssue({ code: "custom", message: `${id} references unknown requirement ${requirement}.` });
      }
      covered.add(requirement);
    }
  }
  for (const requirement of allRequirements) {
    if (!covered.has(requirement)) {
      ctx.addIssue({ code: "custom", message: `${requirement} has no acceptance criterion.` });
    }
  }
  const unknown = tickets && unknownTicketCriterion(tickets, allAcceptance);
  if (unknown) ctx.addIssue({ code: "custom", path: ["tickets"], message: unknown });
});

export type DefineHandoffV1 = z.infer<typeof DefineHandoffV1Schema>;
