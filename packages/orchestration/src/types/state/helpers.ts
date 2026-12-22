import type { PipelineState } from "./core-state.js";
import { PipelineStateSchema } from "./core-state.js";
import { clipChars, ERROR_MESSAGE_CHARS, MAX_PIPELINE_ERRORS } from "./bounded-io.js";
import { REQUEST_SIZE_DEFAULT, type PRDContext, type RequestSize } from "@prd-gen/core";

export function newPipelineState(input: {
  run_id: string;
  feature_description: string;
  codebase_path?: string | null;
  /**
   * When true, the preflight step is skipped — the runner advances straight
   * past missing-Cortex / missing-ai-architect checks. Use only when the
   * caller has another mechanism for ensuring those MCPs are wired (or
   * accepts degraded section generation without persistent memory recall).
   *
   * source: missing-Cortex bug found 2026-04-26.
   */
  skip_preflight?: boolean;
  /**
   * The kind of PRD, when the host declares it (#119). When set,
   * context_detection keeps it and reads no trigger word; when absent, the
   * kind is read from the description or asked.
   */
  prd_context?: PRDContext | null;
  /**
   * The size of the request, when the host declares it (#119): `tiny` is the
   * fast path. The server never reads a size from the description. The
   * rounds and sections of a size are those of REQUEST_SIZE_CONFIGS: the
   * host picks a size, it sets no number.
   */
  request_size?: RequestSize;
  semantic_review?: boolean;
  semantic_review_model?: string;
  /**
   * Draft and independently review a plan for the named Step (reviewed-plan.ts).
   * A planning run always requests the scope and edge-case review.
   */
  planning_request?: PipelineState["planning_request"];
  /** An operator's answer to a finding of a prior planning run, with the context it answers. */
  plan_revision?: PipelineState["plan_revision"];
  plan_revision_context?: PipelineState["plan_revision_context"];
}): PipelineState {
  const now = new Date().toISOString();
  return PipelineStateSchema.parse({
    run_id: input.run_id,
    current_step: input.planning_request?.reviewed_define_v1 ? "implementation_gate" : "banner",
    prd_context: input.prd_context ?? null,
    request_size: input.request_size ?? REQUEST_SIZE_DEFAULT,
    feature_description: input.feature_description,
    ...(input.semantic_review || input.planning_request
      ? { semantic_review_requested: true, semantic_review_model: input.semantic_review_model } : {}),
    ...(input.planning_request ? { planning_request: input.planning_request } : {}),
    // INCONCLUSIVE is what a judge answered: a reply that cannot be read stops a planning run
    // instead (self-check-replies.ts). Hosted Define has no operator who could settle one, so
    // require a verdict for every subjective claim.
    ...(input.planning_request?.planning_stage && {
      verification_policy: { block_on: ["FAIL", "INCONCLUSIVE"], min_subjective_sampled_ratio: 1 },
    }),
    ...(input.plan_revision ? { plan_revision: input.plan_revision } : {}),
    ...(input.plan_revision_context ? { plan_revision_context: input.plan_revision_context } : {}),
    codebase_path: input.codebase_path ?? null,
    codebase_graph_path: null,
    codebase_output_dir: null,
    codebase_indexed: false,
    codebase_gitignore_written: false,
    preflight_status: input.skip_preflight ? "skipped" : null,
    sections: [],
    clarifications: [],
    proceed_signal: false,
    started_at: now,
    updated_at: now,
    errors: [],
    written_files: [],
    last_file_written: null,
    verification_plan: null,
    strategy_executions: [],
    quality_scores: [],
    reliability_observations: [],
  });
}

export function touch(state: PipelineState): PipelineState {
  return { ...state, updated_at: new Date().toISOString() };
}

/**
 * Append a single error with its kind tag. Use this at every error-append
 * site instead of `errors: [...state.errors, message]`. Keeps the parallel
 * `error_kinds[]` array in lockstep with `errors[]`.
 *
 * Bounded-I/O (Phase 1c): the errors/error_kinds arrays are capped at
 * MAX_PIPELINE_ERRORS to stay within the Claude Code 100,000-char MCP response
 * budget (get_pipeline_state format:"full" ships the whole state). When the
 * cap is reached this performs FIFO eviction — the OLDEST entry is dropped so
 * the most recent failures (the ones a caller acts on) survive. Eviction is
 * NOT silent: the dropped count is recorded by incrementing the returned
 * state's `errors_dropped` so observability is preserved (Phase 1c rule).
 *
 * Precondition: state.errors.length === state.error_kinds.length (lockstep
 *   invariant, enforced by the PipelineStateSchema refine).
 * Postcondition: result.errors.length === result.error_kinds.length AND
 *   result.errors.length <= MAX_PIPELINE_ERRORS AND result.errors ends with
 *   `message`, cut to ERROR_MESSAGE_CHARS with the TRUNCATED mark when longer
 *   (the new error is never the one evicted) AND
 *   result.errors_dropped === state.errors_dropped + (1 if eviction occurred).
 *
 * source: curie cross-audit H-2 (Phase 3+4, 2026-04). Tag taxonomy
 * extended to three kinds in curie H1 (Phase 3+4 follow-up, 2026-04).
 * Bounded-I/O cap added Phase 1c (2026-06-10).
 */
/** Ends an error entry cut to ERROR_MESSAGE_CHARS. */
export const TRUNCATED = " …[truncated]";

export function appendError(
  state: PipelineState,
  message: string,
  kind: "section_failure" | "structural" | "upstream_failure",
): PipelineState {
  // MAX_PIPELINE_ERRORS is derived from this per-entry size: an entry longer
  // than it would let the capped list overrun the response budget, so it is
  // cut, with a visible mark, here for every caller.
  const bounded = message.length > ERROR_MESSAGE_CHARS
    ? `${clipChars(message, ERROR_MESSAGE_CHARS - TRUNCATED.length)}${TRUNCATED}`
    : message;
  const nextErrors = [...state.errors, bounded];
  const nextKinds = [...state.error_kinds, kind];
  // FIFO eviction: once over cap, drop the oldest entry from BOTH arrays in
  // lockstep. The append above already added the newest entry, so slicing the
  // front keeps the most recent MAX_PIPELINE_ERRORS entries including `message`.
  const overflow = nextErrors.length - MAX_PIPELINE_ERRORS;
  if (overflow > 0) {
    return {
      ...state,
      errors: nextErrors.slice(overflow),
      error_kinds: nextKinds.slice(overflow),
      errors_dropped: state.errors_dropped + overflow,
    };
  }
  return {
    ...state,
    errors: nextErrors,
    error_kinds: nextKinds,
  };
}
