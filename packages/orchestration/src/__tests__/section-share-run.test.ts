/**
 * The size of a hosted Define is bounded while it is drafted, never found too
 * large once every draft is paid for: a drafter that fills each share it is
 * told is reviewed to the end (full-share-fixture.ts).
 */
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { describe, expect, it, vi } from "vitest";
import { step, type NextAction } from "../index.js";
import { reviewChars } from "../section-share.js";
import { scopeReviewChars } from "../semantic-review.js";
import { MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import { MAX_SCOPE_REVIEW_ATTEMPTS } from "../types/state/verification-plan.js";
import { answer, batches, drafter, drive, hostedState, isBatch, JUDGES, passing, reviewer, type Batch } from "./hosted-define-fixture.js";
import { chars, grounding, head, id, largest, manyLines, policySkills, sent, toldShare } from "./full-share-fixture.js";
import { selfCheckState } from "./verify-budget-fixture.js";

// Every case computes, in this process, and waits for nothing outside it: Vitest's default of 5 s cannot end one and
// would only read how fast the host is.
vi.setConfig({ testTimeout: 0 });

const POLICIES = ["dates"];
const policy_skills = policySkills([{ name: "dates", text: "Use ISO 8601. ".repeat(20) }]);
const define_grounding_v1 = grounding(20);

/** The whole share in one line: the section's one claim repeats all of it as its text and as its evidence. */
function oneLine(section: string, share: number): string {
  const [start, end] = section === "acceptance_criteria" ? ["- AC-001: [policy:dates] ", " (FR-001)."]
    : [section === "testing" ? "Replay AC-001. " : head(section, POLICIES), ""];
  return start + "a".repeat(share - chars(start + end)) + end;
}

describe("a hosted Define drafted at the full share of each section", () => {
  it.each<["tiny" | "standard", string, typeof manyLines]>([
    ["tiny", "many short claims", manyLines], ["standard", "many short claims", manyLines],
    // Short of its share by more than the fields around the scope review's prompt: only the judges' batch would not fit.
    ["tiny", "many short claims, 300 characters short", (section, share, at) => manyLines(section, share - 300, at, POLICIES)],
    ["tiny", "one claim that takes its whole section", oneLine], ["standard", "one claim that takes its whole section", oneLine],
  ])("is reviewed to the end, every action within one model action: a %s run, %s", (size, _name, fill) => {
    const shares: number[] = [];
    const { action, actions, state } = drive(hostedState({ policy_skills, define_grounding_v1 }, size), {
      draft: (section, at, prompt) => {
        shares.push(toldShare(prompt));
        return fill(section, shares.at(-1)!, at, POLICIES);
      },
    });
    expect(action.kind).toBe("done");
    expect(state.sections.map(({ status, attempt }) => [status, attempt])).toEqual(state.sections.map(() => ["passed", 1]));
    expect(shares.every((share) => share > 1_000)).toBe(true);
    expect(Math.max(...sent(actions).map(largest))).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
    expect(batches(actions, "self_check_scope_")).toHaveLength(1);
    // Every claim is judged once by each of its judges, however its judge's batch was split.
    const [judges, ...more] = batches(actions, JUDGES);
    expect(more).toEqual([]);
    const asked = judges!.invocations.flatMap(({ prompt, subagent_type }) => claimIdsInJudgePrompt(prompt).map((claim) => `${subagent_type} ${claim}`));
    expect(new Set(asked).size).toBe(asked.length);
    expect(state.pending_completion!.verification!.judge_verdicts!.filter(({ judge }) => judge.kind !== "rule")).toHaveLength(asked.length);
  });
});

describe("the room of the scope review", () => {
  it("is measured on the action it sends, its route included, under the longest id of a later attempt", () => {
    const { state, action } = drive(hostedState({ policy_skills, define_grounding_v1 }), {}, isBatch("self_check_scope_"));
    expect(isBatch("self_check_scope_")(action)).toBe(true);
    expect(scopeReviewChars(state)).toBe(JSON.stringify(action).length + 2 * `_retry_${MAX_SCOPE_REVIEW_ATTEMPTS - 1}`.length);
  });
});

describe("a judge's batch that would exceed one model action", () => {
  /** A tiny document whose claims take several times the room one action leaves them. */
  const wide = () => drive(hostedState(), { draft: (section, at, prompt) => manyLines(section, toldShare(prompt), at, POLICIES) }, isBatch(JUDGES));
  const byJudge = (action: NextAction) => (action as Batch).invocations.map(({ subagent_type, prompt }) => [subagent_type, claimIdsInJudgePrompt(prompt)] as const);

  it("is split into invocations of that judge, each as full as it can be, its claims in order", () => {
    const { state, action } = wide();
    const split = byJudge(action);
    const criteria = split.filter(([, claims]) => claims[0]!.startsWith("AC-"));
    expect(criteria.length).toBeGreaterThan(1);
    expect(new Set(criteria.map(([judge]) => judge)).size).toBe(1);
    expect(criteria.flatMap(([, claims]) => claims)).toEqual(state.sections[2]!.content!.split("\n").map((_, n) => id("AC", n + 1)));
    // Each but the last of its judge is full: one claim more, some 400 characters, would not have fitted.
    const { invocations, ...batch } = action as Batch;
    const full = invocations.filter((_, n) => split[n + 1]?.[0] === split[n]![0]).map((invocation) => largest({ ...batch, invocations: [invocation] }));
    expect(full.length).toBeGreaterThan(0);
    expect(Math.min(...full)).toBeGreaterThan(MODEL_ACTION_MAX_CHARS - 1_000);
  });

  it("is split at the first character too many, and only in a planning run", () => {
    const planning_request = { step: "delivery", drafter, reviewer, verdict_cap: 20 };
    const asked = (padding: number, planned: boolean) => {
      const state = selfCheckState(2, false, planned ? { planning_request } : {});
      const [requirements] = state.sections;
      const content = `${requirements!.content}\n\n\n\n${"a".repeat(padding)}`;
      const { action } = step({ state: { ...state, sections: [{ ...requirements!, content }] } });
      return { size: largest(action as Batch), claims: byJudge(action).map(([, claims]) => claims) };
    };
    const room = MODEL_ACTION_MAX_CHARS - asked(0, true).size;
    expect(asked(room, true)).toEqual({ size: MODEL_ACTION_MAX_CHARS, claims: [["FR-001", "FR-002"]] });
    expect(asked(room + 1, true).claims).toEqual([["FR-001"], ["FR-002"]]);
    expect(asked(MODEL_ACTION_MAX_CHARS, false).claims).toEqual([["FR-001", "FR-002"]]);
  });

  it("is asked again for the one invocation that stayed unread", () => {
    const { state, action } = wide();
    const lost = (action as Batch).invocations.at(-1)!;
    const out = step({ state, dispatched: action, result: answer(action as Batch, (invocation) => invocation === lost ? "?" : passing(invocation)) });
    expect(byJudge(out.action)).toEqual([[lost.subagent_type, claimIdsInJudgePrompt(lost.prompt)]]);
    expect((out.action as Batch).invocations[0]!.prompt).toBe(lost.prompt);
  });

  it("is read whole when an earlier version asked it whole", () => {
    const { state, action } = wide();
    const { fitted: _split, ...earlier } = state.verification_plan!;
    const before = { ...state, verification_plan: earlier };
    const whole = step({ state: before }).action as Batch;
    expect(whole.batch_id).toBe((action as Batch).batch_id);
    expect(new Set(byJudge(whole).map(([judge]) => judge)).size).toBe(whole.invocations.length);
    const read = step({ state: before, dispatched: whole, result: answer(whole, passing) });
    expect(read.action.kind).not.toBe("failed");
    expect(read.state.pending_completion!.verification!.judge_verdicts!.every(({ verdict, model }) => verdict === "PASS" && model === reviewer.model)).toBe(true);
  });
});

describe("reviewChars", () => {
  // The prompt carries the evidence as prompt data: "<", U+2028 and U+2029 are escaped as \uXXXX, then once more.
  it.each([["", 0], ["x", 1], ["\n", 3], ["\"", 4], ["\\", 4], ["é", 1], ["<", 7], ["\u2028", 7], ["\u2029", 7], [">", 1]] as const)("counts %j as %i", (text, chars) => {
    expect(reviewChars(text)).toBe(chars);
  });

  it("adds up over a document", () => {
    expect(reviewChars("a \"b\"\nc\\")).toBe(reviewChars("a ") + 2 * reviewChars("\"") + reviewChars("b") + reviewChars("\n") +
      reviewChars("c") + reviewChars("\\"));
  });
});
