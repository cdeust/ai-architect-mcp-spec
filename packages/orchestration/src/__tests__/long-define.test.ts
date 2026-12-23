/**
 * A Define of any length is judged in full and drafted again while its
 * reviews find something new. Until 2026-12-23 each section was held to a
 * share of one model action and a run ended after two revisions, so a request
 * that needed more could not be served.
 */
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { describe, expect, it, vi } from "vitest";
import { judgeIndex, planJudges, planPanelBudget, verifyAction } from "../handlers/self-check-dispatch.js";
import { judgeSlots } from "../handlers/self-check-verdicts.js";
import { DEFAULT_VERIFY_BUDGET, reduceJudgeRequests } from "../handlers/self-check-verify-budget.js";
import { step, type NextAction, type PipelineState } from "../index.js";
import { plannedSections } from "../section-plan.js";
import { MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import { answer, batches, DRAFT, drafter, drive, hostedState, isBatch, JUDGES, pass, passing, reviewer, type Batch } from "./hosted-define-fixture.js";
import { grounding, id, largest, manyClaims, POLICY_TEXT, policySkills, revisionOf } from "./long-define-fixture.js";
import { selfCheckState } from "./verify-budget-fixture.js";

// A case drives a whole run in this process; its count of turns bounds it (hosted-define-fixture.ts), not a duration.
vi.setConfig({ testTimeout: 0 });

const POLICIES = ["policy-0", "policy-1"];
const policy_skills = policySkills(POLICIES.map((name) => ({ name, text: POLICY_TEXT })));
const byJudge = (action: NextAction) => (action as Batch).invocations.map(({ subagent_type, prompt }) => [subagent_type, claimIdsInJudgePrompt(prompt)] as const);
/** A Define of `count` requirements and as many criteria, up to its judges. */
const judged = (count: number) => drive(hostedState(), { draft: (section, state) => manyClaims(section, count, state, POLICIES) }, isBatch(JUDGES));

describe("a hosted Define whose claims take many model actions", () => {
  it("is drafted as long as its drafter writes it, and each of its two thousand claims is judged once", () => {
    const { state, action, actions } = drive(hostedState({ policy_skills, define_grounding_v1: grounding(500) }),
      { draft: (section, at) => manyClaims(section, 1_000, at, POLICIES) });
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(state.sections.map(({ status, attempt }) => [status, attempt])).toEqual(state.sections.map(() => ["passed", 1]));
    expect(batches(actions, "self_check_scope_")).toHaveLength(1);
    const [judges, ...more] = batches(actions, JUDGES);
    expect(more).toEqual([]);
    const asked = byJudge(judges!).flatMap(([judge, claims]) => claims.map((claim) => `${judge} ${claim}`));
    expect(new Set(asked).size).toBe(asked.length);
    expect(asked.length).toBe(1_001 + 1_002);
    const verdicts = state.pending_completion!.verification!.judge_verdicts!.filter(({ judge }) => judge.kind !== "rule");
    expect(verdicts.map(({ verdict }) => verdict)).toEqual(asked.map(() => "PASS"));
    // The document is over one page of the server, and its prompt is whole: the host reads it by pages.
    expect(largest(judges!)).toBeGreaterThan(MODEL_ACTION_MAX_CHARS);
  });

  it("costs its judges at most twice its claims and one document for each judge, whatever its length", () => {
    for (const count of [100, 400, 1_600]) {
      const { state, action } = judged(count);
      const { invocations, ...batch } = action as Batch;
      const size = (each: (typeof invocations)[number]) => JSON.stringify({ ...batch, invocations: [each] }).length;
      const document = JSON.stringify(JSON.stringify(state.sections.map(({ content }) => content))).length;
      const claims = invocations.map((each) => size(each) - document);
      const judges = new Set(invocations.map(({ subagent_type }) => subagent_type)).size;
      const spent = invocations.reduce((sum, each) => sum + size(each), 0);
      const room = Math.max(MODEL_ACTION_MAX_CHARS, 2 * Math.min(...invocations.map(size)));
      expect(Math.max(...invocations.map(size)), `${count} claims`).toBeLessThanOrEqual(room);
      expect(spent, `${count} claims`).toBeLessThanOrEqual(2 * claims.reduce((sum, each) => sum + each, 0) + 2 * judges * document);
    }
  });
});

describe("a judge's batch that would exceed one page of the server", () => {
  const COUNT = 300;

  it("is split into invocations of that judge, each as full as it can be, its claims in order", () => {
    const { action } = judged(COUNT);
    const split = byJudge(action);
    const criteria = split.filter(([, claims]) => claims[0]!.startsWith("AC-"));
    expect(criteria.length).toBeGreaterThan(1);
    expect(new Set(criteria.map(([judge]) => judge)).size).toBe(1);
    expect(criteria.flatMap(([, claims]) => claims)).toEqual(Array.from({ length: COUNT + POLICIES.length }, (_, n) => id("AC", n + 1)));
    const { invocations, ...batch } = action as Batch;
    // Each but the last of its judge is full: one claim more, some 400 characters, would not have fitted.
    const full = invocations.filter((_, n) => split[n + 1]?.[0] === split[n]![0]).map((invocation) => largest({ ...batch, invocations: [invocation] }));
    expect(full.length).toBeGreaterThan(0);
    expect(Math.min(...full)).toBeGreaterThan(MODEL_ACTION_MAX_CHARS - 1_000);
    expect(Math.max(...full)).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
  });

  /** A document of two claims and `padding` characters nobody claims, as its judge reads it. */
  const padded = (padding: number, planned: boolean, claims = 2) => {
    const planning_request = { step: "delivery", drafter, reviewer };
    const state = selfCheckState(claims, false, planned ? { planning_request } : {});
    const [requirements] = state.sections;
    const content = `${requirements!.content}\n\n\n\n${"a".repeat(padding)}`;
    const { state: asked, action } = step({ state: { ...state, sections: [{ ...requirements!, content }] } });
    return { asked, read: { size: largest(action as Batch), claims: byJudge(action).map(([, each]) => each) } };
  };

  it("holds the claims that fit beside a document over half a page, and as many characters of claims as of document", () => {
    const room = MODEL_ACTION_MAX_CHARS - padded(0, true).read.size;
    expect(padded(room, true).read).toEqual({ size: MODEL_ACTION_MAX_CHARS, claims: [["FR-001", "FR-002"]] });
    // Longer than a page with its first claim, a document is not embedded once more for each claim.
    expect(padded(10 * MODEL_ACTION_MAX_CHARS, true, 1_000).read.claims).toHaveLength(1);
    expect(padded(MODEL_ACTION_MAX_CHARS, false).read.claims).toEqual([["FR-001", "FR-002"]]);
  });

  it("holds as many characters of claims as of document, to the last one", () => {
    const COUNT = 1_000;
    const { asked: state } = padded(1, true, COUNT);
    const config = planPanelBudget(state, DEFAULT_VERIFY_BUDGET);
    const entries = judgeIndex(state, state.verification_plan!, judgeSlots(reduceJudgeRequests(planJudges(state).judge_requests, config), config), config);
    const size = (count: number) => largest(verifyAction(entries.slice(0, count).map((entry) => ({ ...entry, invocation_id: entries[0]!.invocation_id })),
      config, state.planning_request, state.verification_plan!.batch_id));
    // A character that nobody claims is once in the invocation of every claim, and once in that of the first alone.
    const more = size(COUNT) - 2 * size(1);
    expect(size(COUNT) + more).toBeGreaterThan(MODEL_ACTION_MAX_CHARS);
    expect(padded(1 + more, true, COUNT).read).toMatchObject({ size: 2 * (size(1) + more), claims: { length: 1 } });
    expect(padded(more, true, COUNT).read.claims.map(({ length }) => length)).toEqual([COUNT - 1, 1]);
  });

  it("fills one page to its last character before it opens another invocation", () => {
    /** Two claims, the second of `length` characters, and `rest` characters nobody claims. */
    const judges = (length: number, rest: number) => {
      const state = selfCheckState(2, false, { planning_request: { step: "delivery", drafter, reviewer } });
      const [requirements] = state.sections;
      const { action } = step({ state: { ...state, sections: [{ ...requirements!, content: `${requirements!.content} ${"a".repeat(length)}\n\n\n\n${"b".repeat(rest)}` }] } });
      return { size: largest(action as Batch), claims: byJudge(action).map(([, each]) => each) };
    };
    // Each character of the claim is in the document and in the claims read beside it, one nobody claims in the document alone.
    const short = judges(1_000, 1).size;
    const each = (judges(2_000, 1).size - short) / 1_000;
    const room = MODEL_ACTION_MAX_CHARS - short;
    const [length, rest] = [1_000 + Math.floor(room / each), 1 + room % each];
    expect(judges(length, rest)).toEqual({ size: MODEL_ACTION_MAX_CHARS, claims: [["FR-001", "FR-002"]] });
    expect(judges(length, rest + 1).claims).toEqual([["FR-001"], ["FR-002"]]);
  });

  it("is asked again for the one invocation that stayed unread", () => {
    const { state, action } = judged(COUNT);
    const lost = (action as Batch).invocations.at(-1)!;
    const out = step({ state, dispatched: action, result: answer(action as Batch, (invocation) => invocation === lost ? "?" : passing(invocation)) });
    expect(byJudge(out.action)).toEqual([[lost.subagent_type, claimIdsInJudgePrompt(lost.prompt)]]);
    expect((out.action as Batch).invocations[0]!.prompt).toBe(lost.prompt);
  });

  it("is read whole when an earlier version asked it whole", () => {
    const { state, action } = judged(COUNT);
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

type Size = "tiny" | "standard";
const REASON = "r".repeat(2_000);

/** `text` with each line the last review refused made longer, every other line as it was. */
function repaired(text: string, state: PipelineState): string {
  const refused = new Set(state.define_revision!.rounds.at(-1)!.findings.flatMap(({ spans }) => spans.map(({ span }) => span)));
  return text.split("\n").map((line) => refused.has(line) ? line.replace(" (FR-", ", and the call says so (FR-") : line).join("\n");
}

/**
 * A run of `count` requirements whose judges refuse, in the round of its
 * place, each criterion of `refused`. `careless` is the first draft of each
 * revised section with claims, from the texts the review accepted and refused.
 */
function revised(size: Size, count: number, refused: ReadonlyArray<(claim: string) => boolean>, careless?: (accepted: string[], refused: string[]) => string) {
  const drafts = new Map<string, string>();
  const prompts: string[] = [];
  const run = drive(hostedState({ policy_skills, define_grounding_v1: grounding(32) }, size), {
    draft: (section, state, prompt) => {
      const round = state.define_revision?.rounds.length ?? 0;
      if (round > 0) prompts.push(prompt);
      const { frozen = [], refused: back = [] } = round > 0 ? revisionOf(prompt) : {};
      if (careless && frozen.length > 0 && !prompt.includes("<previous_attempt_failed")) return careless(frozen, back);
      const text = round === 0 ? manyClaims(section, count, state, POLICIES) : repaired(drafts.get(section)!, state);
      drafts.set(section, text);
      return text;
    },
    judge: ({ prompt }, round) => JSON.stringify(claimIdsInJudgePrompt(prompt)
      .map((claim) => refused[round]?.(claim) ? { ...pass(claim), verdict: "FAIL", rationale: REASON } : pass(claim))),
  });
  return { ...run, prompts };
}

/** The criteria numbered from `first`, `count` of them. */
const criteria = (first: number, count: number) => {
  const claims = new Set(Array.from({ length: count }, (_, n) => id("AC", first + n)));
  return (claim: string) => claims.has(claim);
};

describe("a hosted Define refused round after round, each time for something else", () => {
  it.each<[Size, number, number]>([["tiny", 6, 1], ["tiny", 6, 40], ["standard", 6, 12], ["tiny", 25, 1]])(
    "is drafted again each time, and passes: a %s run, %i rounds of %i refusals", (size, rounds, count) => {
      const refusals = Array.from({ length: rounds }, (_, round) => criteria(POLICIES.length + 1 + round * count, count));
      const { state, action, actions, prompts } = revised(size, 300, refusals);
      expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
      const sections = plannedSections("feature", size);
      expect(batches(actions, DRAFT)).toHaveLength((rounds + 1) * sections.length);
      expect(state.define_revision!.rounds.map(({ findings }) => findings.length)).toEqual(refusals.map(() => count));
      // The drafter of the criteria and those of the sections before them read every finding, each whole.
      expect(prompts).toHaveLength(rounds * sections.length);
      const read = prompts.map((prompt) => revisionOf(prompt).findings).filter((findings) => findings.length > 0);
      expect(read.map((findings) => findings.map(({ subject }) => subject)))
        .toEqual(refusals.flatMap((_, round) => Array(sections.indexOf("acceptance_criteria") + 1)
          .fill(Array.from({ length: count }, (__, n) => id("AC", POLICIES.length + 1 + round * count + n)))));
      expect(read.flat().every(({ verdicts }) => verdicts.length > 0 && verdicts.every(({ reason }) => reason === REASON))).toBe(true);
    });

  it("ends when a round refuses again what a round before it refused, and nothing else", () => {
    const { state, action, actions } = revised("tiny", 20, [criteria(3, 1), criteria(4, 1), criteria(3, 1), criteria(5, 1)]);
    expect(action).toMatchObject({ kind: "done", outcome: { status: "needs_attention" } });
    expect(state.define_revision!.rounds.map(({ findings }) => findings.map(({ subject }) => subject))).toEqual([["AC-003"], ["AC-004"], ["AC-003"]]);
    expect(batches(actions, JUDGES)).toHaveLength(3);
  });
});

describe("a revision whose first draft keeps nothing the review accepted", () => {
  it.each<Size>(["tiny", "standard"])("is asked again for that draft, and passes: a %s run", (size) => {
    const { state, action, prompts } = revised(size, 100, [criteria(3, 12), criteria(15, 12)], (_, back) => ["Rewritten.", ...back].join("\n"));
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(state.define_revision!.rounds).toHaveLength(2);
    // The retry is told each accepted span it lost, and each refused one it brought back, by its number; their texts are in the prompt once.
    const again = prompts.filter((prompt) => prompt.includes("<previous_attempt_failed"));
    expect(again.length).toBeGreaterThanOrEqual(4);
    for (const prompt of again) {
      const { frozen, refused } = revisionOf(prompt);
      const told = prompt.slice(prompt.indexOf("<previous_attempt_failed"));
      const all = (spans: string[]) => spans.map((_, at) => at + 1).join(", ");
      expect(told).toContain(`these items of \\"frozen\\" must stay verbatim: ${all(frozen)}"`);
      if (refused.length > 0) expect(told).toContain(`these items of \\"refused\\" must change or go: ${all(refused)}"`);
      expect([...frozen, ...refused].filter((span) => told.includes(JSON.stringify(span).slice(1, -1)))).toEqual([]);
    }
  });

  // source: run_mxsas2x9_3116kp (#485), a coverage table after the criteria.
  it("is asked again when a table defines every item a second time", () => {
    const { action, prompts } = revised("standard", 100, [criteria(3, 22)], (accepted, back) => [...accepted, ...back, "", "| AC | FR |", "|---|---|",
      ...[...accepted, ...back].flatMap((line) => /(?:AC|FR)-\d+/.exec(line)?.slice(0, 1) ?? []).map((name) => `| ${name} | FR-001 |`)].join("\n"));
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(prompts.filter((prompt) => prompt.includes("[define_projection] acceptance: Define identifiers must be unique: AC-"))).toHaveLength(1);
  });

  it("is asked again when it lost the reference of every criterion", () => {
    const { action, prompts } = revised("tiny", 200, [criteria(3, 1)],
      (accepted, back) => [...accepted, ...back].sort().map((line) => line.replace(/ \(FR-\d+\)\.$/, ", as required.")).join("\n"));
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    const again = prompts.filter((prompt) => prompt.includes("names no requirement; end the criterion with a reference"));
    expect(again).toHaveLength(1);
    // One violation lists every criterion, then every requirement left without one.
    const named = (kind: string, count: number) => Array.from({ length: count }, (_, n) => id(kind, n + 1)).join(", ");
    expect(again[0]).toContain(`[define_projection] acceptance ${named("AC", 202)} requirement_ids: names no requirement`);
    expect(again[0]).toContain(`These requirements have no acceptance criterion: ${named("FR", 201)}`);
  });
});
