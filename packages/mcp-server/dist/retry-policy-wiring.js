import { getRetryArmForRun } from "@prd-gen/benchmark";
export function withRetryPolicy(state) {
    // B1 — Wire retry_policy from composition root (Curie A7).
    // The reducer (section-generation.ts) reads state.retry_policy and never
    // calls benchmark seams directly (§1.5 DIP / §2.2 layer rule). The
    // composition root is the only permitted caller of the benchmark seams.
    //
    // Preserve an existing policy (resumed run): if state.retry_policy is
    // already non-null, we skip overwrite. newPipelineState always returns
    // null for retry_policy (fresh state), so in practice this guard protects
    // future paths where state is loaded from persistent storage before
    // start_pipeline re-runs.
    //
    // The arm alone: how many drafts a section gets is no number of the server's.
    // Its drafts end when one brings no progress (validate-and-advance.ts); a
    // calibration run sets `maxAttempts` itself, the count it measures.
    //
    // source: Curie cross-audit Wave D, A7 anomaly resolution.
    //
    // A planning run is no arm of the ablation: its drafter is always told
    // what was wrong on a retry. Its operator pays for each session against a
    // quota, and a redraft refused for a reason it is not given (a criterion
    // that passed its review and was reworded) cannot settle it. Both real
    // planning runs of 2026-12-01 had drawn the arm that retries blind.
    const arm = state.planning_request ? "with_prior_violations" : getRetryArmForRun(state.run_id);
    return state.retry_policy !== null
        ? state // preserve existing policy (resumed run)
        : { ...state, retry_policy: { arm } };
}
//# sourceMappingURL=retry-policy-wiring.js.map