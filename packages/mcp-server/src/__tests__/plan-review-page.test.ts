/**
 * get_pipeline_state(run_id, format:"plan_review"): the re-fetch path for
 * what format:"full" sheds of state.planning. Proves that the pages, walked
 * along next_offset, give back exactly the shed replies, while the review is
 * in flight and once it has settled; that one reply at its maximum size fits
 * a page of the real budget; and that the format is wired in the tool.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  MAX_RESPONSE_CHARS,
  MODEL_REPLY_MAX_CHARS,
  newPipelineState,
  PipelineStateSchema,
  PLAN_ACTION_TOO_LARGE,
  PLAN_DRAFT_REFUSED,
  PLAN_RECORD_UNBOUND,
  PLAN_REVIEW_REFUSED,
  PLAN_REVIEW_REQUIRED,
  PLAN_REVIEW_STALE,
  type PipelineState,
} from "@prd-gen/orchestration";
import { boundFullStateResponse } from "../bound-full-state.js";
import { pagePlanReview, type PlanReviewEntry, type PlanReviewPage } from "../plan-review-page.js";
import { RUNS_DIR, RunFiles } from "../run-files.js";

const digest = "b".repeat(64);
/** The longest diagnosis a refused revision keeps. */
const LONGEST_REVISION_ERROR = [PLAN_DRAFT_REFUSED, PLAN_REVIEW_REFUSED, PLAN_ACTION_TOO_LARGE]
  .reduce((longest, error) => error.length > longest.length ? error : longest);
const base = newPipelineState({ run_id: "run_plan_page", feature_description: "plan", skip_preflight: true });
const proposalOf = (objective: string) => ({ step: "delivery", objective, verification: "v", acceptance_ids: ["AC-1"] });
const attentionOf = (detail: string) => ({ plan_sha256: digest, status: "needs_attention", findings: [{ acceptance_id: "AC-1", detail }] });
const attempt = (size: number, tag: string) => ({ proposal: proposalOf(tag + "x".repeat(size)), verdict: attentionOf(tag + "y".repeat(size)) });

/** A planning run with two attempts sent back; `settled` adds the current verdict. */
function planningRun(size: number, settled: boolean): PipelineState {
  return PipelineStateSchema.parse({
    ...base,
    planning: {
      input_sha256: digest,
      revisions: [attempt(size, "r0"), attempt(size, "r1")],
      proposal: proposalOf("r2" + "x".repeat(size)),
      ...settled ? { verdict: attentionOf("r2" + "y".repeat(size)) } : {},
    },
  });
}

/** Walk every page from offset 0 and return the pages. */
function walk(state: PipelineState, budget?: number): PlanReviewPage[] {
  const pages: PlanReviewPage[] = [];
  for (let offset: number | null = 0; offset !== null;) {
    const page = pagePlanReview(state, offset, budget);
    if ("error" in page) throw new Error(page.error);
    pages.push(page);
    offset = page.__page.next_offset;
  }
  return pages;
}

/** The replies, as the test expects them, written from the state's own fields. */
function expected(state: PipelineState): PlanReviewEntry[] {
  const context = state.plan_revision_context;
  const { revisions = [], proposal, verdict, revision_refused } = state.planning ?? {};
  return [
    ...context ? [
      { kind: "parent_question" as const, acceptance_id: context.acceptance.id, value: context.question },
      { kind: "parent_proposal" as const, value: context.parent_proposal },
    ] : [],
    ...revisions.flatMap((sent, revision) => [
      { revision, kind: "proposal" as const, value: sent.proposal },
      { revision, kind: "verdict" as const, value: sent.verdict },
    ]),
    ...proposal ? [{ revision: revisions.length, kind: "proposal" as const, value: proposal,
      ...verdict ? {} : { not_reviewed: true as const } }] : [],
    ...verdict ? [{ revision: revisions.length, kind: "verdict" as const, value: verdict }] : [],
    ...revision_refused?.proposal
      ? [{ revision: revision_refused.revision, kind: "proposal" as const, value: revision_refused.proposal, refused: true as const }]
      : [],
  ];
}

/** The entry of this run's attempt `revision` and `kind`, not refused. */
function attemptEntry(entries: readonly PlanReviewEntry[], revision: number, kind: "proposal" | "verdict") {
  return entries.find((entry) => "revision" in entry && entry.revision === revision && entry.kind === kind && !("refused" in entry));
}

describe.each([
  ["in flight (a proposal under review, no verdict yet)", false],
  ["settled (the current verdict saved)", true],
])("a Plan review %s", (_, settled) => {
  const state = planningRun(20_000, settled);

  it("gives back, whole and in order, every reply format:'full' sheds", () => {
    const full = boundFullStateResponse(state);
    const shed = full.__bounded.applied.map(({ field }) => field).filter((field) => field.startsWith("planning."));
    expect(shed.length).toBeGreaterThan(0);

    const pages = walk(state);
    const entries = pages.flatMap(({ entries }) => entries);
    expect(entries).toEqual(expected(state));
    expect(entries).toHaveLength(settled ? 6 : 5);
    // The current proposal is marked not reviewed while it has no verdict; the sent-back ones never are.
    expect(entries.filter((entry) => "not_reviewed" in entry).map((entry) => "revision" in entry && entry.revision))
      .toEqual(settled ? [] : [2]);
    const planning = state.planning!;
    const given = {
      revisions: [0, 1].map((revision) => ({
        proposal: attemptEntry(entries, revision, "proposal")?.value, verdict: attemptEntry(entries, revision, "verdict")?.value,
      })),
      proposal: attemptEntry(entries, 2, "proposal")?.value,
      verdict: attemptEntry(entries, 2, "verdict")?.value,
    };
    for (const field of shed) {
      const key = field.slice("planning.".length) as keyof typeof given;
      expect(given[key]).toEqual(planning[key]);
    }
    for (const page of pages) {
      expect(page.planning).toEqual({ input_sha256: digest });
      expect(page.__page.final_chars).toBe(JSON.stringify(page).length);
      expect(page.__page.final_chars).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
    }
  });

  it("visits every reply once at any page size", () => {
    const total = expected(state).length;
    for (const budget of [1_000, 25_000, 45_000, MAX_RESPONSE_CHARS]) {
      const pages = walk(state, budget);
      expect(pages.flatMap(({ entries }) => entries)).toEqual(expected(state));
      expect(pages.map(({ __page }) => __page.offset)).toEqual(
        pages.map((_, index) => pages.slice(0, index).reduce((sum, { __page }) => sum + __page.count, 0)));
      expect(pages.at(-1)!.__page.offset + pages.at(-1)!.__page.count).toBe(total);
    }
  });
});

/** A text of `length` characters that JSON escapes to `length` characters. */
const text = (length: number) => "z".repeat(length);
/** `make` filled so its compact JSON is exactly MODEL_REPLY_MAX_CHARS. */
const fill = <T>(make: (filler: string) => T): T => make(text(MODEL_REPLY_MAX_CHARS - JSON.stringify(make("")).length));

/**
 * Every kept reply at its maximum size, and the diagnosis at its maximum: the
 * clarification's question and parent proposal, the attempt sent back
 * (revision 0), the current attempt (revision 1) and the proposal of the
 * refused revision 2.
 */
function maximalRun(): PipelineState {
  const proposal = fill(proposalOf);
  const verdict = fill(attentionOf);
  return PipelineStateSchema.parse({
    ...base,
    plan_revision_context: {
      acceptance: { id: "AC-1", text: "criterion", requirement_ids: ["FR-1"] },
      // The criterion id and the question are bounded together, as the finding they come from.
      question: fill((filler) => ({ acceptance_id: "AC-1", detail: filler })).detail,
      parent_proposal: proposal,
    },
    planning: {
      input_sha256: digest, revisions: [{ proposal, verdict }], proposal, verdict,
      revision_refused: { revision: 2, error: LONGEST_REVISION_ERROR, proposal },
    },
  });
}

it("fits every kept reply at its maximum size on a page of the real budget, with the diagnosis at its maximum", () => {
  const state = maximalRun();
  const context = state.plan_revision_context!;
  expect(JSON.stringify({ acceptance_id: context.acceptance.id, detail: context.question }).length).toBe(MODEL_REPLY_MAX_CHARS);
  const pages = walk(state);
  expect(pages.flatMap(({ entries }) => entries)).toEqual(expected(state));
  expect(pages.map(({ __page }) => __page.count)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  for (const page of pages) expect(page.__page.final_chars).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
  // Strict: a diagnosis without an error of its own carries no error field, not even an undefined one.
  expect(pages[0]!.planning).toStrictEqual({ input_sha256: digest, revision_refused: { revision: 2, error: LONGEST_REVISION_ERROR } });
  expect(pages.at(-1)!.entries).toEqual([{ revision: 2, kind: "proposal", value: state.planning!.revision_refused!.proposal, refused: true }]);
});

it("gives back, through plan_review, every field format:'full' sheds of a maximal review", () => {
  const state = maximalRun();
  const full = boundFullStateResponse(state);
  const shed = full.__bounded.applied.map(({ field }) => field);
  // In shed order; the current verdict, last in that order, fits once the rest is shed.
  expect(shed).toEqual([
    "planning.revisions", "planning.revision_refused.proposal", "plan_revision_context.question",
    "plan_revision_context.parent_proposal", "planning.proposal",
  ]);
  expect(full.__bounded.final_chars).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
  const entries = walk(state).flatMap(({ entries }) => entries);
  const byField: Record<string, unknown> = {
    "planning.revisions": [{ proposal: attemptEntry(entries, 0, "proposal")?.value, verdict: attemptEntry(entries, 0, "verdict")?.value }],
    "planning.revision_refused.proposal": entries.find((entry) => "refused" in entry)?.value,
    "plan_revision_context.question": entries.find(({ kind }) => kind === "parent_question")?.value,
    "plan_revision_context.parent_proposal": entries.find(({ kind }) => kind === "parent_proposal")?.value,
    "planning.proposal": attemptEntry(entries, 1, "proposal")?.value,
    "planning.verdict": attemptEntry(entries, 1, "verdict")?.value,
  };
  for (const field of shed.filter((field) => field in byField)) {
    const value = field.split(".").reduce<unknown>((holder, key) => (holder as Record<string, unknown>)[key], state);
    expect(byField[field]).toEqual(value);
  }
});

it("keeps only the reducer's own diagnoses, so no page has to carry a longer one", () => {
  for (const error of [PLAN_DRAFT_REFUSED, PLAN_REVIEW_REFUSED, PLAN_ACTION_TOO_LARGE, PLAN_RECORD_UNBOUND, PLAN_REVIEW_REQUIRED, PLAN_REVIEW_STALE]) {
    expect(PipelineStateSchema.safeParse({ ...base, planning: { input_sha256: digest, error } }).success).toBe(true);
  }
  // The longest of them, the one the maximal page carries, stays short.
  expect(LONGEST_REVISION_ERROR.length).toBeLessThan(100);
  const over = `${PLAN_REVIEW_REFUSED} `;
  expect(PipelineStateSchema.safeParse({ ...base, planning: { input_sha256: digest, error: over } }).success).toBe(false);
  const proposal = proposalOf("o");
  const verdict = attentionOf("o");
  expect(PipelineStateSchema.safeParse({ ...base, planning: {
    input_sha256: digest, revisions: [{ proposal, verdict }], proposal, verdict, revision_refused: { revision: 2, error: over },
  } }).success).toBe(false);
});

it("names the record a page was cut from, so a client restarts when it grows", () => {
  const inFlight = planningRun(10, false);
  const settled = planningRun(10, true);
  const first = pagePlanReview(inFlight, 0, 1_000) as PlanReviewPage;
  expect(first.__page.record_sha256).toMatch(/^[a-f0-9]{64}$/);
  const later = pagePlanReview(inFlight, first.__page.next_offset!, 1_000) as PlanReviewPage;
  expect(later.__page.record_sha256).toBe(first.__page.record_sha256);
  expect((pagePlanReview(settled, 0, 1_000) as PlanReviewPage).__page.record_sha256).not.toBe(first.__page.record_sha256);
});

it("refuses to keep a model reply over its maximum size, so no page has to carry one", () => {
  const room = MODEL_REPLY_MAX_CHARS - JSON.stringify(proposalOf("")).length;
  const over = proposalOf(text(room + 1));
  const planning = { input_sha256: digest, proposal: over };
  expect(PipelineStateSchema.safeParse({ ...base, planning }).success).toBe(false);
  const verdict = attentionOf(text(MODEL_REPLY_MAX_CHARS));
  expect(PipelineStateSchema.safeParse({ ...base, planning: { input_sha256: digest, proposal: proposalOf("o"), verdict } }).success).toBe(false);
  const acceptance = { id: "AC-1", text: "criterion", requirement_ids: [] };
  for (const context of [
    { acceptance, question: text(MODEL_REPLY_MAX_CHARS), parent_proposal: proposalOf("o") },
    { acceptance, question: "q", parent_proposal: over },
  ]) expect(PipelineStateSchema.safeParse({ ...base, plan_revision_context: context }).success).toBe(false);
  const attempt = { proposal: proposalOf("o"), verdict: attentionOf("o") };
  expect(PipelineStateSchema.safeParse({ ...base, planning: {
    input_sha256: digest, revisions: [attempt], ...attempt, revision_refused: { revision: 2, error: PLAN_REVIEW_REFUSED, proposal: over },
  } }).success).toBe(false);
});

it("serves one empty page for a run with no Plan review, and refuses an offset outside the record", () => {
  expect(pagePlanReview(base, 0)).toMatchObject({ planning: null, entries: [], __page: { offset: 0, count: 0, total: 0, next_offset: null } });
  expect(pagePlanReview(base, 1)).toEqual({ error: "entry_offset 1 out of range: the Plan review has 0 entries" });
  const state = planningRun(10, true);
  expect(pagePlanReview(state, 6)).toEqual({ error: "entry_offset 6 out of range: the Plan review has 6 entries" });
  expect(pagePlanReview(state, -1)).toEqual({ error: "entry_offset -1 is not a non-negative integer" });
  expect(pagePlanReview(state, Number.NaN)).toEqual({ error: "entry_offset NaN is not a non-negative integer" });
  const error = PipelineStateSchema.parse({ ...base, planning: { input_sha256: digest, error: PLAN_REVIEW_REFUSED } });
  expect(pagePlanReview(error, 0)).toMatchObject({ planning: { input_sha256: digest, error: PLAN_REVIEW_REFUSED }, entries: [] });
});

describe("get_pipeline_state format:'plan_review'", () => {
  type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
  let handler: Handler;
  beforeAll(async () => {
    const { registerPipelineTools } = await import("../pipeline-tools.js");
    const server = { tool(name: string, ...rest: unknown[]) { if (name === "get_pipeline_state") handler = rest.at(-1) as Handler; } };
    registerPipelineTools(server as unknown as Parameters<typeof registerPipelineTools>[0]);
  });

  it("serves the saved run's replies from entry_offset, compact, and refuses an offset out of range", async () => {
    const state = { ...planningRun(30_000, true), run_id: "run_planreview_page" };
    new RunFiles(RUNS_DIR).write(state, null);
    const first = await handler({ run_id: state.run_id, format: "plan_review" });
    expect(first.isError).toBe(false);
    const page = JSON.parse(first.content[0]!.text) as PlanReviewPage;
    expect(first.content[0]!.text.length).toBe(page.__page.final_chars);
    expect(page).toEqual(pagePlanReview(state, 0));
    const next = await handler({ run_id: state.run_id, format: "plan_review", entry_offset: page.__page.next_offset });
    expect(JSON.parse(next.content[0]!.text)).toEqual(pagePlanReview(state, page.__page.next_offset!));
    const outside = await handler({ run_id: state.run_id, format: "plan_review", entry_offset: 6 });
    expect(outside.isError).toBe(true);
  });
});
