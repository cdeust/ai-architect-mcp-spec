/**
 * Pipeline-execution KPIs.
 *
 * Whereas runner.ts measures static document quality (HOR pass rate, cross-ref
 * integrity), this module measures DYNAMIC pipeline behaviour by driving the
 * stateless reducer end-to-end with canned host responses.
 *
 * KPIs surfaced:
 *   - iteration_count:        host-visible step() calls per full run
 *   - wall_time_ms:           elapsed time for the run: the latency KPI
 *                             (canned-only; production wall time is dominated
 *                             by LLM latency, not the reducer). It counts the
 *                             wait for a core, so it is judged only on a
 *                             controlled, otherwise idle machine of a known
 *                             class (docs/PHASE_4_PLAN.md, "Per-machine-class
 *                             wall_time_ms gate"), never by a test on a shared
 *                             runner.
 *   - cpu_time_ms:            CPU time the process ran during the run (user +
 *                             system, process.cpuUsage): the code-layer cost
 *                             KPI. The wait for a core does not count, so it is
 *                             judged on shared runners (pipeline-kpis.perf.ts).
 *   - section_pass_rate:      passed sections / planned sections (DERIVED;
 *                             redundant with section_fail_count + planned)
 *   - section_fail_count:     absolute failed sections (catches silent drift)
 *   - section_fail_ids:       categorical identity of failed sections
 *   - mean_section_attempts:  average attempts per section (1.0 = first try)
 *   - error_count:            state.errors.length at completion
 *   - structural_error_count: error_count - section_fail_count (code-layer bugs
 *                             separate from validator strictness)
 *   - judge_dispatch_count:   claims_evaluated extracted from done summary
 *                             (regex-parsed; brittle — needs typed field)
 *   - distribution_pass_rate: judge PASS verdicts / total verdicts
 *                             (canned dispatcher returns 100% PASS by design;
 *                             this gate is suspended on the canned path)
 *
 * source: Phase 3 cross-audit consensus (2026-04) — popper AP-2/4, fermi K1-K5,
 *         shannon S1-S8, curie A1-A9, code-reviewer B1-B3, test-engineer TE1-TE8,
 *         deming, laplace, fisher.
 */

import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";

/** CPU time this process has run, user and system, in ms (process.cpuUsage). */
export function cpuMillis(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}
import {
  makeCannedDispatcher,
  newPipelineState,
  afterStep,
  step,
  type ActionResult,
  type NextAction,
  type PipelineState,
  type Driving,
  type StepOutput,
} from "@prd-gen/orchestration";
import type { SectionType } from "@prd-gen/core";
import {
  extractMismatchEvents,
  type MismatchKind,
} from "./instrumentation.js";

export interface PipelineKpiInput {
  readonly run_id: string;
  readonly feature_description: string;
  readonly codebase_path?: string;
  /**
   * Host-side dispatcher. The benchmark runs against canned responses by
   * default; pass a custom dispatcher to drive against a real ecosystem.
   */
  readonly craftResult?: (action: NextAction) => ActionResult | undefined;
  /**
   * The most steps the caller lets this run take. Absent, the run goes on to
   * its terminal action, whatever its length, unless a step moves nothing
   * (`movesNothing`). One at least.
   */
  readonly safety_cap?: number;
}

export interface PipelineKpis {
  readonly run_id: string;
  readonly final_action_kind: NextAction["kind"];
  readonly current_step: PipelineState["current_step"];
  readonly iteration_count: number;
  readonly wall_time_ms: number;
  readonly cpu_time_ms: number;
  readonly section_pass_rate: number;
  readonly section_fail_count: number;
  readonly section_fail_ids: ReadonlyArray<SectionType>;
  readonly mean_section_attempts: number;
  readonly error_count: number;
  readonly structural_error_count: number;
  readonly judge_dispatch_count: number;
  readonly distribution_pass_rate: number;
  readonly written_files_count: number;
  readonly safety_cap_hit: boolean;
  /**
   * source: Phase 4.3 (PHASE_4_PLAN.md §4.3) — non-invasive readout of
   * `state.errors` for `[self_check] plan mismatch detected — mismatch_kind:*`
   * diagnostics emitted by handleSelfCheckPhaseB (CHANGELOG [0.2.0] HIGH).
   * Measurement-only: does not affect pipeline behaviour.
   */
  readonly mismatch_fired: boolean;
  /** Distinct mismatch_kind values observed in this run (deduped). */
  readonly mismatch_kinds: ReadonlyArray<MismatchKind>;
  /**
   * Count of Cortex `recall` invocations that returned zero hits during
   * this run. Copied from `state.cortex_recall_empty_count`.
   *
   * source: shannon S-6 (Phase 3+4 cross-audit, 2026-04) — load-bearing
   * quantity needed for recall-efficacy analysis; the state field was added
   * in Wave A3 (packages/orchestration/src/types/state.ts). Surfaced on
   * PipelineKpis so the benchmark runner can gate on it without post-hoc
   * parsing. Gate constant: KPI_GATES.cortex_recall_empty_count_max.
   */
  readonly cortex_recall_empty_count: number;
}

/**
 * Whether a step left the run where it was: the same action, in the same
 * state but for the time it was read at. The reducer is deterministic, so a
 * dispatcher that answers the same way would be asked the same thing for
 * ever, and the loop ends there instead of at a number of steps.
 */
export function movesNothing(before: StepOutput | null, after: StepOutput): boolean {
  return before !== null && isDeepStrictEqual(before.action, after.action) &&
    isDeepStrictEqual({ ...before.state, updated_at: "" }, { ...after.state, updated_at: "" });
}

/** Whether a run that is driven goes on after a step, read from the proved table of orchestration's `decisions/work-size.ts`. */
export function afterStepOf(before: StepOutput | null, after: StepOutput, atCap: boolean): Driving {
  const terminal = after.action.kind === "done" || after.action.kind === "failed";
  return afterStep({ movesNothing: movesNothing(before, after), terminal, atCap });
}

// ─── measurePipeline (orchestration) ─────────────────────────────────────────

/**
 * Run one pipeline scenario and return KPIs. Pure: no filesystem effects, no
 * MCP calls (unless caller provides a craftResult that has side effects).
 *
 * The function is decomposed into three named helpers to satisfy the §4.2
 * 50-line cap and to make each concern individually testable.
 */
export function measurePipeline(input: PipelineKpiInput): PipelineKpis {
  const cap = input.safety_cap ?? Infinity;
  const dispatch = input.craftResult ?? defaultBenchmarkDispatcher;
  const seed = newPipelineState({
    run_id: input.run_id,
    feature_description: input.feature_description,
    codebase_path: input.codebase_path,
  });

  const c0 = cpuMillis();
  const t0 = performance.now();
  const loop = runPipelineLoop(seed, dispatch, cap);
  const wall_time_ms = performance.now() - t0;
  const cpu_time_ms = cpuMillis() - c0;

  const sectionKpis = extractSectionKpis(loop.state);
  const summaryKpis = parseSummaryKpis(loop.lastOutput.action);

  // Direct count of structural errors. Pre-fix this was derived as
  // `error_count - section_fail_count`, which assumed 1-to-1
  // correspondence between section failures and error entries. Now read
  // straight from the `error_kinds` parallel array tagged at every
  // appendError() call site (cross-audit curie H-2, Phase 3+4, 2026-04).
  const structural_error_count = loop.state.error_kinds.filter(
    (k) => k === "structural",
  ).length;

  // Phase 4.3 measurement hook — read-only on state.errors, no effect
  // on pipeline logic. Throws on unknown mismatch_kind to fail loudly
  // if the handler emitter format drifts.
  const mismatchExtraction = extractMismatchEvents(loop.state);

  return buildKpis({
    input,
    loop,
    wall_time_ms,
    cpu_time_ms,
    sectionKpis,
    summaryKpis,
    structural_error_count,
    mismatchExtraction,
  });
}

interface KpiAssemblyInput {
  readonly input: PipelineKpiInput;
  readonly loop: LoopOutcome;
  readonly wall_time_ms: number;
  readonly cpu_time_ms: number;
  readonly sectionKpis: ReturnType<typeof extractSectionKpis>;
  readonly summaryKpis: ReturnType<typeof parseSummaryKpis>;
  readonly structural_error_count: number;
  readonly mismatchExtraction: ReturnType<typeof extractMismatchEvents>;
}

/**
 * Assemble the final `PipelineKpis` envelope from the components produced by
 * `measurePipeline`. Extracted so that `measurePipeline` itself stays under
 * the §4.2 50-line method cap; this helper is a pure mapping with no
 * side-effects (Fowler 2018 Ch. 6, Extract Function).
 */
function buildKpis(args: KpiAssemblyInput): PipelineKpis {
  const {
    input,
    loop,
    wall_time_ms,
    cpu_time_ms,
    sectionKpis,
    summaryKpis,
    structural_error_count,
    mismatchExtraction,
  } = args;
  return {
    run_id: input.run_id,
    final_action_kind: loop.lastOutput.action.kind,
    current_step: loop.state.current_step,
    // source: test-engineer TE1, code-reviewer fix. Cap-exhaustion path: i
    // is incremented past the last iteration before the loop test fails, so
    // the count is `cap`, not `cap + 1`. Break path: i is the break index;
    // count is `i + 1`. Same for the `pendingResult === undefined` exit
    // (which the new code reports as a distinct exit reason).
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
  /** Number of step() calls actually executed. */
  readonly iterations: number;
  readonly safety_cap_hit: boolean;
}

function runPipelineLoop(
  seed: PipelineState,
  dispatch: (action: NextAction) => ActionResult | undefined,
  cap: number,
): LoopOutcome {
  let state: PipelineState = seed;
  let pendingResult: ActionResult | undefined = undefined;
  let before: StepOutput | null = null;

  for (let iterations = 1; ; iterations++) {
    const lastOutput = step({ state, result: pendingResult });
    state = lastOutput.state;
    const next = afterStepOf(before, lastOutput, iterations >= cap);
    if (next !== "goes_on") return { state, lastOutput, iterations, safety_cap_hit: next === "stopped" };

    pendingResult = dispatch(lastOutput.action);
    // Dispatcher refused to handle the action — abort cleanly.
    if (pendingResult === undefined) return { state, lastOutput, iterations, safety_cap_hit: false };
    before = lastOutput;
  }
}

interface SectionKpis {
  readonly pass_rate: number;
  readonly fail_count: number;
  readonly fail_ids: ReadonlyArray<SectionType>;
  readonly mean_attempts: number;
}

export function extractSectionKpis(state: PipelineState): SectionKpis {
  // Exclude the synthetic jira_tickets bucket from the denominator — it is
  // appended by handleJiraGeneration outside the section-generation loop.
  const sections = state.sections.filter(
    (s) => s.section_type !== "jira_tickets",
  );
  const passed = sections.filter((s) => s.status === "passed").length;
  const failed = sections.filter((s) => s.status === "failed");
  const planned = sections.length;

  return {
    pass_rate: planned > 0 ? passed / planned : 0,
    fail_count: failed.length,
    fail_ids: failed.map((s) => s.section_type),
    mean_attempts:
      planned > 0
        ? sections.reduce((sum, s) => sum + s.attempt, 0) / planned
        : 0,
  };
}

interface SummaryKpis {
  readonly claims_evaluated: number;
  readonly distribution_pass_rate: number;
  /**
   * True iff the typed verification field was present on the done action.
   * Callers can use this to distinguish "judge phase ran with zero claims"
   * (claims_evaluated=0, has_verification=true) from "judge phase did not
   * run / not a done action" (claims_evaluated=0, has_verification=false).
   * Without this distinction, downstream gates cannot tell whether to
   * suspend distribution_pass_rate_max for being uninstrumented.
   */
  readonly has_verification: boolean;
}

/**
 * Read the verification summary off the typed `done.verification` field.
 *
 * source: cross-audit consensus closure (Phase 3+4, 2026-04). Replaces the
 * previous regex-against-prose parser. The typed field is populated by
 * self-check.ts:finalize; tests covering both populated and absent paths
 * live in pipeline-kpis.test.ts.
 *
 * Postcondition: claims_evaluated >= 0; distribution_pass_rate ∈ [0, 1].
 */
export function parseSummaryKpis(action: NextAction): SummaryKpis {
  // Stryker disable next-line ConditionalExpression: equivalent: no other action holds a verification.
  const v = action.kind === "done" ? action.verification : undefined;
  if (!v) {
    return {
      claims_evaluated: 0,
      distribution_pass_rate: 0,
      has_verification: false,
    };
  }
  const claims = v.claims_evaluated;
  const passVotes = v.distribution.PASS ?? 0;
  return {
    claims_evaluated: claims,
    distribution_pass_rate: claims > 0 ? passVotes / claims : 0,
    has_verification: true,
  };
}

// ─── Default canned dispatcher ───────────────────────────────────────────────

/**
 * Default canned-response dispatcher for the benchmark surface. Built from
 * the shared makeCannedDispatcher so behaviour is identical to the smoke
 * harness (apart from the labels that callers can pin via options).
 *
 * source: code-reviewer B1 (Phase 3 cross-audit, 2026-04). Pre-extraction the
 * dispatch logic was duplicated across smoke.test.ts and this module with
 * subtle behavioural drift (different freeform text, missing JIRA path,
 * inconsistent exhaustiveness checks). Three-use rule met (smoke + KPI +
 * planned integration tests) so the abstraction is now justified.
 */
const defaultBenchmarkDispatcher = makeCannedDispatcher({
  freeform_answer: "benchmark-answer",
  graph_path: "/tmp/benchmark/graph",
});

// ─── KPI gates (load-bearing thresholds) ─────────────────────────────────────

/**
 * Quality-gate threshold per KPI. A run that falls below any gate is marked
 * regressed.
 *
 * IMPORTANT: every threshold here is provisional. Phase 4.5 will calibrate
 * these from K≥100 production-shaped runs (per fermi K5 / fisher 4.5 /
 * curie R6) and replace the heuristic with a measured P95 anchored to a
 * frozen baseline.
 *
 * Until then, each gate has a `// source: provisional heuristic` comment so a
 * reader cannot mistake the value for measured data.
 */
export const KPI_GATES = {
  /**
   * source: provisional heuristic. Smoke baseline = 62 iterations on
   * trial+codebase; cap is 100 (~60% headroom). dijkstra cross-audit derived
   * a structural max of 9 emit_message hops; the substantive-action count
   * builds on that. Replace with measured P95 + 1σ once the calibrated
   * baseline has enough runs.
   */
  iteration_count_max: 100,
  /**
   * source: provisional heuristic. Mac M-series canned-run baseline ≈ 5ms,
   * with 100× margin to cover CI startup + locale variance. The previous
   * 5000ms value mistook 5ms × 1000 = 5000 (not 5ms × 10 = 50). The 500ms
   * gate retains 100× headroom while still failing on a 100× regression.
   * Replace with measured P95 per machine class once the calibrated
   * baseline has enough runs.
   */
  wall_time_ms_max: 500,
  /**
   * source: measured baseline, provisional heuristic margin. The baseline is
   * measured: 2026-12-01 on an Apple M4 (macOS, Node 26.11.1), the
   * trial+codebase canned run of pipeline-kpis.perf.ts, one run per cold
   * process, 10 processes: 51.7 to 71.8 ms of CPU time (median 64.8; nine
   * warm runs in the same process, 10.0 to 15.7 ms). The factor of ten over
   * the slowest cold run (718 ms) is a provisional heuristic with no source:
   * it fails a run ten times costlier and passes a runner up to ten times
   * slower than that machine. Replace it with the measured P95 of the hosted
   * Linux and macOS runners, per machine class, where pipeline-kpis.perf.ts
   * checks it and prints each run's value: the follow-up "cpu_time_ms_max
   * from the hosted runners' P95" of docs/PHASE_4_PLAN.md.
   */
  cpu_time_ms_max: 718,
  /**
   * source: provisional heuristic. Smoke baseline (canned content) shows 5
   * specific sections fail because canned drafts cannot satisfy stricter
   * validators. Gate is set at the baseline so any *increase* surfaces; the
   * known-failing-baseline assertion in smoke.test.ts catches identity
   * drift. Phase 4.5 will tighten once canned content is enriched.
   */
  section_fail_count_max: 5,
  /**
   * source: provisional heuristic. distribution_suspicious fires at ≥1.0 PASS
   * rate (verification/orchestrator.ts). This gate at 0.95 catches the 95%+
   * confirmatory-bias warning band. NOTE: the canned dispatcher returns 100%
   * PASS, so this gate ALWAYS fires on the canned path; the gate is
   * meaningful only on real-ecosystem runs with mixed verdicts. Tests on
   * canned input must set distribution_pass_rate threshold to 1.0 or skip
   * this gate. Phase 4.5 will calibrate the gate against known-good vs
   * known-bad PRDs to set a defensible threshold.
   */
  distribution_pass_rate_max: 0.95,
  /**
   * source: provisional heuristic. error_count ≥ section_fail_count
   * mechanically (each failed section appends one error). Gate at 5 matches
   * section_fail_count_max. Phase 4.5 will split into structural_error_count
   * (gate: 0) + section-failure errors (gate: matches section_fail_count_max).
   */
  error_count_max: 5,
  /**
   * source: derived. safety_cap_hit means that a loop was stopped before its
   * terminal action, at a step that moved nothing or at the caller's cap;
   * this is always a defect. No tuning required.
   */
  safety_cap_hit_allowed: false,
  /**
   * source: provisional heuristic. mean_section_attempts of 1.0 means every
   * section passes first try; 3.0 means every section needs all retries.
   * Canned baseline measures 1.91 (5 of 11 trial sections exhaust 3
   * attempts because canned drafts cannot satisfy stricter validators).
   * Gate at 2.5 catches a regression where retry rate climbs above 2 per
   * section while accepting the canned-baseline floor. Phase 4.2 will
   * calibrate against the pass-rate-by-attempt distribution from real
   * LLM content (where mean should be near 1.0–1.2).
   */
  mean_section_attempts_max: 2.5,
  /**
   * source: derived. Any structural error (handler bug, code-layer fault) is
   * a defect. No tuning required.
   */
  structural_error_count_max: 0,
  /**
   * source: provisional heuristic — to be calibrated in Phase 4.5.
   *
   * Rationale: a 9-section PRD run performs one Cortex recall per section in
   * the retrieving→generating transition. An empty recall means that section
   * was generated without memory context, degrading quality. A ceiling of 3
   * (≈ 33% of sections) is the threshold beyond which absent recall context
   * becomes the majority driver of generation quality, rather than the LLM's
   * base knowledge alone. This is a conservative first gate; Phase 4.5 will
   * replace it with the measured P95 from K ≥ 100 production-shaped runs.
   * See also: packages/orchestration/src/types/state.ts cortex_recall_empty_count.
   */
  cortex_recall_empty_count_max: 3,
} as const;

export interface KpiGateReport {
  readonly passed: boolean;
  readonly violations: ReadonlyArray<{
    metric: keyof typeof KPI_GATES;
    actual: number | boolean;
    threshold: number | boolean;
  }>;
}

/**
 * Evaluate KPIs against the provisional gates.
 *
 * The `is_canned_dispatcher` parameter suspends the distribution_pass_rate
 * gate on canned-response runs — popper AP-2 / fermi K4 / shannon S4 / curie
 * A6 cross-audit found the gate fires unconditionally on canned PASS verdicts.
 * Real-ecosystem runs should pass `false` (or omit) to enable the gate.
 */
export function evaluateGates(
  kpis: PipelineKpis,
  is_canned_dispatcher = false,
): KpiGateReport {
  const violations: Array<{
    metric: keyof typeof KPI_GATES;
    actual: number | boolean;
    threshold: number | boolean;
  }> = [];

  // Numeric gates as a dispatch table. Each entry pairs a metric key with
  // its actual value; gate suspension predicates (per dijkstra H3 + the
  // canned-dispatcher distribution gate) are encoded as `enabled` flags.
  const numericGates: ReadonlyArray<{
    metric: keyof typeof KPI_GATES;
    actual: number;
    enabled: boolean;
  }> = [
    { metric: "iteration_count_max", actual: kpis.iteration_count, enabled: true },
    { metric: "wall_time_ms_max", actual: kpis.wall_time_ms, enabled: true },
    { metric: "cpu_time_ms_max", actual: kpis.cpu_time_ms, enabled: true },
    { metric: "section_fail_count_max", actual: kpis.section_fail_count, enabled: true },
    { metric: "distribution_pass_rate_max", actual: kpis.distribution_pass_rate, enabled: !is_canned_dispatcher },
    { metric: "error_count_max", actual: kpis.error_count, enabled: true },
    // Skip mean_section_attempts on cap-hit (dijkstra H3): pending sections
    // (attempt=0) deflate the unconditional mean and render the gate
    // uninformative; safety_cap_hit_allowed already fires on cap-hit.
    { metric: "mean_section_attempts_max", actual: kpis.mean_section_attempts, enabled: !kpis.safety_cap_hit },
    { metric: "structural_error_count_max", actual: kpis.structural_error_count, enabled: true },
    // cortex_recall_empty_count_max: suspended on canned-dispatcher runs because
    // the canned dispatcher never populates Cortex recall results, so the empty
    // count equals the number of sections (11 on a full run). The gate is only
    // meaningful when a real Cortex MCP is wired and recall may occasionally miss.
    // source: provisional heuristic comment on cortex_recall_empty_count_max.
    { metric: "cortex_recall_empty_count_max", actual: kpis.cortex_recall_empty_count, enabled: !is_canned_dispatcher },
  ];

  for (const g of numericGates) {
    if (!g.enabled) continue;
    const threshold = KPI_GATES[g.metric] as number;
    if (g.actual > threshold) {
      violations.push({ metric: g.metric, actual: g.actual, threshold });
    }
  }

  // Boolean gate (separate from numerics — the comparison is not >).
  if (kpis.safety_cap_hit && !KPI_GATES.safety_cap_hit_allowed) {
    violations.push({
      metric: "safety_cap_hit_allowed",
      actual: kpis.safety_cap_hit,
      threshold: KPI_GATES.safety_cap_hit_allowed,
    });
  }

  return { passed: violations.length === 0, violations };
}
