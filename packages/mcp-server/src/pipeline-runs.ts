import { groundingProof, projectImpact } from "@prd-gen/orchestration";
import { policyProof, ARCHITECT_OS_BOUNDARY, runRequestSize, type PipelineState } from "@prd-gen/orchestration";
import { getEvidenceRepo } from "./evidence-db-path.js";
import { KeptRuns, type FoundRun } from "./kept-runs.js";
import { RunFiles, RUNS_DIR } from "./run-files.js";

/**
 * The runs the operator lets be in progress at once, from
 * PRD_MAX_CONCURRENT_RUNS: none set (absent or empty) means no limit; null
 * when the value is not a positive whole number, which `start_pipeline`
 * refuses.
 *
 * The server needs none of its own. Between two calls a run costs it a state
 * in memory for half an hour and a file (kept-runs.ts), and what a run does
 * is executed by its host, one call at a time. Until 2026-12-23 the ninth run
 * was refused, on a number pending a measurement.
 */
export function runLimit(value = process.env.PRD_MAX_CONCURRENT_RUNS): number | undefined | null {
  if (value === undefined || value === "") return undefined;
  return /^[1-9][0-9]*$/.test(value) ? Number(value) : null;
}

/**
 * The runs of this server: in memory, and each in its file under
 * `~/.prd-gen/runs/` so that a restart does not lose them (#121,
 * kept-runs.ts). Beside the state, a run keeps the last UNBOUNDED action
 * `step()` emitted, before `boundEnvelopeResponse` sheds the `spawn_subagents`
 * prompts that do not fit: it serves `get_pipeline_state(run_id,
 * format:"action")`, the path a host follows when it sees a `__bounded` marker
 * on an envelope, or when it comes back to a run after a restart (source:
 * e2e run_mrlqa0aj_u2rh15, 2026-07-15, bound-envelope-action.ts).
 *
 * When a run is dropped for good (kept-runs.ts), its persisted
 * strategy-execution evidence goes with it, so that what is on disk follows
 * the runs of the period and not all those there have been. A missing repo is
 * a no-op. source: evidence-repository.ts pruneRunEvidence.
 */
export const runs = new KeptRuns(new RunFiles(RUNS_DIR), {
  onDrop: (runId: string) => {
    getEvidenceRepo()?.pruneRunEvidence(runId);
  },
});

/**
 * postcondition: the tool error for a run id that names no run the server
 *                can go on with: `unknown run_id`, or, when the run has a
 *                file that cannot be read as a run, that fact and the reason.
 */
export function runNotFound(runId: string, found: Exclude<FoundRun, { kind: "found" }>) {
  const error =
    found.kind === "unknown"
      ? `unknown run_id: ${runId}`
      : `the state kept for run_id ${runId} cannot be read: ${found.reason}`;
  return { content: [{ type: "text" as const, text: JSON.stringify({ error }) }], isError: true };
}

/**
 * Per-run_id in-flight guard for submit_action_result. The reducer pattern
 * (read state → step → write state) is atomic only under Node.js cooperative
 * scheduling because step() is synchronous and there is no await between get
 * and set. This Set explicitly rejects concurrent submissions for the same
 * run_id, providing defense-in-depth if the runtime ever changes.
 */
export const inFlight = new Set<string>();

export function generateRunId(): string {
  return (
    "run_" +
    Date.now().toString(36) +
    "_" +
    Math.random().toString(36).slice(2, 8)
  );
}

export function envelope(
  state: PipelineState,
  action: unknown,
  messages: ReadonlyArray<{ text: string; level: "info" | "warn" | "error" }> = [],
) {
  const input = state.planning_request?.impact_evidence_v1;
  const impact = input && projectImpact(input);
  return {
    run_id: state.run_id,
    current_step: state.current_step,
    /** Banners/status lines emitted while advancing to `action`. Display before acting. */
    messages,
    action,
    state_summary: {
      ...(state.planning_request?.planning_stage && { planning_stage: state.planning_request.planning_stage }),
      ...(state.planning_request?.reviewed_define_v1 && { planning_stage: "plan" }),
      ...(impact && { impact_evidence_v1_sha256: impact.evidence_sha256 }),
      ...groundingProof(state.planning_request?.define_grounding_v1),
      ...(state.planning_request?.policy_skills && { policy_skills: policyProof(state.planning_request.policy_skills) }),
      ...(state.planning_request?.accepted_intent_v1 && { accepted_intent_v1: state.planning_request.accepted_intent_v1 }),
      sections: state.sections.map((s) => ({
        section_type: s.section_type,
        status: s.status,
        attempt: s.attempt,
        violation_count: s.violation_count,
      })),
      clarification_rounds: state.clarifications.length,
      errors: state.errors.length,
      // The kind and the size the run is held to: what its rounds and sections follow.
      prd_context: state.prd_context,
      request_size: runRequestSize(state),
    },
  };
}

export function architectOsRequired() {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ error: ARCHITECT_OS_BOUNDARY }) }],
    isError: true,
  };
}

/** The refusals of start_pipeline for a planning run (plan_step) and for its Cortex mode, by code. */
const planRefusals = {
  plan_define_mismatch: "Hosted Plan requires the exact reviewed Define files for this intent, Step, policy and route pair.",
  plan_stage_incomplete: "Hosted Define requires plan_step, prd_context and an accepted, nonblank intent.",
  plan_grounding_requires_step: "Codebase observations require a planning run.",
  plan_policy_requires_step: "Policy skills require a planning run.",
  plan_intent_mismatch: "An accepted intent requires plan_step and the exact feature_description accepted by the host.",
  plan_external_codebase_unsupported: "A planning run connects Architect OS to Spec only: it takes no codebase_path.",
  plan_models_unavailable:
    "Configure PRD_GEN_PLAN_DRAFTER and PRD_GEN_PLAN_REVIEWER (provider/model) with different models for plan drafting and review. PRD_GEN_PLAN_VERDICT_CAP, when it is set, is a positive whole number: the most self-check verdicts the operator pays for. Unset, every claim is judged.",
  cortex_mode_unsupported: "A run with plan_step makes no Cortex call (cortex_enabled false); any other run calls Cortex (cortex_enabled true).",
  plan_panel_route_required:
    "This planning run may draft a section whose architecture claims need a second, independent judge: configure PRD_GEN_PLAN_PANEL_REVIEWER (provider/model) with a model other than the drafter's and the reviewer's, or declare a prd_context and request_size that plan no such section.",
} as const;

export function planRefusal(code: keyof typeof planRefusals) {
  return { content: [{ type: "text" as const, text: JSON.stringify({ error: { code, message: planRefusals[code] } }) }], isError: true };
}
