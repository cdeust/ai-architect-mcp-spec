/**
 * The size of a hosted Define is bounded while it is drafted, never found too
 * large once every draft is paid for: a drafter that fills each share it is
 * told is reviewed to the end. The host reads the share from the prompt, as a
 * model does.
 */
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { describe, expect, it } from "vitest";
import { step, type NextAction, type PipelineState } from "../index.js";
import { scopeReviewChars } from "../semantic-review.js";
import { MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import { MAX_SCOPE_REVIEW_ATTEMPTS } from "../types/state/verification-plan.js";
import { answer, batches, drafter, drive, hostedState, isBatch, JUDGES, passing, reviewer, type Batch } from "./hosted-define-fixture.js";
import { selfCheckState } from "./verify-budget-fixture.js";

const policy_skills = {
  target_sha256: "0123456789abcdef".repeat(4), commit: "0123456789".repeat(4), skills: [{ name: "dates", text: "Use ISO 8601. ".repeat(20) }],
};
const define_grounding_v1 = {
  commit: "a".repeat(40), tree: "b".repeat(40), producer: { version: "0.15.0", binary_sha256: "c".repeat(64) },
  graph_stats: { nodes: 40, edges: 1, communities: 1, processes: 0 },
  matched_symbols: Array.from({ length: 20 }, (_, i) => ({ qualified_name: `src/reader.ts::read<${i}>`, file_path: "src/reader.ts", match_mode: "exact_name" as const })),
};

/** A text's characters inside a JSON string of a prompt, itself inside the JSON of an action. */
const chars = (text: string) => JSON.stringify(JSON.stringify(text).replaceAll("<", "\\u003c")).length - JSON.stringify('""').length;
const toldShare = (prompt: string) => Number(/This section may take at most (-?\d+) characters/.exec(prompt)![1]);
const largest = (action: Batch) => Math.max(...action.invocations.map((invocation) => JSON.stringify({ ...action, invocations: [invocation] }).length));

const id = (kind: string, n: number) => `${kind}-${String(n).padStart(3, "0")}`;
const POLICY = "[policy:dates] ";
const HEAD: Readonly<Record<string, string>> = {
  requirements: "- FR-001: Map entries add their keys.", acceptance_criteria: `- AC-001: ${POLICY}a truthy entry adds its key (FR-001).`,
  technical_specification: "A hexagonal core.",
};
/** `head`, then as many short lines as `share` holds: many short claims in the requirements and the criteria. */
function manyLines(section: string, share: number, state: PipelineState): string {
  const requirements = state.sections.find(({ section_type }) => section_type === "requirements")?.content?.split("\n").length ?? 1;
  let text = HEAD[section] ?? "Plain text of the section.";
  for (let n = 2; ; n += 1) {
    const line = section === "requirements" ? `\n- ${id("FR", n)}: Map entries add keys number ${n} to the list of classes the call returns.`
      : section === "acceptance_criteria" ? `\n- ${id("AC", n)}: it adds the key (${id("FR", n <= requirements ? n : 1)}).`
        : "\nPlain sentence that says one more thing about the change.";
    if (chars(text + line) > share) return text;
    text += line;
  }
}
/** The whole share in one line: the section's one claim repeats all of it as its text and as its evidence. */
function oneLine(section: string, share: number): string {
  const [start, end] = section === "acceptance_criteria" ? [`- AC-001: ${POLICY}`, " (FR-001)."] : [HEAD[section] ?? "", ""];
  return start + "a".repeat(share - chars(start + end)) + end;
}

describe("a hosted Define drafted at the full share of each section", () => {
  it.each<["tiny" | "standard", string, typeof manyLines]>([
    ["tiny", "many short claims", manyLines], ["standard", "many short claims", manyLines],
    // Short of its share by more than the fields around the scope review's prompt: only the judges' batch would not fit.
    ["tiny", "many short claims, 300 characters short", (section, share, at) => manyLines(section, share - 300, at)],
    ["tiny", "one claim that takes its whole section", oneLine], ["standard", "one claim that takes its whole section", oneLine],
  ])("is reviewed to the end, every action within one model action: a %s run, %s", (size, _name, fill) => {
    const shares: number[] = [];
    const { action, actions, state } = drive(hostedState({ policy_skills, define_grounding_v1 }, size), {
      draft: (section, at, prompt) => {
        shares.push(toldShare(prompt));
        return fill(section, shares.at(-1)!, at);
      },
    });
    expect(action.kind).toBe("done");
    expect(state.sections.map(({ status, attempt }) => [status, attempt])).toEqual(state.sections.map(() => ["passed", 1]));
    expect(shares.every((share) => share > 1_000)).toBe(true);
    const sent = actions.filter((each): each is Batch => each.kind === "spawn_subagents");
    expect(Math.max(...sent.map(largest))).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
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
  const wide = () => drive(hostedState(), { draft: (section, at, prompt) => manyLines(section, toldShare(prompt), at) }, isBatch(JUDGES));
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
