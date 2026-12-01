/**
 * Cost gate of the canned pipeline run, measured alone, in CPU time.
 *
 * `wall_time_ms` is elapsed time: inside the parallel `pnpm test` run it
 * measured the scheduler (39 to 67 ms in an idle process, up to 932 ms with
 * 12 busy loops on 4 cores, against a 500 ms gate; measured 2026-11-11, 10
 * and 30 cold processes), and on a shared hosted runner the wait for a core
 * still lands in it. The gate is a code-layer cost gate (pipeline-kpis.ts,
 * KPI_GATES.wall_time_ms_max: "treat this as a code-layer cost gate"), so
 * this file holds the run to it in the CPU time the process ran during the
 * run (process.cpuUsage, user and system), which the wait does not count:
 * the same 500 ms bound, with its source, on a measure the load does not
 * move. It runs under `pnpm test:perf` (one worker, no file parallelism; see
 * vitest.perf.config.ts), and `pipeline-kpis.test.ts` judges every other
 * KPI of the same run. The wall time is still measured and reported by
 * measurePipeline; it is not asserted here.
 */

import { describe, expect, it } from "vitest";
import { KPI_GATES, evaluateGates, measurePipeline } from "../pipeline-kpis.js";

/** CPU time of this process, user and system, in ms (packages/validation/src/__tests__/cpu-clock.ts). */
function cpuMillis(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}

describe("pipeline KPIs: code-layer cost", () => {
  it("the trial+codebase canned run meets every gate, its cost in CPU time included", () => {
    const started = cpuMillis();
    const kpis = measurePipeline({
      run_id: "kpi_trial_codebase_wall_time",
      feature_description: "build a feature for OAuth login",
      codebase_path: "/tmp/benchmark",
    });
    const cpu_ms = cpuMillis() - started;

    expect(kpis.final_action_kind).toBe("done");
    expect(cpu_ms).toBeGreaterThan(0);
    expect(cpu_ms).toBeLessThan(KPI_GATES.wall_time_ms_max);
    const gates = evaluateGates({ ...kpis, wall_time_ms: cpu_ms }, true);
    expect(gates.violations).toEqual([]);
    expect(gates.passed).toBe(true);
  });
});
