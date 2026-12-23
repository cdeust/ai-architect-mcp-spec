/**
 * Pipeline runner — stateless reducer with emit_message coalescing.
 *
 * Inputs:  current PipelineState + optional last ActionResult fed from host.
 * Output:  updated PipelineState + the next SUBSTANTIVE NextAction the host
 *          must execute, plus the list of messages that were emitted while
 *          advancing to it.
 *
 * Coalescing: handlers may emit an `emit_message` action when they
 * advance state without needing host involvement (banners, status updates).
 * The host never has to "advance past" an emit_message — the runner re-enters
 * automatically until it produces an action that genuinely requires the host
 * (ask_user, call_*_tool, spawn_subagents, write_file, done, failed) or until
 * a maximum re-entry cap is reached (defense-in-depth against handler bugs).
 *
 * The runner NEVER performs I/O. It cannot itself call MCP tools, spawn
 * agents, or interact with the user. All side effects are delegated to the
 * host via the substantive NextAction. The host calls `step()` again with
 * the result, advancing the FSM.
 *
 * This separation is what makes the orchestrator testable: every handler is
 * a pure function that takes (state, result?) and returns (state', action).
 */

import {
  type ActionResult,
  type HandlerAction,
  type NextAction,
} from "./types/actions.js";
import { type PipelineState, touch, appendError } from "./types/state.js";
import {
  ARCHITECT_OS_BOUNDARY,
  isLegacyExecutionCheckpoint,
  isRetiredImplementationAnswer,
} from "./architect-os-boundary.js";
import { handleBanner } from "./handlers/banner.js";
import { handlePreflight } from "./handlers/preflight.js";
import { handleContextDetection } from "./handlers/context-detection.js";
import { handleInputAnalysis } from "./handlers/input-analysis.js";
import { handleFeasibilityGate } from "./handlers/feasibility-gate.js";
import { handleClarification } from "./handlers/clarification.js";
import { handleBudget } from "./handlers/budget.js";
import { handleSectionGeneration } from "./handlers/section-generation.js";
import { handleJiraGeneration } from "./handlers/jira-generation.js";
import { handleFileExport } from "./handlers/file-export.js";
import { handleSelfCheck } from "./handlers/self-check.js";
import { handleImplementationGate } from "./handlers/implementation-gate.js";
import { handleFinalize } from "./handlers/finalize.js";
import { afterReply } from "./decisions/asked-again.js";
import { revisionNumber } from "./define-revision.js";
import { isRecordedReply, judgeReply, refuseRoute, routePlanAction, withReceipts } from "./plan-routing.js";
import type { PlanReceipt } from "./types/plan-review.js";
import { withContentDigest } from "./write-integrity.js";

export interface StepInput {
  readonly state: PipelineState;
  /**
   * The host's answer. precondition: a `file_written` answers the pending
   * write, as `judgeFileWritten` (write-integrity.ts) judges it; the tool's
   * boundary refuses any other before calling `step()`, which does not judge it again.
   */
  readonly result?: ActionResult;
  /**
   * The action the caller saved and `result` answers, when it keeps one
   * (null when it has none). A planning run requires it with every reply to
   * a model action, and refuses the reply unless its receipts match the
   * routes of that action (plan-routing.ts).
   */
  readonly dispatched?: NextAction | null;
}

/**
 * What a handler reads: the step's input and the receipt `step()` accepted
 * for each invocation of a planning run's reply to a model action (none for
 * any other input).
 */
export interface HandlerInput extends StepInput {
  readonly receipts: ReadonlyMap<string, PlanReceipt>;
}

const NO_RECEIPTS: ReadonlyMap<string, PlanReceipt> = new Map();

export interface StepOutput {
  readonly state: PipelineState;
  readonly action: NextAction;
  /**
   * Messages collected while coalescing emit_message actions on the way to
   * `action`. Empty when no emit_message was traversed. The host should
   * display these to the user before acting on `action`.
   */
  readonly messages: ReadonlyArray<{
    readonly text: string;
    readonly level: "info" | "warn" | "error";
  }>;
}

export type StepHandler = (input: HandlerInput) => {
  readonly state: PipelineState;
  readonly action: HandlerAction;
  readonly warning?: string;
};

const HANDLERS: Record<PipelineState["current_step"], StepHandler> = {
  banner: handleBanner,
  preflight: handlePreflight,
  context_detection: handleContextDetection,
  input_analysis: handleInputAnalysis,
  feasibility_gate: handleFeasibilityGate,
  clarification: handleClarification,
  budget: handleBudget,
  section_generation: handleSectionGeneration,
  jira_generation: handleJiraGeneration,
  file_export: handleFileExport,
  self_check: handleSelfCheck,
  implementation_gate: handleImplementationGate,
  pre_impl_grounding: refuseImplementation,
  implementation: refuseImplementation,
  post_impl_verification: refuseImplementation,
  testing: refuseImplementation,
  review: refuseImplementation,
  pr_gate: refuseImplementation,
  pr_creation: refuseImplementation,
  finalize: handleFinalize,
  complete: ({ state }) => ({
    state,
    action: {
      kind: "done",
      summary: "Pipeline already complete.",
      artifacts: [],
    },
  }),
};

/**
 * Where a run stands while emit_message actions are coalesced: its step, the
 * status of each section and the document it is on. A handler that emits a
 * message has moved the run (to another step, a settled section, a new
 * revision), so a position met again in one call to step() is a handler that
 * loops, and the run fails instead of hanging.
 *
 * Termination: the positions of one call are finite (steps x statuses of the
 * planned sections; a new revision needs a review, which needs a reply of
 * the host, and one call reads one reply), and each is met once.
 */
function position(state: PipelineState): string {
  return JSON.stringify([state.current_step, state.sections.map(({ status }) => status), revisionNumber(state)]);
}

export function step(input: StepInput): StepOutput {
  if (isLegacyExecutionCheckpoint(input.state, null) ||
      (input.result && isRetiredImplementationAnswer(input.state, input.result))) {
    return { ...refuseImplementation(input), messages: [] };
  }
  const request = input.state.planning_request;
  if (request && input.state.codebase_path) {
    return { ...refusePlanningRun(input.state, PLANNING_CODEBASE_REFUSED, "upstream_failure"), messages: [] };
  }
  const messages: Array<{ text: string; level: "info" | "warn" | "error" }> =
    [];
  let currentState = input.state;
  // The first iteration consumes the host's reply: its result, the action it
  // answers and the receipts accepted for it. Later iterations read none,
  // because the host has not been asked to do anything yet.
  let pending: HandlerInput | undefined =
    { state: currentState, result: input.result, dispatched: input.dispatched, receipts: NO_RECEIPTS };
  if (request && input.result?.kind === "subagent_batch_result") {
    const saved = input.dispatched;
    if (saved?.kind === "spawn_subagents" && saved.batch_id !== input.result.batch_id) {
      // A late or repeated reply to another batch than the pending one: set aside, not judged and not read.
      messages.push({ level: "warn", text: `Set aside a reply to ${input.result.batch_id}: the pending action is ${saved.batch_id}.` });
      pending = { state: currentState, receipts: NO_RECEIPTS };
    } else if (saved && saved.kind !== "spawn_subagents" && isRecordedReply(currentState, input.result)) {
      // A duplicate delivery of a reply already in the ledger while another action is pending: set aside without state change.
      messages.push({ level: "warn", text: `Set aside a reply to ${input.result.batch_id}: the pending action is ${saved.kind}.` });
      pending = { state: currentState, receipts: NO_RECEIPTS };
    } else {
      const judged = judgeReply(currentState, request, saved, input.result);
      if ("refused" in judged) return { ...refuseRoute(currentState, judged.refused), messages: [] };
      currentState = withReceipts(currentState, judged.receipts, input.result);
      pending = { ...pending, state: currentState, receipts: judged.receipts };
    }
  }

  const met = new Set<string>();
  // The steps that ask the host nothing: a position met before would say again what it said, and the run has no other to go to.
  while (afterReply({ usable: false, heardBefore: met.has(position(currentState)) }) === "again") {
    met.add(position(currentState));
    const out = invoke(pending ?? { state: currentState, receipts: NO_RECEIPTS });
    if (out.warning) messages.push({ text: out.warning, level: "warn" });
    currentState = out.state;
    pending = undefined;

    if (out.action.kind === "emit_message") {
      // HandlerAction is z.input, so level may be undefined here even though
      // the parsed output type makes it required. Default at the boundary —
      // matches the schema's .default("info") — to keep the runtime invariant
      // that messages[i].level is always concrete.
      const level = out.action.level ?? "info";
      messages.push({ text: out.action.message, level });

      // Defense-in-depth escape: if a handler is ever modified to advance
      // `current_step` to "complete" while still returning `emit_message`,
      // synthesize a terminal action from the accumulated messages instead
      // of continuing to iterate. Currently unreachable — no handler in the
      // tree exhibits this pattern — but kept as a guard for future
      // handler edits.
      if (currentState.current_step === "complete") {
        return {
          state: touch(currentState),
          action: terminalFromMessages(messages),
          messages,
        };
      }
      continue;
    }

    const action = out.action as NextAction; // narrowed: kind !== "emit_message"
    if (!request) return { state: touch(currentState), action: withContentDigest(action), messages };
    // A planning run talks only to its host: no Cortex and no pipeline tool.
    if (action.kind === "call_cortex_tool" || action.kind === "call_pipeline_tool") {
      return { ...refusePlanningRun(currentState, PLANNING_TOOL_REFUSED, "structural"), messages };
    }
    const routed = routePlanAction(action, request);

    return { state: touch(currentState), action: withContentDigest(routed), messages };
  }

  // A handler emitted a message and left the run where it had already been: a defect of that handler.
  // appendError keeps state.errors and state.error_kinds in lockstep
  // (cross-audit dijkstra CRIT-1, Phase 3+4 follow-up, 2026-04). A raw
  // spread here would leave error_kinds shorter than errors, silently
  // corrupting the structural_error_count KPI for the rest of the run.
  const reason = `Handler loop on step '${currentState.current_step}': it emitted a message and did not advance the run.`;
  return {
    state: touch(appendError(currentState, `[runner] ${reason}`, "structural")),
    action: { kind: "failed", reason, step: currentState.current_step },
    messages,
  };
}

/**
 * Synthesize a terminal action from coalesced messages. If any message has
 * level === "error", the synthesis becomes `failed` (an error-level signal
 * is conserved across the coalescing boundary). Otherwise it becomes `done`
 * with all message texts in the summary, prefixed by their level when not
 * "info".
 */
function terminalFromMessages(
  messages: ReadonlyArray<{ text: string; level: "info" | "warn" | "error" }>,
): NextAction {
  const errorMsgs = messages.filter((m) => m.level === "error");
  if (errorMsgs.length > 0) {
    return {
      kind: "failed",
      reason: errorMsgs.map((m) => m.text).join("\n"),
      step: "complete",
    };
  }
  const summary = messages
    .map((m) =>
      m.level === "info" ? m.text : `[${m.level.toUpperCase()}] ${m.text}`,
    )
    .join("\n");
  return { kind: "done", summary, artifacts: [] };
}

/** A planning run is driven by Architect OS through its host alone. */
export const PLANNING_CODEBASE_REFUSED =
  "The Architect OS profile only connects to Spec. External codebase analysis is unavailable.";
export const PLANNING_TOOL_REFUSED = "The Architect OS profile only delegates to the Spec host.";

function refusePlanningRun(state: PipelineState, reason: string, kind: "upstream_failure" | "structural") {
  return {
    state: touch(appendError({ ...state, current_step: "complete" }, reason, kind)),
    action: { kind: "failed" as const, reason, step: state.current_step },
  };
}

function refuseImplementation({ state }: StepInput) {
  return { state, action: { kind: "failed" as const, reason: ARCHITECT_OS_BOUNDARY.message, step: state.current_step } };
}

function invoke(input: HandlerInput): ReturnType<StepHandler> {
  const { state } = input;
  const handler = HANDLERS[state.current_step];
  if (!handler) {
    return {
      state,
      action: {
        kind: "failed",
        reason: `No handler for step '${state.current_step}'`,
        step: state.current_step,
      },
    };
  }

  try {
    return handler(input);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      state: appendError(
        state,
        `[${state.current_step}] ${message}`,
        "structural", // uncaught handler exception — by definition a code-layer bug
      ),
      action: {
        kind: "failed",
        reason: message,
        step: state.current_step,
      },
    };
  }
}
