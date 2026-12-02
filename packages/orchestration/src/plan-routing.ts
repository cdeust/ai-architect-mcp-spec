/**
 * Model routes of a planning run. Every model action names the route that
 * must answer it: a judge the reviewer (or, in the judge panel, the panel
 * reviewer), every other model action the drafter. `step()` judges every
 * reply of a planning run against the action the caller saved and it
 * answers, and keeps every accepted receipt in one ledger
 * (`state.model_receipts`). A reply is refused, with its cause, when the
 * saved action is absent or another, a route is absent or not the role's,
 * the replies do not answer each invocation once, a reply has an error, its
 * receipt is missing, malformed or names another route, or its session served
 * another model in this batch or earlier in the run.
 */
import { isDeepStrictEqual } from "node:util";
import type { ActionResult, NextAction } from "./types/actions.js";
import { appendError, touch, type PipelineState } from "./types/state.js";
import type { PlanLedgerEntry, PlanModel, PlanningRequest, PlanReceipt } from "./types/plan-review.js";
import { z } from "zod";
import { matchesPlanModel, PlanLedgerEntrySchema, PlanReceiptSchema, sharesSession } from "./types/plan-review.js";

const LedgerSchema = z.array(PlanLedgerEntrySchema);

/**
 * Every receipt the run accepted, by invocation: the ledger the session rule
 * reads, and the one reader of it. The host hands the state back, so the
 * ledger is parsed here: one that does not parse (a malformed entry, an
 * extra field) yields no entry, so nothing derived from it is served.
 */
export function observedReceipts(state: PipelineState): readonly PlanLedgerEntry[] {
  const parsed = LedgerSchema.safeParse(state.model_receipts);
  return parsed.success ? parsed.data : [];
}

/** The ledger's entries for `invocation_id`, oldest first. */
function entriesOf(state: PipelineState, invocation_id: string): readonly PlanLedgerEntry[] {
  return observedReceipts(state).filter((candidate) => candidate.invocation_id === invocation_id);
}

/** The receipt of a ledger entry, when it names `route`. */
function onRoute(entry: PlanLedgerEntry | undefined, route: PlanModel): PlanReceipt | undefined {
  return entry && matchesPlanModel(entry, route)
    ? { provider: entry.provider, model: entry.model, session_id: entry.session_id } : undefined;
}

/**
 * The receipt of an invocation answered again on each attempt (a section
 * draft): its latest entry in the ledger, when it names `route`; undefined
 * otherwise, and always for a run without a ledger. Every receipt a planning
 * run reads back is derived from the ledger, so a receipt the run did not
 * accept cannot be read.
 */
export function latestReceipt(state: PipelineState, invocation_id: string, route: PlanModel): PlanReceipt | undefined {
  return onRoute(entriesOf(state, invocation_id).at(-1), route);
}

/**
 * The receipt of an invocation read once (the Plan draft, the Plan review,
 * the scope review of one digest: the first reply settles each): its only
 * entry in the ledger, when it names `route`; undefined otherwise, and when a
 * replay, recorded by step() but read by no handler, added another entry.
 */
export function soleReceipt(state: PipelineState, invocation_id: string, route: PlanModel): PlanReceipt | undefined {
  const entries = entriesOf(state, invocation_id);
  return entries.length === 1 ? onRoute(entries[0], route) : undefined;
}

/**
 * The ledger with the receipts of one reply, by invocation, each kept once:
 * a receipt accepted again moves to the end, so the latest entry of an
 * invocation is always its latest reply.
 */
export function withReceipts(state: PipelineState, receipts: ReadonlyMap<string, PlanReceipt>): PipelineState {
  let ledger = [...observedReceipts(state)];
  for (const [invocation_id, receipt] of receipts) {
    const entry = { invocation_id, ...receipt };
    ledger = [...ledger.filter((kept) => !isDeepStrictEqual(kept, entry)), entry];
  }
  return { ...state, model_receipts: ledger };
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

/** Why a planning run refuses a reply. */
export type RouteRefusal =
  | "dispatch_missing" | "dispatch_mismatch" | "route_unauthorized" | "reply_count" | "reply_error"
  | "receipt_missing" | "receipt_malformed" | "route_mismatch" | "session_shared" | "ledger_malformed";

type Batch = Extract<NextAction, { kind: "spawn_subagents" }>;

/** The routes a role may answer under: a judge the reviewer or the panel reviewer, any other action the drafter. */
function authorizedRoutes(batch: Batch, request: PlanningRequest): readonly PlanModel[] {
  if (batch.purpose !== "judge") return [request.drafter];
  return request.panel_reviewer ? [request.reviewer, request.panel_reviewer] : [request.reviewer];
}

/**
 * Whether `result` is a duplicate delivery of a batch reply whose invocations
 * are already recorded in the ledger on the same routes. Returns false when
 * the ledger is malformed, any reply has an error, any receipt is missing or
 * malformed, or any invocation is not yet recorded on that route.
 */
export function isRecordedReply(
  state: PipelineState,
  result: Extract<ActionResult, { kind: "subagent_batch_result" }>,
): boolean {
  if (result.responses.length === 0) return false;
  const ledger = observedReceipts(state);
  return result.responses.every((reply) => {
    if (reply.error !== undefined) return false;
    const parsed = PlanReceiptSchema.safeParse(reply.model_receipt);
    if (!parsed.success) return false;
    return ledger.some((entry) => entry.invocation_id === reply.invocation_id && matchesPlanModel(entry, parsed.data));
  });
}

/**
 * Judge a planning run's reply to a model action against the action the
 * caller saved, whose batch it answers (step() sets aside a reply to another
 * batch): the accepted receipt of each invocation, keyed by invocation, or
 * the cause of the refusal.
 */
export function judgeReply(state: PipelineState, request: PlanningRequest, dispatched: NextAction | null | undefined,
  result: Extract<ActionResult, { kind: "subagent_batch_result" }>):
  { readonly receipts: ReadonlyMap<string, PlanReceipt> } | { readonly refused: RouteRefusal } {
  if (!dispatched) return { refused: "dispatch_missing" };
  // A ledger handed back that does not parse cannot be extended: the run stops rather than start it again.
  if (state.model_receipts !== undefined && !LedgerSchema.safeParse(state.model_receipts).success) {
    return { refused: "ledger_malformed" };
  }
  if (dispatched.kind !== "spawn_subagents") return { refused: "dispatch_mismatch" };
  const allowed = authorizedRoutes(dispatched, request);
  if (dispatched.invocations.some(({ model, model_route }) => !model_route || model !== model_route.model ||
      !allowed.some((route) => matchesPlanModel(model_route, route)))) return { refused: "route_unauthorized" };
  if (result.responses.length !== dispatched.invocations.length) return { refused: "reply_count" };
  const receipts = new Map<string, PlanReceipt>();
  for (const { invocation_id, model_route } of dispatched.invocations) {
    const replies = result.responses.filter((reply) => reply.invocation_id === invocation_id);
    if (replies.length !== 1) return { refused: "reply_count" };
    const [reply] = replies;
    if (reply!.error !== undefined) return { refused: "reply_error" };
    if (reply!.model_receipt === undefined) return { refused: "receipt_missing" };
    const parsed = PlanReceiptSchema.safeParse(reply!.model_receipt);
    if (!parsed.success) return { refused: "receipt_malformed" };
    if (!matchesPlanModel(parsed.data, model_route!)) return { refused: "route_mismatch" };
    receipts.set(invocation_id, parsed.data);
  }
  return sharesSession([...observedReceipts(state), ...receipts.values()]) ? { refused: "session_shared" } : { receipts };
}

export const ROUTE_REFUSED = "The authorized model route was unavailable or its receipt did not match. " +
  "Check the configured account and quota.";

/** The reason a refused reply stops the run: the cause, then what the operator can check. */
export function routeRefusedReason(cause: RouteRefusal): string {
  return `route_refused (${cause}): ${ROUTE_REFUSED}`;
}

/** The run stops on a refused route: an upstream failure, recorded at the step that read the reply. */
export function refuseRoute(state: PipelineState, cause: RouteRefusal) {
  const reason = routeRefusedReason(cause);
  return {
    state: touch(appendError({ ...state, current_step: "complete" }, reason, "upstream_failure")),
    action: { kind: "failed" as const, step: state.current_step, reason },
  };
}
