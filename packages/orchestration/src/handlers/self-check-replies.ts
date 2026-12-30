/**
 * What the judges of a self-check answered.
 *
 * A run without a planning request reports its verdicts to its operator: a
 * reply that cannot be read is reported there as INCONCLUSIVE, with why
 * (parseVerdicts). A planning run acts on them: a refused claim is a finding,
 * which drafts the Define again and spends one of its revisions
 * (define-findings.ts). A reply that cannot be read says nothing of the text,
 * so there it is never a verdict: the judge is asked again for the claims it
 * left unread, and the run stops by name when it still gives none. An errored
 * reply, a missing one or one given twice never gets here in a planning run:
 * step() stops it on the route (judgeReply, plan-routing.ts).
 */
import type { JudgeRequest, JudgeVerdict } from "@prd-gen/core";
import { refuseRoute } from "../plan-routing.js";
import type { ActionResult } from "../types/actions.js";
import { matchesPlanModel, type PlanModel, type PlanningRequest, type PlanReceipt } from "../types/plan-review.js";
import { appendError, touch, type PipelineState, type VerifyBudgetConfig } from "../types/state.js";
import { clipChars, ERROR_MESSAGE_CHARS } from "../types/state/bounded-io.js";
import { REVIEW_REPLY_RETRIES, type VerificationPlanSnapshot } from "../types/state/verification-plan.js";
import { askAgain, askJudges, judgeIndex, judgeRoutes } from "./self-check-dispatch.js";
import {
  judgeSlots, parseVerdicts, readVerdicts, truncateJudgeVerdictRationale, type JudgeIndexEntry, type JudgeSlot, type UnreadVerdict,
} from "./self-check-verdicts.js";

type BatchResult = Extract<ActionResult, { kind: "subagent_batch_result" }>;

/** Whether the requests derived now are, in order, the claims `plan` was asked about. */
function asksSameClaims(plan: VerificationPlanSnapshot, requests: readonly JudgeRequest[]): boolean {
  return requests.length === plan.claim_ids.length && requests.every(({ claim }, slot) => claim.claim_id === plan.claim_ids[slot]);
}

/**
 * The verdicts of a run without a planning request whose requests no longer
 * derive as they were asked: which claims an invocation carried is unknown,
 * so no reply can be matched to a slot. Each is INCONCLUSIVE, with the judge
 * the snapshot names, so attribution and reliability lookups stay correct,
 * and with the kind of mismatch, which the caller records in state.errors.
 */
function mismatchedVerdicts({ claim_ids, judges }: VerificationPlanSnapshot, requests: readonly JudgeRequest[]): JudgeVerdict[] {
  const asked = new Set(claim_ids);
  const sameSet = requests.length === claim_ids.length && requests.every(({ claim }) => asked.has(claim.claim_id));
  return claim_ids.map((claim_id, slot) => ({
    judge: judges[slot],
    claim_id,
    verdict: "INCONCLUSIVE",
    rationale: "Plan mismatch between Phase A and Phase B — original verdict cannot be parsed without JudgeRequest context",
    caveats: ["plan_mismatch", `mismatch_kind:${sameSet ? "ordering_regression" : "content_mutation"}`],
    confidence: 0,
  }));
}

/** The run stops on replies it cannot read: an upstream failure, never a finding on the text. */
function stopUnread(state: PipelineState, why: string) {
  const reason = clipChars(`judge_reply_unreadable: ${why}`, ERROR_MESSAGE_CHARS);
  return {
    state: touch(appendError({ ...state, current_step: "complete" }, reason, "upstream_failure")),
    action: { kind: "failed" as const, step: "self_check" as const, reason },
  };
}

const PLAN_MISMATCH = "the claims of this document are no longer those its judges were asked about (plan_mismatch), " +
  "so no verdict can be matched to a claim. Start the run again.";

const NOT_JUDGED = "The text was not judged on these claims, so nothing was revised.";
const NOT_CONFIRMED = "An earlier reading of this document refused these claims, and a refusal counts only when two readings give it, so nothing was revised.";

/** Names each invocation left unread: its judge, its model, why, and the claims, then `why` the run stops. No word of the reply is repeated. */
function unreadReason(index: readonly JudgeIndexEntry[], read: ReadonlyArray<JudgeVerdict | UnreadVerdict>, why: string): string {
  const silent = new Map<string, { judge: string; claims: string[] }>();
  index.forEach(({ request, model, invocation_id }, slot) => {
    const verdict = read[slot];
    if (!("unread" in verdict)) return;
    const { judge, claim } = request;
    const named = silent.get(invocation_id) ?? { judge: `${judge.kind}:${judge.name} on ${model} (${verdict.unread})`, claims: [] };
    named.claims.push(claim.claim_id);
    silent.set(invocation_id, named);
  });
  const judges = [...silent.values()].map(({ judge, claims }) =>
    `${judge} gave no readable verdict on ${claims.join(", ")} in ${REVIEW_REPLY_RETRIES + 1} replies`);
  return `${judges.join("; ")}. ${why}`;
}

/** Whether every judge invocation has an accepted receipt on its own route, and no other invocation was answered. */
function answeredOnRoutes(routes: ReadonlyMap<string, PlanModel>, receipts: ReadonlyMap<string, PlanReceipt>): boolean {
  return receipts.size === routes.size &&
    [...routes].every(([invocation_id, route]) => {
      const receipt = receipts.get(invocation_id);
      return receipt !== undefined && matchesPlanModel(receipt, route);
    });
}

/** The verdicts of a planning run's judges, or its next move: ask again what stayed unread, or stop. */
function readPlanningReplies(state: PipelineState, routing: PlanningRequest, plan: VerificationPlanSnapshot,
  slots: readonly JudgeSlot[], config: VerifyBudgetConfig, result: BatchResult, receipts: ReadonlyMap<string, PlanReceipt>) {
  const index = judgeIndex(state, plan, slots, config);
  if (!answeredOnRoutes(judgeRoutes(index, routing), receipts)) return refuseRoute(state, "route_mismatch");
  const read = readVerdicts(index, result);
  // Each slot the batch awaited takes its reading, in order; a slot read before keeps its verdict.
  let next = 0;
  const verdicts = slots.map((_, slot) => {
    const kept = plan.retry?.verdicts[slot];
    if (kept) return kept;
    const verdict = read[next++];
    return "unread" in verdict ? null : truncateJudgeVerdictRationale(verdict);
  });
  if (verdicts.every((verdict) => verdict !== null)) return { verdicts };
  const count = (plan.retry?.count ?? 0) + 1;
  if (count > REVIEW_REPLY_RETRIES) return stopUnread(state, unreadReason(index, read, plan.confirming ? NOT_CONFIRMED : NOT_JUDGED));
  return askAgain(state, { ...plan, retry: { count, verdicts } }, slots, config);
}

/**
 * The verdicts of the batch `plan` names, or, in a planning run, what it does
 * instead of reading them.
 *
 * precondition:  `requests` are derived as the batch's were (planJudges, the
 *                same budget, the same sampling), and `result` answers it.
 * postcondition: `verdicts` has one entry per request, in order. In a planning
 *                run each is one a judge gave, on its own route.
 */
export function readJudgeReplies(state: PipelineState, plan: VerificationPlanSnapshot, requests: readonly JudgeRequest[],
  config: VerifyBudgetConfig, result: BatchResult, receipts: ReadonlyMap<string, PlanReceipt>) {
  const routing = state.planning_request;
  const same = asksSameClaims(plan, requests);
  if (routing && !same) return stopUnread(state, PLAN_MISMATCH);
  if (!same) return { verdicts: mismatchedVerdicts(plan, requests) };
  const slots = judgeSlots(requests, config);
  return routing ? readPlanningReplies(state, routing, plan, slots, config, result, receipts)
    : { verdicts: parseVerdicts(judgeIndex(state, plan, slots, config), result) };
}

/**
 * The judge batch a planning run already asked, asked once more in the same
 * words: a host that comes back without a reply to it (a resume, a late reply
 * to another batch) is given the batch it has to answer, never one it
 * answered.
 */
export function resumeJudges(state: PipelineState, plan: VerificationPlanSnapshot, requests: readonly JudgeRequest[], config: VerifyBudgetConfig) {
  return asksSameClaims(plan, requests) ? askJudges(state, plan, judgeSlots(requests, config), config) : stopUnread(state, PLAN_MISMATCH);
}
