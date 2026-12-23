/** A handler that emits a message and leaves the run where it was fails the run by name: step() never hangs on it. */
import { expect, it, vi } from "vitest";
import { isTerminalRun, newPipelineState, step, type PipelineState } from "../index.js";

vi.mock("../handlers/banner.js", () => ({
  handleBanner: ({ state }: { state: PipelineState }) => ({ state, action: { kind: "emit_message", message: "again" } }),
}));

it("calls a handler once at each position of the run, then fails the run and records why", () => {
  const { state, action, messages } = step({ state: newPipelineState({ run_id: "run_loop", feature_description: "x" }) });
  const reason = "Handler loop on step 'banner': it emitted a message and did not advance the run.";
  expect(action).toEqual({ kind: "failed", reason, step: "banner" });
  expect(messages).toEqual([{ text: "again", level: "info" }]);
  expect([state.current_step, state.errors, state.error_kinds]).toEqual(["banner", [`[runner] ${reason}`], ["structural"]]);
  expect(isTerminalRun(state)).toBe(false);
  expect(isTerminalRun({ current_step: "complete" })).toBe(true);
});
