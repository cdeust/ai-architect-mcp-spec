/**
 * Independent Plan review. From a validated Define, the reducer asks the
 * drafting route for a one-Step proposal, binds it to the exact Define and
 * proposal bytes (`plan_sha256`), and asks a reviewing route of another
 * model, which may share the provider, to judge that binding. Each reply's
 * receipt names the route that served it and its session; the two sessions
 * must differ. A reviewed plan is served only while the saved verdict is
 * clear, from receipts of the configured routes in separate sessions, on the
 * current inputs and on the exact drafted bytes.
 *
 * A `needs_attention` verdict sends the plan back to the drafter, with that
 * proposal and verdict as `prior_review`, while the verdicts bring progress
 * (plan-progress.ts); the reviewer of the redraft sees that verdict
 * as `prior_review`, not the proposal it was on. Each revision has
 * its own draft and review invocation ids, so its receipts are single-use
 * like the first. The attempts sent back are kept in order (`revisions`). A
 * `blocked` verdict, or a `needs_attention` that brings no progress, settles
 * the review for the operator. A revision that is refused (a draft or a review
 * that is not valid evidence, a redraft that repeats a proposal sent back)
 * settles on the attempt before it, whose verdict stays open to clarification,
 * and records why (`revision_refused`). A draft that holds a character of the
 * unseen class is drafted again first, by name (plan-actions.ts, `draft_refusals`).
 */
import { readReviewedDefine } from "./reviewed-define.js";
import { promptData } from "@prd-gen/meta-prompting";
import { projectImpact } from "./impact-evidence.js";
import { DRAFT, draftId, draftRefusal, planAction, redrafted, REVIEW, reviewId, type ReviewBatch } from "./plan-actions.js";
import { persistedReview } from "./review-dispatch.js";
import type { DefineHandoffV1 } from "@prd-gen/core";
import {
  matchesPlanModel, PLAN_DRAFT_REFUSED, PLAN_DRAFT_REPEATED, PLAN_RECORD_UNBOUND, PLAN_REVIEW_REFUSED, PLAN_REVIEW_REQUIRED,
  PLAN_REVIEW_STALE, PlanProposalSchema, PlanVerdictSchema, sharesSession,
  type PlanAttempt, type PlanModel, type PlanningRequest, type PlanProposal, type PlanReceipt, type PlanRevision, type PlanRevisionContext,
  type PlanError, type PlanRevisionError, type PlanVerdict,
} from "./types/plan-review.js";
import { boundReply, hasReply, observedReceipts, soleReceipt } from "./plan-routing.js";
import { clearScopeReview } from "./semantic-review.js";
import type { ActionResult, NextAction } from "./types/actions.js";
import type { PipelineState } from "./types/state.js";
import { planReviewReasons } from "./plan-outcome.js";
import { afterDraft, sentForRepair } from "./plan-progress.js";
import { bindPlanProposal, fileSha256, matchesAcceptanceOrder } from "./verified-plan.js";

type BatchResult = Extract<ActionResult, { kind: "subagent_batch_result" }>;
type PlanState = NonNullable<PipelineState["planning"]>;
type BoundPlan = ReturnType<typeof bindPlanProposal>;
export type ReviewedPlanProjection =
  | { reviewed_plan: BoundPlan & { drafter: PlanReceipt; reviewer: PlanReceipt; verdict: PlanVerdict } }
  | { error: { code: "plan_review_required" | "plan_review_stale"; message: typeof PLAN_REVIEW_REQUIRED | typeof PLAN_REVIEW_STALE } };
export interface PlanReviewStep {
  readonly state: PipelineState;
  readonly action?: ReviewBatch;
  readonly reasons?: readonly string[];
}

export { PLAN_DRAFT_REFUSED, PLAN_DRAFT_REPEATED, PLAN_RECORD_UNBOUND, PLAN_REVIEW_REFUSED };

/**
 * The JSON of the single reply to `action` and its receipt, when step()
 * accepted that receipt and it names `expected`; undefined for anything else.
 */
function parseReply(result: BatchResult, action: ReviewBatch, expected: PlanModel,
  receipts: ReadonlyMap<string, PlanReceipt> | undefined): { value: unknown; receipt: PlanReceipt } | undefined {
  const [reply, ...others] = result.responses;
  if (reply === undefined || others.length > 0) return undefined;
  const receipt = receipts?.get(reply.invocation_id);
  if (receipt === undefined || !matchesPlanModel(receipt, expected)) return undefined;
  if (reply.invocation_id !== action.batch_id || reply.error !== undefined || !reply.raw_text) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(reply.raw_text);
  } catch {
    // Invalid JSON leaves value undefined, which the schemas of the proposal and the verdict refuse.
  }
  return { value, receipt };
}

/**
 * A drafted proposal for `step` that states an objective and a verification
 * and names each acceptance ID once in Define order.
 */
function coveredProposal(define: DefineHandoffV1, step: string, value: unknown): PlanProposal | undefined {
  const parsed = PlanProposalSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const proposal = parsed.data;
  if (proposal.step !== step || !proposal.objective.trim() || !proposal.verification.trim() ||
      !matchesAcceptanceOrder(define, proposal.acceptance_ids)) return undefined;
  return proposal;
}

/**
 * Whether a saved proposal is one the reducer could have kept: covered
 * (coveredProposal) and, byte for byte, the copy the schema returns in its own
 * key order, which is the copy reviewPlan saves. Its ids are read from it as
 * written (bindPlanProposal, revisionKey), the one rule of identity of every
 * saved attempt; a receipt binds a reply's value whatever its key order
 * (boundReply), so the same values in another order, which bind to another
 * plan_sha256, are refused here.
 */
function isCovered(define: DefineHandoffV1, step: string, proposal: PlanProposal | undefined): proposal is PlanProposal {
  const covered = coveredProposal(define, step, proposal);
  return covered !== undefined && JSON.stringify(covered) === JSON.stringify(proposal);
}

/**
 * Whether a saved proposal is the draft the reducer recorded after the
 * attempts `sentBack`: covered for the step (isCovered) and, as written, the
 * reply of the sole draft receipt of that revision (boundReply). The reducer
 * keeps no other proposal, so a saved one that is not drafted was not
 * written by it, whether a review is pending, refused or settled.
 */
function isDrafted(state: PipelineState, define: DefineHandoffV1, request: PlanningRequest, input_sha256: string,
  sentBack: readonly PlanAttempt[], refusals: readonly string[], proposal: PlanProposal | undefined): proposal is PlanProposal {
  return isCovered(define, request.step, proposal) &&
    boundReply(state, draftId(input_sha256, sentBack, refusals), request.drafter, proposal) !== undefined;
}

function clarificationForPlan(state: PipelineState) {
  return state.plan_revision && state.plan_revision_context
    ? { context: state.plan_revision_context, operator_answer: state.plan_revision.clarification,
      parent_plan_sha256: state.plan_revision.plan_sha256, parent_run_id: state.plan_revision.run_id }
    : undefined;
}

/** The operator's clarification, appended to a section draft prompt of a revised run; empty otherwise. */
export function renderPlanClarification(state: PipelineState): string {
  const clarification = clarificationForPlan(state);
  return clarification ? "\n\nThe prior Plan is context. Apply only operator_answer to its recorded question.\n" +
    promptData(clarification) : "";
}

/**
 * The model action the review asks next after the attempts `sentBack`: the
 * review of `proposal` when there is one, the draft otherwise, after the
 * drafts of this revision refused as `refusals`, which the drafter reads.
 * The drafter of a revision reads the whole attempt sent back, since it
 * revises that proposal; the reviewer reads only its verdict, the one part
 * its instruction judges by, so the review of a revision does not carry a
 * second proposal beside the one under review. The ids stay bound to the
 * whole attempt (revisionKey), so the receipts are bound as before.
 */
function nextPlanAction(state: PipelineState, define: DefineHandoffV1, request: PlanningRequest, input_sha256: string,
  sentBack: readonly PlanAttempt[], proposal: PlanProposal | undefined, refusals: readonly string[]): { action: ReviewBatch; plan?: BoundPlan } {
  const prior_review = sentBack.at(-1);
  const plan = proposal && bindPlanProposal(define, proposal, request.policy_skills);
  const impact = request.impact_evidence_v1 && projectImpact(request.impact_evidence_v1);
  const context = { ...(impact && { impact_evidence_v1: impact }), define, intent: state.feature_description,
    ...(state.scope_decision && { scope_decision: state.scope_decision }), clarification: clarificationForPlan(state),
    policy_skills: request.policy_skills };
  return plan
    ? { plan, action: planAction(REVIEW, reviewId(input_sha256, plan.plan_sha256, sentBack), request.reviewer,
      { ...context, plan, prior_review: prior_review && { verdict: prior_review.verdict } }) }
    : { action: planAction(DRAFT, draftId(input_sha256, sentBack, refusals), request.drafter,
      { ...context, step: request.step, prior_review, ...(refusals.length > 0 && { refused_drafts: refusals }) }) };
}

/**
 * Every input of the review: a change to any of them starts a fresh draft.
 * A hosted Plan reuses the Define run id in the published binding. Scope its
 * private draft and review receipts to the new transport run as well. In a
 * single run the Define already names the transport, so its digest stays stable.
 */
function planningInput(state: PipelineState, define: DefineHandoffV1, request: PlanningRequest): string {
  return fileSha256(JSON.stringify({ define, intent: state.feature_description, request,
    clarification: clarificationForPlan(state), scope_decision: state.scope_decision,
    ...(request.reviewed_define_v1 && { transport_run_id: state.run_id }) }));
}

function store(state: PipelineState, planning: PlanState): PipelineState {
  return { ...state, planning };
}

function refuse(state: PipelineState, prior: PlanState, error: PlanError): PlanReviewStep {
  return { state: store(state, { ...prior, error }), reasons: [error] };
}

/**
 * A refusal while the review is drafting or judging: at revision 0 the
 * review stops on `error`; at a later revision it settles on the attempt
 * sent back before it, whose receipts are already in the ledger, so its
 * `needs_attention` verdict stays the run's and open to clarification. A
 * proposal the refused revision had drafted (its review was the refused
 * step, or it repeats one sent back) is kept in `revision_refused`: it is a
 * reply of the drafter, and serves nothing but the record.
 */
function refuseRevision(state: PipelineState, prior: PlanState, error: PlanRevisionError): PlanReviewStep {
  const revisions = prior.revisions ?? [];
  const last = revisions.at(-1);
  if (!last) return refuse(state, prior, error);
  const earlier = revisions.slice(0, -1);
  return settled(store(state, {
    input_sha256: prior.input_sha256, ...(earlier.length > 0 ? { revisions: earlier } : {}),
    proposal: last.proposal, verdict: last.verdict, ...(last.draft_refusals && { draft_refusals: last.draft_refusals }),
    revision_refused: { revision: revisions.length, error, ...(prior.proposal ? { proposal: prior.proposal } : {}),
      ...(prior.draft_refusals && { draft_refusals: prior.draft_refusals }) },
  }));
}

/**
 * A saved verdict or error ends the review with its reasons. The record is
 * bound (boundRecord): reviewPlan checks the one handed back before it
 * settles, and refuseRevision settles on an attempt it bound. So a record
 * without reasons, a clear verdict, is one readReviewedPlan serves.
 */
function settled(state: PipelineState): PlanReviewStep {
  return { state, reasons: planReviewReasons(state.planning) };
}

/**
 * Drive the two model actions of the review from a validated Define.
 * `dispatched` is the action the caller saved and the result answers: a
 * reply is read only if that action is the one derived here. `receipts` are
 * those step() accepted for the reply, by invocation.
 *
 * precondition:  step() has joined `receipts` to the run's ledger (runner.ts,
 *                withReceipts) before this reads the reply.
 * postcondition: without a planning request, the state unchanged; otherwise
 *                the next model action, or no action and the reasons that
 *                stop the plan (none when the verdict is clear).
 */
export function reviewPlan(state: PipelineState, define: DefineHandoffV1, result: ActionResult | undefined,
  dispatched: NextAction | null | undefined, receipts?: ReadonlyMap<string, PlanReceipt>): PlanReviewStep {
  const request = state.planning_request;
  if (!request) return { state };
  const input_sha256 = planningInput(state, define, request);
  const prior: PlanState = state.planning?.input_sha256 === input_sha256 ? state.planning : { input_sha256 };
  // The saved record reaches the drafter's and the reviewer's prompts and the report: a record the reducer did not
  // write (handed back altered) stops the review, and none of it is kept.
  if (!boundRecord(state, define, request, prior)) return refuse(state, { input_sha256 }, PLAN_RECORD_UNBOUND);
  if (prior.error !== undefined || prior.verdict) return settled(store(state, prior));

  const refusals = prior.draft_refusals ?? [];
  const sentBack = prior.revisions ?? [];
  const { action, plan } = nextPlanAction(state, define, request, input_sha256, sentBack, prior.proposal, refusals);
  const answered = result?.kind === "subagent_batch_result" && result.batch_id === action.batch_id &&
    persistedReview(dispatched, action) !== undefined;
  if (!answered) return { state: store(state, prior), action };
  if (plan) return recordPlanVerdict(state, define, prior, plan, parseReply(result, action, request.reviewer, receipts));
  const draft = parseReply(result, action, request.drafter, receipts);
  const proposal = draft && coveredProposal(define, request.step, draft.value);
  // A draft that holds a character of the unseen class is drafted again, by name, unless the drafter already read
  // that refusal: a redraft names a code point and a field no redraft of this revision named, and Unicode ends.
  const refusal = draft && !proposal ? draftRefusal(draft.value) : undefined;
  switch (afterDraft(sentBack, refusals, proposal, refusal)) {
    case "reviewed": return reviewPlan(store(state, { ...prior, proposal }), define, undefined, undefined);
    case "repeated": return refuseRevision(state, { ...prior, proposal }, PLAN_DRAFT_REPEATED);
    case "again": return reviewPlan(store(state, { ...prior, draft_refusals: [...refusals, refusal!] }), define, undefined, undefined);
    case "unusable": return refuseRevision(state, prior, PLAN_DRAFT_REFUSED);
  }
}

/**
 * Keep a verdict on the exact drafted bytes, about known criteria, from a
 * reviewer under another model than the drafter's receipt in the ledger
 * (step() checked its session against every receipt of the run).
 */
function recordPlanVerdict(state: PipelineState, define: DefineHandoffV1, prior: PlanState, plan: BoundPlan,
  reply: { value: unknown; receipt: PlanReceipt } | undefined): PlanReviewStep {
  const parsed = PlanVerdictSchema.safeParse(reply?.value);
  const revisions = prior.revisions ?? [];
  const drafter = soleReceipt(state, draftId(prior.input_sha256, revisions, prior.draft_refusals ?? []), state.planning_request!.drafter);
  if (!reply || !parsed.success || parsed.data.plan_sha256 !== plan.plan_sha256 ||
      !drafter || drafter.model === reply.receipt.model ||
      parsed.data.findings.some(({ acceptance_id }) => !define.acceptance.some(({ id }) => id === acceptance_id))) {
    return refuseRevision(state, prior, PLAN_REVIEW_REFUSED);
  }
  if (sentForRepair(define, revisions, parsed.data)) {
    return reviewPlan(store(state, {
      input_sha256: prior.input_sha256, revisions: [...revisions,
        { proposal: plan.proposal, verdict: parsed.data, ...(prior.draft_refusals && { draft_refusals: prior.draft_refusals }) }],
    }), define, undefined, undefined);
  }
  return reviewPlan(store(state, { ...prior, verdict: parsed.data }), define, undefined, undefined);
}

/**
 * The receipts of one attempt, derived from the run's ledger as
 * observedReceipts parses it (the host hands the state back, so a ledger that
 * does not parse serves nothing): the draft's, whose reply was `proposal`,
 * and the review's, whose reply was `verdict` (boundReply), for these inputs
 * after the attempts `sentBack`; each the only entry of its invocation (each
 * is read once, so a second entry is a replay), each on its configured route,
 * under two models, and no session of the ledger serving two models (so the
 * two Plan sessions differ); undefined otherwise, and always without a
 * ledger.
 */
function attemptReceipts(state: PipelineState, define: DefineHandoffV1, request: PlanningRequest, input_sha256: string,
  { proposal, verdict, draft_refusals }: PlanAttempt, sentBack: readonly PlanAttempt[]): BoundAttempt["receipts"] | undefined {
  const drafter = boundReply(state, draftId(input_sha256, sentBack, draft_refusals ?? []), request.drafter, proposal);
  const reviewer = boundReply(state, reviewId(input_sha256, bindPlanProposal(define, proposal, request.policy_skills).plan_sha256, sentBack),
    request.reviewer, verdict);
  return drafter && reviewer && drafter.model !== reviewer.model && !sharesSession(observedReceipts(state))
    ? { drafter, reviewer } : undefined;
}

/** An attempt the reducer recorded, its plan bound to the exact drafted bytes, and the receipts of its two replies. */
interface BoundAttempt {
  readonly attempt: PlanAttempt;
  readonly plan: BoundPlan;
  readonly receipts: { drafter: PlanReceipt; reviewer: PlanReceipt };
}

/**
 * The attempt, when it is one the reducer recorded: a covered proposal for
 * the step (isCovered), a verdict on those exact bytes (plan_sha256) about
 * known criteria, each the reply of its receipt (attemptReceipts); undefined
 * otherwise, and for an attempt without a proposal.
 */
function boundAttempt(state: PipelineState, define: DefineHandoffV1, request: PlanningRequest, input_sha256: string,
  { proposal, verdict, draft_refusals }: Omit<PlanAttempt, "proposal"> & { proposal: PlanProposal | undefined },
  sentBack: readonly PlanAttempt[]): BoundAttempt | undefined {
  if (!isCovered(define, request.step, proposal) || !redrafted(state, input_sha256, sentBack, draft_refusals)) return undefined;
  const attempt = { proposal, verdict, ...(draft_refusals && { draft_refusals }) };
  const plan = bindPlanProposal(define, proposal, request.policy_skills);
  if (verdict.plan_sha256 !== plan.plan_sha256 ||
      !verdict.findings.every(({ acceptance_id }) => define.acceptance.some(({ id }) => id === acceptance_id))) return undefined;
  const receipts = attemptReceipts(state, define, request, input_sha256, attempt, sentBack);
  return receipts && { attempt, plan, receipts };
}

/**
 * Whether a refused revision is one the reducer recorded, after the attempts
 * `sentBack` (the saved attempt last): a repeated draft has the drafted
 * proposal, the reply of its draft receipt, among those sent back; a refused
 * review has another one and a reply to its review in the ledger; a refused
 * draft has a reply to its draft in the ledger and no proposal. What a
 * refused reply said is not kept, so it is not checked.
 */
function boundRefusal(state: PipelineState, define: DefineHandoffV1, request: PlanningRequest, input_sha256: string,
  { error, proposal, draft_refusals }: NonNullable<PlanState["revision_refused"]>, sentBack: readonly PlanAttempt[]): boolean {
  const refusals = draft_refusals ?? [];
  if (!redrafted(state, input_sha256, sentBack, refusals) ||
      (proposal !== undefined && !isDrafted(state, define, request, input_sha256, sentBack, refusals, proposal))) return false;
  // No refusal is named here, so the drafter is not asked again.
  const refused = { unusable: PLAN_DRAFT_REFUSED, repeated: PLAN_DRAFT_REPEATED, reviewed: PLAN_REVIEW_REFUSED, again: undefined };
  if (error !== refused[afterDraft(sentBack, refusals, proposal)]) return false;
  return error === PLAN_DRAFT_REPEATED ||
    hasReply(state, nextPlanAction(state, define, request, input_sha256, sentBack, proposal, refusals).action.batch_id);
}

/**
 * Whether the saved record is one the reducer wrote, every model reply in it
 * bound to the receipt it came with (boundReply): each attempt sent back is
 * bound (boundAttempt) after the attempts before it, and its verdict is one
 * the reducer sends back there (sentForRepair); a current proposal is the
 * reply of the current revision's draft receipt; a current verdict, the
 * reply of the review receipt of that proposal (boundAttempt), and one the
 * reducer sends back only before a refused revision, which is bound after it
 * (boundRefusal). Every receipt is itself a line of the state the
 * server keeps, so this is consistency, not proof against a writer of that
 * state: such a writer can write the ledger entries too.
 *
 * Returns undefined for a record the reducer did not write; otherwise the
 * current attempt, bound with its receipts, when the record has a verdict,
 * which is all its readers serve (readReviewedPlan, acceptPlanClarification).
 */
function boundRecord(state: PipelineState, define: DefineHandoffV1, request: PlanningRequest, prior: PlanState):
  { current?: BoundAttempt } | undefined {
  const { input_sha256, proposal, verdict, revision_refused, draft_refusals } = prior;
  const sentBack = prior.revisions ?? [];
  if (!sentBack.every((attempt, revision) =>
    sentForRepair(define, sentBack.slice(0, revision), attempt.verdict) &&
      boundAttempt(state, define, request, input_sha256, attempt, sentBack.slice(0, revision)) !== undefined)) return undefined;
  if (verdict) {
    // A verdict the reducer sends back settles only on the refusal of its redraft, and only such a verdict has one.
    if (sentForRepair(define, sentBack, verdict) !== (revision_refused !== undefined)) return undefined;
    const current = boundAttempt(state, define, request, input_sha256, { proposal, verdict, draft_refusals }, sentBack);
    return current &&
      (!revision_refused || boundRefusal(state, define, request, input_sha256, revision_refused, [...sentBack, current.attempt]))
      ? { current } : undefined;
  }
  return revision_refused === undefined && redrafted(state, input_sha256, sentBack, draft_refusals) &&
    // Stryker disable next-line ArrayDeclaration: equivalent: what follows a draft that holds a proposal does not depend on the refusals.
    (proposal === undefined || (afterDraft(sentBack, [], proposal) === "reviewed" &&
      isDrafted(state, define, request, input_sha256, sentBack, draft_refusals ?? [], proposal))) ? {} : undefined;
}

/**
 * The saved Plan review as the run reports it (its outcome, its verification
 * report, the plan_review page): the record when it is the one the reducer
 * wrote for `define`, the run's verified Define, and the current inputs
 * (boundRecord); otherwise what the reducer records for a record it did not
 * write, the PLAN_RECORD_UNBOUND error and none of the record's model text.
 * Nothing for a run without a planning request or a saved review.
 *
 * postcondition: every reader of `state.planning` other than reviewPlan,
 *                readReviewedPlan and acceptPlanClarification, which check the
 *                binding themselves, reads it through this
 *                (readPlanReviewRecord, define-handoff.ts).
 */
export function planReviewRecord(state: PipelineState, define: DefineHandoffV1 | undefined): PlanState | undefined {
  const planning = state.planning;
  const request = state.planning_request;
  if (!planning || !request) return undefined;
  return define && planning.input_sha256 === planningInput(state, define, request) && boundRecord(state, define, request, planning)
    ? planning : { input_sha256: planning.input_sha256, error: PLAN_RECORD_UNBOUND };
}

const REVIEW_REQUIRED = { error: { code: "plan_review_required", message: PLAN_REVIEW_REQUIRED } } as const;

/**
 * The reviewed plan for `step`, or why it cannot be served: the current
 * attempt of a record the reducer wrote (boundRecord), with its receipts.
 * A clear verdict on the current inputs whose record is not bound is
 * `plan_review_stale` when that verdict is not on the saved proposal as
 * written (isCovered, plan_sha256), the record having been altered after its
 * review; `plan_review_required` otherwise.
 */
export function readReviewedPlan(state: PipelineState, define: DefineHandoffV1, step: string | undefined): ReviewedPlanProjection {
  const request = state.planning_request;
  const reviewed = state.planning;
  if (!request || !reviewed) return REVIEW_REQUIRED;
  // The saved verdict is read again in full: a clear one has no finding.
  const verdict = PlanVerdictSchema.safeParse(reviewed.verdict);
  if (!verdict.success) return REVIEW_REQUIRED;
  const input_sha256 = planningInput(state, define, request);
  if (request.step !== step || reviewed.input_sha256 !== input_sha256 || reviewed.error !== undefined ||
      reviewed.revision_refused !== undefined || verdict.data.status !== "clear") return REVIEW_REQUIRED;
  const current = boundRecord(state, define, request, reviewed)?.current;
  if (current) return { reviewed_plan: { ...current.plan, ...current.receipts, verdict: verdict.data } };
  // The saved proposal as written (isCovered): a verdict on the same values in another key order is on other bytes.
  const proposal = reviewed.proposal;
  return isCovered(define, request.step, proposal) && verdict.data.plan_sha256 === bindPlanProposal(define, proposal, request.policy_skills).plan_sha256
    ? REVIEW_REQUIRED : { error: { code: "plan_review_stale", message: PLAN_REVIEW_STALE } };
}

/**
 * The context of an operator's answer to one finding of a saved plan that
 * needs attention, for a fresh run that drafts the plan again; undefined
 * unless the revision names that run, that exact plan and a finding of it.
 */
export function acceptPlanClarification(state: PipelineState, define: DefineHandoffV1, revision: PlanRevision):
  { step: string; context: PlanRevisionContext } | undefined {
  const saved = state.planning;
  const request = state.planning_request;
  // The saved verdict is read again in full: at most one finding per criterion.
  const verdict = PlanVerdictSchema.safeParse(saved?.verdict);
  if (!request || state.run_id !== revision.run_id ||
      saved?.input_sha256 !== planningInput(state, define, request) || saved.error !== undefined || !verdict.success ||
      verdict.data.status !== "needs_attention" || verdict.data.plan_sha256 !== revision.plan_sha256) {
    return undefined;
  }
  // The current attempt of a bound record: its plan is the verdict's, so the revision's plan.
  const current = boundRecord(state, define, request, saved)?.current;
  const finding = verdict.data.findings.find(({ acceptance_id }) => acceptance_id === revision.acceptance_id);
  const acceptance = define.acceptance.find(({ id }) => id === revision.acceptance_id);
  if (!current || !finding || !acceptance) return undefined;
  return { step: request.step, context: { acceptance, question: finding.detail, parent_proposal: current.attempt.proposal } };
}

/** A route as a reply names it: the provider and the model, without the session of the receipt. */
function routeOf({ provider, model }: PlanModel): PlanModel {
  return { provider, model };
}

export type ReviewedPlanReply =
  | {
    reviewed_plan: BoundPlan & { drafter: PlanModel; reviewer: PlanModel; verdict: PlanVerdict };
    define_review: {
      version: 1; define_sha256: string; input_sha256: string; drafter: PlanModel; reviewer: PlanModel;
      axes: NonNullable<ReturnType<typeof clearScopeReview>>["axes"];
    };
  }
  | Extract<ReviewedPlanProjection, { error: unknown }>;

/**
 * The reply of `reviewed_plan_v1`: the reviewed plan for `step`, with the
 * independent scope and edge-case review of the Define it plans; or why it
 * cannot be served. Each role is named by its route alone (provider and
 * model): the sessions stay in the run's ledger.
 *
 * precondition: `define` is the run's validated Define (readDefineHandoff).
 * postcondition: a reply only when readReviewedPlan serves the plan and the
 *                Define's review is current and clear (clearScopeReview);
 *                its define_review binds the same Define digest as the plan.
 */
export function readReviewedPlanReply(state: PipelineState, define: DefineHandoffV1, step: string | undefined): ReviewedPlanReply {
  const plan = readReviewedPlan(state, define, step);
  if ("error" in plan) return plan;
  const { drafter, reviewer, ...bound } = plan.reviewed_plan;
  const define_review = publicDefineReview(state, bound.define_sha256);
  if (!define_review) return REVIEW_REQUIRED;
  return { reviewed_plan: { ...bound, drafter: routeOf(drafter), reviewer: routeOf(reviewer) }, define_review };
}

/** The same independent review for a hosted Define and the Plan that refers to it. */
export function publicDefineReview(state: PipelineState, define_sha256: string) {
  if (state.planning_request?.reviewed_define_v1) {
    const review = readReviewedDefine(state.planning_request)?.define_review;
    return review?.define_sha256 === define_sha256 ? review : undefined;
  }
  const scope = clearScopeReview(state);
  if (!scope) return undefined;
  return {
    version: 1 as const, define_sha256, input_sha256: scope.digest,
    drafter: routeOf(state.planning_request!.drafter), reviewer: routeOf(scope.reviewer), axes: scope.axes,
  };
}
