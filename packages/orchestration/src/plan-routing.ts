/**
 * Model routes of a planning run: every model action names the route that
 * must answer it, and a reply is refused when its receipt names another
 * route, has no session, or answers in a session that served another model.
 */
import type { ActionResult, NextAction } from "./types/actions.js";
import { appendError, touch, type PipelineState } from "./types/state.js";
import type { PlanModel, PlanningRequest, PlanReceipt } from "./types/plan-review.js";
import { servedReceipt, sharesSession } from "./types/plan-review.js";

/**
 * Every receipt a run keeps: each accepted section draft, the judge panel,
 * the semantic review, the Plan draft and the Plan review.
 */
export function observedReceipts(state: PipelineState): PlanReceipt[] {
  return [
    ...state.sections.map(({ draft_receipt }) => draft_receipt), ...(state.judge_receipts ?? []),
    state.semantic_review?.reviewer, state.planning?.draft_receipt, state.planning?.review_receipt,
  ].filter((receipt) => receipt !== undefined);
}

/**
 * The receipt of one reply that `route` must answer, when it names that
 * route with a session that no receipt of the run saw under another model;
 * undefined otherwise.
 */
export function acceptedReceipt(state: PipelineState, receipt: unknown, route: PlanModel): PlanReceipt | undefined {
  const served = servedReceipt(receipt, route);
  return served && !sharesSession([...observedReceipts(state), served]) ? served : undefined;
}

/** Judges answer under the reviewer, every other model action under the drafter, unless a handler routed it. */
export function routePlanAction(action: NextAction, request: PlanningRequest): NextAction {
  if (action.kind !== "spawn_subagents") return action;
  const route = action.purpose === "judge" ? request.reviewer : request.drafter;
  return {
    ...action,
    invocations: action.invocations.map((invocation) => {
      const expected = invocation.model_route ?? route;
      return { ...invocation, model: expected.model, model_route: expected };
    }),
  };
}

/**
 * The receipts of a reply to the routed batch the caller dispatched, one per
 * invocation, or "refused": an invocation without a route, not exactly one
 * reply per invocation, a reply with an error, a receipt that is missing, has
 * no session or names another route than the one dispatched, or a session
 * that served another model in this batch or earlier in the run. A result for
 * another batch, or for a batch without any route, is not judged here: no
 * receipt.
 */
export function routeReceipts(state: PipelineState, dispatched: NextAction | null | undefined,
  result: ActionResult | undefined): PlanReceipt[] | "refused" {
  if (dispatched?.kind !== "spawn_subagents" || result?.kind !== "subagent_batch_result" ||
      result.batch_id !== dispatched.batch_id) return [];
  const routed = dispatched.invocations.flatMap(({ invocation_id, model_route }) =>
    model_route ? [{ invocation_id, model_route }] : []);
  if (routed.length === 0) return [];
  if (routed.length !== dispatched.invocations.length || result.responses.length !== routed.length) return "refused";
  const receipts: PlanReceipt[] = [];
  for (const { invocation_id, model_route } of routed) {
    const replies = result.responses.filter((reply) => reply.invocation_id === invocation_id);
    const receipt = replies.length === 1 && replies[0]!.error === undefined
      ? servedReceipt(replies[0]!.model_receipt, model_route) : undefined;
    if (!receipt) return "refused";
    receipts.push(receipt);
  }
  return sharesSession([...observedReceipts(state), ...receipts]) ? "refused" : receipts;
}

/** Whether routeReceipts refuses the reply. */
export function refusedPlanRoute(state: PipelineState, dispatched: NextAction | null | undefined,
  result: ActionResult | undefined): boolean {
  return routeReceipts(state, dispatched, result) === "refused";
}

export const ROUTE_REFUSED = "The authorized model route was unavailable or its receipt did not match. " +
  "Check the configured account and quota.";

/** The run stops on a refused route: an upstream failure, recorded at the step that read the reply. */
export function refuseRoute(state: PipelineState) {
  return {
    state: touch(appendError({ ...state, current_step: "complete" }, ROUTE_REFUSED, "upstream_failure")),
    action: { kind: "failed" as const, step: state.current_step, reason: ROUTE_REFUSED },
  };
}
