/**
 * A judge reply that cannot be read is not a judgement of the text: a
 * planning run asks for it once more, and stops by name when it still cannot
 * be read. It never becomes a finding, a question or a revision.
 */
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { describe, expect, it } from "vitest";
import { PipelineStateSchema, step, type PipelineState } from "../index.js";
import {
  answer, batches, DOCUMENT, DRAFT, drafter, drive, hostedState, isBatch, JUDGES, panel_reviewer, pass, passing, reviewer,
  type Batch, type Invocation,
} from "./hosted-define-fixture.js";
import { selfCheckState } from "./verify-budget-fixture.js";

// A case that computes much, in this process, waits for nothing outside it: Vitest's default of 5 s cannot end it and
// would only read how fast the host is (docs/design/no-admitted-failure.md).
const NO_CLOCK = { timeout: 0 };

const CLAIMS = ["FR-001", "FR-002", "AC-001", "AC-002", "AC-003"];
const askedIn = (batch: Batch) => batch.invocations.flatMap(({ prompt }) => claimIdsInJudgePrompt(prompt));
const asksAbout = (invocation: Invocation, claim: string) => claimIdsInJudgePrompt(invocation.prompt).includes(claim);
const judged = (state: PipelineState) => state.pending_completion?.verification?.judge_verdicts ?? [];
const saved = (state: PipelineState) => PipelineStateSchema.parse(JSON.parse(JSON.stringify(state)));

/** The judges' reply to an invocation of the criteria, by round; every other invocation passes. */
const criteria = (...replies: ReadonlyArray<string | undefined | ((invocation: Invocation) => string)>) =>
  (invocation: Invocation, round: number) => {
    if (!asksAbout(invocation, "AC-002") || round >= replies.length) return passing(invocation);
    const reply = replies[round];
    return typeof reply === "function" ? reply(invocation) : reply;
  };
const without = (claim: string) => ({ prompt }: Invocation) =>
  JSON.stringify(claimIdsInJudgePrompt(prompt).filter((id) => id !== claim).map(pass));

const define_grounding_v1 = {
  commit: "a".repeat(40), tree: "b".repeat(40), producer: { version: "0.15.0", binary_sha256: "c".repeat(64) },
  graph_stats: { nodes: 2, edges: 1, communities: 1, processes: 0 },
  matched_symbols: [{ qualified_name: "src/reader.ts::read", file_path: "src/reader.ts", match_mode: "exact_name" as const }],
};

describe("a hosted Define whose judge reply cannot be read", () => {
  it.each([
    ["prose", "I could not finish this review."],
    ["an empty text", ""],
    ["no text", undefined],
    ["one object for several claims", JSON.stringify(pass("AC-001"))],
  ])("asks that judge again after %s, and passes on the readable reply without a revision", (_name, reply) => {
    const { state, action, actions } = drive(hostedState({ define_grounding_v1 }), { judge: criteria(reply) });
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(state.define_revision).toBeUndefined();
    expect(batches(actions, DRAFT)).toHaveLength(4);
    const [first, again, ...more] = batches(actions, JUDGES);
    expect(more).toEqual([]);
    const lost = first!.invocations.find((invocation) => asksAbout(invocation, "AC-002"))!;
    expect(first!.invocations.length).toBeGreaterThan(1);
    // The same question to the same judge on the same route, under ids of its own.
    expect(again!.batch_id).toBe(first!.batch_id + "_retry_1");
    expect(again!.invocations).toEqual([{ ...lost, invocation_id: `self_check_judge_0000${first!.batch_id.slice("self_check_verify".length)}_retry_1` }]);
    expect(lost.prompt).toContain("src/reader.ts::read");
    expect(judged(state).map(({ claim_id }) => claim_id)).toEqual(CLAIMS);
    expect(judged(state).every(({ verdict, caveats }) => verdict === "PASS" && caveats.length === 0)).toBe(true);
    const ids = state.model_receipts!.map(({ invocation_id }) => invocation_id);
    expect(ids).toEqual(expect.arrayContaining([...first!.invocations, ...again!.invocations].map(({ invocation_id }) => invocation_id)));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each([
    ["leaves out", without("AC-002")],
    ["answers twice", ({ prompt }: Invocation) => JSON.stringify([...claimIdsInJudgePrompt(prompt), "AC-002"].map(pass))],
    ["answers with an unknown verdict", ({ prompt }: Invocation) =>
      JSON.stringify(claimIdsInJudgePrompt(prompt).map((id) => ({ ...pass(id), ...(id === "AC-002" && { verdict: "MAYBE" }) })))],
  ])("asks again only the claim the reply %s, and keeps the verdicts it read", (_name, reply) => {
    const read = drive(hostedState(), {
      judge: (invocation, round) => round === 0 ? criteria(reply)(invocation, 0)
        : JSON.stringify([{ ...pass("AC-002"), verdict: "SPEC-COMPLETE", rationale: "Read the second time." }]),
    });
    expect(read.action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(read.state.define_revision).toBeUndefined();
    expect(batches(read.actions, JUDGES).map(askedIn)).toEqual([CLAIMS, ["AC-002"]]);
    expect(judged(read.state).map(({ claim_id, verdict, rationale }) => [claim_id, verdict, rationale])).toEqual(
      CLAIMS.map((id) => id === "AC-002" ? [id, "SPEC-COMPLETE", "Read the second time."] : [id, "PASS", `Checked ${id}.`]));
  });

  it("stops by name when the reply still cannot be read: no finding, no question, no revision", () => {
    const { state, action, actions } = drive(hostedState(), { judge: criteria("Not a verdict.", "Still not one.") });
    const reason = "judge_reply_unreadable: genius:borges on claude-opus-5-5 (parse_error) gave no readable verdict on " +
      "AC-001, AC-002, AC-003 after 2 replies. The text was not judged on these claims, so nothing was revised.";
    expect(action).toEqual({ kind: "failed", step: "self_check", reason });
    expect(state.current_step).toBe("complete");
    expect([state.errors.at(-1), state.error_kinds.at(-1)]).toEqual([reason, "upstream_failure"]);
    expect(state.define_revision).toBeUndefined();
    expect(state.pending_completion ?? null).toBeNull();
    expect(actions.some(({ kind }) => kind === "ask_user")).toBe(false);
    expect(batches(actions, DRAFT)).toHaveLength(4);
    expect(batches(actions, JUDGES)).toHaveLength(2);
    expect(state.sections.map(({ content }) => content)).toEqual(Object.values(DOCUMENT));
  });

  it("stops an interactive run too, without asking its operator about the text", () => {
    const interactive = hostedState({ planning_stage: undefined, accepted_intent_v1: undefined });
    const { state, action, actions } = drive(interactive, { judge: criteria("Not a verdict.", "Still not one.") });
    expect(action).toMatchObject({ kind: "failed", step: "self_check", reason: expect.stringMatching(/^judge_reply_unreadable: genius:borges /) });
    expect(batches(actions, JUDGES)).toHaveLength(2);
    const asked = actions.slice(actions.findIndex(isBatch(JUDGES))).filter(({ kind }) => kind === "ask_user");
    expect(asked).toEqual([]);
    expect(state.define_revision).toBeUndefined();
  });

  it("names each judge that stayed unread and why, and no claim that was read", () => {
    const { action } = drive(hostedState(), {
      judge: (invocation, round) => asksAbout(invocation, "FR-002") ? (round === 0 ? "?" : undefined)
        : round === 0 ? without("AC-003")(invocation) : "[]",
    });
    expect(action).toMatchObject({ kind: "failed", reason: expect.stringContaining(
      "genius:aristotle on claude-opus-5-5 (judge_invocation_failed) gave no readable verdict on FR-001, FR-002 after 2 replies; " +
      "genius:borges on claude-opus-5-5 (parse_error) gave no readable verdict on AC-003 after 2 replies.") });
  });

  it("names only the judge still unread when the other answered the second time", () => {
    const { action } = drive(hostedState(), { judge: (invocation, round) => round === 1 && asksAbout(invocation, "FR-002") ? passing(invocation) : "?" });
    expect(action).toMatchObject({ kind: "failed", reason: "judge_reply_unreadable: genius:borges on claude-opus-5-5 (parse_error) gave no readable " +
      "verdict on AC-001, AC-002, AC-003 after 3 replies. The text was not judged on these claims, so nothing was revised." });
  });

  it("is asked again while each reply reads a claim more, and passes on the last of them", () => {
    const { state, action, actions } = drive(hostedState(), { judge: ({ prompt }) => JSON.stringify(claimIdsInJudgePrompt(prompt).slice(0, 1).map(pass)) });
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    // FR-001 and AC-001 are read first, then FR-002 and AC-002, then AC-003.
    expect(batches(actions, JUDGES).map(askedIn)).toEqual([CLAIMS, ["FR-002", "AC-002", "AC-003"], ["AC-003"]]);
    expect(judged(state).map(({ claim_id, verdict }) => [claim_id, verdict])).toEqual(CLAIMS.map((id) => [id, "PASS"]));
  });

  it("stops at the first reply that reads no claim more, however many it read before", () => {
    const reads = [1, 1, 0];
    const { action, actions } = drive(hostedState(), {
      judge: (invocation, round) => asksAbout(invocation, "AC-003") ? JSON.stringify(claimIdsInJudgePrompt(invocation.prompt).slice(0, reads[round]).map(pass)) : passing(invocation),
    });
    expect(batches(actions, JUDGES)).toHaveLength(3);
    expect(action).toMatchObject({ kind: "failed", reason: "judge_reply_unreadable: genius:borges on claude-opus-5-5 (parse_error) gave no readable " +
      "verdict on AC-003 after 3 replies. The text was not judged on these claims, so nothing was revised." });
  });

  it("keeps a verdict it read, and every claim in the reason it stops, whole", NO_CLOCK, () => {
    const rationale = "r".repeat(5_000);
    const long = ({ prompt }: Invocation) =>
      JSON.stringify(claimIdsInJudgePrompt(prompt).filter((id) => id !== "AC-002").map((id) => ({ ...pass(id), rationale })));
    let judges = 0;
    const { state } = drive(hostedState(), { judge: criteria(long) }, (action) => isBatch(JUDGES)(action) && judges++ === 1);
    expect(state.verification_plan!.retry!.verdicts.find((verdict) => verdict?.claim_id === "AC-001")).toMatchObject({ rationale });

    const ids = Array.from({ length: 400 }, (_, n) => `AC-${String(n + 1).padStart(3, "0")}`);
    const { action } = drive(hostedState(), {
      draft: (section) => section === "acceptance_criteria" ? ids.map((id, n) => `- ${id}: Stop when asked (FR-00${1 + n % 2}).`).join("\n")
        : section === "testing" ? `Replay ${ids.join(", ")}.` : undefined,
      judge: (invocation) => asksAbout(invocation, "FR-001") ? passing(invocation) : "?",
    });
    const reason = action.kind === "failed" ? action.reason : "";
    expect(ids.filter((id) => !new RegExp(`\\b${id}\\b`).test(reason))).toEqual([]);
    expect(reason).toMatch(/^judge_reply_unreadable: .* after 2 replies\. The text was not judged on these claims, so nothing was revised\.$/s);
  });

  it("still revises the text a judge did find inconclusive", () => {
    const inconclusive = ({ prompt }: Invocation) => JSON.stringify(claimIdsInJudgePrompt(prompt).map((id) =>
      ({ ...pass(id), ...(id === "AC-002" && { verdict: "INCONCLUSIVE", rationale: "It names no output." }) })));
    const revised = DOCUMENT.acceptance_criteria!.replace("before any publication", "and print `stopped`");
    const { state, action, actions } = drive(hostedState(), {
      judge: (invocation, round) => round === 0 ? criteria(inconclusive)(invocation, 0) : passing(invocation),
      draft: (section, _state, prompt) => section === "acceptance_criteria" && prompt.includes("<revision>") ? revised : undefined,
    });
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(state.define_revision?.rounds).toHaveLength(1);
    expect(state.define_revision!.rounds[0]!.findings[0]!.verdicts).toEqual([
      { reviewer: "genius:borges, claude-opus-5-5", verdict: "INCONCLUSIVE", reason: "It names no output." },
    ]);
    expect(batches(actions, JUDGES)).toHaveLength(2);
  });
});

describe("the judge batch a host resumes", () => {
  const unread = criteria("?");
  const atRetry = () => {
    let judges = 0;
    const seen = drive(hostedState(), { judge: unread }, (action) => isBatch(JUDGES)(action) && judges++ === 1);
    const [first, again] = batches(seen.actions, JUDGES);
    expect(again!.batch_id).toBe(first!.batch_id + "_retry_1");
    return { state: saved(seen.state), first: first!, again: again! };
  };

  it("is the retry, byte for byte, after a late reply to the first batch or no reply at all", () => {
    const { state, first, again } = atRetry();
    for (const result of [answer(first, passing), undefined]) {
      const out = step({ state, result, dispatched: again });
      expect(out.action).toEqual(again);
      expect({ ...out.state, updated_at: "" }).toEqual({ ...state, updated_at: "" });
    }
  });

  it("reads the retry only from the route it was asked on", () => {
    const { state, again } = atRetry();
    const reply = answer(again, passing);
    const elsewhere = { ...reply, responses: reply.responses.map((response) =>
      ({ ...response, model_receipt: { ...panel_reviewer, session_id: "elsewhere" } })) };
    expect(step({ state, result: elsewhere, dispatched: again }).action)
      .toMatchObject({ kind: "failed", reason: expect.stringContaining("route_refused (route_mismatch)") });
  });

  const plan = { step: "delivery", drafter, reviewer, panel_reviewer };
  const dispatched = (state: PipelineState) => {
    const out = step({ state });
    if (out.action.kind !== "spawn_subagents") throw new Error(`Expected judges, got ${out.action.kind}`);
    return { state: saved(out.state), action: out.action };
  };

  it("asks the second judge of an architecture claim again on the panel reviewer's route", () => {
    const { state, action } = dispatched(selfCheckState(2, true, { planning_request: plan }));
    const reply = answer(action, (invocation) => invocation.model === panel_reviewer.model ? "" : passing(invocation));
    const out = step({ state, result: reply, dispatched: action });
    const again = batches([out.action], JUDGES)[0]!;
    expect(again.invocations.map(({ model, model_route }) => [model, model_route])).toEqual([[panel_reviewer.model, panel_reviewer]]);
    expect(askedIn(again)).toEqual(["ARCH-HEXAGONAL"]);
    const done = step({ state: saved(out.state), result: answer(again, passing), dispatched: again });
    expect(done.state.verification_plan).toBeNull();
    expect(judged(done.state).map(({ claim_id, model }) => [claim_id, model])).toEqual([
      ["FR-001", reviewer.model], ["FR-002", reviewer.model], ["ARCH-HEXAGONAL", reviewer.model], ["ARCH-HEXAGONAL", panel_reviewer.model],
    ]);
  });

  it("is read when an earlier version saved it", () => {
    const { state, action } = dispatched(selfCheckState(2, false, { planning_request: plan }));
    const { batch_id, claim_ids, judges, sampled } = state.verification_plan!;
    const earlier = saved({ ...state, verification_plan: { batch_id, claim_ids, judges, sampled } });
    expect(step({ state: earlier }).action).toEqual(action);
    const read = step({ state: earlier, result: answer(action, passing), dispatched: action });
    expect(judged(read.state).map(({ verdict }) => verdict)).toEqual(["PASS", "PASS"]);
  });

  it("stops the run when its claims are no longer those that were asked", () => {
    const { state, action } = dispatched(selfCheckState(2, false, { planning_request: plan }));
    const { claim_ids } = state.verification_plan!;
    const { judges } = state.verification_plan!;
    for (const moved of [{ claim_ids: [...claim_ids].reverse() }, { claim_ids: [...claim_ids, "FR-003"], judges: [...judges, judges[0]!] }]) {
      const held = { ...state, verification_plan: { ...state.verification_plan!, ...moved } };
      // A resumed host is not asked a batch whose reply could not be matched.
      for (const result of [answer(action, passing), undefined]) {
        const out = step({ state: held, result, dispatched: action });
        expect(out.action).toMatchObject({ kind: "failed", step: "self_check", reason: expect.stringContaining("(plan_mismatch)") });
        expect(out.state.pending_completion ?? null).toBeNull();
      }
    }
  });

  it("is asked anew in a run without a planning request, for the claims it now holds, and names what changed in a late reply", () => {
    const { state, action } = dispatched(selfCheckState(2, false));
    const { claim_ids, judges } = state.verification_plan!;
    const held = { ...state, verification_plan: { ...state.verification_plan!, claim_ids: [...claim_ids, "FR-003"], judges: [...judges, judges[0]!] } };
    const again = step({ state: held });
    expect(again.action).toEqual(action);
    expect(again.state.verification_plan).toEqual(state.verification_plan);
    const changed = (claims: { claim_ids: string[]; judges: typeof judges }) => judged(step({
      state: { ...state, verification_plan: { ...state.verification_plan!, ...claims } },
      result: { kind: "subagent_batch_result", batch_id: action.batch_id, responses: [] },
    }).state);
    const unmatched = (claim_id: string, judge: unknown, kind: string) => expect.objectContaining({
      claim_id, judge, verdict: "INCONCLUSIVE", caveats: ["plan_mismatch", `mismatch_kind:${kind}`], confidence: 0,
      rationale: "Plan mismatch between Phase A and Phase B — original verdict cannot be parsed without JudgeRequest context",
    });
    const more = { claim_ids: [...claim_ids, "FR-003"], judges: [...judges, judges[0]!] };
    expect(changed(more)).toEqual(more.claim_ids.map((claim, slot) => unmatched(claim, more.judges[slot], "content_mutation")));
    // As many claims, one of them another; then the same claims in another order.
    const other = [claim_ids[0]!, "FR-003"];
    expect(changed({ claim_ids: other, judges })).toEqual(other.map((claim, slot) => unmatched(claim, judges[slot], "content_mutation")));
    const reversed = [...claim_ids].reverse();
    expect(changed({ claim_ids: reversed, judges })).toEqual(reversed.map((claim, slot) => unmatched(claim, judges[slot], "ordering_regression")));
  });

  it("is not asked again in a run without a planning request: the claim is reported unjudged, as before", () => {
    const { state, action } = dispatched(selfCheckState(2, false));
    const out = step({ state, result: answer({ ...action, invocations: action.invocations.map((invocation) => ({ ...invocation, model_route: reviewer })) }, () => "?") });
    expect(batches([out.action], JUDGES)).toEqual([]);
    expect(judged(out.state).map(({ verdict, caveats }) => [verdict, caveats])).toEqual([["INCONCLUSIVE", ["parse_error"]], ["INCONCLUSIVE", ["parse_error"]]]);
  });

  it("is not read twice: a late copy of its reply leaves the rule's verdicts and the count of the claims to judge", () => {
    const { state, action } = dispatched(selfCheckState(2, false));
    const ruled = { ...state.sections[0]!, section_type: "acceptance_criteria" as const, content: "- AC-001: `grep -c stop log` prints 1." };
    const read = { ...state, verification_plan: null, sections: [...state.sections, ruled] };
    const out = step({ state: read, result: { kind: "subagent_batch_result", batch_id: action.batch_id, responses: [] } });
    const { judge_verdicts, total_subjective_claims } = out.state.pending_completion!.verification!;
    expect(judge_verdicts!.map(({ judge, claim_id }) => [judge.kind, claim_id])).toEqual([["rule", "AC-001"]]);
    expect(total_subjective_claims).toBe(2);
  });
});
