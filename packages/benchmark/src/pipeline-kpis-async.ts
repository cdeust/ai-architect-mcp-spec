/**
 * Async sibling of `measurePipeline` — drives the stateless reducer with a
 * dispatcher that returns Promises. Used by the production-mode calibration
 * runner (Wave F2).
 *
 * The synchronous `measurePipeline` is unchanged; production dispatchers
 * cannot be expressed synchronously because real subagent calls (and
 * Cortex MCP recall) are inherently async.
 *
 * Layer contract (§2.2): identical to `pipeline-kpis.ts` — orchestration +
 * core type re-exports + this package's instrumentation. No filesystem or
 * network I/O in this module; the caller's dispatcher owns I/O.
 *
 * source: Wave F2 brief — production-mode runner consumes async dispatch.
 */

import { performance } from "node:perf_hooks";
import {
  newPipelineState,
  step,
  type ActionResult,
  type NextAction,
  type PipelineState,
  type StepOutput,
} from "@prd-gen/orchestration";
import type { PipelineKpis, PipelineKpiInput } from "./pipeline-kpis.js";
import { afterStepOf, cpuMillis } from "./pipeline-kpis.js";
import { extractSectionKpis, parseSummaryKpis } from "./state-kpis.js";
import { extractMismatchEvents } from "./instrumentation.js";

/**
 * Async dispatcher contract — mirror of the sync craftResult, but Promise-bearing.
 */
export type AsyncDispatch = (
  action: NextAction,
) => Promise<ActionResult | undefined>;

export interface AsyncPipelineKpiInput
  extends Omit<PipelineKpiInput, "craftResult"> {
  readonly dispatch: AsyncDispatch;
}

/**
 * Async equivalent of {@link measurePipeline}. Same KPI envelope; the only
 * behavioural difference is the loop awaits the dispatcher.
 *
 * Precondition: input.dispatch is non-null.
 * Postcondition: returns a {@link PipelineKpis} record whose
 *   `wall_time_ms` includes the awaited latency of every dispatch call.
 */
export async function measurePipelineAsync(
  input: AsyncPipelineKpiInput,
): Promise<PipelineKpis> {
  if (input.dispatch == null) {
    throw new Error("measurePipelineAsync: dispatch is required");
  }
  const cap = input.safety_cap ?? Infinity;
  const seed = newPipelineState({
    run_id: input.run_id,
    feature_description: input.feature_description,
    codebase_path: input.codebase_path,
  });

  const c0 = cpuMillis();
  const t0 = performance.now();
  const loop = await runAsyncPipelineLoop(seed, input.dispatch, cap);
  const wall_time_ms = performance.now() - t0;
  // The CPU time of the whole process while the run was awaited: what else the
  // process did during the awaits counts too.
  const cpu_time_ms = cpuMillis() - c0;

  const sectionKpis = extractSectionKpis(loop.state);
  const summaryKpis = parseSummaryKpis(loop.lastOutput.action);
  const structural_error_count = loop.state.error_kinds.filter(
    (k) => k === "structural",
  ).length;
  const mismatchExtraction = extractMismatchEvents(loop.state);

  return {
    run_id: input.run_id,
    final_action_kind: loop.lastOutput.action.kind,
    current_step: loop.state.current_step,
    iteration_count: loop.iterations,
    wall_time_ms,
    cpu_time_ms,
    section_pass_rate: sectionKpis.pass_rate,
    section_fail_count: sectionKpis.fail_count,
    section_fail_ids: sectionKpis.fail_ids,
    mean_section_attempts: sectionKpis.mean_attempts,
    error_count: loop.state.errors.length,
    structural_error_count,
    judge_dispatch_count: summaryKpis.claims_evaluated,
    distribution_pass_rate: summaryKpis.distribution_pass_rate,
    written_files_count: loop.state.written_files.length,
    safety_cap_hit: loop.safety_cap_hit,
    mismatch_fired: mismatchExtraction.fired,
    mismatch_kinds: mismatchExtraction.distinctKinds,
    cortex_recall_empty_count: loop.state.cortex_recall_empty_count,
  };
}

interface LoopOutcome {
  readonly state: PipelineState;
  readonly lastOutput: StepOutput;
  readonly iterations: number;
  readonly safety_cap_hit: boolean;
}

async function runAsyncPipelineLoop(
  seed: PipelineState,
  dispatch: AsyncDispatch,
  cap: number,
): Promise<LoopOutcome> {
  let state: PipelineState = seed;
  let pendingResult: ActionResult | undefined = undefined;
  let before: StepOutput | null = null;

  for (let iterations = 1; ; iterations++) {
    const lastOutput: StepOutput = step({ state, result: pendingResult });
    state = lastOutput.state;
    const next = afterStepOf(before, lastOutput, iterations >= cap);
    if (next !== "goes_on") return { state, lastOutput, iterations, safety_cap_hit: next === "stopped" };

    pendingResult = await dispatch(lastOutput.action);
    if (pendingResult === undefined) return { state, lastOutput, iterations, safety_cap_hit: false };
    before = lastOutput;
  }
}
