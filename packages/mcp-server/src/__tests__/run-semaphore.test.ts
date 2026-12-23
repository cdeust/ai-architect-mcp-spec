/**
 * Bounded-I/O global run semaphore tests (Phase 3).
 *
 * Proves:
 *   - start_pipeline admits up to the operator's limit of in-flight runs, then
 *     rejects further calls with a structured, retryable error (not a hang).
 *   - the rejection envelope carries error:"run_capacity_exceeded",
 *     retryable:true, and the in_flight / max_concurrent_runs counters
 *     (observable degradation — never silent).
 *
 * Strategy: captured-tools.ts records each tool the production
 * registerPipelineTools wires, then we invoke start_pipeline N+1
 * times. The semaphore counts NON-complete runs; start_pipeline's first step is
 * "banner" (in flight), so each successful call consumes one slot. The cap is
 * set via PRD_MAX_CONCURRENT_RUNS so the test is deterministic and small.
 *
 * No limit applies unless the operator sets one: run-semaphore-default-cap.test.ts.
 */
import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { capturePipelineTools, type CapturedTool } from "./captured-tools.js";

const CAP = 3;

let tools: Map<string, CapturedTool>;

beforeAll(async () => {
  tools = await capturePipelineTools();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function parse(res: { content: Array<{ text: string }> }): Record<string, unknown> {
  return JSON.parse(res.content[0].text);
}

describe("global run semaphore — start_pipeline", () => {
  it("admits up to the cap, then rejects with a structured retryable error", async () => {
    const start = tools.get("start_pipeline")!.handler;
    vi.stubEnv("PRD_MAX_CONCURRENT_RUNS", String(CAP));

    // Fill the semaphore: CAP successful starts, each an in-flight run.
    for (let i = 0; i < CAP; i += 1) {
      const res = await start({
        feature_description: `feature ${i}`,
        skip_preflight: true,
      });
      expect(res.isError).toBeFalsy();
      const body = parse(res);
      expect(body.run_id).toBeDefined();
      expect(body.current_step).not.toBe("complete"); // in flight → holds a slot
    }

    // CAP+1: rejected, not hung, with the observable counters.
    const rejected = await start({
      feature_description: "overflow",
      skip_preflight: true,
    });
    expect(rejected.isError).toBe(true);
    const body = parse(rejected);
    expect(body.error).toBe("run_capacity_exceeded");
    expect(body.retryable).toBe(true);
    expect(body.in_flight).toBe(CAP);
    expect(body.max_concurrent_runs).toBe(CAP);
    expect(typeof body.message).toBe("string");
    expect(body.message).toBe(
      `pipeline run capacity reached: ${CAP}/${CAP} runs in flight, the limit the operator set. ` +
        "Retry after an in-flight run completes (current_step:'complete') or has been idle for 30 minutes, " +
        "or raise PRD_MAX_CONCURRENT_RUNS.",
    );
  });

  it.each(["0", "-1", "+3", "3.5", "03", " 3", "3 ", "many"])("refuses to guess what a limit of %j means", async (value) => {
    vi.stubEnv("PRD_MAX_CONCURRENT_RUNS", value);
    const refused = await tools.get("start_pipeline")!.handler({ feature_description: "f", skip_preflight: true });
    expect(refused.isError).toBe(true);
    expect(parse(refused)).toEqual({
      error: "run_limit_invalid",
      message: "PRD_MAX_CONCURRENT_RUNS must be a positive whole number, or be left unset for no limit.",
      retryable: false,
    });
  });
});
