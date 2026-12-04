/**
 * The Define envelope's text, apart from the Define read (define-handoff.ts)
 * so the Plan binding (verified-plan.ts) hashes it without depending on that
 * read, and the read can depend on the Plan review.
 */
import type { DefineHandoffV1 } from "@prd-gen/core";

/**
 * The one serializer of the Define envelope: the MCP reply text and the
 * bytes the Plan binding hashes (architect-os writes this text plus LF).
 */
export function defineEnvelopeText(handoff: DefineHandoffV1): string {
  return JSON.stringify({ handoff });
}
