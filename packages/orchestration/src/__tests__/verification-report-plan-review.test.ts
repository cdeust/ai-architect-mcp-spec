/**
 * The Independent Plan Review section of the verification report names the
 * attempts sent back to the drafter only when there were some: a review
 * without an earlier attempt goes straight on to the next section.
 */
import { expect, it } from "vitest";
import { newPipelineState, type PipelineState } from "../index.js";
import { buildVerificationReportFile } from "../handlers/verification-report.js";
import { PLAN_RECORD_UNBOUND } from "../reviewed-plan.js";

const run_id = "run_report";
const route = { provider: "anthropic", model: "claude-opus-5-5" } as const;

function reportState(): PipelineState {
  return {
    ...newPipelineState({ run_id, feature_description: "report", skip_preflight: true,
      planning_request: { step: "delivery", drafter: route, reviewer: { ...route, model: "claude-sonnet-5" }, verdict_cap: 20 } }),
    written_files: [`prd-output/${run_id}/01-prd.md`],
    // A record without a Define it is bound to is reported unbound, with no attempt sent back.
    planning: { input_sha256: "a".repeat(64) },
    pending_completion: { summary: "Self-check complete.", artifacts: [], outcome: { status: "passed", reasons: [] } },
  };
}

it("names no earlier attempt when the drafter was never sent back", () => {
  const report = buildVerificationReportFile(reportState())!.content();
  expect(report).toContain(`## Independent Plan Review\n\n- ${PLAN_RECORD_UNBOUND}\n\n## Section Statuses & Violations`);
  expect(report).not.toContain("Earlier attempts");
});
