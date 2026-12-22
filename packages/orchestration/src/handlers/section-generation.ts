/**
 * Section generation — the core PRD authoring loop.
 *
 * State machine PER section:
 *   pending     → emit call_cortex_tool (recall section-specific context)
 *                 status := retrieving
 *   retrieving  → on tool_result: emit spawn_subagents (engineer drafts section)
 *                 status := generating
 *   generating  → on subagent_batch_result: store content, run validation
 *                 in-process, status := passed | retrying | failed
 *   retrying    → emit spawn_subagents with violations as additional context
 *                 status := generating, attempt++
 *   passed      → advance to next section
 *   failed      → log, advance to next section anyway (don't block)
 *
 * When all sections are passed/failed → transition to jira_generation.
 *
 * B6 refactor (Wave D): validateAndAdvance, applyRetryArmPolicy,
 * buildExecutionResults, failSection, and replaceSection have been extracted
 * to ./section-generation/validate-and-advance.ts to keep this file ≤500 LOC
 * (coding-standards §4.1). All public behaviour is unchanged.
 *
 * source: Fowler (2018), Refactoring, §6.1 Extract Function.
 * source: coding-standards §4.1 (500-line file limit).
 */

import type { StepHandler } from "../runner.js";
import { sectionShare } from "../section-share.js";
import { MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import type { ActionResult, HandlerAction } from "../types/actions.js";
import {
  appendError,
  type PipelineState,
  type SectionStatus,
} from "../types/state.js";
import { CAPABILITIES, type SectionType } from "@prd-gen/core";
import { plannedSections, SECTION_RECALL_TEMPLATES } from "../section-plan.js";
import {
  replaceSection,
  failSection,
  validateAndAdvance,
} from "./section-generation/validate-and-advance.js";
import { sectionDraft, sectionStrategy } from "./section-generation/section-draft.js";
import { summarizeCortexRecall } from "./cortex-recall-summary.js";

/**
 * Maximum draft attempts per section before marking it failed and moving on.
 *
 * Exported so the benchmark layer can import the single authoritative value
 * instead of maintaining a mirror constant (Wave D1.A).
 *
 * Re-exported from section-generation-constants.ts (single source of truth)
 * to avoid a circular import between this file and validate-and-advance.ts.
 *
 * source: docs/PHASE_4_PLAN.md §4.2 retry budget; provisional anchor pending
 * the Schoenfeld N=823 ablation study (Wave D + future calibration runs).
 */
// source: docs/PHASE_4_PLAN.md §4.2 retry budget; provisional anchor pending
// the Schoenfeld N=823 ablation study (Wave D + future calibration runs).
export { MAX_ATTEMPTS } from "./section-generation-constants.js";

import { SECTION_GENERATE_INV_PREFIX as GENERATE_PREFIX } from "./protocol-ids.js";

const RETRIEVE_PREFIX = "section_retrieve_";

function correlationFor(prefix: string, sectionType: string): string {
  return `${prefix}${sectionType}`;
}

function ensureSectionsInitialized(state: PipelineState): PipelineState {
  if (state.sections.length > 0 || !state.prd_context) return state;
  const planned = plannedSections(state.prd_context, state.request_size);
  // Enforce the maxSections cap: 11 (the limit baked into CAPABILITIES) is
  // larger than any single context plan, so this is effectively a no-op
  // for normal use, but stays here as a defense if a section plan
  // ever grows. source: CAPABILITIES (core/src/domain/capabilities.ts).
  const cap = CAPABILITIES.maxSections;
  const allowed = planned.slice(0, cap);
  const sections: SectionStatus[] = allowed.map((section_type) => ({
    section_type,
    status: "pending",
    attempt: 0,
    violation_count: 0,
    last_violations: [],
    attempt_log: [],
  }));
  return { ...state, sections };
}

function findActiveSection(state: PipelineState): SectionStatus | undefined {
  return state.sections.find(
    (s) => s.status !== "passed" && s.status !== "failed",
  );
}

function recallAction(
  feature: string,
  sectionType: SectionType,
): HandlerAction {
  const template = SECTION_RECALL_TEMPLATES[sectionType];
  const query = template.replace("{feature}", feature);
  return {
    kind: "call_cortex_tool",
    tool_name: "recall",
    /**
     * source: provisional heuristic, not measured. It is also the number
     * of results a prompt keeps (cortex-recall-summary.ts,
     * RECALL_MAX_RESULTS_INCLUDED), so asking for more would add nothing
     * to a prompt. The module this comment cited for a per-section
     * retrieval budget, mcp-server/context-budget.ts, was never read by the
     * pipeline and is gone (#120). Cross-audit code-reviewer H6 (Phase 3+4,
     * 2026-04).
     */
    arguments: { query, max_results: 8 },
    correlation_id: correlationFor(RETRIEVE_PREFIX, sectionType),
  };
}

/** The draft of `section`, told the share its readers leave it (section-share.ts). */
function draftAction(
  state: PipelineState,
  section: SectionStatus,
  recall_summary: string,
  prior_violations: readonly string[],
): HandlerAction {
  return sectionDraft(state, section, { recall_summary, prior_violations, review_share: sectionShare(state, section.section_type) });
}

/**
 * Failed-precondition early return when prd_context is null.
 */
function failNoPrdContext(state: PipelineState) {
  return {
    state: appendError(
      state,
      "[section_generation] prd_context is null",
      "structural",
    ),
    action: {
      kind: "failed" as const,
      reason: "section_generation reached without prd_context",
      step: "section_generation" as const,
    },
  };
}

/**
 * No more sections to process → advance to jira_generation.
 */
function advanceToJira(init: PipelineState) {
  return {
    state: { ...init, current_step: "jira_generation" as const },
    action: {
      kind: "emit_message" as const,
      message: "All sections processed. Generating JIRA tickets.",
    },
  };
}

/**
 * pending → retrieving: kick off the Cortex recall for the active section.
 *
 * Strategy assignment is materialized here (once per section) so retries
 * downstream reuse the SAME assignment.
 */
/** Why a section is not drafted when what a model action holds beside the PRD fills it (section-share.ts). */
export const NO_REVIEW_SHARE = "review_share: the request, its answers, its policy, the observations of the code and the sections drafted so far fill the " +
  MODEL_ACTION_MAX_CHARS + " characters of an independent reviewer's invocation, so the next section does not fit in it; shorten the request";

function startRetrieving(init: PipelineState, active: SectionStatus) {
  // A section with no share of the review cannot pass: the run stops before its draft is paid for.
  const share = sectionShare(init, active.section_type);
  if (share !== undefined && share <= 0) {
    return {
      state: appendError({ ...init, current_step: "complete" as const }, NO_REVIEW_SHARE, "structural"),
      action: { kind: "failed" as const, reason: NO_REVIEW_SHARE, step: "section_generation" as const },
    };
  }
  const assignment = sectionStrategy(init, active);
  const next = {
    ...active,
    status: "retrieving" as const,
    strategy_assignment: assignment,
  };
  const updated = replaceSection(init, next);
  // A planning run talks to its host alone: it drafts without a Cortex recall.
  if (init.planning_request) return advanceFromRecall(updated, next, undefined);
  return {
    state: updated,
    action: recallAction(init.feature_description, active.section_type),
  };
}

/**
 * retrieving → generating: recall returned; spawn the engineer to draft.
 */
function advanceFromRecall(
  init: PipelineState,
  active: SectionStatus,
  data: unknown,
) {
  const recallSummary = summarizeCortexRecall(data);
  // Track empty recalls so the KPI surface can surface recall-efficacy
  // without post-hoc parsing.
  const emptyRecall = recallSummary.length === 0;
  const next = {
    ...active,
    status: "generating" as const,
    attempt: active.attempt + 1,
  };
  // A planning run makes no recall, so it counts no empty one.
  const stateWithRecall = emptyRecall && !init.planning_request
    ? {
        ...init,
        cortex_recall_empty_count: init.cortex_recall_empty_count + 1,
      }
    : init;
  const updated = replaceSection(stateWithRecall, next);
  return {
    state: updated,
    action: draftAction(updated, next, recallSummary, active.last_violations),
  };
}

/**
 * generating → validation: subagent returned; either pass / retry / fail.
 */
function processDraft(
  init: PipelineState,
  active: SectionStatus,
  result: Extract<ActionResult, { kind: "subagent_batch_result" }>,
) {
  const response = draftReply(result, active.section_type);
  // A reply whose lines end with CRLF is read with LF, before any check: what the run keeps and writes holds no CR.
  const draft = response?.error ? null : response?.raw_text?.replace(/\r\n/g, "\n").trim();
  if (!draft) {
    return failSection(init, active, "Subagent returned empty draft");
  }
  // Pass draftAction as a callback so validateAndAdvance can emit retries
  // without importing this file (avoids circular dependency).
  return validateAndAdvance(init, active, draft, draftAction);
}

/**
 * Stalled (no matching result kind/correlation) — re-issue the appropriate
 * action so the host has another chance to fulfill it.
 */
function reissueStalled(init: PipelineState, active: SectionStatus) {
  if (active.status === "retrieving") {
    return {
      state: init,
      action: recallAction(init.feature_description, active.section_type),
    };
  }
  return {
    state: init,
    action: draftAction(init, active, "", active.last_violations),
  };
}

export const handleSectionGeneration: StepHandler = ({ state, result }) => {
  if (!state.prd_context) {
    return failNoPrdContext(state);
  }

  const init = ensureSectionsInitialized(state);
  const active = findActiveSection(init);

  if (!active) {
    return advanceToJira(init);
  }

  if (active.status === "pending") {
    return startRetrieving(init, active);
  }

  if (
    active.status === "retrieving" &&
    result?.kind === "tool_result" &&
    result.correlation_id ===
      correlationFor(RETRIEVE_PREFIX, active.section_type)
  ) {
    return advanceFromRecall(init, active, result.data);
  }

  if (
    active.status === "generating" &&
    result?.kind === "subagent_batch_result" &&
    result.batch_id === correlationFor(GENERATE_PREFIX, active.section_type)
  ) {
    return processDraft(init, active, result);
  }

  return reissueStalled(init, active);
};

// ─── Helpers ────────────────────────────────────────────────────────────────

function draftReply(
  result: Extract<ActionResult, { kind: "subagent_batch_result" }>,
  sectionType: SectionType,
) {
  const expectedId = correlationFor(GENERATE_PREFIX, sectionType);
  return result.responses.find((r) => r.invocation_id === expectedId);
}
