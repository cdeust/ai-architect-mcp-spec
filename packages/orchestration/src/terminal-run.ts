import type { PipelineState } from "./types/state.js";

/**
 * Whether a run reached its last step. There is no separate "failed" terminal
 * step: a run that errors stays in progress until it reaches "complete" or
 * its host abandons it.
 *
 * source: PipelineStepSchema terminal value "complete" in state.ts.
 */
export function isTerminalRun(state: Pick<PipelineState, "current_step">): boolean {
  return state.current_step === "complete";
}
