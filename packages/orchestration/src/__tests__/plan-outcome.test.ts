import { expect, it } from "vitest";
import { planReviewReasons, withPlanReview } from "../plan-outcome.js";

const input_sha256 = "a".repeat(64);
const passed = { status: "passed" as const, reasons: [] };

it("has no reason without a review, or while the review is in progress", () => {
  expect(planReviewReasons(undefined)).toEqual([]);
  expect(planReviewReasons({ input_sha256 })).toEqual([]);
  expect(withPlanReview(passed, { input_sha256 })).toBe(passed);
  expect(withPlanReview(undefined, undefined)).toBeUndefined();
});

it("reports the review's error before any verdict", () => {
  const verdict = { plan_sha256: input_sha256, status: "clear" as const, findings: [] };
  expect(planReviewReasons({ input_sha256, verdict, error: "plan_review: refused" })).toEqual(["plan_review: refused"]);
});

it("appends the review's reasons after Define's, with or without a Define outcome", () => {
  const planning = { input_sha256, error: "plan_review: refused" };
  expect(withPlanReview(undefined, planning)).toEqual({ status: "needs_attention", reasons: ["plan_review: refused"] });
  expect(withPlanReview({ status: "needs_attention", reasons: ["Define."] }, planning))
    .toEqual({ status: "needs_attention", reasons: ["Define.", "plan_review: refused"] });
});
