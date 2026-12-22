/**
 * A refused Define that filled every share it was told is drafted again, twice,
 * without a model action over the size of one: the drafter of a revision reads
 * the sections before its own, the policy, the observations of the code, its
 * refused text with the spans kept and refused, and the findings it answers.
 * When these do not fit, the run stops by name before a draft of the revision
 * is paid for.
 */
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { describe, expect, it } from "vitest";
import type { PipelineState } from "../index.js";
import { HOSTED_REVISIONS } from "../handlers/define-findings.js";
import { plannedSections } from "../section-plan.js";
import { MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import { batches, DRAFT, drive, hostedState, JUDGES, pass } from "./hosted-define-fixture.js";
import { chars, grounding, id, largest, manyLines, policySkills, sent, toldShare } from "./full-share-fixture.js";

type Size = "tiny" | "standard";

/**
 * A repository policy as long as the one of architect-os: 3,958 characters in 153 lines.
 * source: architect-os, .claude/skills/ub-mode/SKILL.md, 2026-12-22.
 */
const POLICY_TEXT = Array.from({ length: 153 }, (_, n) => `- Rule ${id("R", n)}: keep it`).join("\n").padEnd(3_958, ".");
const REASON = "r".repeat(400);

interface Host {
  /** Fields of the planning request to change. */
  readonly planning?: object;
  /** Whether the first draft of each revised section with claims keeps nothing the review accepted, and all it refused. */
  readonly careless?: boolean;
}

/** A run with `policies` such policies, whose judges refuse, in the round of its place, each criterion of `refused`. */
function revised(size: Size, policies: number, refused: ReadonlyArray<(claim: string) => boolean>, { planning = {}, careless = false }: Host = {}) {
  const names = Array.from({ length: policies }, (_, n) => `policy-${n}`);
  const drafts = new Map<string, string>();
  const prompts: string[] = [];
  const run = drive(hostedState({ policy_skills: policySkills(names.map((name) => ({ name, text: POLICY_TEXT }))), define_grounding_v1: grounding(32), ...planning }, size), {
    draft: (section, state, prompt) => {
      const round = state.define_revision?.rounds.length ?? 0;
      if (round > 0) prompts.push(prompt);
      const { frozen = [], refused: back = [] } = round > 0 ? revisionOf(prompt) : {};
      if (careless && frozen.length > 0 && !prompt.includes("<previous_attempt_failed")) return ["Rewritten.", ...back].join("\n");
      const text = round === 0 ? manyLines(section, toldShare(prompt), state, names) : repaired(drafts.get(section)!, state);
      drafts.set(section, text);
      return text;
    },
    judge: ({ prompt }, round) => JSON.stringify(claimIdsInJudgePrompt(prompt)
      .map((claim) => refused[round]?.(claim) ? { ...pass(claim), verdict: "FAIL", rationale: REASON } : pass(claim))),
  });
  return { ...run, prompts };
}

/** `text` with each line the last review refused made longer, every other line as it was. */
function repaired(text: string, state: PipelineState): string {
  const refused = new Set(state.define_revision!.rounds.at(-1)!.findings.flatMap(({ spans }) => spans.map(({ span }) => span)));
  return text.split("\n").map((line) => refused.has(line) ? line.replace(" (FR-", ", and the call says so (FR-") : line).join("\n");
}

/** The data of the revision a drafter reads in its prompt. */
function revisionOf(prompt: string): { previous: string; frozen: string[]; refused: string[]; findings: Array<{ subject: string; verdicts: Array<{ reason: string }> }> } {
  const block = prompt.slice(prompt.indexOf("<revision>\n"), prompt.indexOf("\n</revision>"));
  return JSON.parse(block.split("\n").at(-1)!);
}

/** The criteria numbered from `first`, `count` of them. */
const criteria = (first: number, count: number) => {
  const claims = new Set(Array.from({ length: count }, (_, n) => id("AC", first + n)));
  return (claim: string) => claims.has(claim);
};

describe("a hosted Define drafted at the full share of each section, then refused twice", () => {
  it.each<[Size, number, number]>([
    ["tiny", 1, 12], ["tiny", 2, 1], ["tiny", 2, 12], ["standard", 1, 1], ["standard", 1, 5], ["standard", 1, 12], ["standard", 2, 1], ["standard", 2, 12],
  ])("passes, every action within one model action: a %s run, %i policies, %i refusals a round", (size, policies, count) => {
    const refusals = [criteria(policies + 1, count), criteria(policies + 1 + count, count)];
    const { state, action, actions, prompts } = revised(size, policies, refusals);
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(Math.max(...sent(actions).map(largest))).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
    const sections = plannedSections("feature", size).length;
    expect(batches(actions, DRAFT)).toHaveLength(3 * sections);
    expect(state.define_revision!.rounds.map(({ findings }) => findings.length)).toEqual([count, count]);
    // The drafter of the criteria reads every finding, and each whole; no other section holds a refused text.
    expect(prompts).toHaveLength(2 * sections);
    const read = prompts.map((prompt) => revisionOf(prompt).findings).filter((findings) => findings.length > 0);
    expect(read.map((findings) => findings.map(({ subject }) => subject)))
      .toEqual(refusals.map((_, round) => Array.from({ length: count }, (__, n) => id("AC", policies + 1 + round * count + n))));
    expect(read.flat().every(({ verdicts }) => verdicts.length > 0 && verdicts.every(({ reason }) => reason === REASON))).toBe(true);
    // A drafter told to keep the accepted text as it is, is never told a share that text exceeds.
    expect(prompts.filter((prompt) => toldShare(prompt) < chars(revisionOf(prompt).previous))).toEqual([]);
  });
});

describe("a revision whose first draft keeps nothing the review accepted", () => {
  it.each<[Size, number]>([["tiny", 1], ["tiny", 2], ["standard", 1], ["standard", 2]])(
    "is asked again for that draft within one model action, and passes: a %s run, %i policies", (size, policies) => {
      const { state, action, actions, prompts } = revised(size, policies, [criteria(policies + 1, 12), criteria(policies + 13, 12)], { careless: true });
      expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
      expect(state.define_revision!.rounds).toHaveLength(2);
      expect(Math.max(...sent(actions).map(largest))).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
      // The retry is told each accepted span it lost, and each refused one it brought back.
      const again = prompts.filter((prompt) => prompt.includes("<previous_attempt_failed"));
      expect(again.length).toBeGreaterThanOrEqual(4);
      for (const prompt of again) {
        const { frozen, refused } = revisionOf(prompt);
        const told = prompt.slice(prompt.indexOf("<previous_attempt_failed"));
        expect([...frozen, ...refused].filter((span) => !told.includes(JSON.stringify(span).slice(1, -1)))).toEqual([]);
      }
    });
});

describe("a review whose findings do not fit the draft that answers them", () => {
  const TOO_LARGE = /^define_revision: the findings of this review, their answers and the text to revise take \d+ characters more than the 50000 of one model action, so no revision was drafted$/;
  const everyCriterion = (claim: string) => claim.startsWith("AC-");
  const reasonsOf = (state: PipelineState) => state.pending_completion?.outcome?.reasons ?? [];

  it("ends a hosted Define by name, with no draft of the revision paid for", () => {
    const { state, action, actions } = revised("tiny", 1, [everyCriterion]);
    expect(action).toMatchObject({ kind: "done", outcome: { status: "needs_attention" } });
    expect(action.kind === "done" ? action.outcome!.reasons.at(-1) : "").toMatch(TOO_LARGE);
    expect(batches(actions, DRAFT)).toHaveLength(plannedSections("feature", "tiny").length);
    expect(state.define_revision).toBeUndefined();
    // Every verdict of the review is still in its report, each reason whole.
    const report = actions.findLast((each) => each.kind === "write_file" && each.path.endsWith("10-verification-report.md"));
    expect(report?.kind === "write_file" ? report.content : "").toMatch(/define_revision: the findings of this review/);
  });

  it("asks an operator nothing about them, though turns are left for each, whatever the number of revisions before", () => {
    const { action, actions } = revised("tiny", 1, [criteria(2, 1), criteria(3, 1), criteria(4, 40)], {
      planning: { planning_stage: undefined, accepted_intent_v1: undefined, define_grounding_v1: undefined },
    });
    expect(action.kind === "done" ? action.outcome!.reasons.at(-1) : JSON.stringify(action)).toMatch(TOO_LARGE);
    const asked = new Set(actions.flatMap((each) => each.kind === "ask_user" && each.question_id.startsWith("define_finding_") ? [each.question_id] : []));
    expect(asked.size).toBe(2);
  });

  it("says nothing of a revision once a hosted Define has spent its own", () => {
    const { state, action, actions } = revised("tiny", 1, [criteria(2, 1), criteria(3, 1), everyCriterion]);
    expect(action).toMatchObject({ kind: "done", outcome: { status: "needs_attention" } });
    expect(reasonsOf(state).filter((reason) => TOO_LARGE.test(reason))).toEqual([]);
    expect(state.define_revision!.rounds).toHaveLength(HOSTED_REVISIONS + 1);
    expect(batches(actions, JUDGES)).toHaveLength(HOSTED_REVISIONS + 1);
  });
});
