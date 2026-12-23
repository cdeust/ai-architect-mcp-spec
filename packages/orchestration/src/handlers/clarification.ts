import { answerOptionQuestion } from "./match-offered-option.js";

import { afterClarification } from "../decisions/work-size.js";
import type { StepHandler } from "../runner.js";
import { ASK_USER_MIN_OPTIONS, ASK_USER_MAX_OPTIONS, type ActionResult, type HandlerAction } from "../types/actions.js";
import { appendError, type ClarificationTurn, type PipelineState } from "../types/state.js";
import { clarificationRangeFor, extractJsonObject } from "@prd-gen/core";
import { buildClarificationPrompt } from "@prd-gen/meta-prompting";
import { groundingDraft } from "../impact-evidence.js";

/**
 * Clarification loop (SKILL.md Rule 1).
 *
 * Two-phase per round:
 *   Phase A — compose the question:   spawn engineer with buildClarificationPrompt
 *                                     → receive { question, options, rationale }
 *                                     → store as a pending clarification turn
 *   Phase B — ask the user:           emit ask_user with the composed question
 *                                     → receive answer
 *                                     → store, then either ask continue/proceed
 *                                       or repeat A.
 *
 * Continuation rules:
 *   - completed <  min  → loop directly back to phase A (no continue prompt).
 *   - from there on     → ask user proceed-or-continue; their answer drives next.
 *
 * The user ends the loop, at whatever round they have said enough. The upper
 * number of the range is what such a request usually takes: it is shown to
 * them, and stops nothing.
 */

import {
  QUESTION_ID_CONTINUE,
  clarificationComposeInvocationId,
} from "./protocol-ids.js";

const QUESTION_ID_ANSWER = "clarification_answer";
const COMPOSE_BATCH_PREFIX = "clarification_compose_";

function composeBatchId(round: number): string {
  return `${COMPOSE_BATCH_PREFIX}${round}`;
}
const composeInvocationId = clarificationComposeInvocationId;

function isComposeResult(
  result: ActionResult | undefined,
  round: number,
): result is Extract<ActionResult, { kind: "subagent_batch_result" }> {
  return (
    result?.kind === "subagent_batch_result" &&
    result.batch_id === composeBatchId(round)
  );
}

/** Why a text the user has to read cannot be shown; null when it can. */
function blankText(field: string, value: string): string | null {
  return value.trim() ? null : `${field} is blank (${value.length} UTF-16 code units)`;
}

function parseOptions(value: unknown): string[] | null | { error: string } {
  if (value == null) return null;
  if (!Array.isArray(value)) return { error: "options must be an array or null" };
  if (value.length < ASK_USER_MIN_OPTIONS || value.length > ASK_USER_MAX_OPTIONS) {
    return { error: `options has ${value.length} entries (expected ${ASK_USER_MIN_OPTIONS} to ${ASK_USER_MAX_OPTIONS})` };
  }
  const labels: string[] = [];
  for (const [index, label] of value.entries()) {
    const field = `options[${index}]`;
    if (typeof label !== "string") return { error: `${field} must be a string` };
    const error = blankText(field, label);
    if (error) return { error };
    labels.push(label);
  }
  return labels;
}

function tryParseGeneratedQuestion(rawText: string): Pick<ClarificationTurn, "question" | "options" | "rationale"> | { error: string } {
  let obj: Record<string, unknown>;
  try {
    // extractJsonObject parses the balanced object starting at the opening brace.
    obj = extractJsonObject(rawText) as Record<string, unknown>;
  } catch {
    return { error: `no parseable question object (${rawText.length} UTF-16 code units)` };
  }
  if (typeof obj.question !== "string") return { error: "question must be a string" };
  const question = obj.question.trim();
  const questionError = blankText("question", question);
  if (questionError) return { error: questionError };
  const options = parseOptions(obj.options);
  if (options && "error" in options) return options;
  // As with options, a missing or null rationale means the model omitted it.
  const rationale = obj.rationale ?? "";
  if (typeof rationale !== "string") return { error: "rationale must be a string or null" };
  return { question, options, rationale };
}

function composeAction(state: PipelineState, round: number): HandlerAction {
  const prompt = buildClarificationPrompt({
    feature_description: state.feature_description,
    prd_context: state.prd_context!,
    request_size: state.request_size,
    round,
    ...(state.scope_decision && { scope_decision: state.scope_decision.answer }),
    prior_qa: state.clarifications.map((c) => ({
      question: c.question,
      answer: c.answer,
    })),
    recall_summary: "",
    // git-historian investigation report (Phase 2), threaded so clarification
    // questions can be informed by provenance/prior-attempt context without
    // re-asking something history already answers. "" when no codebase or
    // the investigation returned nothing.
    git_history_summary: state.git_history_summary ?? "",
  });
  return {
    kind: "spawn_subagents",
    purpose: "draft",
    batch_id: composeBatchId(round),
    invocations: [
      {
        invocation_id: composeInvocationId(round),
        subagent_type: "zetetic-team-subagents:engineer",
        description: `Compose clarification question (round ${round})`,
        // What the code graph answered: a name several declarations share is for the operator to settle.
        prompt: prompt + groundingDraft(state.planning_request?.define_grounding_v1),
        isolation: "none",
      },
    ],
  };
}

function askComposedQuestion(turn: ClarificationTurn): HandlerAction {
  return {
    kind: "ask_user",
    question_id: QUESTION_ID_ANSWER,
    header: `Round ${turn.round}: ${turn.question}`,
    description: turn.rationale || "Answer freeform if no options listed.",
    options: turn.options?.map(label => ({ label })) ?? null,
    multi_select: false,
  };
}

/** The rounds a request takes: `min` before the user is asked whether to go on, `usual` the most it takes as a rule. */
interface RoundRange {
  readonly min: number;
  readonly usual: number;
}

function roundRange(state: PipelineState): RoundRange {
  const [min, usual] = clarificationRangeFor(state.prd_context!, state.request_size);
  return { min, usual };
}

const PROCEED_LABEL = "proceed";
const CONTINUE_LABEL = "continue";

function continueQuestion(completed: number, range: RoundRange) {
  return {
    kind: "ask_user" as const,
    question_id: QUESTION_ID_CONTINUE,
    header: `Asked ${completed} questions. Proceed?`,
    description: `Min for this run: ${range.min}. Usually at most: ${range.usual}. '${PROCEED_LABEL}' to generate the PRD, '${CONTINUE_LABEL}' for more questions.`,
    options: [
      { label: PROCEED_LABEL, description: "Generate the PRD now" },
      { label: CONTINUE_LABEL, description: "Ask another question" },
    ],
    multi_select: false,
  };
}

function handleProceedOrContinue(
  state: PipelineState,
  result: Extract<ActionResult, { kind: "user_answer" }>,
  range: RoundRange,
): { state: PipelineState; action: HandlerAction } {
  const question = continueQuestion(state.clarifications.length, range);
  return answerOptionQuestion(state, question, question.options, result, (answered, choice) => {
    const after = afterClarification({
      asked: true,
      proceeds: choice === PROCEED_LABEL,
      // Stryker disable next-line ConditionalExpression,EqualityOperator: equivalent: the table gives a user who was asked one answer whatever this fact is.
      belowMinimum: state.clarifications.length < range.min,
    });
    if (after === "proceed") {
      return {
        state: { ...answered, clarification_continue_pending: false, proceed_signal: true, current_step: "budget" },
        action: {
          kind: "emit_message",
          message: `Clarification complete (${state.clarifications.length} rounds).`,
        },
      };
    }
    return {
      state: { ...answered, clarification_continue_pending: false },
      action: composeAction(answered, state.clarifications.length + 1),
    };
  });
}

function recordAnswerAndDispatch(
  state: PipelineState,
  result: Extract<ActionResult, { kind: "user_answer" }>,
  range: RoundRange,
): { state: PipelineState; action: HandlerAction } | null {
  const lastTurn = state.clarifications[state.clarifications.length - 1];
  if (!lastTurn || lastTurn.answer !== undefined) return null;

  const updatedTurn = {
    ...lastTurn,
    answer: result.freeform?.trim() || result.selected.join(", "),
    answered_at: new Date().toISOString(),
  };
  const clarifications = [...state.clarifications];
  clarifications[clarifications.length - 1] = updatedTurn;
  const completed = clarifications.length;

  const after = afterClarification({
    asked: false,
    // Stryker disable next-line BooleanLiteral: equivalent: the table gives one answer whatever a user who was not asked wants.
    proceeds: false,
    belowMinimum: completed < range.min,
  });
  if (after === "question") {
    return {
      state: { ...state, clarifications },
      action: composeAction({ ...state, clarifications }, completed + 1),
    };
  }

  // Each round reuses this question ID but starts without the answers of the one before.
  const { [QUESTION_ID_CONTINUE]: _previousRound, ...unmatched_replies } = state.unmatched_replies;
  return {
    state: { ...state, clarifications, unmatched_replies, clarification_continue_pending: true },
    action: continueQuestion(completed, range),
  };
}

function handleComposedQuestion(
  state: PipelineState,
  result: Extract<ActionResult, { kind: "subagent_batch_result" }>,
  expectedRound: number,
): { state: PipelineState; action: HandlerAction } {
  const response = result.responses.find(
    (r) => r.invocation_id === composeInvocationId(expectedRound),
  );
  const prefix = "Clarification compose: ";
  const generated = !response?.raw_text && response?.error
    ? { error: response.error }
    : tryParseGeneratedQuestion(response?.raw_text ?? "");
  if ("error" in generated) {
    return appendTurnAndAsk(
      appendError(state, prefix + generated.error, "upstream_failure"),
      {
        round: expectedRound,
        question: `What is the most important detail about "${state.feature_description}" that should drive this PRD?`,
        options: null,
        rationale: "Subagent did not return a parseable question; using fallback.",
        asked_at: new Date().toISOString(),
      },
    );
  }
  return appendTurnAndAsk(state, { round: expectedRound, ...generated, asked_at: new Date().toISOString() });
}

export const handleClarification: StepHandler = ({ state, result }) => {
  if (!state.prd_context) {
    return {
      state,
      action: {
        kind: "failed",
        reason: "Clarification reached without PRD context",
        step: "clarification",
      },
    };
  }

  // A hosted job consumes a complete intent. Only a new intent can add operator decisions.
  if (state.planning_request?.planning_stage) {
    return {
      state: { ...state, proceed_signal: true, current_step: "budget" },
      action: { kind: "emit_message", message: "Hosted Define uses the accepted intent without clarification." },
    };
  }
  const range = roundRange(state);
  const expectedRound = state.clarifications.length + 1;
  const hasUserAnswer = result?.kind === "user_answer";

  // A legacy checkpoint can be awaiting a compose result after the user chose
  // continue. Infer a pending decision only when it receives a user answer.
  const continuationPending = state.clarification_continue_pending ?? (
    hasUserAnswer && state.clarifications.at(-1)?.answer !== undefined && state.clarifications.length >= range.min
  );
  if (continuationPending) {
    return hasUserAnswer
      ? handleProceedOrContinue(state, result, range)
      : { state, action: continueQuestion(state.clarifications.length, range) };
  }

  if (hasUserAnswer && result.question_id === QUESTION_ID_CONTINUE) {
    // The answer was unsolicited. Replay the open question without spending an attempt.
    const lastTurn = state.clarifications.at(-1);
    if (lastTurn && lastTurn.answer === undefined) {
      return { state, action: askComposedQuestion(lastTurn) };
    }
  }

  if (hasUserAnswer && result.question_id === QUESTION_ID_ANSWER) {
    // recordAnswerAndDispatch returns null iff the answer cannot be matched
    // to a pending unanswered turn (duplicate answer or no question yet).
    // Falling through re-composes a question — correct stall recovery.
    const out = recordAnswerAndDispatch(state, result, range);
    if (out) return out;
  }

  if (isComposeResult(result, expectedRound)) {
    return handleComposedQuestion(state, result, expectedRound);
  }

  return { state: { ...state, clarification_continue_pending: false }, action: composeAction(state, expectedRound) };
};

function appendTurnAndAsk(
  state: PipelineState,
  turn: ClarificationTurn,
): { state: PipelineState; action: HandlerAction } {
  const clarifications = [...state.clarifications, turn];
  return {
    state: { ...state, clarifications, clarification_continue_pending: false },
    action: askComposedQuestion(turn),
  };
}
