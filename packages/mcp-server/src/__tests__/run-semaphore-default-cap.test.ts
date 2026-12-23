/**
 * No number of runs in progress is refused unless the operator sets
 * PRD_MAX_CONCURRENT_RUNS: a run is a few files and one state in memory, and
 * the host drives it, not the server. run-semaphore.test.ts holds the limit
 * an operator sets.
 *
 * Until 2026-12-23 the ninth run was refused (docs/design/work-follows-its-input.md).
 */
import { afterEach, expect, it, vi } from "vitest";
import { capturePipelineTools } from "./captured-tools.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

it.each([["not set", undefined], ["empty", ""]])("starts and serves 100 runs in progress when the limit is %s", async (_name, value) => {
  vi.stubEnv("PRD_MAX_CONCURRENT_RUNS", value);
  const tools = await capturePipelineTools();
  const ids: string[] = [];
  for (let i = 0; i < 100; i += 1) {
    const started = await tools.get("start_pipeline")!.handler({ feature_description: `feature ${i}`, skip_preflight: true });
    expect(started.isError, started.content[0]!.text).toBeFalsy();
    ids.push((JSON.parse(started.content[0]!.text) as { run_id: string }).run_id);
  }
  for (const run_id of ids) {
    const read = await tools.get("get_pipeline_state")!.handler({ run_id });
    expect(read.isError, run_id).toBeFalsy();
  }
});
