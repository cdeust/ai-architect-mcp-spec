/**
 * Code-layer cost of the canned pipeline run, measured alone, in CPU time.
 *
 * Two KPIs come out of the same run (pipeline-kpis.ts):
 *
 *   - cpu_time_ms, the CPU time the process ran during the run (user and
 *     system, process.cpuUsage): the cost of the code. The wait for a core is
 *     not in it, so it is judged here, on the shared hosted runners, against
 *     its own gate, KPI_GATES.cpu_time_ms_max, whose source is its measured
 *     baseline on this run.
 *   - wall_time_ms, the elapsed time: the latency KPI. On a shared runner the
 *     wait for a core lands in it (39 to 67 ms in an idle process, up to 932
 *     ms with 12 busy loops on 4 cores, against its 500 ms gate; measured
 *     2026-11-11), so it is NOT asserted here and this test proves nothing
 *     about latency. It is judged only on a controlled, otherwise idle
 *     machine of a known class, by the per-machine-class calibration run
 *     (docs/PHASE_4_PLAN.md, "Per-machine-class wall_time_ms gate").
 *
 * It runs under `pnpm test:perf` (one worker, no file parallelism; see
 * vitest.perf.config.ts), and `pipeline-kpis.test.ts` judges the gates'
 * logic on fixed values.
 */

import { describe, expect, it } from "vitest";
import { KPI_GATES, evaluateGates, measurePipeline } from "../pipeline-kpis.js";

describe("pipeline KPIs: code-layer cost in CPU time", () => {
  it("the trial+codebase canned run meets the CPU-time gate and every gate but latency", () => {
    const kpis = measurePipeline({
      run_id: "kpi_trial_codebase_cpu_time",
      feature_description: "build a feature for OAuth login",
      codebase_path: "/tmp/benchmark",
    });

    // Printed on every run, the hosted ones included: the measurements docs/PHASE_4_PLAN.md's follow-up
    // "cpu_time_ms_max from the hosted runners' P95" collects.
    console.log(`pipeline KPIs: cpu_time_ms=${kpis.cpu_time_ms.toFixed(1)} wall_time_ms=${kpis.wall_time_ms.toFixed(1)}`);
    expect(kpis.final_action_kind).toBe("done");
    expect(kpis.cpu_time_ms).toBeGreaterThan(0);
    expect(kpis.cpu_time_ms).toBeLessThanOrEqual(KPI_GATES.cpu_time_ms_max);
    // Every gate but wall_time_ms_max, the latency gate this runner cannot judge.
    const gates = evaluateGates(kpis, true);
    expect(gates.violations.filter((violation) => violation.metric !== "wall_time_ms_max")).toEqual([]);
  });
});
