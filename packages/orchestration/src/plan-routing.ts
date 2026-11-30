/**
 * Model routes of a planning run: every model action names the route that
 * must answer it, and a reply is refused when its receipt names another.
 */
import type { ActionResult, NextAction } from "./types/actions.js";
import { appendError, touch, type PipelineState } from "./types/state.js";
import type { PlanningRequest } from "./types/plan-review.js";
import { matchesPlanModel } from "./types/plan-review.js";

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
 * Whether a reply to the routed batch the caller dispatched must be refused:
 * an invocation without a route, not exactly one reply per invocation, a
 * reply with an error, or a receipt that names another route than the one
 * dispatched. A result for another batch, or for a batch without any route,
 * is not judged here.
 */
export function refusedPlanRoute(dispatched: NextAction | null | undefined, result: ActionResult | undefined): boolean {
  if (dispatched?.kind !== "spawn_subagents" || result?.kind !== "subagent_batch_result" ||
      result.batch_id !== dispatched.batch_id) return false;
  const routed = dispatched.invocations.flatMap(({ invocation_id, model_route }) =>
    model_route ? [{ invocation_id, model_route }] : []);
  if (routed.length === 0) return false;
  return routed.length !== dispatched.invocations.length || result.responses.length !== routed.length ||
    routed.some(({ invocation_id, model_route }) => {
      const replies = result.responses.filter((reply) => reply.invocation_id === invocation_id);
      return replies.length !== 1 || replies[0]!.error !== undefined || !matchesPlanModel(replies[0]!.model_receipt, model_route);
    });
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
