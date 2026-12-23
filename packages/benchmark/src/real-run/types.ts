import { z } from "zod";
import type { PRDContext, RequestSize } from "@prd-gen/core";
import { PlanModelSchema, PlanStepNameSchema, type ActionResult, type DoneAction, type FailedAction, type PipelineState, type SectionStatus, type SpawnSubagentsAction, type UserAnswer } from "@prd-gen/orchestration";
import type { PassCriteria } from "./eval-gate.js";

export type Purpose = SpawnSubagentsAction["purpose"];
export type Invocation = SpawnSubagentsAction["invocations"][number] & { purpose: Purpose };
export interface Settings {
  model: string;
  effort: NonNullable<Invocation["effort"]> | "session";
}
export interface Limits {
  max_invocations: number;
  max_cost_usd: number;
  max_unmetered_calls: number;
  max_steps: number;
}
export interface Stopped {
  kind: "stopped";
  reason: keyof Limits | `unregistered question: ${string}`;
}
export function planningEvalSchema() {
  return z.strictObject({
    step: PlanStepNameSchema,
    drafter: PlanModelSchema,
    reviewer: PlanModelSchema,
    panel_reviewer: PlanModelSchema.optional(),
    verdict_cap: z.int().positive().optional(),
  }).refine(
    ({ drafter, reviewer, panel_reviewer }) =>
      drafter.model !== reviewer.model &&
      (!panel_reviewer || (panel_reviewer.model !== drafter.model && panel_reviewer.model !== reviewer.model)),
    { message: "planning drafter, reviewer, and panel_reviewer must use distinct models" },
  );
}
export function passCriteriaSchema() {
  return z.strictObject({
    expected_outcome: z.enum(["passed", "needs_attention"]).optional(),
    min_hard_output_score: z.number().min(0).max(1).optional(),
    require_non_empty_sections: z.boolean().optional(),
    require_no_duplicate_sections: z.boolean().optional(),
    require_define_review: z.boolean().optional(),
    require_reviewed_plan: z.boolean().optional(),
  });
}
export type PlanningEvalConfig = z.infer<ReturnType<typeof planningEvalSchema>>;
export interface PlanningEvalSummary {
  readonly define_review_invoked: boolean;
  readonly define_review_clear: boolean;
  readonly plan_draft_invoked: boolean;
  readonly plan_review_invoked: boolean;
  readonly plan_review_clear: boolean;
}
export type DefineRevisionExperiment = "full-redraft-v1" | "reuse-reviewed-prefix-v1";

export interface RunPlan {
  limits: Limits;
  call_timeout_ms: number;
  description: string;
  prd_context: PRDContext;
  request_size: RequestSize;
  policy: "as-emitted" | Partial<Record<Purpose, Settings>>;
  mode: "sequential" | "parallel";
  answers: Record<string, Pick<UserAnswer, "selected" | "freeform">>;
  planning?: PlanningEvalConfig;
  define_revision_experiment?: DefineRevisionExperiment;
  pass_criteria?: PassCriteria;
}
export interface Usage {
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_creation_tokens: number | null;
  cost_usd: number | null;
  per_model?: Record<string, Partial<Record<"inputTokens" | "outputTokens" | "cacheReadInputTokens" | "cacheCreationInputTokens" | "costUSD", number>>>;
  duration_ms: number | null;
  model_reported: string;
}
export type ModelReceipt = NonNullable<
  Extract<ActionResult, { kind: "subagent_batch_result" }>["responses"][number]["model_receipt"]
>;
export interface InvokeResult {
  text: string;
  usage: Usage | null;
  error?: string;
  session_id?: string;
  model_receipt?: ModelReceipt;
}
export interface Ports {
  invoke(invocation: Invocation, settings: Settings, row: Row): Promise<InvokeResult>;
  abortBatch?(): void;
  record(row: Row): void | Promise<void>;
  clock(): number;
}
export interface AttemptAttribution {
  /** Benchmark arm identity, not a provider session ID or a time-window join. */
  benchmark_run_id: string;
  reducer_phase: PipelineState["current_step"];
  /** One-based reducer step which offered this batch. */
  dispatch_step: number;
  /** One-based call ordinal within the arm, assigned before invoking the host. */
  attempt: number;
}
export interface Row {
  /** Present on explicit Define revision comparison arms only. */
  attribution_v1?: AttemptAttribution;
  workspace_kept: boolean;
  /** Absolute physical path of the retained workspace, with symlinks resolved. */
  workspace_path?: string;
  workspace_removal_error?: string;
  notes?: string[];
  batch_id: string;
  invocation_id: string;
  purpose: Purpose;
  agent_type: string;
  isolation: Invocation["isolation"];
  prompt_characters: number;
  requested: { model: string | null; effort: string | null };
  used: Settings;
  usage: Usage | null;
  error: string | null;
}
export interface Totals {
  invocations: number;
  errors: number;
  unmetered_calls: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  duration_ms: number;
  cost_usd: number;
}
export interface RunRecord {
  benchmark_run_id?: string;
  measurement_scope: string;
  rows: Row[];
  section_content: { count: number; total_characters: number; min_characters: number | null; has_duplicates: boolean };
  sections: (Pick<SectionStatus, "section_type" | "status" | "attempt" | "violation_count"> & {
    content: string | null;
  })[];
  totals: Totals;
  per_purpose: Partial<Record<Purpose, Totals>>;
  batches: number;
  steps: number;
  wall_time_ms: number;
  terminal: DoneAction | FailedAction | Stopped;
  quality: {
    outcome: DoneAction["outcome"] | null;
    hard_output_score: number | null;
    distribution: NonNullable<DoneAction["verification"]>["distribution"] | null;
  };
  planning_eval?: PlanningEvalSummary;
  define_revision_experiment?: DefineRevisionExperiment;
  define_revision_trace?: {
    reviewed_sha256: string;
    affected_sections: SectionStatus["section_type"][];
    fully_anchored: boolean;
    reused_prefix: { section: SectionStatus["section_type"]; content_sha256: string }[];
  }[];
}
