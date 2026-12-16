import { makeCannedDispatcher } from "@prd-gen/orchestration";
import type { Invocation, Row, Settings } from "./types.js";

const dispatch = makeCannedDispatcher();

const ZERO_USAGE = () => ({
  input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0,
  cost_usd: 0, duration_ms: 0, model_reported: "canned",
});

function promptJson(prompt: string): Record<string, unknown> {
  return JSON.parse(prompt.slice(prompt.indexOf("\n\n") + 2)) as Record<string, unknown>;
}

function planningReply(inv: Invocation, batchId: string): string | undefined {
  if (batchId.startsWith("self_check_scope_coverage_")) {
    const clear = { status: "clear", citations: [] };
    return JSON.stringify({ scope_creep: clear, missing_edge_case: clear });
  }
  if (batchId.startsWith("spec_plan_draft_")) {
    const data = promptJson(inv.prompt) as { step: string; define: { acceptance: Array<{ id: string }> } };
    return JSON.stringify({
      step: data.step,
      objective: "Deliver the verified specification.",
      verification: "Replay every acceptance criterion.",
      acceptance_ids: data.define.acceptance.map(({ id }) => id),
    });
  }
  if (batchId.startsWith("spec_plan_review_")) {
    const data = promptJson(inv.prompt) as { plan: { plan_sha256: string } };
    return JSON.stringify({ plan_sha256: data.plan.plan_sha256, status: "clear", findings: [] });
  }
  if (inv.model_route && inv.invocation_id === "section_generate_acceptance_criteria") {
    return [
      "## acceptance_criteria",
      "",
      "- AC-001: A user with valid Google credentials can sign in (FR-001).",
      "- AC-002: Session tokens are stored in HttpOnly cookies (FR-002).",
    ].join("\n");
  }
  if (inv.model_route && inv.invocation_id === "section_generate_testing") {
    return [
      "## testing",
      "",
      "Verify AC-001 with valid Google OAuth login and AC-002 with HttpOnly session cookie assertions.",
    ].join("\n");
  }
  return undefined;
}

export async function cannedInvoke(inv: Invocation, _settings?: Settings, row?: Row) {
  const receipt = inv.model_route
    ? { model_receipt: { ...inv.model_route, session_id: `canned-${inv.model_route.model}` } }
    : undefined;
  const planned = row ? planningReply(inv, row.batch_id) : undefined;
  if (planned !== undefined) return { text: planned, usage: ZERO_USAGE(), ...receipt };
  const result = dispatch({
    kind: "spawn_subagents",
    // Stryker disable next-line StringLiteral: equivalent: the dispatcher only echoes batch_id and this adapter reads responses alone.
    batch_id: "dry-run",
    purpose: inv.purpose, invocations: [inv],
  });
  const text = result?.kind === "subagent_batch_result" && result.responses[0].raw_text;
  if (typeof text !== "string") throw new Error("Expected a canned subagent response");
  return { text, usage: ZERO_USAGE(), ...receipt };
}
