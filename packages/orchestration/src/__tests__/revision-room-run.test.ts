/**
 * A refused Define that filled every share it was told is drafted again, twice,
 * without a model action over the size of one: the drafter of a revision reads
 * the sections before its own, the policy, the observations of the code, its
 * refused text with the spans kept and refused, and the findings it answers.
 * When these do not fit, the run stops by name before a draft of the revision
 * is paid for.
 */
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { describe, expect, it, vi } from "vitest";
import type { PipelineState } from "../index.js";
import { HOSTED_REVISIONS } from "../handlers/define-findings.js";
import { plannedSections } from "../section-plan.js";
import { MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import { batches, DRAFT, drive, hostedState, JUDGES, pass } from "./hosted-define-fixture.js";
import { chars, grounding, id, largest, manyLines, POLICY_TEXT, policySkills, revisionOf, sent, toldShare } from "./full-share-fixture.js";

// A case drives a whole run in this process, up to three times every section at its full share. The drive is bounded by
// its count of turns (300, hosted-define-fixture.ts), so the cases have no wall-clock bound of their own. Measured on
// 2026-12-22 with coverage: a case takes at most 1.4 s here, and eight took over 5 s on the hosted runner (#508).
vi.setConfig({ testTimeout: 0 });

type Size = "tiny" | "standard";

const REASON = "r".repeat(400);

interface Host {
  /** Fields of the planning request to change. */
  readonly planning?: object;
  /** The first draft of each revised section with claims, from the texts the review accepted and those it refused. */
  readonly careless?: (accepted: string[], refused: string[]) => string;
  /** What a judge says of each criterion it refuses. */
  readonly reason?: string;
}

/** A run with `policies` such policies, whose judges refuse, in the review of its place and each time that review asks, each criterion of `refused`. */
function revised(size: Size, policies: number, refused: ReadonlyArray<(claim: string) => boolean>, { planning = {}, careless, reason = REASON }: Host = {}) {
  const names = Array.from({ length: policies }, (_, n) => `policy-${n}`);
  const drafts = new Map<string, string>();
  const prompts: string[] = [];
  const run = drive(hostedState({ policy_skills: policySkills(names.map((name) => ({ name, text: POLICY_TEXT }))), define_grounding_v1: grounding(32), ...planning }, size), {
    draft: (section, state, prompt) => {
      const round = state.define_revision?.rounds.length ?? 0;
      if (round > 0) prompts.push(prompt);
      const { frozen = [], refused: back = [] } = round > 0 ? revisionOf(prompt) : {};
      if (careless && frozen.length > 0 && !prompt.includes("<previous_attempt_failed")) return careless(frozen, back);
      const text = round === 0 ? manyLines(section, toldShare(prompt), state, names) : repaired(drafts.get(section)!, state);
      drafts.set(section, text);
      return text;
    },
    judge: ({ prompt }, _batch, { define_revision }) => JSON.stringify(claimIdsInJudgePrompt(prompt)
      .map((claim) => refused[define_revision?.rounds.length ?? 0]?.(claim) ? { ...pass(claim), verdict: "FAIL", rationale: reason } : pass(claim))),
  });
  return { ...run, prompts };
}

/** `text` with each line the last review refused made longer, every other line as it was. */
function repaired(text: string, state: PipelineState): string {
  const refused = new Set(state.define_revision!.rounds.at(-1)!.findings.flatMap(({ spans }) => spans.map(({ span }) => span)));
  return text.split("\n").map((line) => refused.has(line) ? line.replace(" (FR-", ", and the call says so (FR-") : line).join("\n");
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
    // The drafter of the criteria and those of the sections before them read every finding, and each whole.
    expect(prompts).toHaveLength(2 * sections);
    const read = prompts.map((prompt) => revisionOf(prompt).findings).filter((findings) => findings.length > 0);
    expect(read.map((findings) => findings.map(({ subject }) => subject)))
      .toEqual(refusals.flatMap((_, round) => Array(plannedSections("feature", size).indexOf("acceptance_criteria") + 1)
        .fill(Array.from({ length: count }, (__, n) => id("AC", policies + 1 + round * count + n)))));
    expect(read.flat().every(({ verdicts }) => verdicts.length > 0 && verdicts.every(({ reason }) => reason === REASON))).toBe(true);
    // A drafter told to keep the accepted text as it is, is never told a share that text exceeds.
    expect(prompts.filter((prompt) => toldShare(prompt) < chars(revisionOf(prompt).previous))).toEqual([]);
  });
});

describe("a revision whose first draft keeps nothing the review accepted", () => {
  it.each<[Size, number]>([["tiny", 1], ["tiny", 2], ["standard", 1], ["standard", 2]])(
    "is asked again for that draft within one model action, and passes: a %s run, %i policies", (size, policies) => {
      const { state, action, actions, prompts } = revised(size, policies, [criteria(policies + 1, 12), criteria(policies + 13, 12)],
        { careless: (_, back) => ["Rewritten.", ...back].join("\n") });
      expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
      expect(state.define_revision!.rounds).toHaveLength(2);
      expect(Math.max(...sent(actions).map(largest))).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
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

  // source: run_mxsas2x9_3116kp (#485), a coverage table after the criteria, on the short criteria of the review of 1ec911ec, 2026-12-22.
  it.each<[Size, number]>([["tiny", 16], ["standard", 22]])(
    "is asked again when a table defines every item a second time: a %s run, %i refused", (size, count) => {
      const { action, actions, prompts } = revised(size, 1, [criteria(2, count)], {
        careless: (accepted, back) => [...accepted, ...back, "", "| AC | FR |", "|---|---|",
          ...[...accepted, ...back].flatMap((line) => /(?:AC|FR)-\d+/.exec(line)?.slice(0, 1) ?? []).map((name) => `| ${name} | FR-001 |`)].join("\n"),
      });
      expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
      expect(Math.max(...sent(actions).map(largest))).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
      expect(prompts.filter((prompt) => prompt.includes("[define_projection] acceptance: Define identifiers must be unique: AC-"))).toHaveLength(1);
    });

  // source: the review of 1ec911ec, 2026-12-22: criteria of about 35 characters, one FAIL, and a paid draft that lost every reference;
  // its retry, which named each criterion and each uncovered requirement in a sentence of its own, no longer fitted one model action.
  it.each<[Size, number]>([["tiny", 1], ["standard", 5]])(
    "is asked again when it lost the reference of every short criterion: a %s run, %i refused", (size, count) => {
      const { action, actions, prompts } = revised(size, 1, [criteria(2, count)], {
        careless: (accepted, back) => [...accepted, ...back].sort().map((line) => line.replace(/ \(FR-\d+\)\.$/, ", as required.")).join("\n"),
      });
      expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
      expect(Math.max(...sent(actions).map(largest))).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
      const again = prompts.filter((prompt) => prompt.includes("names no requirement; end the criterion with a reference"));
      expect(again).toHaveLength(1);
      // One violation lists every criterion, then every requirement left without one.
      const named = (kind: string, lines: number) => Array.from({ length: lines }, (_, n) => id(kind, n + 1)).join(", ");
      const { previous } = revisionOf(again[0]!);
      expect(again[0]).toContain(`[define_projection] acceptance ${named("AC", previous.split("\n").length)} requirement_ids: names no requirement`);
      expect(again[0]).toMatch(/These requirements have no acceptance criterion: FR-001, FR-002, /);
    });
});

describe("a review whose findings do not fit the draft that answers them", () => {
  const TOO_LARGE = new RegExp("^define_revision: the findings of this review, their answers and the text to revise take " +
    `\\d+ characters more than the ${MODEL_ACTION_MAX_CHARS} of one model action, so no revision was drafted$`);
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
      // The longest a reason can be in an action: a "<" counts 7 there.
      reason: "<".repeat(400),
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
    // Each review after the first refuses criteria the one before accepted word for word, so it reads them twice.
    expect(batches(actions, JUDGES)).toHaveLength(2 * HOSTED_REVISIONS + 1);
  });
});
