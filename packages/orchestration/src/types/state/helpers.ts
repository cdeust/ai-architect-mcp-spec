import type { PipelineState } from "./core-state.js";
import { PipelineStateSchema } from "./core-state.js";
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
 * No entry is cut and none is dropped: the first error of a run is often the
 * cause of the others. A response that shows the state fits its budget where
 * it is sent, and the whole list is read by pages
 * (mcp-server bound-full-state.ts).
 *
 * Precondition: state.errors.length === state.error_kinds.length (lockstep
 *   invariant, enforced by the PipelineStateSchema refine).
 * Postcondition: result.errors is state.errors followed by `message`, and
 *   result.error_kinds is state.error_kinds followed by `kind`.
 *
 * source: curie cross-audit H-2 (Phase 3+4, 2026-04). Tag taxonomy
 * extended to three kinds in curie H1 (Phase 3+4 follow-up, 2026-04).
 */
export function appendError(
  state: PipelineState,
  message: string,
  kind: "section_failure" | "structural" | "upstream_failure",
): PipelineState {
  return { ...state, errors: [...state.errors, message], error_kinds: [...state.error_kinds, kind] };
}
