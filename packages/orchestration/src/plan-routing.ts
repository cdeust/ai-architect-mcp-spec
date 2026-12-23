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
import { createHash } from "node:crypto";
import type { ActionResult, NextAction } from "./types/actions.js";
import { appendError, touch, type PipelineState } from "./types/state.js";
import type { PlanLedgerEntry, PlanModel, PlanningRequest, PlanReceipt } from "./types/plan-review.js";
import { z } from "zod";

import { matchesPlanModel, PlanLedgerEntrySchema, PlanReceiptSchema, sharesSession } from "./types/plan-review.js";

const LedgerSchema = z.array(PlanLedgerEntrySchema);

/** A ledger as it is read: its entries, the same by invocation, oldest first, and whether a session served two models. */
interface Ledger {
  readonly entries: readonly PlanLedgerEntry[];
  readonly byInvocation: ReadonlyMap<string, readonly PlanLedgerEntry[]>;
  readonly sharesSession: boolean;
}

/**
 * The ledgers read so far, by the array a state holds. A state is never
 * changed in place (each step returns a new one, and a host hands back
 * another), so an array is read once: a review checks each of its revisions
 * against the ledger, and read it whole again three times for each.
 */
const ledgers = new WeakMap<object, Ledger>();

function readLedger(saved: PipelineState["model_receipts"]): Ledger {
  const parsed = LedgerSchema.safeParse(saved);
  const entries = parsed.success ? parsed.data : [];
  const byInvocation = new Map<string, PlanLedgerEntry[]>();
  for (const entry of entries) {
    const same = byInvocation.get(entry.invocation_id);
    if (same) same.push(entry);
    else byInvocation.set(entry.invocation_id, [entry]);
  }
  return { entries, byInvocation, sharesSession: sharesSession(entries) };
}

function ledgerOf({ model_receipts }: PipelineState): Ledger {
  if (!isContainer(model_receipts)) return readLedger(model_receipts);
  const ledger = ledgers.get(model_receipts) ?? readLedger(model_receipts);
  ledgers.set(model_receipts, ledger);
  return ledger;
}

/**
 * Every receipt the run accepted, by invocation: the ledger the session rule
 * reads, and the one reader of it. The host hands the state back, so the
 * ledger is parsed here: one that does not parse (a malformed entry, an
 * extra field) yields no entry, so nothing derived from it is served.
 */
export function observedReceipts(state: PipelineState): readonly PlanLedgerEntry[] {
  return ledgerOf(state).entries;
}

/** Whether a session of the run's ledger served two models (sharesSession). */
export function ledgerSharesSession(state: PipelineState): boolean {
  return ledgerOf(state).sharesSession;
}

/** The ledger's entries for `invocation_id`, oldest first. */
function entriesOf(state: PipelineState, invocation_id: string): readonly PlanLedgerEntry[] {
  return ledgerOf(state).byInvocation.get(invocation_id) ?? [];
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

/** Whether `value` is written as a container (an array or an object) rather than as JSON.stringify writes it. */
function isContainer(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

/**
 * The parts of a container in canonical form, in order, after its opening
 * bracket: text to write, and the containers inside it to write in their
 * place. Object keys are sorted; a value that JSON.stringify does not write
 * (undefined, a function) is the empty text in an array and `undefined` in an
 * object, as `[...].join(",")` and a template literal wrote them when the form
 * was built by recursion.
 */
function containerParts(container: object): unknown[] {
  if (Array.isArray(container)) {
    // Array.from reads a hole as undefined, as [...].map(...).join(",") wrote it: flatMap would skip it.
    return Array.from(container, (element: unknown, i) =>
      [i > 0 ? "," : "", isContainer(element) ? element : JSON.stringify(element) ?? ""]).flat();
  }
  const record = container as Record<string, unknown>;
  return Object.keys(record).sort().flatMap((key, i) => {
    const member = record[key];
    return [`${i > 0 ? "," : ""}${JSON.stringify(key)}:`, isContainer(member) ? member : `${JSON.stringify(member)}`];
  });
}

/** The end of a container in canonicalJson: its closing bracket, written once all its parts are. */
class Closing {
  constructor(readonly container: object, readonly bracket: string) {}
}

/**
 * A JSON value in canonical form: object keys sorted, compact. Two values
 * that are the same JSON value have the same canonical form, whatever the key
 * order a writer or a schema gave them. The containers are written from a
 * stack of their parts, not by recursion, so no depth of nesting a model
 * reply can carry exhausts the call stack; the form is the one the
 * recursive writer gave, byte for byte (plan-routing.test.ts), so the
 * digests already in a ledger still bind. A cyclic value throws a TypeError,
 * as the recursive writer threw a RangeError: a container inside itself has
 * no JSON form, canonical or not.
 */
function canonicalJson(value: unknown): string {
  if (!isContainer(value)) return JSON.stringify(value);
  let text = "";
  // The containers being written, outermost first: one met again inside itself is a cycle, which no JSON value has.
  const open = new Set<object>();
  // Strings are text to write; a Closing ends its container; every other item is a container still to open.
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const item = pending.pop();
    if (typeof item === "string") {
      text += item;
      continue;
    }
    if (item instanceof Closing) {
      text += item.bracket;
      open.delete(item.container);
      continue;
    }
    const container = item as object;
    if (open.has(container)) throw new TypeError("A cyclic value has no canonical JSON form");
    open.add(container);
    const parts = containerParts(container);
    pending.push(new Closing(container, Array.isArray(container) ? "]" : "}"));
    for (let i = parts.length - 1; i >= 0; i -= 1) pending.push(parts[i]);
    text += Array.isArray(container) ? "[" : "{";
  }
  return text;
}

/** The digest of a reply's JSON value: the SHA-256 of its canonical form. */
export function replyDigest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

/**
 * The digest of a reply's text read as JSON (replyDigest); undefined when it
 * is not JSON. Only the parse is guarded: replyDigest writes any value
 * JSON.parse returns, however deeply nested.
 */
function rawReplyDigest(raw_text: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw_text);
  } catch {
    return undefined;
  }
  return replyDigest(value);
}

/**
 * The digest a ledger entry carries for a reply no JSON value is read from:
 * text that is not JSON, absent or empty. The hashed text starts with a word no canonical JSON form starts with, so
 * it is the digest of no value (replyDigest) and nothing a run keeps binds to
 * it. Every entry this version writes then carries a digest, and an entry
 * without one was written before digests existed (undigestedReceipt).
 */
function unreadReplyDigest(raw_text: string | undefined): string {
  return createHash("sha256").update("unread reply\n" + (raw_text ?? "")).digest("hex");
}

/**
 * The receipt of an invocation read once (soleReceipt) whose reply was
 * `value`: the ledger entry's digest is replyDigest(value). What the run
 * keeps of a reply (a proposal, a verdict) is then the reply that receipt
 * came with, not words written beside it.
 */
export function boundReply(state: PipelineState, invocation_id: string, route: PlanModel, value: unknown): PlanReceipt | undefined {
  const entries = entriesOf(state, invocation_id);
  return entries.length === 1 && entries[0]!.reply_sha256 === replyDigest(value) ? onRoute(entries[0], route) : undefined;
}

/**
 * The receipt of an invocation read once (soleReceipt) whose entry carries no
 * reply digest: one written by a version before digests, since this one
 * writes a digest for every reply (withReceipts). Nothing binds what such a
 * run kept to its reply; a reader names the decision that lets it serve one.
 */
export function undigestedReceipt(state: PipelineState, invocation_id: string, route: PlanModel): PlanReceipt | undefined {
  const entries = entriesOf(state, invocation_id);
  return entries.length === 1 && entries[0]!.reply_sha256 === undefined ? onRoute(entries[0], route) : undefined;
}

/** Whether the ledger holds a reply to `invocation_id`, under any route. */
export function hasReply(state: PipelineState, invocation_id: string): boolean {
  return entriesOf(state, invocation_id).length > 0;
}

/**
 * The ledger with the receipts of one reply, by invocation, each with the
 * digest of its reply in `result`: an entry of the same invocation under the
 * same receipt is replaced, and the new one goes to the end, so the latest
 * entry of an invocation is always its latest reply and a receipt accepted
 * again does not grow the ledger.
 */
export function withReceipts(state: PipelineState, receipts: ReadonlyMap<string, PlanReceipt>,
  result: Extract<ActionResult, { kind: "subagent_batch_result" }>): PipelineState {
  let ledger = [...observedReceipts(state)];
  for (const [invocation_id, receipt] of receipts) {
    const raw_text = result.responses.find((reply) => reply.invocation_id === invocation_id)?.raw_text;
    // A reply read as JSON records the digest of its value; any other records the digest of no value (unreadReplyDigest).
    const reply_sha256 = (raw_text ? rawReplyDigest(raw_text) : undefined) ?? unreadReplyDigest(raw_text);
    const entry: PlanLedgerEntry = { invocation_id, ...receipt, reply_sha256 };
    ledger = [...ledger.filter((kept) => kept.invocation_id !== invocation_id || kept.provider !== receipt.provider ||
      kept.model !== receipt.model || kept.session_id !== receipt.session_id), entry];
  }
  return { ...state, model_receipts: ledger };
}

/** Judges answer under the reviewer, every other model action under the drafter, unless a handler routed it. */
export function routeBatch(batch: Batch, request: PlanningRequest): Batch {
  const route = batch.purpose === "judge" ? request.reviewer : request.drafter;
  return {
    ...batch,
    invocations: batch.invocations.map((invocation) => {
      const expected = invocation.model_route ?? route;
      return { ...invocation, model: expected.model, model_route: expected };
    }),
  };
}

/** The action a planning run sends its host: a model action on its routes (routeBatch), any other as it is. */
export function routePlanAction(action: NextAction, request: PlanningRequest): NextAction {
  return action.kind === "spawn_subagents" ? routeBatch(action, request) : action;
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
