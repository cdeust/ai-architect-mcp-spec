/**
 * A refusal counts when two readings of the document give it: the judges of
 * each claim a review refuses are asked again on the same document before the
 * review is concluded, and the majority of three readings decides.
 *
 * source: architect-os run 52649132430, replayed on the same document: a claim
 * no revision had touched refused 1 time out of 20, and one the last revision
 * had rewritten 2 times out of 10.
 */
import { buildBatchedJudgePrompt, claimIdsInJudgePrompt } from "@prd-gen/verification";
import { describe, expect, it } from "vitest";
import { PipelineStateSchema, readDefineHandoff, step, type NextAction, type PipelineState } from "../index.js";
import { planJudges } from "../handlers/self-check-dispatch.js";
import {
  answer, batches, DOCUMENT, DRAFT, drive, hostedState, isBatch, JUDGES, panel_reviewer, pass, passing, reviewer,
  type Batch, type HostScript, type Invocation,
} from "./hosted-define-fixture.js";
import { selfCheckState } from "./verify-budget-fixture.js";

type Verdict = Partial<ReturnType<typeof pass>>;
/** What the judges say of each document of the run, by claim, one verdict per reading; every other verdict passes. */
type Documents = ReadonlyArray<Readonly<Record<string, readonly Verdict[]>>>;

const verdict = (word: string, rationale: string): Verdict => ({ verdict: word, rationale, caveats: [`Caveat of: ${rationale}`], confidence: 0.55 });
const inconclusive = (rationale: string) => verdict("INCONCLUSIVE", rationale);
const fail = (rationale: string) => verdict("FAIL", rationale);
const ok = (rationale: string) => verdict("PASS", rationale);
const REFUSED_TWICE = [inconclusive("It names no output."), inconclusive("It still names no output.")];

/** The rank of the reading an invocation belongs to, and the document it reads. */
const readingOf = ({ invocation_id }: Invocation) => Number(/_reading_(\d+)/.exec(invocation_id)?.[1] ?? 1);
const documentOf = (state: PipelineState) => state.define_revision?.rounds.length ?? 0;
const replies = (documents: Documents) => (invocation: Invocation, _round: number, state: PipelineState) =>
  JSON.stringify(claimIdsInJudgePrompt(invocation.prompt)
    .map((id) => ({ ...pass(id), ...documents[documentOf(state)]?.[id]?.[readingOf(invocation) - 1] })));

/** The drafter rewrites AC-002 in each revision and keeps every other line. */
function drafts(): NonNullable<HostScript["draft"]> {
  let revision = 0;
  return (section, _state, prompt) => section === "acceptance_criteria" && prompt.includes("<revision>")
    ? DOCUMENT.acceptance_criteria!.replace("any publication", `any publication, attempt ${++revision}`) : undefined;
}
const play = (documents: Documents, stop?: (action: NextAction) => boolean, judge?: HostScript["judge"], planning?: object) =>
  drive(hostedState(planning), { draft: drafts(), judge: judge ?? replies(documents) }, stop);

const CLAIMS = ["FR-001", "FR-002", "AC-001", "AC-002", "AC-003"];
const askedIn = (batch: Batch) => batch.invocations.flatMap(({ prompt }) => claimIdsInJudgePrompt(prompt));
const asked = (actions: readonly NextAction[]) => batches(actions, JUDGES).map(askedIn);
const judged = (state: PipelineState) => state.pending_completion!.verification!.judge_verdicts!;
const saved = (state: PipelineState): PipelineState => PipelineStateSchema.parse(JSON.parse(JSON.stringify(state)));
/** The first draft of a revision. */
const atRevision = (action: NextAction) => batches([action], DRAFT).some(({ invocations }) => invocations[0]!.prompt.includes("<revision>"));
const findings = (state: PipelineState) => state.define_revision!.rounds.map((round) =>
  round.findings.map(({ subject, verdicts }) => [subject, verdicts.map(({ verdict: given, reason }) => `${given}: ${reason}`)]));

function report(actions: readonly NextAction[], revision = 0): string {
  const file = actions.find((action) => action.kind === "write_file" && action.path.endsWith(`10-verification-report${revision ? `.rev${revision}` : ""}.md`));
  if (file?.kind !== "write_file") throw new Error(`No report of revision ${revision}`);
  return file.content;
}
const READINGS = "## Refused Claims Read Again";
const readings = (text: string) => text.slice(text.indexOf(READINGS)).split("\n\n## ")[0]!.split("\n").filter((line) => /^\| [A-Z]+-/.test(line));

describe("a claim one reading refuses", () => {
  // spec-slice: refusal-confirmation (docs/diagrams/spec-slice.json: this test proves the capability)
  it.each([["INCONCLUSIVE", inconclusive], ["FAIL", fail]])(
    "is read again on the same document, and the Define is served without a revision when two readings accept it (%s)", (word, refusal) => {
      const { state, action, actions } = play([{ "AC-001": [refusal("The saved commit is not shown."), ok("The request states it."), ok("The request does state it.")] }]);
      expect(action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
      expect(readDefineHandoff(state, action)).toHaveProperty("handoff");
      expect(state.define_revision).toBeUndefined();
      expect(batches(actions, DRAFT)).toHaveLength(4);

      expect(asked(actions)).toEqual([CLAIMS, ["AC-001"], ["AC-001"]]);
      const [first, second, third] = batches(actions, JUDGES);
      expect([second!.batch_id, third!.batch_id]).toEqual([`${first!.batch_id}_reading_2`, `${first!.batch_id}_reading_3`]);
      const ending = first!.batch_id.slice("self_check_verify".length);
      expect([second!, third!].map(({ invocations }) => invocations.map(({ invocation_id }) => invocation_id)))
        .toEqual([[`self_check_judge_0000${ending}_reading_2`], [`self_check_judge_0000${ending}_reading_3`]]);

      // One verdict decides each claim, and each invocation has one receipt.
      expect(judged(state).map(({ claim_id, verdict: given }) => [claim_id, given])).toEqual(CLAIMS.map((id) => [id, "PASS"]));
      expect(judged(state)[2]!.rationale).toBe("The request does state it.");
      const ids = state.model_receipts!.map(({ invocation_id }) => invocation_id).filter((id) => id.startsWith("self_check_judge"));
      expect(ids).toEqual(batches(actions, JUDGES).flatMap(({ invocations }) => invocations.map(({ invocation_id }) => invocation_id)));
      expect(new Set(ids).size).toBe(ids.length);

      expect(state.pending_completion!.refusal_readings).toMatchObject([
        [{ claim_id: "AC-001", ...refusal("The saved commit is not shown.") }],
        [{ claim_id: "AC-001", ...ok("The request states it.") }],
        [{ claim_id: "AC-001", ...ok("The request does state it.") }],
      ]);
      expect(readings(report(actions))).toEqual([
        `| AC-001 | 1 | genius:borges | claude-opus-5-5 | ${word} | 0.55 | The saved commit is not shown. |`,
        "| AC-001 | 2 | genius:borges | claude-opus-5-5 | PASS | 0.55 | The request states it. |",
        "| AC-001 | 3 | genius:borges | claude-opus-5-5 | PASS | 0.55 | The request does state it. |",
      ]);
      expect(report(actions)).toContain("**Computed status: pass**");
    });

  it("is not read again when the first reading accepts it, and the report says nothing of readings", () => {
    const { state, actions } = play([]);
    expect(asked(actions)).toEqual([CLAIMS]);
    expect(state.pending_completion).not.toHaveProperty("refusal_readings");
    expect(report(actions)).not.toContain(READINGS);
  });

  it("is asked in the words of a first reading: nothing tells the judge that it was refused, or accepted", () => {
    const { state, actions } = play([{ "AC-001": [fail("No.")] }]);
    const request = planJudges(state).judge_requests.find(({ claim, judge }) => claim.claim_id === "AC-001" && judge.name === "borges")!;
    for (const again of batches(actions, JUDGES).slice(1)) {
      expect(again.invocations.map(({ prompt }) => prompt)).toEqual([buildBatchedJudgePrompt([request]).prompt]);
      expect(again.invocations[0]!.model_route).toEqual(reviewer);
    }
    expect(asked(actions)).toHaveLength(3);
  });
});

describe("a claim two readings refuse", () => {
  it.each([
    ["the first two", [fail("It names no output."), inconclusive("It still names no output.")], "INCONCLUSIVE: It still names no output."],
    ["the first and the third", [fail("It names no output."), ok("It names one."), fail("That is not an output.")], "FAIL: That is not an output."],
  ])("is a finding that says what the last of them said, and the Define is revised: %s", (_name, given, reason) => {
    const prompts: string[] = [];
    const draft = drafts();
    const { state, action, actions } = drive(hostedState(), {
      judge: replies([{ "AC-002": given }]), draft: (section, at, prompt) => { prompts.push(prompt); return draft(section, at, prompt); },
    });
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(findings(state)).toEqual([[["AC-002", [reason]]]]);
    // The second refusal settles it: no reading is asked after it.
    expect(asked(actions)).toEqual([CLAIMS, ...given.slice(1).map(() => ["AC-002"]), CLAIMS]);
    expect(prompts.filter((prompt) => prompt.includes(reason.split(": ")[1]!)).length).toBeGreaterThan(0);
    expect(prompts.filter((prompt) => prompt.includes("It names one.") || prompt.includes("It names no output."))).toEqual([]);
    expect(readings(report(actions))).toHaveLength(given.length);
  });

  it("is refused again in a revision that rewrote it, once two readings of the new text refuse it", () => {
    const { state, action, actions } = play([{ "AC-002": REFUSED_TWICE }, { "AC-002": REFUSED_TWICE }, {}]);
    expect(action).toMatchObject({ outcome: { status: "passed" } });
    expect(asked(actions)).toEqual([CLAIMS, ["AC-002"], CLAIMS, ["AC-002"], CLAIMS]);
    expect(findings(state).map((round) => round.map(([subject]) => subject))).toEqual([["AC-002"], ["AC-002"]]);
  });

  it("is set aside in a revision that rewrote it when one reading alone refuses the new text", () => {
    const { state, action, actions } = play([{ "AC-002": REFUSED_TWICE }, { "AC-002": [fail("No.")] }]);
    expect(action).toMatchObject({ outcome: { status: "passed" } });
    expect(asked(actions)).toEqual([CLAIMS, ["AC-002"], CLAIMS, ["AC-002"], ["AC-002"]]);
    expect(state.define_revision!.rounds).toHaveLength(1);
  });

  it("is refused though the review before accepted its text, when what a revision added contradicts it", () => {
    const { state, actions } = play([{ "AC-002": REFUSED_TWICE },
      { "AC-001": [fail("The new AC-002 contradicts it."), ok("Nothing contradicts it."), fail("AC-002 does contradict it.")] }]);
    expect(findings(state)).toEqual([[["AC-002", ["INCONCLUSIVE: It still names no output."]]], [["AC-001", ["FAIL: AC-002 does contradict it."]]]]);
    expect(report(actions, 1)).toMatch(/Accepted by the review before, refused by this one: .*AC-001/);
  });

  it("leaves the Define refused once its revisions are spent", () => {
    const { state, action } = play([{ "AC-002": REFUSED_TWICE }, { "AC-002": REFUSED_TWICE }, { "AC-001": REFUSED_TWICE }]);
    expect(action).toMatchObject({ kind: "done", outcome: { status: "needs_attention", reasons: [
      "1 claim(s) carry a blocked verdict (FAIL, INCONCLUSIVE): AC-001.", "The current verification policy requires attention.",
    ] }, define_refusal_v1: { blocked_claims: [{ claim_id: "AC-001", verdict: "INCONCLUSIVE" }] } });
    expect(readDefineHandoff(state, action)).toHaveProperty("error.code", "define_not_ready");
  });
});

describe("several claims one review refuses", () => {
  // Claims of two judges, none next to another among those its judge reads.
  const MIXED: Documents = [{
    "FR-001": [inconclusive("FR-001, first."), inconclusive("FR-001, second.")],
    "AC-001": [fail("AC-001, first."), ok("AC-001, second."), ok("AC-001, third.")],
    "AC-003": [inconclusive("AC-003, first."), ok("AC-003, second."), fail("AC-003, third.")],
  }];
  const LINES = ["FR-001 1 INCONCLUSIVE FR-001, first.", "FR-001 2 INCONCLUSIVE FR-001, second.",
    "AC-001 1 FAIL AC-001, first.", "AC-001 2 PASS AC-001, second.", "AC-001 3 PASS AC-001, third.",
    "AC-003 1 INCONCLUSIVE AC-003, first.", "AC-003 2 PASS AC-003, second.", "AC-003 3 FAIL AC-003, third."];
  const lines = (text: string) => readings(text).map((line) => {
    const [, claim, reading, , , given, , rationale] = line.split("|").map((cell) => cell.trim());
    return [claim, reading, given, rationale].join(" ");
  });

  it("are all read again, each as often as its own readings need, and each verdict stays on its claim", () => {
    const { state, actions } = play(MIXED, atRevision);
    expect(asked(actions)).toEqual([CLAIMS, ["FR-001", "AC-001", "AC-003"], ["AC-001", "AC-003"]]);
    expect(findings(state)).toEqual([[["FR-001", ["INCONCLUSIVE: FR-001, second."]], ["AC-003", ["FAIL: AC-003, third."]]]]);
    expect(lines(report(actions))).toEqual(LINES);
    const verdictsOf = report(actions).split(READINGS)[0]!;
    for (const [claim, rationale] of [["FR-001", "FR-001, second."], ["FR-002", "Checked FR-002."], ["AC-001", "AC-001, third."], ["AC-002", "Checked AC-002."], ["AC-003", "AC-003, third."]]) {
      expect(verdictsOf.split("\n").filter((line) => line.startsWith(`| ${claim} |`) && line.includes(rationale!)), claim).toHaveLength(1);
    }
  });

  it("keep their own verdicts when a reply leaves one of them out, in the second reading and in the third", () => {
    // Each of the two readings first says nothing of AC-003, which its retry alone asks.
    const judge: HostScript["judge"] = (invocation, round, state) => {
      const all = JSON.parse(replies(MIXED)(invocation, round, state)) as Array<{ claim_id: string }>;
      const whole = readingOf(invocation) === 1 || invocation.invocation_id.includes("_retry_");
      return JSON.stringify(whole ? all : all.filter(({ claim_id }) => claim_id !== "AC-003"));
    };
    const { state, actions } = play(MIXED, atRevision, judge);
    expect(asked(actions)).toEqual([CLAIMS, ["FR-001", "AC-001", "AC-003"], ["AC-003"], ["AC-001", "AC-003"], ["AC-003"]]);
    expect(findings(state)).toEqual([[["FR-001", ["INCONCLUSIVE: FR-001, second."]], ["AC-003", ["FAIL: AC-003, third."]]]]);
    expect(lines(report(actions))).toEqual(LINES);
  });
});

describe("each reading as a batch of its own", () => {
  const ONCE: Documents = [{ "AC-001": [fail("No.")] }];
  const until = (reading: number) => (action: NextAction) =>
    batches([action], JUDGES).some(({ invocations }) => readingOf(invocations[0]!) === reading);

  it.each([1, 2, 3])("is resumed byte for byte from a saved run, after a late reply or no reply at all: reading %i", (reading) => {
    const seen = play(ONCE, until(reading));
    const state = saved(seen.state);
    const pending = batches(seen.actions, JUDGES).at(-1)!;
    const earlier = batches(seen.actions, JUDGES).slice(0, -1).map((batch) => answer(batch, passing));
    for (const result of [...earlier, undefined]) {
      const out = step({ state, result, dispatched: pending });
      expect(out.action).toEqual(pending);
      expect({ ...out.state, updated_at: "" }).toEqual({ ...state, updated_at: "" });
    }
    const done = drive(step({ state, result: answer(pending, passing), dispatched: pending }).state, { judge: passing });
    expect(done.action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(done.state.define_revision).toBeUndefined();
  });

  it("asks once more for a reply that cannot be read, under ids no other batch has: the retries of each reading are counted apart", () => {
    const { state, action, actions } = play([], undefined, (invocation, round, state) =>
      !invocation.invocation_id.includes("_retry_") && claimIdsInJudgePrompt(invocation.prompt).includes("AC-001") ? "?" : replies(ONCE)(invocation, round, state));
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    const all = batches(actions, JUDGES);
    expect(all.map(({ batch_id }) => batch_id.slice(all[0]!.batch_id.length)))
      .toEqual(["", "_retry_1", "_reading_2", "_reading_2_retry_1", "_reading_3", "_reading_3_retry_1"]);
    expect(all.slice(2).map(askedIn)).toEqual(Array(4).fill(["AC-001"]));
    expect(judged(state).every(({ verdict: given }) => given === "PASS")).toBe(true);
    expect(readings(report(actions))).toHaveLength(3);
  });

  it("is not counted by the operator's verdict_cap, nor is its retry: a cap that takes the review takes them all", () => {
    const capped = (verdict_cap: number) => play([], undefined, (invocation, round, state) =>
      readingOf(invocation) > 1 && !invocation.invocation_id.includes("_retry_") ? "?" : replies(ONCE)(invocation, round, state), { verdict_cap });
    const { action, actions } = capped(CLAIMS.length);
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(asked(actions)).toEqual([CLAIMS, ...Array(4).fill(["AC-001"])]);
    // The cap itself is unchanged: one claim more than it takes stops the first review before a judge is asked.
    const refusedRun = capped(CLAIMS.length - 1);
    expect(refusedRun.action).toMatchObject({ kind: "failed", reason: "review_budget_exceeded: 5 judge verdicts exceed the configured cap of 4" });
    expect(batches(refusedRun.actions, JUDGES)).toEqual([]);
  });

  it.each([2, 3])("stops the run by name when it cannot be read either, and the readings before it decide nothing: reading %i", (unread) => {
    const { state, action } = play([], undefined, (invocation, round, state) =>
      readingOf(invocation) === unread ? "?" : replies(ONCE)(invocation, round, state));
    expect(action).toEqual({ kind: "failed", step: "self_check", reason:
      "judge_reply_unreadable: genius:borges on claude-opus-5-5 (parse_error) gave no readable verdict on AC-001 in 2 replies. " +
      "An earlier reading of this document refused these claims, and a refusal counts only when two readings give it, so nothing was revised." });
    expect(state.define_revision).toBeUndefined();
  });
});

describe("the run that reads a refusal again", () => {
  const interactive = { planning_stage: undefined, accepted_intent_v1: undefined };
  const asksOperator = (action: NextAction) => action.kind === "ask_user" && action.header.includes("AC-002");

  it("is an interactive planning run too: its operator is asked about a claim only once two readings refuse it", () => {
    const twice = play([{ "AC-002": [fail("One."), fail("Two.")] }], asksOperator, undefined, interactive);
    expect(asksOperator(twice.action)).toBe(true);
    expect(asked(twice.actions)).toEqual([CLAIMS, ["AC-002"]]);
    const once = play([{ "AC-002": [fail("One.")] }], asksOperator, undefined, interactive);
    expect(once.action).toMatchObject({ kind: "done" });
    expect(asked(once.actions)).toEqual([CLAIMS, ["AC-002"], ["AC-002"]]);
  });

  it("reads again what its policy refuses and nothing else: an interactive run does not refuse an INCONCLUSIVE", () => {
    const { actions } = play([{ "AC-002": REFUSED_TWICE }], undefined, undefined, interactive);
    expect(asked(actions)).toEqual([CLAIMS]);
  });

  it("is a planning run: any other judges its document once", () => {
    const failing = ({ prompt }: Invocation) => JSON.stringify(claimIdsInJudgePrompt(prompt).map((id) => ({ ...pass(id), ...fail("No.") })));
    const { action } = step({ state: selfCheckState(2, false) });
    if (action.kind !== "spawn_subagents") throw new Error(`Expected the judges, got ${action.kind}`);
    const replied = { kind: "subagent_batch_result" as const, batch_id: action.batch_id,
      responses: action.invocations.map((invocation) => ({ invocation_id: invocation.invocation_id, raw_text: failing(invocation) })) };
    const { state } = step({ state: step({ state: selfCheckState(2, false) }).state, result: replied, dispatched: action });
    expect(state.pending_completion!.verification!.distribution.FAIL).toBe(2);
    expect(state.pending_completion).not.toHaveProperty("refusal_readings");
  });
});

describe("a claim judged by two models", () => {
  const ARCHITECTURE = "ARCH-HEXAGONAL";
  const TEXT: Readonly<Record<string, string>> = { ...DOCUMENT, technical_specification: "The parser sits behind a hexagonal boundary." };
  type Pair = readonly [first: Verdict, panel: Verdict];

  /** A standard Define whose readings of its architecture claim are `pairs`, one verdict per model; it stops at its first revision. */
  const panel = (pairs: readonly Pair[]) => drive(hostedState({}, "standard"), {
    draft: (section) => TEXT[section] ?? "Nothing to add.",
    judge: (invocation, round, state) => replies([{ [ARCHITECTURE]: pairs.map((pair) => pair[invocation.model === panel_reviewer.model ? 1 : 0]) }])(invocation, round, state),
  }, atRevision);

  it.each<[string, Pair]>([
    ["one refuses it", [ok("Yes."), fail("No.")]],
    ["the two disagree on it, which does not say which one is wrong", [ok("Yes."), verdict("SPEC-COMPLETE", "Enough.")]],
  ])("is read again by both when %s", (_name, first) => {
    const { state, action, actions } = panel([first, [ok("Two."), ok("Two.")], [ok("Three."), ok("Three.")]]);
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    const again = batches(actions, JUDGES).slice(1);
    expect(again).toHaveLength(2);
    for (const { invocations } of again) {
      expect(invocations.map(({ prompt, model_route }) => [claimIdsInJudgePrompt(prompt), model_route]))
        .toEqual([[[ARCHITECTURE], reviewer], [[ARCHITECTURE], panel_reviewer]]);
    }
    expect(judged(state).filter(({ claim_id }) => claim_id === ARCHITECTURE).map(({ model, rationale }) => [model, rationale]))
      .toEqual([[reviewer.model, "Three."], [panel_reviewer.model, "Three."]]);
    // The judges are observed on the reading that decides, not once per reading.
    expect(state.reliability_observations.map(({ claim_id, judge_was_correct }) => [claim_id, judge_was_correct]))
      .toEqual([[ARCHITECTURE, true], [ARCHITECTURE, true]]);
    expect(readings(report(actions)).map((line) => [line.split(" | ")[1], line.split(" | ")[3]]))
      .toEqual(["1", "2", "3"].flatMap((reading) => [[reading, reviewer.model], [reading, panel_reviewer.model]]));
  });

  it("is refused by two readings when one model refuses it in the first, and the other in the second", () => {
    const { state, actions } = panel([[fail("The first model."), ok("Yes.")], [ok("Yes."), fail("The other model.")]]);
    expect(batches(actions, JUDGES)).toHaveLength(2);
    expect(findings(state)).toEqual([[[ARCHITECTURE, ["PASS: Yes.", "FAIL: The other model."]]]]);
  });
});
