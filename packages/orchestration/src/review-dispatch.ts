import type { NextAction } from "./types/actions.js";

type ReviewBatch = Extract<NextAction, { kind: "spawn_subagents" }>;

/**
 * The dispatch a reply answers, when the caller supplies the action it saved:
 * that action, if it is the single-invocation batch the reducer derives now
 * from the same inputs (same batch, purpose, invocation, model and route);
 * otherwise undefined, and the reply is not read.
 */
export function persistedReview(dispatched: NextAction | null, current: ReviewBatch): ReviewBatch | undefined {
  if (dispatched?.kind !== "spawn_subagents" || dispatched.batch_id !== current.batch_id ||
      dispatched.purpose !== current.purpose || dispatched.invocations.length !== 1) return undefined;
  const sent = dispatched.invocations[0]!;
  const expected = current.invocations[0]!;
  if (sent.invocation_id !== expected.invocation_id || sent.model !== expected.model ||
      sent.model_route?.provider !== expected.model_route?.provider ||
      sent.model_route?.model !== expected.model_route?.model) return undefined;
  return dispatched;
}
