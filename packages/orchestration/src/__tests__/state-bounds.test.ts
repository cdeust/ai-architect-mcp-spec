/**
 * What a run keeps: every clarification, every error, in lockstep with its
 * kind. Until 2026-12-23 a run ended at its fifty-first clarification and
 * dropped its oldest errors past fifty.
 */
import { describe, expect, it } from "vitest";
import {
  PipelineStateSchema,
  newPipelineState,
  appendError,
  type PipelineState,
} from "../index.js";
import { QualityScoreRecordSchema, ReliabilityObservationRecordSchema } from "../types/state/run-records.js";

function freshState(): PipelineState {
  return newPipelineState({
    run_id: "run_test",
    feature_description: "x",
    skip_preflight: true,
  });
}

describe("PipelineState", () => {
  it("holds a thousand clarifications", () => {
    const clarifications = Array.from({ length: 1_000 }, (_, i) => ({ round: i + 1, question: "q", asked_at: "2026-06-10T00:00:00.000Z" }));
    expect(PipelineStateSchema.parse({ ...freshState(), clarifications }).clarifications).toEqual(clarifications);
  });

  it("holds a thousand errors, each with its kind, in their order", () => {
    const long = "x".repeat(200_000);
    let state = freshState();
    const kinds = ["section_failure", "structural", "upstream_failure"] as const;
    for (let i = 0; i < 1_000; i++) state = appendError(state, `error ${i}`, kinds[i % 3]!);
    const parsed = PipelineStateSchema.parse(appendError(state, long, "section_failure"));
    expect(parsed.errors).toEqual([...Array.from({ length: 1_000 }, (_, i) => `error ${i}`), long]);
    expect(parsed.error_kinds).toEqual([...Array.from({ length: 1_000 }, (_, i) => kinds[i % 3]), "section_failure"]);
  });

  it("holds neither before the first of them", () => {
    const { clarifications: _asked, errors: _errors, error_kinds: _kinds, ...started } = freshState();
    expect(PipelineStateSchema.parse(started)).toMatchObject({ clarifications: [], errors: [], error_kinds: [] });
  });
});

describe("run records", () => {
  it("keep a quality score within [0, 1] and every field", () => {
    const score = { prd_context: "feature", rules_checked: 4, rules_passed: 3, critical_violations: 0, total_score: 0.5 };
    expect(QualityScoreRecordSchema.parse(score)).toEqual(score);
    for (const total_score of [0, 1]) expect(QualityScoreRecordSchema.safeParse({ ...score, total_score }).success).toBe(true);
    for (const total_score of [-0.1, 1.1]) expect(QualityScoreRecordSchema.safeParse({ ...score, total_score }).success).toBe(false);
  });

  it("keep every field of a reliability observation", () => {
    const observation = {
      claim_id: "FR-001", judge: { kind: "genius", name: "dijkstra" }, claim_type: "correctness",
      ground_truth_is_fail: false, judge_was_correct: true,
    };
    const parsed = ReliabilityObservationRecordSchema.safeParse(observation);
    expect(parsed.error?.issues ?? []).toEqual([]);
    expect(parsed.data).toEqual(observation);
  });

  it("name the lockstep invariant of errors[]", () => {
    expect(PipelineStateSchema.safeParse({ ...freshState(), errors: ["x"], error_kinds: [] }).error?.issues).toMatchObject([
      { path: ["error_kinds"], message: expect.stringContaining("errors[] and error_kinds[] must have the same length") },
    ]);
  });
});

it("keeps the whole detail of a failed Jira answer", () => {
  const jira_result = { status: "failed", cause: "invalid", detail: "x".repeat(200_000) };
  expect(PipelineStateSchema.parse({ ...freshState(), jira_result }).jira_result).toEqual(jira_result);
});
