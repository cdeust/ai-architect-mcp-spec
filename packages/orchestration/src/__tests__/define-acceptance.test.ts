/**
 * The operator accepts a planning run's Define before its Plan is drafted
 * (define-acceptance.ts): the pause, the Define read while it waits, the two
 * answers, and each refusal. Driven through step() as a host drives it, with
 * the action it saved as `dispatched`.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  defineEnvelopeText, readDefineHandoff, readReviewedPlan, step,
  type ActionResult, type NextAction, type PipelineState, type StepOutput,
} from "../index.js";
import { DEFINE_ACCEPTANCE_QUESTION } from "../define-acceptance.js";
import { batch, drafted, judged, reply, scopeReviewed } from "./helpers/planning-gate.js";

/** The question of the contract, byte for byte (architect-os reads these exact bytes). */
const CONTRACT_QUESTION = '{"kind":"ask_user","question_id":"define_acceptance","header":"Accept the specification?",' +
  '"description":"The independent review passed this specification; read it with get_pipeline_state format define_handoff_v1, ' +
  'then accept it to draft the Plan from it unchanged, or stop to end the run.",' +
  '"options":[{"label":"accept","description":"Draft the Plan from this specification"},' +
  '{"label":"stop","description":"End this run; the specification is not accepted"}],"multi_select":false}';

const proposal = { step: "delivery", objective: "Verify the saved commit.", verification: "Replay AC-001.", acceptance_ids: ["AC-001"] };
const answer = (selected: string[], freeform?: string, question_id = "define_acceptance"): ActionResult =>
  ({ kind: "user_answer", question_id, selected, ...(freeform === undefined ? {} : { freeform }) });
const ACCEPT = answer(["accept"], "");
// The closed names of the contract, written out: a test that read them from the module would follow a change of them.
const DEFINE_DECLINED = "define_declined";
const DEFINE_CHANGED = "define_changed_after_acceptance";
const DEFINE_NOT_ACCEPTED = {
  code: "define_not_accepted", message: "The operator has not accepted this Define: no Plan is drafted or served from it.",
};
const DEFINE_ACCEPTANCE_UNREAD =
  'define_acceptance: the answer is not selected ["accept"] or ["stop"] without words; the question is still pending.';

/** The run stopped on the pause, as the host saved it. */
function paused(): StepOutput {
  const out = step({ state: scopeReviewed() });
  expect(JSON.stringify(out.action)).toBe(CONTRACT_QUESTION);
  return out;
}

const answered = (at: StepOutput, result: ActionResult) => step({ state: at.state, result, dispatched: at.action });
const defineText = (state: PipelineState, action: NextAction | null): string => {
  const read = readDefineHandoff(state, action);
  if (!("handoff" in read)) throw new Error(`Expected the Define, got ${JSON.stringify(read)}`);
  return defineEnvelopeText(read.handoff);
};
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** From the accepted draft to done: the drafter's proposal, the reviewer's clear verdict, the report. */
function complete(drafting: StepOutput): StepOutput {
  const draft = batch(drafting);
  const reviewing = step({ state: drafting.state, result: reply(draft, proposal, drafted), dispatched: draft });
  const review = batch(reviewing);
  const plan_sha256 = JSON.parse(review.invocations[0]!.prompt.split("\n\n")[1]!).plan.plan_sha256;
  const settled = step({ state: reviewing.state, result: reply(review, { plan_sha256, status: "clear", findings: [] }, judged), dispatched: review });
  if (settled.action.kind !== "write_file") throw new Error(`Expected the report, got ${settled.action.kind}`);
  const { path, content } = settled.action;
  return step({ state: settled.state, result: { kind: "file_written", path, bytes: Buffer.byteLength(content) }, dispatched: settled.action });
}

describe("the operator's acceptance of a planning run's Define", () => {
  it("stops on the one fixed question once the Define passed, before any Plan action, and serves the Define meanwhile", () => {
    const at = paused();
    expect(at.state.current_step).toBe("implementation_gate");
    expect(at.state.planning).toBeUndefined();
    expect(at.state).not.toHaveProperty("accepted_define");
    expect(defineText(at.state, at.action)).toContain('"run_id":"run_plan_review"');
    // While the question waits, a later step without its answer asks it again and drafts nothing.
    expect(step({ state: at.state, dispatched: at.action }).action).toEqual(DEFINE_ACCEPTANCE_QUESTION);
  });

  // spec-slice: define-acceptance (docs/diagrams/spec-slice.json: this test proves the capability)
  it("records the accepted Define's digest, drafts the Plan from it, and serves at done exactly the Define it paused on", () => {
    const at = paused();
    const shown = defineText(at.state, at.action);
    const drafting = answered(at, ACCEPT);
    expect(drafting.state.accepted_define).toEqual({ define_sha256: sha256(shown + "\n") });
    expect(batch(drafting)).toMatchObject({ purpose: "draft", batch_id: expect.stringMatching(/^spec_plan_draft_/) });
    // The drafter reads that Define, unchanged.
    expect(batch(drafting).invocations[0]!.prompt).toContain(JSON.stringify(JSON.parse(shown).handoff));

    const done = complete(drafting);
    expect(done.action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
    expect(defineText(done.state, done.action)).toBe(shown);
    const read = readDefineHandoff(done.state, done.action);
    if (!("handoff" in read)) throw new Error("Expected the Define");
    expect(readReviewedPlan(done.state, read.handoff, "delivery")).toMatchObject({
      reviewed_plan: { define_sha256: done.state.accepted_define!.define_sha256, proposal },
    });
  });

  it("ends the run failed on stop, drafts no Plan, and reads no later answer", () => {
    const at = paused();
    const stopped = answered(at, answer(["stop"], ""));
    expect(stopped.action).toEqual({ kind: "failed", step: "implementation_gate", reason: DEFINE_DECLINED });
    expect(stopped.state.current_step).toBe("complete");
    expect(stopped.state.planning).toBeUndefined();
    expect(stopped.state).not.toHaveProperty("accepted_define");
    expect(readDefineHandoff(stopped.state, stopped.action)).toHaveProperty("error.code", "define_not_pending");
    // An accept sent after the stop finds the run complete: no acceptance and no Plan.
    const late = step({ state: stopped.state, result: ACCEPT, dispatched: DEFINE_ACCEPTANCE_QUESTION });
    expect(late.action.kind).toBe("done");
    expect(late.state).not.toHaveProperty("accepted_define");
    expect(late.state.planning).toBeUndefined();
  });

  it("reads no answer when the pause is not the pending action", () => {
    const state = scopeReviewed();
    const scopeReview = { kind: "spawn_subagents", purpose: "judge", batch_id: "self_check_scope_coverage", invocations: [] } as unknown as NextAction;
    const otherQuestion = { ...DEFINE_ACCEPTANCE_QUESTION, description: "Accept?" };
    for (const dispatched of [undefined, null, scopeReview, otherQuestion]) {
      const out = step({ state, result: ACCEPT, dispatched });
      expect(out.action, JSON.stringify(dispatched)).toEqual(DEFINE_ACCEPTANCE_QUESTION);
      expect(out.state).not.toHaveProperty("accepted_define");
      expect(out.messages).toEqual([]);
    }
  });

  it.each([
    ["another question's id", answer(["accept"], "", "implementation_gate")],
    ["a label in other case", answer(["Accept"], "")],
    ["both labels", answer(["accept", "stop"], "")],
    ["the label typed as words", answer([], "accept")],
    ["the label with words beside it", answer(["accept"], "yes")],
    ["the stop label with words beside it", answer(["stop"], "no")],
    ["no choice", answer([], "")],
    ["a label of no option", answer(["implement"])],
  ])("asks the same question again, unchanged and with a named warning, for %s", (_name, result) => {
    const at = paused();
    const out = answered(at, result);
    expect(JSON.stringify(out.action)).toBe(CONTRACT_QUESTION);
    expect({ ...out.state, updated_at: "" }).toEqual({ ...at.state, updated_at: "" });
    expect(out.messages).toEqual([{ level: "warn", text: DEFINE_ACCEPTANCE_UNREAD }]);
  });

  it("accepts an answer without a freeform field", () => {
    expect(answered(paused(), answer(["accept"])).state.accepted_define).toBeDefined();
  });

  /** Another digest than the accepted Define's: the record of an acceptance of another Define. */
  const elsewhere = { define_sha256: "0".repeat(64) };

  it("ends the run when its Define is not the accepted one after the acceptance", () => {
    const drafting = answered(paused(), ACCEPT);
    // A section edited after the acceptance: the scope review no longer covers the Define, which projects none.
    const edited = { ...drafting.state, sections: drafting.state.sections.map((section) => section.section_type === "requirements"
      ? { ...section, content: "- FR-001: Keep the validated commit and its tag." } : section) };
    const unprojected = { ...drafting.state, sections: drafting.state.sections.map((section) => ({ ...section, status: "failed" as const })) };
    // The Define still projects, and it is not the one the run accepted.
    const other = { ...drafting.state, accepted_define: elsewhere };
    for (const state of [edited, unprojected, other]) {
      const out = step({ state, result: reply(batch(drafting), proposal, drafted), dispatched: drafting.action });
      expect(out.action).toEqual({ kind: "failed", step: "implementation_gate", reason: DEFINE_CHANGED });
      expect(out.state.current_step).toBe("complete");
      expect(out.state.planning?.proposal).toBeUndefined();
    }
    // The same Define, accepted, goes on to its Plan.
    const same = step({ state: drafting.state, result: reply(batch(drafting), proposal, drafted), dispatched: drafting.action });
    expect(batch(same).purpose).toBe("judge");
  });

  it("serves at done only the accepted Define, and none of a run that accepted none", () => {
    const done = complete(answered(paused(), ACCEPT));
    expect(readDefineHandoff(done.state, done.action)).toHaveProperty("handoff");
    expect(readDefineHandoff({ ...done.state, accepted_define: elsewhere }, done.action)).toEqual({ error: DEFINE_NOT_ACCEPTED });
    expect(readDefineHandoff({ ...done.state, accepted_define: undefined }, done.action)).toEqual({ error: DEFINE_NOT_ACCEPTED });
    // The checkpoint's Define changed after the acceptance is refused before the digest is read.
    const edited = { ...done.state, sections: done.state.sections.map((section) => section.section_type === "requirements"
      ? { ...section, content: "- FR-001: Keep the validated commit and its tag." } : section) };
    expect(readDefineHandoff(edited, done.action)).toHaveProperty("error.code", "define_not_ready");
  });

  it("asks a checkpoint saved in the middle of a Plan review without an acceptance, and reads no reply to its draft", () => {
    const drafting = answered(paused(), ACCEPT);
    const earlier = { ...drafting.state, accepted_define: undefined };
    const out = step({ state: earlier, result: reply(batch(drafting), proposal, drafted), dispatched: drafting.action });
    expect(out.action).toEqual(DEFINE_ACCEPTANCE_QUESTION);
    expect(out.state.planning?.proposal).toBeUndefined();
  });

  it("is documented in docs/planning-protocol.md as the exact bytes the run asks", () => {
    const page = readFileSync(fileURLToPath(new URL("../../../../docs/planning-protocol.md", import.meta.url)), "utf8");
    expect(page).toContain("\n```json\n" + CONTRACT_QUESTION + "\n```\n");
  });

  it("serves a run without a planning request as before, with no acceptance", () => {
    const at = paused();
    const legacy = { ...at.state, planning_request: undefined };
    const out = step({ state: legacy });
    expect(out.action.kind).toBe("write_file");
    expect(out.state).not.toHaveProperty("accepted_define");
  });
});
