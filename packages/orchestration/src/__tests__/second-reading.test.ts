/**
 * A claim that a review accepted and the next one refuses, word for word the
 * same, is read a second time on the document under review before that review
 * is concluded, and the second reading decides it.
 *
 * source: architect-os run 52637433064. FR-008 and AC-015 had the same bytes
 * in three documents: PASS, PASS, then INCONCLUSIVE at 0.55 in the last
 * review, which left the Define refused.
 */
import { buildBatchedJudgePrompt, claimIdsInJudgePrompt } from "@prd-gen/verification";
import { describe, expect, it } from "vitest";
import { PipelineStateSchema, readDefineHandoff, step, type NextAction, type PipelineState } from "../index.js";
import { planJudges } from "../handlers/self-check-dispatch.js";
import {
  answer, batches, DOCUMENT, drive, hostedState, isBatch, JUDGES, panel_reviewer, pass, passing, reviewer,
  type Batch, type HostScript, type Invocation,
} from "./hosted-define-fixture.js";

type Verdict = Partial<ReturnType<typeof pass>>;
/** What the judges say in each judge batch of the run, by claim; every other claim passes. */
type Rounds = ReadonlyArray<Readonly<Record<string, Verdict>>>;

const refused = (rationale: string): Verdict => ({ verdict: "INCONCLUSIVE", rationale, confidence: 0.55 });
const UNLISTED = refused("The saved commit is not shown.");
const AGAIN = refused("Still not shown the second time.");
const VAGUE = refused("It names no output.");

const verdicts = (given: Rounds[number] | undefined) => ({ prompt }: Invocation) =>
  JSON.stringify(claimIdsInJudgePrompt(prompt).map((id) => ({ ...pass(id), ...given?.[id] })));

/** The drafter rewrites AC-002 in each revision and keeps every other line. */
function drafts(): NonNullable<HostScript["draft"]> {
  let revision = 0;
  return (section, _state, prompt) => section === "acceptance_criteria" && prompt.includes("<revision>")
    ? DOCUMENT.acceptance_criteria!.replace("any publication", `any publication, attempt ${++revision}`) : undefined;
}
const play = (rounds: Rounds, stop?: (action: NextAction) => boolean) =>
  drive(hostedState(), { draft: drafts(), judge: (invocation, round) => verdicts(rounds[round])(invocation) }, stop);

const askedIn = (batch: Batch) => batch.invocations.flatMap(({ prompt }) => claimIdsInJudgePrompt(prompt));
const judged = (state: PipelineState) => state.pending_completion!.verification!.judge_verdicts!;
const saved = (state: PipelineState): PipelineState => PipelineStateSchema.parse(JSON.parse(JSON.stringify(state)));
const CLAIMS = ["FR-001", "FR-002", "AC-001", "AC-002", "AC-003"];

function report(actions: readonly NextAction[], revision: number): string {
  const file = actions.find((action) => action.kind === "write_file" && action.path.endsWith(`10-verification-report${revision ? `.rev${revision}` : ""}.md`));
  if (file?.kind !== "write_file") throw new Error(`No report of revision ${revision}`);
  return file.content;
}
const READINGS = "## Claims Read Twice";
const readings = (text: string) => text.slice(text.indexOf(READINGS)).split("\n\n## ")[0]!.split("\n").filter((line) => /^\| [A-Z]+-/.test(line));

/** AC-001 passes twice; the third review, which has nothing else to refuse, refuses it. */
const observed = (second: Verdict): Rounds => [{ "AC-002": VAGUE }, { "AC-002": VAGUE }, { "AC-001": UNLISTED }, { "AC-001": second }];
/** The second judge batch on the same document: the second reading. */
const atSecondReading = (rounds: Rounds = observed({})) => {
  let judges = 0;
  return play(rounds, (action) => isBatch(JUDGES)(action) && judges++ === 3);
};

describe("a claim accepted, then refused word for word the same", () => {
  // spec-slice: second-reading (docs/diagrams/spec-slice.json: this test proves the capability)
  it("is read again on the same document, and the Define is served when the second reading passes", () => {
    const { state, action, actions } = play(observed({ rationale: "The request states it." }));
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
    expect(readDefineHandoff(state, action)).toHaveProperty("handoff");
    expect(state.define_revision!.rounds).toHaveLength(2);
    const asked = batches(actions, JUDGES);
    expect(asked.map(askedIn)).toEqual([CLAIMS, CLAIMS, CLAIMS, ["AC-001"]]);
    expect(asked[3]!.batch_id).toBe(asked[2]!.batch_id + "_reading_2");
    expect(asked[3]!.invocations.map(({ invocation_id }) => invocation_id))
      .toEqual([`self_check_judge_0000${asked[2]!.batch_id.slice("self_check_verify".length)}_reading_2`]);
    // One verdict decides the claim, and each invocation has one receipt.
    expect(judged(state).map(({ claim_id, verdict }) => [claim_id, verdict])).toEqual(CLAIMS.map((id) => [id, "PASS"]));
    expect(judged(state).find(({ claim_id }) => claim_id === "AC-001")!.rationale).toBe("The request states it.");
    expect(state.pending_completion!.first_readings).toMatchObject([{ claim_id: "AC-001", ...UNLISTED }]);
    const ids = state.model_receipts!.map(({ invocation_id }) => invocation_id).filter((id) => id.startsWith("self_check_judge"));
    expect(ids).toEqual(asked.flatMap(({ invocations }) => invocations.map(({ invocation_id }) => invocation_id)));
    expect(new Set(ids).size).toBe(ids.length);

    const text = report(actions, 2);
    expect(readings(text)).toEqual([
      "| AC-001 | 1 | genius:borges | claude-opus-5-5 | INCONCLUSIVE | 0.55 | The saved commit is not shown. |",
      "| AC-001 | 2 | genius:borges | claude-opus-5-5 | PASS | 0.90 | The request states it. |",
    ]);
    expect(text).toContain("**Computed status: pass**");
    // The reports of the reviews that contradicted nothing say nothing of it.
    for (const earlier of [0, 1]) expect(report(actions, earlier)).not.toContain(READINGS);
  });

  it("stays refused when the second reading refuses it, with both readings in the report", () => {
    const { state, action, actions } = play(observed(AGAIN));
    expect(action).toMatchObject({ kind: "done", outcome: { status: "needs_attention", reasons: [
      "1 claim(s) carry a blocked verdict (FAIL, INCONCLUSIVE): AC-001.", "The current verification policy requires attention.",
    ] }, define_refusal_v1: { blocked_claims: [{ claim_id: "AC-001", verdict: "INCONCLUSIVE" }] } });
    expect(readDefineHandoff(state, action)).toHaveProperty("error.code", "define_not_ready");
    // Asked twice, never a third time.
    expect(batches(actions, JUDGES)).toHaveLength(4);
    expect(readings(report(actions, 2))).toEqual([
      "| AC-001 | 1 | genius:borges | claude-opus-5-5 | INCONCLUSIVE | 0.55 | The saved commit is not shown. |",
      "| AC-001 | 2 | genius:borges | claude-opus-5-5 | INCONCLUSIVE | 0.55 | Still not shown the second time. |",
    ]);
    expect(state.define_revision!.rounds).toHaveLength(3);
    expect(state.define_revision!.rounds[2]!.findings.map(({ subject, verdicts: given }) => [subject, given])).toEqual([
      ["AC-001", [{ reviewer: "genius:borges, claude-opus-5-5", verdict: "INCONCLUSIVE", reason: "Still not shown the second time." }]],
    ]);
  });

  it("is asked in the words of a first reading: nothing tells the judge that it refused the claim, or that it accepted it", () => {
    const { state, actions } = atSecondReading();
    const [again] = batches(actions, JUDGES).slice(3);
    const { judge_requests } = planJudges(state);
    const request = judge_requests.find(({ claim, judge }) => claim.claim_id === "AC-001" && judge.name === "borges")!;
    expect(again!.invocations.map(({ prompt }) => prompt)).toEqual([buildBatchedJudgePrompt([request]).prompt]);
    expect(again!.invocations[0]!.model_route).toEqual(reviewer);
  });

  it("is read again before a review that refuses other claims too, and only those stay findings", () => {
    const { state, action, actions } = play([{ "AC-002": VAGUE }, { "AC-002": VAGUE, "AC-001": UNLISTED }]);
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    // AC-002 changed since the review before: its first reading stands.
    expect(batches(actions, JUDGES).map(askedIn)).toEqual([CLAIMS, CLAIMS, ["AC-001"], CLAIMS]);
    expect(state.define_revision!.rounds.map(({ findings }) => findings.map(({ subject }) => subject))).toEqual([["AC-002"], ["AC-002"]]);
    expect(readings(report(actions, 1)).map((line) => line.split(" | ").slice(0, 2))).toEqual([["| AC-001", "1"], ["| AC-001", "2"]]);
  });

  it("is read again in an interactive planning run, before its operator is asked anything about it", () => {
    let judges = 0;
    // An interactive run blocks on FAIL alone.
    const FAILED: Verdict = { verdict: "FAIL", rationale: "No." };
    const interactive = hostedState({ planning_stage: undefined, accepted_intent_v1: undefined });
    const script: HostScript = { draft: drafts(), judge: (invocation, round) => verdicts([{ "AC-002": FAILED }, { "AC-001": FAILED }][round])(invocation) };
    const { action, actions } = drive(interactive, script, (pending) => isBatch(JUDGES)(pending) && judges++ === 2);
    expect(actions.some((asked) => asked.kind === "ask_user" && asked.header.includes("AC-001"))).toBe(false);
    expect(askedIn(action as Batch)).toEqual(["AC-001"]);
  });
});

describe("a refusal that contradicts no earlier review is not read again", () => {
  const FR2 = { "FR-002": refused("Asked by whom?") };
  it("on the first document, and on a claim whose text changed", () => {
    const { actions, action } = play([{ "AC-002": VAGUE }, { "AC-002": VAGUE }, { "AC-002": VAGUE }]);
    expect(action).toMatchObject({ outcome: { status: "needs_attention" } });
    expect(batches(actions, JUDGES).map(askedIn)).toEqual([CLAIMS, CLAIMS, CLAIMS]);
  });

  it("on a criterion that cites a requirement refused by the review before: its meaning may have changed", () => {
    const requirements = DOCUMENT.requirements!.replace("when asked", "when the operator asks");
    const { actions } = drive(hostedState(), {
      draft: (section, _state, prompt) => section === "requirements" && prompt.includes("<revision>") ? requirements : undefined,
      judge: (invocation, round) => verdicts([FR2, { "AC-003": UNLISTED }][round])(invocation),
    }, (pending) => isBatch("section_generate_overview")(pending) && pending.kind === "spawn_subagents" && pending.invocations[0]!.description.includes("(revision 2)"));
    expect(batches(actions, JUDGES)).toHaveLength(2);
  });

  it("on a span the review before accepted for another claim only, or did not say for which", () => {
    const { state, action } = (() => {
      let judges = 0;
      return play(observed({}), (pending) => isBatch(JUDGES)(pending) && judges++ === 2);
    })();
    const last = state.define_revision!.rounds.at(-1)!;
    const holding = (claims: string[] | undefined): PipelineState => saved({ ...state, define_revision: { rounds: [
      ...state.define_revision!.rounds.slice(0, -1),
      { ...last, frozen: last.frozen.map(({ section, span, claims: of }) => ({ section, span, claims: of?.includes("AC-001") ? claims : of })) },
    ] } });
    const next = (held: PipelineState) => step({
      state: held, result: answer(action as Batch, verdicts({ "AC-001": UNLISTED })), dispatched: action,
    }).action;
    expect(isBatch(JUDGES)(next(holding(["AC-001"])))).toBe(true);
    for (const claims of [["AC-003"], [], undefined]) expect(isBatch(JUDGES)(next(holding(claims)))).toBe(false);
  });
});

describe("the second reading as a batch of its own", () => {
  it("is resumed byte for byte from a saved run, after a late reply to the first reading or no reply at all", () => {
    const seen = atSecondReading();
    const state = saved(seen.state);
    const [first, again] = batches(seen.actions, JUDGES).slice(2);
    for (const result of [answer(first!, passing), undefined]) {
      const out = step({ state, result, dispatched: again });
      expect(out.action).toEqual(again);
      expect({ ...out.state, updated_at: "" }).toEqual({ ...state, updated_at: "" });
    }
    const done = drive(step({ state, result: answer(again!, passing), dispatched: again }).state);
    expect(done.action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
  });

  it("asks once more for a reply that cannot be read, under ids no other batch has", () => {
    // The first reading was itself asked twice: the retries of each reading are counted apart.
    const { state, action, actions } = drive(hostedState(), { draft: drafts(), judge: (invocation, round) =>
      round === 2 && claimIdsInJudgePrompt(invocation.prompt).includes("AC-001") || round === 4 ? "?"
        : verdicts([{ "AC-002": VAGUE }, { "AC-002": VAGUE }, {}, { "AC-001": UNLISTED }][round])(invocation) });
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    const asked = batches(actions, JUDGES);
    const document = asked[2]!.batch_id;
    expect(asked.slice(2).map(({ batch_id }) => batch_id.slice(document.length))).toEqual(["", "_retry_1", "_reading_2", "_reading_2_retry_1"]);
    expect(asked.slice(4).map(askedIn)).toEqual([["AC-001"], ["AC-001"]]);
    expect(judged(state).every(({ verdict }) => verdict === "PASS")).toBe(true);
    expect(readings(report(actions, 2))).toHaveLength(2);
  });

  it("is not counted by the operator's verdict_cap, nor is its retry: a cap that takes the review takes both", () => {
    const capped = (verdict_cap: number) => drive(hostedState({ verdict_cap }), { draft: drafts(), judge: (invocation, round) =>
      round === 3 ? "?" : verdicts(observed({})[round])(invocation) });
    const { action, actions } = capped(CLAIMS.length);
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(batches(actions, JUDGES).map(askedIn)).toEqual([CLAIMS, CLAIMS, CLAIMS, ["AC-001"], ["AC-001"]]);
    // The cap itself is unchanged: one claim more than it takes stops the first review before a judge is asked.
    const refusedRun = capped(CLAIMS.length - 1);
    expect(refusedRun.action).toMatchObject({ kind: "failed", reason: "review_budget_exceeded: 5 judge verdicts exceed the configured cap of 4" });
    expect(batches(refusedRun.actions, JUDGES)).toEqual([]);
  });

  it("stops the run by name when it cannot be read either: the first reading decides nothing", () => {
    const { state, action } = drive(hostedState(), { draft: drafts(), judge: (invocation, round) =>
      round > 2 ? "?" : verdicts(observed({})[round])(invocation) });
    expect(action).toEqual({ kind: "failed", step: "self_check", reason:
      "judge_reply_unreadable: genius:borges on claude-opus-5-5 (parse_error) gave no readable verdict on AC-001 in 2 replies. " +
      "The review before accepted these claims in the same words, so its refusal needed this second reading; nothing was revised." });
    expect(state.define_revision!.rounds).toHaveLength(2);
  });
});

describe("a claim judged by two models", () => {
  const text = (extra: string) => ({
    ...DOCUMENT, technical_specification: "The parser sits behind a hexagonal boundary.",
    acceptance_criteria: DOCUMENT.acceptance_criteria!.replace("any publication", `any publication${extra}`),
  }) as Readonly<Record<string, string>>;
  const byModel = (first: Verdict, panel: Verdict) => (invocation: Invocation) =>
    verdicts({ "ARCH-HEXAGONAL": invocation.model === panel_reviewer.model ? panel : first })(invocation);

  /** A standard Define whose second review reads its architecture claim as `second` says, then as `third` does. */
  const panel = (second: (invocation: Invocation) => string, third: (invocation: Invocation) => string) => drive(hostedState({}, "standard"), {
    draft: (section, _state, prompt) => text(prompt.includes("<revision>") ? ", at once" : "")[section] ?? "Nothing to add.",
    judge: (invocation, round) => round === 0 ? verdicts({ "AC-002": VAGUE })(invocation) : (round === 1 ? second : third)(invocation),
  });

  it.each([
    ["one refuses it", byModel({}, UNLISTED)],
    ["the two disagree on it, which does not say which one changed", byModel({}, { verdict: "SPEC-COMPLETE" })],
  ])("is read again by both when %s", (_name, second) => {
    const { state, action, actions } = panel(second, passing);
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    const again = batches(actions, JUDGES)[2]!;
    expect(again.invocations.map(({ prompt, model_route }) => [claimIdsInJudgePrompt(prompt), model_route]))
      .toEqual([[["ARCH-HEXAGONAL"], reviewer], [["ARCH-HEXAGONAL"], panel_reviewer]]);
    expect(judged(state).filter(({ claim_id }) => claim_id === "ARCH-HEXAGONAL").map(({ model, verdict }) => [model, verdict]))
      .toEqual([[reviewer.model, "PASS"], [panel_reviewer.model, "PASS"]]);
    expect(readings(report(actions, 1)).map((line) => line.split(" | ").slice(1, 4))).toEqual([
      ["1", expect.any(String), reviewer.model], ["1", expect.any(String), panel_reviewer.model],
      ["2", expect.any(String), reviewer.model], ["2", expect.any(String), panel_reviewer.model],
    ]);
  });
});
