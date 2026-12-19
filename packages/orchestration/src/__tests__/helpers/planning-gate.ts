/**
 * A planning run at the automatic Define gate, shared by the tests that drive
 * it through step(): its routes, its receipts, its passed Define and the scope
 * review that cleared it.
 */
import { newPipelineState, type ActionResult, type NextAction, type PipelineState } from "../../index.js";
import { withReceipts } from "../../plan-routing.js";
import { reviewSemanticCoverage } from "../../semantic-review.js";
import type { PlanModel, PlanReceipt } from "../../types/plan-review.js";

export const drafter = { provider: "anthropic", model: "claude-opus-5-5" } as const;
export const reviewer = { provider: "anthropic", model: "claude-sonnet-5" } as const;
/** An honest host answers each model in a session of its own. */
export const served = (route: PlanModel, session_id = "session-" + route.model): PlanReceipt => ({ ...route, session_id });
export const drafted = served(drafter);
export const judged = served(reviewer);
export const planning_request = { step: "delivery", drafter, reviewer, verdict_cap: 20 };
export const run_id = "run_plan_review";
export type Batch = Extract<NextAction, { kind: "spawn_subagents" }>;

/** A planning run at the automatic Define gate, its sections drafted in the drafter's session. */
export function gateState(): PipelineState {
  const sections = [
    ["requirements", "- FR-001: Keep the validated commit."],
    ["acceptance_criteria", "- AC-001: Verify the saved commit (FR-001)."],
    ["testing", "Replay AC-001 against the same commit."],
  ] as const;
  return {
    ...newPipelineState({ run_id, feature_description: "Verify the delivery", planning_request }),
    current_step: "implementation_gate",
    written_files: [`prd-output/${run_id}/01-prd.md`],
    model_receipts: sections.map(([section_type]) => ({ invocation_id: "section_generate_" + section_type, ...drafted })),
    sections: sections.map(([section_type, content]) => ({
      section_type, content, status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [],
    })),
    pending_completion: {
      summary: "Self-check complete.",
      artifacts: [],
      outcome: { status: "passed", reasons: [] },
      verification: {
        claims_evaluated: 2, distribution_suspicious: false, total_subjective_claims: 0,
        distribution: { PASS: 2, FAIL: 0, INCONCLUSIVE: 0, "NEEDS-RUNTIME": 0, "SPEC-COMPLETE": 0 },
        judge_verdicts: ["FR-001", "AC-001"].map(claim_id => ({
          claim_id, judge: { kind: "genius", name: "dijkstra" }, verdict: "PASS",
          confidence: 0.9, rationale: "Synthetic evidence.", caveats: [],
        })),
      },
    },
  };
}

export function reply(action: Batch, raw: unknown, model_receipt?: unknown): ActionResult {
  return {
    kind: "subagent_batch_result", batch_id: action.batch_id,
    responses: [{ invocation_id: action.invocations[0]!.invocation_id, raw_text: JSON.stringify(raw), model_receipt }],
  };
}

/** The scope review answered by the reviewing route, as the self-check leaves it (step() kept its receipt). */
export function scopeReviewed(): PipelineState {
  const state = gateState();
  const { state: asked, action } = reviewSemanticCoverage(state, undefined);
  if (action?.kind !== "spawn_subagents") throw new Error("Expected the scope review");
  const clear = { status: "clear", citations: [] };
  const receipts = new Map([[action.invocations[0]!.invocation_id, judged]]);
  const result = reply(action, { scope_creep: clear, missing_edge_case: clear }) as Extract<ActionResult, { kind: "subagent_batch_result" }>;
  // As step(): the ask is saved, then the reply's receipt joins the ledger before the reducer reads the reply.
  return reviewSemanticCoverage(withReceipts(asked, receipts, result), result, receipts).state;
}

export function batch(out: { action: NextAction }): Batch {
  if (out.action.kind !== "spawn_subagents") throw new Error(`Expected a model action, got ${out.action.kind}`);
  return out.action;
}
