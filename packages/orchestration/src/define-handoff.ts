import { missingPolicy, policyProof } from "./policy-skills.js";
import { readReviewedDefine } from "./reviewed-define.js";
import { groundingProof } from "./impact-evidence.js";
import { permitsDefineHandoff } from "./architect-os-boundary.js";
import { findDefineDecisionConflicts } from "./define-decisions.js";
import { scopeReviewFindings, semanticReviewFindings } from "./semantic-review.js";
import type { ScopeFinding } from "./scope-review-findings.js";
import { jiraTicketsRefusal } from "./jira-refusal.js";
import { planReviewRecord, publicDefineReview } from "./reviewed-plan.js";
import { awaitsDefineAcceptance, defineSha256, DEFINE_NOT_ACCEPTED } from "./define-acceptance.js";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { DefineHandoffV1Schema, isBlockingViolation, toHandoffTickets, type DefineHandoffV1 } from "@prd-gen/core";
import { projectDefineDocument } from "@prd-gen/validation";
import { runDocumentReport } from "./document-rules.js";
import { evaluatePolicy, resolveVerificationPolicy } from "./handlers/verification-policy.js";
import { IMPLEMENTATION_GATE_QUESTION_ID } from "./handlers/protocol-ids.js";
import { documentSections, prdSections } from "./section-plan.js";
import type { DoneOutcome, NextAction } from "./types/actions.js";
import type { PipelineState } from "./types/state.js";

type RefusalCode = "define_not_pending" | "define_not_ready" | "define_document_invalid" | typeof DEFINE_NOT_ACCEPTED.code;
type Refusal = { readonly error: { readonly code: RefusalCode; readonly message: string } };
type Projection = { readonly handoff: DefineHandoffV1 } | Refusal;
/** The handoff with the intent its verified plan is derived from. */
type Planning = { readonly handoff: DefineHandoffV1; readonly intent: string } | Refusal;

function refusal(code: RefusalCode, message: string): Refusal {
  return { error: { code, message } };
}

export { defineEnvelopeText } from "./define-envelope.js";

/**
 * The saved Plan review as the run reports it (planReviewRecord), for the
 * run's verified Define: its outcome and its verification report read it
 * here, so a record the reducer did not write is reported as such.
 */
export function readPlanReviewRecord(state: PipelineState): PipelineState["planning"] {
  if (state.planning_request?.reviewed_define_v1) {
    return planReviewRecord(state, readReviewedDefine(state.planning_request)?.handoff);
  }
  const projection = projectVerifiedDefine(state);
  return planReviewRecord(state, "handoff" in projection ? projection.handoff : undefined);
}

/** Preserve both digests in the private checkpoint, never in the public Define v1 document. */
function snapshot(state: PipelineState, handoff: DefineHandoffV1) {
  const accepted_intent_v1 = state.planning_request?.accepted_intent_v1;
  const policies = state.planning_request?.policy_skills;
  return { handoff, intent: state.feature_description, ...(accepted_intent_v1 && { accepted_intent_v1 }),
    ...(policies && { policy_skills: policyProof(policies) }) };
}

/**
 * Keep the passed projection on the state that leaves the gate, so a read
 * after "PRD only" or the automatic completion serves exactly what passed.
 * A refused specification leaves no snapshot.
 */
export function withPassedDefine(state: PipelineState): PipelineState {
  const projection = projectVerifiedDefine(state);
  if ("error" in projection) {
    const { passed_define: _refused, ...rest } = state;
    return rest;
  }
  return { ...state, passed_define: snapshot(state, projection.handoff) };
}

/**
 * The terminal action must report a passed outcome and the verification the
 * checkpoint retains. A legacy run clears that evidence when it finishes.
 * A planning run reports its Define outcome with the Plan review's reasons
 * after it (plan-outcome.ts): the Define is judged on its own evidence, so
 * only the Define part of the action is read here — the retained outcome
 * passed, and the action reports it unchanged or extended by reasons, then
 * needs attention. Whether the saved review is bound to its receipts is the
 * Plan's question (readReviewedPlan), not the Define's: a review saved by an
 * earlier version, or altered after the run finished, withdraws the plan,
 * not the Define that passed.
 */
function completionAgrees(state: PipelineState, action: Extract<NextAction, { kind: "done" }>): boolean {
  const retained = state.pending_completion;
  const passed = state.planning_request
    ? retained?.outcome?.status === "passed" && extendsDefineOutcome(action.outcome, retained.outcome)
    : action.outcome?.status === "passed";
  return passed && (!retained || isDeepStrictEqual(action.verification, retained.verification));
}

/** The Define outcome as reported, or followed by reasons of its own under needs_attention (withPlanReview). */
function extendsDefineOutcome(reported: DoneOutcome | undefined, define: DoneOutcome): boolean {
  if (isDeepStrictEqual(reported, define)) return true;
  return reported?.status === "needs_attention" && reported.reasons.length > define.reasons.length &&
    isDeepStrictEqual(reported.reasons.slice(0, define.reasons.length), define.reasons);
}

function disagreement(): Refusal {
  return refusal("define_not_ready", "The completed verification action and retained evidence disagree.");
}

/**
 * Serve the snapshot the gate kept, after it advanced, only while the
 * checkpoint still projects exactly that Define for the same intent: a
 * checkpoint changed after the run finished is refused, not re-published.
 * Readiness (completion evidence, verification policy) is judged once, at
 * the gate, under the policy then in force: a legacy run clears that
 * evidence when it finishes, and a policy injected later does not withdraw
 * a Define the gate already let through.
 */
function readPassedDefine(
  state: PipelineState, passed: NonNullable<PipelineState["passed_define"]>, action: NextAction | null,
): Planning {
  // Readiness was proven when the snapshot was taken; the document is proven again here.
  if (action?.kind === "done" && !completionAgrees(state, action)) return disagreement();
  const current = projectDefineState(state);
  if ("error" in current) return current;
  if (!isDeepStrictEqual(snapshot(state, current.handoff), passed)) {
    return refusal("define_not_ready", "The checkpoint no longer projects the Define kept when the run finished.");
  }
  return { handoff: passed.handoff, intent: passed.intent };
}

/**
 * Read a validated Define checkpoint without granting implementation authority.
 * A hosted Define is published for review before the host accepts it.
 * An interactive planning run exposes its Define while it waits for acceptance
 * (define-acceptance.ts), and after it only when it is, byte for byte, the
 * Define the operator accepted: any other, or one never accepted, is refused
 * as DEFINE_NOT_ACCEPTED.
 */
export function readDefineHandoff(state: PipelineState, action: NextAction | null): Planning {
  if (state.planning_request?.reviewed_define_v1) {
    const source = readReviewedDefine(state.planning_request);
    return source ? { handoff: source.handoff, intent: state.feature_description } : { error: DEFINE_NOT_ACCEPTED };
  }
  const read = readGateDefine(state, action);
  if ("error" in read || !state.planning_request || awaitsDefineAcceptance(action) || state.planning_request.planning_stage) return read;
  return state.accepted_define?.define_sha256 === defineSha256(read.handoff) ? read : { error: DEFINE_NOT_ACCEPTED };
}

/**
 * Public companion to a hosted define_handoff_v1. The caller has just read that
 * handoff through readDefineHandoff. Require the exact reply in the receipt
 * ledger even for a checkpoint whose handoff an older version could read.
 * Only hashes of policy inputs and no provider session ids cross the boundary.
 */
export function readHostedDefineReview(state: PipelineState, step: string | undefined) {
  const request = state.planning_request;
  const passed = state.passed_define;
  const define_review = passed && publicDefineReview(state, defineSha256(passed.handoff));
  if (!request?.planning_stage || step !== request.step || !define_review) {
    return { error: { code: "define_review_unavailable", message: "A clear hosted Define review for this Step is required." } };
  }
  return {
    run_id: state.run_id, step, accepted_intent_v1: passed.accepted_intent_v1, define_review, policy_skills: passed.policy_skills,
    ...groundingProof(request.define_grounding_v1),
  };
}

function readGateDefine(state: PipelineState, action: NextAction | null): Planning {
  if (state.passed_define) return readPassedDefine(state, state.passed_define, action);
  // Without a snapshot: the pending question or the pending acceptance, or an
  // automatic completion saved before the gate kept snapshots.
  const automatic = state.semantic_review_requested && state.post_specs?.automatic_define === 1 &&
    state.current_step === "complete" && state.post_specs.decision === "prd_only" && action?.kind === "done";
  const legacy = state.current_step === "implementation_gate" && action?.kind === "ask_user" &&
    action.question_id === IMPLEMENTATION_GATE_QUESTION_ID &&
    (!state.post_specs || state.post_specs.decision === "pending");
  if (!automatic && !legacy && !awaitsDefineAcceptance(action)) {
    // A run that finished without keeping a Define says why when its document does.
    const reason = state.current_step === "complete" ? projectDefineState(state) : undefined;
    if (reason && "error" in reason) return reason;
    return refusal("define_not_pending", "Define requires a pending implementation decision or a Define kept when the run finished.");
  }

  const projection = projectVerifiedDefine(state);
  if ("error" in projection) return projection;
  if (automatic && !completionAgrees(state, action)) return disagreement();
  if (legacy && !permitsDefineHandoff(action)) {
    return refusal("define_not_ready", "The pending question does not permit a verified planning handoff.");
  }
  return { handoff: projection.handoff, intent: state.feature_description };
}

/**
 * The Define a run's review judged in full, whatever the review concluded:
 * the document projects, every section passed, the self-check passed and
 * every claim has a verdict, and the scope review read this document and
 * decided both axes. What the policy makes of the verdicts, and the scope
 * review's findings on the content, are not read here: projectVerifiedDefine
 * adds them, and a refused review is asked about only when nothing else
 * refuses (handlers/define-findings.ts).
 */
export function projectJudgedDefine(state: PipelineState): Projection {
  const document = projectDefineContent(state);
  if ("error" in document) return document;
  // The findings of the scope review on the content are part of what the review concluded (handlers/define-findings.ts);
  // a review that cannot be read, or an axis it could not decide, refuses the Define as it stands.
  const scope = scopeReviewFindings(state);
  if (scope === undefined) return refusal("define_not_ready", findingsMessage(semanticReviewFindings(state)));
  const completion = state.pending_completion;
  const verification = completion?.verification;
  const judged = new Set(verification?.judge_verdicts?.map(({ claim_id }) => claim_id));
  if (!selfCheckPassed(completion?.outcome, scope) || !verification ||
      judged.size === 0 || judged.size !== verification.claims_evaluated ||
      prdSections(state.sections).some(section => section.status !== "passed")) {
    return refusal("define_not_ready", "Define requires passed PRD sections, a passed self-check and detailed verification evidence.");
  }
  return document;
}

/**
 * The self-check passed: its outcome passed, or the only reasons recorded on
 * it since are findings of the scope review on the content
 * (refreshDefineOutcome adds them at the gate, one reason per finding).
 */
function selfCheckPassed(outcome: DoneOutcome | undefined, scope: readonly ScopeFinding[]): boolean {
  const findings = new Set(scope.map(({ message }) => message));
  return outcome?.status === "passed" ||
    (outcome !== undefined && outcome.reasons.length > 0 && outcome.reasons.every(reason => findings.has(reason)));
}

/** Shared by the automatic completion gate and the read-only projection. */
export function projectVerifiedDefine(state: PipelineState): Projection {
  const document = projectJudgedDefine(state);
  if ("error" in document) return document;
  const semanticFindings = semanticReviewFindings(state);
  if (semanticFindings.length > 0) return refusal("define_not_ready", findingsMessage(semanticFindings));

  const policy = evaluatePolicy(state.pending_completion!.verification, resolveVerificationPolicy(state.verification_policy));
  if (policy.status !== "pass") {
    return refusal("define_not_ready", "The current verification policy requires attention.");
  }
  if (state.post_specs?.legacy_define_refusal) {
    return refusal("define_not_ready", "The pending question does not permit a verified planning handoff.");
  }
  return document;
}

/** What the saved document, its tickets and its scope review project, apart from the run's evidence. */
function projectDefineState(state: PipelineState): Projection {
  const document = projectDefineContent(state);
  if ("error" in document) return document;
  // Every finding of the review is named: each is one bounded message (semantic-review.ts), at most twelve.
  const semanticFindings = semanticReviewFindings(state);
  if (semanticFindings.length > 0) return refusal("define_not_ready", findingsMessage(semanticFindings));
  return document;
}

/** What the saved document and its tickets project, apart from the run's evidence and its scope review. */
function projectDefineContent(state: PipelineState): Projection {
  const jira = state.jira_result;
  const sections = documentSections(state.sections);
  const parsed = DefineHandoffV1Schema.safeParse({
    version: 1,
    run_id: state.run_id,
    ...projectDefineDocument(sections),
    ...(jira?.status === "passed" && { tickets: toHandoffTickets(jira.tickets) }),
  });
  if (!parsed.success) {
    return refusal("define_document_invalid", z.prettifyError(parsed.error));
  }

  const policies = state.planning_request?.policy_skills;
  const missing = policies && missingPolicy(policies, parsed.data.acceptance);
  if (missing) return refusal("define_not_ready", "Missing acceptance criterion for policy: " + missing.name);
  const failure = runDocumentReport(state.sections).violations.find(isBlockingViolation);
  if (failure) {
    return refusal("define_document_invalid", `${failure.rule}: ${failure.message}`);
  }
  const dispute = findDefineDecisionConflicts(state, sections)[0];
  if (dispute) {
    return refusal("define_document_invalid", `sourced_publication_policy: ${dispute}`);
  }
  // A run that attempted tickets publishes them or nothing; only a checkpoint
  // of the Markdown-only generator reads without them.
  const ticketRefusal = jiraTicketsRefusal(state);
  if (ticketRefusal) return refusal("define_not_ready", ticketRefusal);
  return { handoff: parsed.data };
}

/** The findings of the scope review as one refusal reads them: one per line. */
function findingsMessage(findings: ReturnType<typeof semanticReviewFindings>): string {
  return findings.map(({ message }) => message).join("\n");
}

/**
 * The reasons a verified Define is refused for, each apart: the findings of
 * the scope review one by one when they are what refuses (projectDefineState
 * joins them in one message for a reader), any other refusal as its one
 * message. A run's outcome keeps one reason per finding, so the reasons it
 * already holds are recognised and none is recorded twice. A refusal is never
 * without a reason, or the outcome would stay as it was and pass: one whose
 * message says nothing is named by its code.
 */
export function defineRefusalReasons(state: PipelineState, { error }: Refusal): readonly string[] {
  const findings = semanticReviewFindings(state);
  return findings.length > 0 && error.message === findingsMessage(findings)
    ? findings.map(({ message }) => message) : [error.message || error.code];
}
