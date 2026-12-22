/**
 * Persist specification verification and offer a PRD-only completion.
 * Define is readable while the verification question is pending; every exit
 * of the gate keeps the passed Define (withPassedDefine) for reads after it.
 * Any implementation decision is made in architect-os after plan approval.
 *
 * A planning run whose review refuses its Define does not end there: once
 * the report of that review is written, the gate asks the operator about
 * each finding and, every finding settled, sends the run back to
 * `section_generation` to draft the Define again (define-findings.ts). The
 * revision comes back to this gate and is judged by the same projection. A
 * hosted Define has no operator: its drafter repairs every finding from the
 * review, HOSTED_REVISIONS times at most, then the run ends refused with the
 * report of each review.
 *
 * A planning run whose Define passed stops on the operator's acceptance
 * before its Plan is drafted (define-acceptance.ts); once accepted, a run
 * whose Define is not the accepted one ends at the gate while its Plan is
 * drafted and reviewed, and after that no Define but the accepted one is
 * served (define-handoff.ts, readDefineHandoff).
 */
import type { PlanReceipt } from "../types/plan-review.js";
import { defineRefusalReasons, projectVerifiedDefine, withPassedDefine } from "../define-handoff.js";
import { specVerificationQuestion, presentSpecAction } from "../architect-os-boundary.js";
import { answerOptionQuestion } from "./match-offered-option.js";
import {
  FINDING_OPTIONS, STOP_REVISION, findingQuestion, mayRevise, openFinding, operatorWords, repairFromReview, revisionRefusal,
  settleFinding, stopRevision, withReviewRound,
} from "./define-findings.js";
import { revisionFileName, revisionNumber } from "../define-revision.js";
import type { StepHandler } from "../runner.js";
import type { ActionResult, NextAction } from "../types/actions.js";
import { withPlanReview } from "../plan-outcome.js";
import { readReviewedDefine } from "../reviewed-define.js";
import { reviewPlan } from "../reviewed-plan.js";
import { endOnChangedDefine, holdForAcceptance } from "../define-acceptance.js";
import { type PipelineState } from "../types/state.js";
import { initialPostSpecs, type PostSpecsState } from "../types/state/post-specs-state.js";
import { IMPLEMENTATION_GATE_QUESTION_ID } from "./protocol-ids.js";
import { buildVerificationReportFile, VERIFICATION_REPORT_FILENAME } from "./verification-report.js";
import {
  GATE_OPTION_PRD_ONLY,
  defineFindings,
  evaluateRunPolicy,
  refreshDefineOutcome,
  type PolicyVerdict,
} from "./verification-policy.js";

function ensurePostSpecs(state: PipelineState): PostSpecsState {
  return state.post_specs ?? initialPostSpecs();
}

/** The verification report of the document the run is on, as its path ends (a revision has its own). */
function reportName(state: PipelineState): string {
  return revisionFileName(state, VERIFICATION_REPORT_FILENAME);
}

function hasVerificationReport(state: PipelineState): boolean {
  return state.written_files.some((p) => p.endsWith(reportName(state)));
}

/**
 * precondition:  none.
 * postcondition: returns the updated state (report path appended to
 *                written_files when a matching file_written result was fed
 *                in) unchanged otherwise.
 */
function recordReportWrite(state: PipelineState, result: import("../types/actions.js").ActionResult | undefined): PipelineState {
  if (
    result?.kind === "file_written" &&
    result.path.endsWith(reportName(state)) &&
    !state.written_files.includes(result.path)
  ) {
    return { ...state, written_files: [...state.written_files, result.path] };
  }
  return state;
}

function writeReportAction(state: PipelineState): { kind: "write_file"; path: string; content: string } | null {
  const reportFile = buildVerificationReportFile(state);
  if (!reportFile) return null;
  return { kind: "write_file", path: reportFile.path, content: reportFile.content() };
}

/** Every exit of the gate passes here: the passed Define is kept before advancing. */
function finish(state: PipelineState, postSpecs: PostSpecsState) {
  return {
    state: { ...withPassedDefine({ ...state, post_specs: postSpecs }), current_step: "finalize" as const },
    action: { kind: "emit_message" as const, message: "Specification finalized." },
  };
}

function finishAnswer(state: PipelineState, postSpecs: PostSpecsState, policyVerdict: PolicyVerdict) {
  const decided: PostSpecsState = { ...postSpecs, decision: "prd_only" };
  if (policyVerdict.status !== "pass") {
    const withDecision = { ...state, post_specs: decided };
    const action = writeReportAction(withDecision);
    if (action) return { state: withDecision, action };
  }
  return finish(state, decided);
}

/**
 * After a finding is settled: the next one is asked, or, the revision now
 * open, the sections are drafted again. The operator's answers are in every
 * draft of it: when they make it too large, the run ends refused, by name,
 * before any is paid for.
 */
function revise(refused: PipelineState, settled: PipelineState, postSpecs: PostSpecsState): ReturnType<StepHandler> {
  const next = openFinding(settled);
  if (next) return { state: settled, action: findingQuestion(settled, next) };
  const refusal = revisionRefusal(settled);
  if (refusal !== undefined) return finish(refreshDefineOutcome(stopRevision(refused), [{ message: refusal }]), postSpecs);
  return {
    state: settled,
    action: {
      kind: "emit_message",
      message: `Revision ${revisionNumber(settled)} of the Define: every section is drafted again from the review's findings.`,
    },
  };
}

/**
 * After the report, a hosted Define goes back to its drafter with the
 * findings, or, its revisions spent, to its host. Only interactive runs ask
 * for a decision on an unsettled finding.
 *
 * Only an answer under the id of the open question is read: one that names
 * another question (another run, another document, another finding) changes
 * nothing and the open question is asked again. An answer that neither says
 * words nor chooses an option is counted against the question, and the
 * third ends the run as "Stop" does (answerOptionQuestion).
 */
function reviseOrFinish(state: PipelineState, postSpecs: PostSpecsState, result: ActionResult | undefined): ReturnType<StepHandler> {
  const open = openFinding(state);
  if (!open) return finish(state, postSpecs);
  if (state.planning_request?.planning_stage) {
    return mayRevise(state) ? revise(state, repairFromReview(state), postSpecs) : finish(state, postSpecs);
  }
  const question = findingQuestion(state, open);
  if (result?.kind !== "user_answer" || result.question_id !== question.question_id) return { state, action: question };
  const words = operatorWords(result);
  if (words !== undefined && "text" in words) return revise(state, settleFinding(state, open, words.text), postSpecs);
  const asked = words === undefined ? question : { ...question, description: `${question.description}\n\n${words.refused}` };
  return answerOptionQuestion(state, asked, FINDING_OPTIONS, result, (answered, label) =>
    label === STOP_REVISION ? finish(stopRevision(answered), postSpecs) : revise(answered, settleFinding(answered, open), postSpecs),
    STOP_REVISION);
}

function finishAutomatic(state: PipelineState, result: ActionResult | undefined,
  dispatched: NextAction | null | undefined, receipts: ReadonlyMap<string, PlanReceipt>): ReturnType<StepHandler> {
  if (!state.pending_completion) {
    return {
      state: { ...state, current_step: "complete" as const },
      action: { kind: "failed" as const, step: "implementation_gate" as const,
        reason: "Define requires saved self-check evidence." },
    };
  }
  const postSpecs = ensurePostSpecs(state);
  if (postSpecs.automatic_define) {
    if (hasVerificationReport(state)) return reviseOrFinish(state, postSpecs, result);
    const action = writeReportAction(state);
    return action ? { state, action } : finish(state, postSpecs);
  }
  const findings = defineFindings(state);
  const refreshed = refreshDefineOutcome(state, findings);
  const policy = evaluateRunPolicy(refreshed, findings);
  const projection = projectVerifiedDefine(refreshed);
  let checked: PipelineState;
  if ("error" in projection) {
    // An accepted Define that no longer projects is not the Define accepted: the run ends, and no revision starts.
    if (state.accepted_define) return endOnChangedDefine(state);
    // A review that is all that refuses is recorded with its report; its findings are asked once the report is written.
    const reviewed = withReviewRound(refreshed);
    checked = refreshDefineOutcome(reviewed.state, [
      ...policy.reasons.map(message => ({ message })),
      // One reason per finding of the scope review: joined, they would not match the reasons already recorded.
      ...defineRefusalReasons(refreshed, projection).map(message => ({ message })),
      ...(reviewed.refusal === undefined ? [] : [{ message: reviewed.refusal }]),
    ]);
  } else if (state.planning_request?.planning_stage) {
    // Publish only the reviewed Define. Its acceptance belongs to the later host decision.
    checked = refreshed;
  } else {
    // A passed Define is planned before the report, once the operator accepted it: the independent
    // Plan review (planning runs only) keeps its own outcome, apart from Define's.
    const accepted = state.planning_request ? holdForAcceptance(refreshed, projection.handoff, result, dispatched) : { state: refreshed };
    if (accepted.action) return accepted;
    const plan = reviewPlan(accepted.state, projection.handoff, result, dispatched, receipts);
    if (plan.action) return { state: plan.state, action: plan.action };
    checked = plan.state;
  }
  const adjudicated = { ...postSpecs, automatic_define: 1 as const, decision: "prd_only" as const };
  const settled = { ...checked, post_specs: adjudicated };
  const action = writeReportAction(settled);
  return action ? { state: settled, action } : finish(settled, adjudicated);
}

export const handleImplementationGate: StepHandler = ({ state, result, dispatched, receipts }) => {
  // An automatic run evaluates its Define once, before its report: a visit after the report reads no evidence again.
  if (state.planning_request?.reviewed_define_v1) {
    const source = readReviewedDefine(state.planning_request);
    if (!source) return endOnChangedDefine(state);
    const plan = reviewPlan(state, source.handoff, result, dispatched, receipts);
    if (plan.action) return { state: plan.state, action: plan.action };
    const outcome = withPlanReview({ status: "passed", reasons: [] }, plan.state.planning);
    return {
      state: { ...plan.state, current_step: "complete" },
      action: { kind: "done", summary: "Plan review concluded.", artifacts: [], outcome },
    };
  }
  if (state.semantic_review_requested) {
    return finishAutomatic(recordReportWrite(state, result), result, dispatched, receipts);
  }
  const findings = defineFindings(state);
  const stateAfterReportWrite = recordReportWrite(refreshDefineOutcome(state, findings), result);
  const postSpecs = ensurePostSpecs(stateAfterReportWrite);
  const policyVerdict = evaluateRunPolicy(stateAfterReportWrite, findings);

  // (A) The gate answer was already processed on a PRIOR call (postSpecs.decision
  // left "pending" only until handleGateAnswer runs) and this file_written is
  // the confirmation of the POST-decision report re-write — advance now.
  // Cannot misfire on the INITIAL write's confirmation: decision is only ever
  // set away from "pending" inside handleGateAnswer, which always runs
  // strictly after the initial write/ask sequence.
  if (result?.kind === "file_written" && postSpecs.decision !== "pending") {
    return finish(stateAfterReportWrite, postSpecs);
  }

  // (B) Initial report write — only for a "pass" verdict (today's exact
  // behavior, before ever asking). Non-"pass" verdicts skip straight to the
  // policy-shaped question — see module doc "WRITE TIMING".
  if (
    policyVerdict.status === "pass" &&
    result?.kind !== "file_written" &&
    !hasVerificationReport(stateAfterReportWrite)
  ) {
    const action = writeReportAction(stateAfterReportWrite);
    if (action) {
      return { state: { ...stateAfterReportWrite, post_specs: postSpecs }, action };
    }
  }

  const question = specVerificationQuestion(policyVerdict);
  // (C) Gate answer arrived.
  if (result?.kind === "user_answer" && result.question_id === IMPLEMENTATION_GATE_QUESTION_ID) {
    return answerOptionQuestion({ ...stateAfterReportWrite, post_specs: postSpecs }, question, question.options, result,
      (answered, choice) => choice === GATE_OPTION_PRD_ONLY
        ? finishAnswer(answered, postSpecs, policyVerdict)
        : { state: answered, action: question },
      GATE_OPTION_PRD_ONLY);
  }

  // (D) Report already written (or none could be derived) and no answer yet
  // — ask, shaped by the policy verdict.
  return {
    state: { ...stateAfterReportWrite, post_specs: postSpecs },
    action: question,
  };
};

/** Present saved checkpoints using the current specification verification question. */
export function refreshImplementationGateQuestion(state: PipelineState, action: NextAction | null): NextAction | null {
  return presentSpecAction(state, action);
}
