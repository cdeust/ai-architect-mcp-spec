import { describe, expect, it } from "vitest";
import type { SectionType } from "@prd-gen/core";
import { NextActionSchema, newPipelineState, type PipelineState } from "@prd-gen/orchestration";
import { extractSectionKpis, parseSummaryKpis } from "../state-kpis.js";

type Status = PipelineState["sections"][number]["status"];

function stateWith(...sections: ReadonlyArray<readonly [SectionType, Status, number]>): PipelineState {
  return {
    ...newPipelineState({ run_id: "state_kpis", feature_description: "what a KPI reads" }),
    sections: sections.map(([section_type, status, attempt]) => ({ section_type, status, attempt, violation_count: 0, last_violations: [] })),
  };
}

describe("what a KPI reads in the sections of a run", () => {
  it("counts those that passed and names those that failed, over all of them", () => {
    const state = stateWith(["overview", "passed", 1], ["goals", "failed", 3], ["requirements", "passed", 2], ["user_stories", "generating", 2], ["testing", "failed", 4]);
    expect(extractSectionKpis(state)).toEqual({ pass_rate: 2 / 5, fail_count: 2, fail_ids: ["goals", "testing"], mean_attempts: 12 / 5 });
  });

  it("leaves the tickets out, whatever became of them", () => {
    expect(extractSectionKpis(stateWith(["overview", "passed", 1], ["jira_tickets", "failed", 5]))).toEqual({ pass_rate: 1, fail_count: 0, fail_ids: [], mean_attempts: 1 });
  });

  it("gives 0, and no value that is not a number, when no section was planned", () => {
    expect(extractSectionKpis(stateWith())).toEqual({ pass_rate: 0, fail_count: 0, fail_ids: [], mean_attempts: 0 });
  });
});

describe("what a KPI reads in the last action of a run", () => {
  const doneWith = (verification?: object) => NextActionSchema.parse({ kind: "done", summary: "the end", artifacts: [], ...(verification && { verification }) });
  const verdicts = (counts: object) => ({ PASS: 0, "SPEC-COMPLETE": 0, "NEEDS-RUNTIME": 0, INCONCLUSIVE: 0, FAIL: 0, ...counts });

  it("gives the claims that were judged, and the share of them that passed", () => {
    expect(parseSummaryKpis(doneWith({ claims_evaluated: 8, distribution: verdicts({ PASS: 6, FAIL: 2 }), distribution_suspicious: false }))).toEqual({ claims_evaluated: 8, distribution_pass_rate: 0.75 });
  });

  it("gives 0 when no claim was judged, or when the run has no verification", () => {
    const none = { claims_evaluated: 0, distribution_pass_rate: 0 };
    expect(parseSummaryKpis(doneWith({ claims_evaluated: 0, distribution: verdicts({}), distribution_suspicious: false }))).toEqual(none);
    expect(parseSummaryKpis(doneWith())).toEqual(none);
    expect(parseSummaryKpis(NextActionSchema.parse({ kind: "failed", reason: "stopped", step: "self_check" }))).toEqual(none);
  });
});
