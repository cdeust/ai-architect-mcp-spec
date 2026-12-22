/**
 * The review of a Plan revision at the sizes of a real tiny run
 * (architect-os run `run_mxtmzi86_pt17pf`, 2026-12-19, rebuilt byte for byte
 * from its saved state with this reducer).
 *
 * That run's review of revision 1 was refused with PLAN_ACTION_TOO_LARGE:
 * 57,772 characters against the 50,000 one model action took then, because it
 * carried, beside the Define (19,057 of the action), the intent (3,240) and
 * the plan under review (18,245), the whole attempt sent back: its proposal
 * (13,542) and its verdict (1,924). The reviewer's instruction judges by the
 * verdict only. The contents below are synthetic, written by repetition,
 * never copied from the run; each takes in the action the share the run's
 * took, and the test checks those shares before it relies on them.
 *
 * Proves: at those sizes the review of revision 1 is emitted and the plan is
 * served once it is clear; the review carries the verdict sent back and not
 * the proposal it was on; the redraft still carries that proposal; and the
 * action with that proposal put back is over the budget the run had, the
 * refusal it met. An action may take more since (MODEL_ACTION_MAX_CHARS).
 */
import { describe, expect, it } from "vitest";
import { promptData } from "@prd-gen/meta-prompting";
import { newPipelineState, type ActionResult, type NextAction, type PipelineState } from "../index.js";
import { readReviewedPlan, reviewPlan } from "../reviewed-plan.js";
import { withReceipts } from "../plan-routing.js";
import type { PlanReceipt } from "../types/plan-review.js";
import { bindPlanProposal } from "../verified-plan.js";

type BatchResult = Extract<ActionResult, { kind: "subagent_batch_result" }>;

const drafter = { provider: "anthropic", model: "claude-fable-5-2" } as const;
const reviewer = { provider: "anthropic", model: "claude-opus-5-5" } as const;
const draftReceipt = { ...drafter, session_id: "session-draft" };
const reviewReceipt = { ...reviewer, session_id: "session-review" };

/** Plain words that JSON does not escape: their share in the action grows one for one with their length. */
const words = (tag: string, length: number) => `${tag} `.repeat(Math.ceil(length / (tag.length + 1))).slice(0, length).replace(/ $/, "x");

/**
 * The share of `key: value` in the action: its characters once the data JSON
 * (promptData) is a string of the action's JSON, the comma that joins it
 * included. A value is padded through `make(pad)` until its share is `share`.
 */
const shareOf = (key: string, value: unknown) => JSON.stringify(`"${key}":${promptData(value)},`).length - 2;
const sized = <T>(key: string, share: number, make: (pad: number) => T): T => make(share - shareOf(key, make(0)));

// source: the shares measured in the action of run_mxtmzi86_pt17pf (2026-12-19).
const RUN_SHARE = { define: 19_057, intent: 3_240, priorProposal: 13_542, verdict: 1_924, plan: 18_245 } as const;

/** What one model action could take when that run was refused. */
const RUN_ACTION_MAX = 50_000;

// 22 requirements and 31 criteria, as the run's Define had.
const requirementIds = Array.from({ length: 22 }, (_, index) => `FR-${index + 1}`);
const acceptanceIds = Array.from({ length: 31 }, (_, index) => `AC-${index + 1}`);
const define = sized("define", RUN_SHARE.define, (pad) => ({
  version: 1 as const,
  run_id: "run_revision_size",
  requirements: requirementIds.map((id, index) => ({ id, text: words("requirement", index === 0 ? 120 + pad : 120) })),
  acceptance: acceptanceIds.map((id, index) => ({ id, text: words("criterion", 200), requirement_ids: [requirementIds[index % 22]!] })),
}));
const intent = sized("intent", RUN_SHARE.intent, (pad) => words("intent", 100 + pad));
const draft = (tag: string, pad: number) => ({
  step: "delivery", objective: words(`${tag}objective`, 400),
  verification: words(`${tag}verification`, 400 + pad), acceptance_ids: acceptanceIds,
  files: ["src/index_status.rs", "tests/index_status.rs"], risks: [words(`${tag}risk`, 200)],
});
const firstProposal = sized("proposal", RUN_SHARE.priorProposal, (pad) => draft("first", pad));
const sentBack = sized("verdict", RUN_SHARE.verdict, (pad) => ({
  plan_sha256: bindPlanProposal(define, firstProposal).plan_sha256, status: "needs_attention",
  findings: [{ acceptance_id: "AC-9", detail: words("finding", 300) }, { acceptance_id: "AC-31", detail: words("finding", 300 + pad) }],
}));
const revisedPlan = sized("plan", RUN_SHARE.plan, (pad) => bindPlanProposal(define, draft("revised", pad)));
const clear = { plan_sha256: revisedPlan.plan_sha256, status: "clear", findings: [] };

const request = { step: "delivery", drafter, reviewer, verdict_cap: 20 };
const seed = newPipelineState({ run_id: define.run_id, feature_description: intent, planning_request: request });

/** As step(): the reply to the saved batch joins the run's ledger with its receipt, then the reducer reads it. */
function answer(state: PipelineState, action: NextAction, raw: unknown, receipt: PlanReceipt) {
  const batch_id = action.kind === "spawn_subagents" ? action.batch_id : "";
  const result: BatchResult = { kind: "subagent_batch_result", batch_id, responses: [{ invocation_id: batch_id, raw_text: JSON.stringify(raw) }] };
  const receipts = new Map([[batch_id, receipt]]);
  return reviewPlan(withReceipts(state, receipts, result), define, result, action, receipts);
}

describe("the review of a Plan revision at the sizes of a real tiny run", () => {
  it("takes in the action the shares the run's contents took", () => {
    expect([shareOf("define", define), shareOf("intent", intent), shareOf("proposal", firstProposal),
      shareOf("verdict", sentBack), shareOf("plan", revisedPlan)])
      .toEqual([RUN_SHARE.define, RUN_SHARE.intent, RUN_SHARE.priorProposal, RUN_SHARE.verdict, RUN_SHARE.plan]);
  });

  it("is emitted without the proposal sent back, and serves the revised plan once it is clear", () => {
    const firstDraft = reviewPlan(seed, define, undefined, undefined);
    const firstReview = answer(firstDraft.state, firstDraft.action!, firstProposal, draftReceipt);
    const redraft = answer(firstReview.state, firstReview.action!, sentBack, reviewReceipt);
    expect(redraft.action?.purpose).toBe("draft");
    // The drafter revises the proposal sent back, so it still reads it whole.
    expect(redraft.action!.invocations[0]!.prompt).toContain(promptData({ proposal: firstProposal, verdict: sentBack }));

    const review = answer(redraft.state, redraft.action!, revisedPlan.proposal, draftReceipt);
    expect(review.reasons).toBeUndefined();
    expect(review.action?.purpose).toBe("judge");
    const prompt = review.action!.invocations[0]!.prompt;
    // The plan under review, then the verdict sent back, and nothing else of the attempt it was on.
    expect(prompt).toContain(promptData({ plan: revisedPlan, prior_review: { verdict: sentBack } }).slice(1, -1) + "}");
    expect(prompt).not.toContain(firstProposal.verification);
    expect(prompt).not.toContain(firstProposal.objective);
    const size = JSON.stringify(review.action).length;
    expect(size).toBeLessThanOrEqual(RUN_ACTION_MAX);
    // With the proposal sent back beside its verdict, the action is the one the run had refused.
    expect(size + shareOf("proposal", firstProposal)).toBeGreaterThan(RUN_ACTION_MAX);

    const served = answer(review.state, review.action!, clear, reviewReceipt);
    expect(served.reasons).toEqual([]);
    expect(readReviewedPlan(served.state, define, "delivery")).toEqual({
      reviewed_plan: { ...revisedPlan, drafter: draftReceipt, reviewer: reviewReceipt, verdict: clear },
    });
  });
});
