/**
 * What a run keeps between the end of its self-check and its `done` action:
 * the payload of `done`, and whether the run was remembered in Cortex.
 */
import { z } from "zod";
import { DoneOutcomeSchema, VerificationSummarySchema } from "../actions.js";
import { RefusalReadingsSchema } from "./verification-plan.js";

/** Fields of PipelineStateSchema. */
export const PendingCompletionStateFields = {
  /**
   * Terminal `done` action payload computed by self-check's finalize once
   * verdicts are aggregated, held here while Phase C (Cortex `remember`)
   * runs. The reducer cannot emit `done` and also wait for a host round
   * trip in the same step — this field is the seam: finalize's summary/
   * artifacts/verification are persisted so the NEXT step (after the
   * remember tool_result comes back) can reconstruct the exact `done`
   * action without re-deriving it from verdicts that are no longer
   * available (verification_plan is cleared during Phase B).
   *
   * Null before Phase A/B has produced a final summary, and null again once
   * Phase C consumes it (the `done` action is emitted and current_step
   * advances to "complete").
   *
   * source: Phase 1b (2026-07-14) — Cortex memory-loop closure.
   */
  pending_completion: z
    .object({
      summary: z.string(),
      artifacts: z.array(z.string()),
      // Matches DoneActionSchema.verification exactly (actions.ts) so
      // remember-phase.ts can reconstruct the `done` action byte-for-byte
      // without a cast. source: Phase 1b (2026-07-14).
      verification: VerificationSummarySchema.optional(),
      // Matches DoneActionSchema.outcome (actions.ts), carried to `done` the
      // same way. Optional so a state persisted before issue #122 still parses.
      outcome: DoneOutcomeSchema.optional(),
      // Every reading of each claim the first reading of this review refused
      // (handlers/refusal-confirmation.ts), for its report. Not a part of
      // `done`: `verification` holds the verdicts that decide.
      refusal_readings: RefusalReadingsSchema.optional(),
    })
    .nullable()
    .default(null),
  /**
   * Idempotency flag for the Phase C `remember` emission in self-check.
   * Mirrors `prd_validated`. A `remember` failure is recorded via
   * `appendError` (upstream_failure) but still sets this flag true — the
   * run's completion must never be blocked by a memory-write failure.
   *
   * source: Phase 1b (2026-07-14).
   */
  run_remembered: z.boolean().default(false),
};
