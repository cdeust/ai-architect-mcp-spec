import { expectOptionRetry } from "./expect-option-retry.js";
import { describe, expect, it } from "vitest";
import { makeCannedDispatcher, newPipelineState, PipelineStateSchema, step, type PipelineState } from "../index.js";
import { DEFAULT_VERIFY_BUDGET } from "../handlers/self-check-verify-budget.js";
import { selfCheckState } from "./verify-budget-fixture.js";

const base = newPipelineState({ run_id: "wrong-host", feature_description: "x", prd_context: "feature" });
const completion = { summary: "PRD ready", artifacts: [] };
const clarify: PipelineState = { ...base, current_step: "clarification" };
const answeredRounds = Array.from({ length: 8 }, (_, i) => ({
  round: i + 1, asked_at: "now", question: "Detail?", answer: "given",
}));
const offered = { ...clarify, clarifications: answeredRounds, clarification_continue_pending: true };
const TWICE = "the same unmatched answer was given twice.";
/** A document of more claims than the invocations its operator allows: the run asks which to judge. */
const budgeted = () => selfCheckState(22, true, { verify_budget: { ...DEFAULT_VERIFY_BUDGET, invocation_cap: 20 } });
const cases = [
  { id: "prd_context", state: { ...base, current_step: "context_detection", prd_context: null, feature_description: "bug" }, other: "feature", label: "release" },
  { id: "clarification_continue", state: offered, other: "continue", label: "proceed" },
  { id: "implementation_gate", state: { ...base, current_step: "implementation_gate", pending_completion: completion }, other: "Review verification findings", label: "PRD only", fallback: "PRD only" },
  { id: "self_check_verify_budget", state: budgeted(), other: "Reduced sample", label: "Full fleet", fallback: "Reduced sample" },
] satisfies Array<{ id: string; state: PipelineState; label: string; other: string; fallback?: string }>;

describe.each(cases)("an answer to $id", ({ id, state, label, other, fallback }) => {
  function submit(saved: PipelineState, selected: string[], freeform?: string) {
    return step({ state: saved, result: { kind: "user_answer", question_id: id, selected, freeform } });
  }

  it.each(["string", "null"])("asks again after a %s selected field", (shape) => {
    const saved = { ...state, unmatched_replies: { [id]: ["an earlier one"], other: ["x"] } };
    // Direct reducer callers can bypass the MCP input schema.
    const malformed = (shape === "string" ? label : null) as unknown as string[];
    const out = submit(saved, malformed, label);
    expect(out.action).toEqual(submit(saved, ["unknown"]).action);
    expect(out.action).toMatchObject({ kind: "ask_user", question_id: id });
    expect(out.state.unmatched_replies).toEqual({ [id]: ["an earlier one", expect.any(String)], other: ["x"] });
    expect(out.messages).toEqual([]);
  });

  it.each(["conflicting fields", "multiple selections"])("asks again as long as %s say something new, across saved states, and resolves the one given twice", (shape) => {
    const answers: Array<[string[], string?]> = shape === "multiple selections"
      ? [[[label, other]], [[label, label]], [[label, "unknown"]], [[other, label]], [["a", "b"]], [["b", "a"]]]
      : [[[label], "do not approve"], [[other], "do not approve"], [[], "do not approve"], [["unknown"]], [["unknown"], "do not approve"], [[label], "wait"]];
    let saved: PipelineState = state;
    for (const [n, [selected, freeform]] of answers.entries()) {
      const out = submit(saved, selected, freeform);
      expect(out.action).toMatchObject({ kind: "ask_user", question_id: id });
      expect(out.state.unmatched_replies[id]).toHaveLength(n + 1);
      saved = PipelineStateSchema.parse(JSON.parse(JSON.stringify(out.state)));
    }
    // Neither its case nor its spacing makes an answer new.
    const [selected, freeform] = answers[1]!;
    const out = submit(saved, selected.map((each) => ` ${each.toUpperCase()} `), freeform?.replace(" ", "  "));
    if (!fallback) {
      expect(out.state.unmatched_replies).toEqual(saved.unmatched_replies);
      expect(out.action).toEqual({ kind: "failed", step: state.current_step, reason: `${id}: ${TWICE}` });
      return;
    }
    expect(out.state.unmatched_replies).toEqual({});
    expect(out.messages).toContainEqual({ level: "warn", text: `${id}: ${TWICE} Using "${fallback}".` });
    if (id === "implementation_gate") expect(out.state.post_specs?.decision).toBe("prd_only");
    if (id === "self_check_verify_budget") expect(out.state.verification_plan?.sampled).toBe(true);
  });

  it("reads an answer without a typed text as one whose typed text is empty", () => {
    const once = submit(state, ["unknown"]).state;
    expect(submit(once, ["unknown"], "").state.unmatched_replies).toEqual(fallback ? {} : once.unmatched_replies);
    expect(submit(once, ["unknown"], "wait").state.unmatched_replies[id]).toHaveLength(2);
  });

  it.each(["", " \t "])("accepts a single label alongside %j with explicit undefined freeform", (blank) => {
    const out = submit(state, [label, blank]);
    expect(out.state.unmatched_replies).toEqual({});
    if (id === "implementation_gate") expect(out.state.post_specs?.decision).toBe("prd_only");
    if (id === "self_check_verify_budget") expect(out.state.verification_plan?.sampled).toBe(false);
    if (id === "clarification_continue") expect(out.state.proceed_signal).toBe(true);
    if (id === "prd_context") expect(out.state.prd_context).toBe("release");
  });

  it("leaves the input state intact after a valid answer", () => {
    const input = { ...state, unmatched_replies: { [id]: ["a", "b"], other: ["c"] } };
    const out = submit(input, [label]);
    expect(out.state.unmatched_replies).toEqual({ other: ["c"] });
    expect(out.messages.filter(message => message.level === "warn")).toEqual([]);
    expect(input.unmatched_replies).toEqual({ [id]: ["a", "b"], other: ["c"] });
  });

  it("accepts agreeing labels and resets only this question", () => {
    const out = submit({ ...state, unmatched_replies: { [id]: ["a", "b"], other: ["c"] } }, [label], label.toUpperCase());
    expect(out.state.unmatched_replies).toEqual({ other: ["c"] });
    expect(out.action).not.toMatchObject({ kind: "ask_user", question_id: id });
    expect(out.action.kind).not.toBe("failed");
  });
});

it("restores a state saved before its unmatched answers were kept", () => {
  const legacy = { ...base };
  Reflect.deleteProperty(legacy, "unmatched_replies");
  expect(PipelineStateSchema.parse(legacy).unmatched_replies).toEqual({});
});

it("finishes a headless run whose host gives every question the same wrong answer", () => {
  let out = step({ state: { ...base, current_step: "implementation_gate", pending_completion: completion } });
  const dispatch = makeCannedDispatcher();
  let questions = 0;
  while (out.action.kind !== "done" && out.action.kind !== "failed") {
    const result = out.action.kind === "ask_user"
      ? { kind: "user_answer" as const, question_id: out.action.question_id, selected: ["wrong"] }
      : dispatch(out.action);
    if (out.action.kind === "ask_user") questions++;
    expect(questions).toBeLessThanOrEqual(2);
    out = step({ state: out.state, result });
  }
  expect(questions).toBe(2);
  expect(out.action.kind).toBe("done");
  expect(out.state.post_specs?.decision).toBe("prd_only");
});

it.each(["yes", "do not proceed", "", undefined, "unknown"])("repeats the full clarification question for %j", (freeform) => {
  const out = step({ state: offered, result: { kind: "user_answer", question_id: "clarification_continue", selected: [], freeform } });
  expect(out.state.proceed_signal).toBe(false);
  expect(out.action).toEqual({
    kind: "ask_user",
    question_id: "clarification_continue",
    header: "Asked 8 questions. Proceed?",
    description: "Min for this run: 8. Usually at most: 10. 'proceed' to generate the PRD, 'continue' for more questions.\n\nYour answer was not one of the options. Choose one of: proceed, continue.",
    options: [
      { label: "proceed", description: "Generate the PRD now" },
      { label: "continue", description: "Ask another question" },
    ],
    multi_select: false,
  });
});

it("ignores a budget answer to a different question", () => {
  const state = budgeted();
  const out = step({ state, result: { kind: "user_answer", question_id: "other", selected: ["Full fleet"] } });
  expect(out.action).toEqual(step({ state }).action);
  expect(out.state.verification_plan).toBeNull();
});

it("clears prior attempts when the user chooses another clarification round", () => {
  const out = step({
    state: { ...offered, unmatched_replies: { clarification_continue: ["a", "b"] } },
    result: { kind: "user_answer", question_id: "clarification_continue", selected: ["continue"] },
  });
  expect(out.action).toMatchObject({ kind: "spawn_subagents", purpose: "draft" });
  expect(out.state.unmatched_replies).toEqual({});
});

it.each([
  [null, "prd_context", "context_detection", "release", "input_analysis"],
  ["feature", "clarification_continue", "clarification", "proceed", "section_generation"],
] as const)("fails on an answer given twice, then accepts a valid answer for %s context", (prd_context, question, failedStep, valid, nextStep) => {
  const dispatch = makeCannedDispatcher();
  let out = step({ state: newPipelineState({ run_id: "wrong-from-start", feature_description: "x", prd_context }) });
  let attempts = 0;
  while (out.action.kind !== "failed" && out.action.kind !== "done") {
    let result = dispatch(out.action);
    if (out.action.kind === "ask_user") {
      if (out.action.question_id === question) attempts++;
      expect(attempts).toBeLessThanOrEqual(2);
      result = { kind: "user_answer", question_id: out.action.question_id, selected: ["wrong"] };
    }
    out = step({ state: out.state, result });
  }
  expect(attempts).toBe(2);
  expect(out.action).toEqual({ kind: "failed", step: failedStep, reason: `${question}: ${TWICE}` });
  expect(out.state.current_step).toBe(failedStep);
  const answer = { kind: "user_answer" as const, question_id: question, selected: ["wrong"] };
  const third = step({ state: out.state, result: answer });
  expect(third.state).toMatchObject({ current_step: failedStep, unmatched_replies: out.state.unmatched_replies });
  expect(third.action).toEqual(out.action);

  const continued = step({ state: third.state, result: { ...answer, selected: [valid] } });
  expect(continued.action.kind).not.toBe("failed");
  expect(continued.state.current_step).toBe(nextStep);
  if (question === "clarification_continue") expect(continued.state.clarification_continue_pending).toBe(false);
  expect(continued.state.unmatched_replies).toEqual({});
});

it("keeps no answer of a round for the next one", () => {
  const continueId = "clarification_continue";
  const answer = (question_id: string, choice: string) => ({ kind: "user_answer" as const, question_id, selected: [choice] });
  const dispatch = makeCannedDispatcher();
  // A feature first asks whether to continue after eight completed rounds.
  const clarifications = Array.from({ length: 8 }, (_, index) => ({
    round: index + 1, asked_at: "now", question: "Which detail?", answer: index < 7 ? "detail" : undefined,
  }));
  const first = step({ state: { ...clarify, clarifications, unmatched_replies: { other: ["x"] } }, result: answer("clarification_answer", "detail") });
  expect(first.action).toMatchObject({ kind: "ask_user", question_id: continueId, header: "Asked 8 questions. Proceed?" });
  const wrong = answer(continueId, "wrong");
  const retry = step({ state: first.state, result: wrong });
  expect(retry.state.unmatched_replies).toEqual({ other: ["x"], clarification_continue: [expect.stringContaining("wrong")] });

  const next = step({ state: retry.state, result: answer(continueId, "continue") });
  expect(next.action).toMatchObject({ kind: "spawn_subagents", batch_id: "clarification_compose_9" });
  const recovered = step({ state: PipelineStateSchema.parse(next.state), result: answer("clarification_answer", "duplicate") });
  expect(recovered.action).toEqual(next.action);
  expect(recovered.state.unmatched_replies).toEqual({ other: ["x"] });
  const composed = step({ state: next.state, result: dispatch(next.action) });
  expect(composed.action).toMatchObject({ kind: "ask_user", question_id: "clarification_answer" });
  const second = step({ state: composed.state, result: answer("clarification_answer", "new detail") });
  expect(second.action).toMatchObject({ kind: "ask_user", question_id: continueId, header: "Asked 9 questions. Proceed?" });
  expect(second.state.unmatched_replies).toEqual({ other: ["x"] });
  const again = step({ state: second.state, result: wrong });
  expectOptionRetry(again.action, second.action);
  const stray = step({ state: again.state, result: answer("clarification_answer", "duplicate") });
  expectOptionRetry(stray.action, second.action);
  const unmatched_replies = { other: ["x"], clarification_continue: [expect.stringContaining("wrong"), expect.stringContaining("duplicate")] };
  expect(stray.state.unmatched_replies).toEqual(unmatched_replies);
  const failed = step({ state: stray.state, result: wrong });
  expect(failed.action).toEqual({ kind: "failed", step: "clarification", reason: `clarification_continue: ${TWICE}` });
  expect(failed.state.unmatched_replies).toEqual(unmatched_replies);
});

it("charges stray answers to the pending continuation across checkpoints", () => {
  const turns = Array.from({ length: 8 }, (_, i) => ({ round: i + 1, asked_at: "now", question: "Detail?", answer: i < 7 ? "given" : undefined }));
  const submit = (state: PipelineState, question_id: string, choice: string) =>
    step({ state, result: { kind: "user_answer", question_id, selected: [choice] } });
  const issued = submit({ ...clarify, clarifications: turns }, "clarification_answer", "last detail");
  expect(issued.state.clarification_continue_pending).toBe(true);
  let state = issued.state;
  for (const [id, choice, count] of [
    ["clarification_answer", "continue", 1], ["clarification_continue", "unknown", 2], ["other", "proceed", 3], ["clarification_answer", "Continue", 3],
  ] as const) {
    const out = submit(PipelineStateSchema.parse(state), id, choice);
    if (choice !== "Continue") expectOptionRetry(out.action, issued.action);
    else expect(out.action).toEqual({ kind: "failed", step: "clarification", reason: `clarification_continue: ${TWICE}` });
    expect(out.state.unmatched_replies.clarification_continue).toHaveLength(count);
    expect(out.state.clarifications).toEqual(issued.state.clarifications);
    expect(out.state.proceed_signal).toBe(false);
    state = out.state;
  }
});

it("reissues the outstanding composition when there is no user question yet", () => {
  const result = { kind: "user_answer" as const, question_id: "clarification_answer", selected: ["duplicate"] };
  for (const clarifications of [[], [{ round: 1, asked_at: "now", question: "Detail?", answer: "given" }]]) {
    const state = { ...clarify, clarifications };
    const out = step({ state, result });
    expect(out.action).toEqual(step({ state }).action);
    expect(out.action).toMatchObject({ kind: "spawn_subagents", batch_id: `clarification_compose_${clarifications.length + 1}` });
    expect(out.state.unmatched_replies).toEqual({});
  }
});

it("recovers continuation from a legacy checkpoint only after an eligible turn was answered", () => {
  for (const [rounds, answer, pending] of [[7, "done", false], [8, undefined, false], [8, "", true]] as const) {
    const clarifications = Array.from({ length: rounds }, (_, i) => ({
      round: i + 1, asked_at: "now", question: "Detail?", answer: i === rounds - 1 ? answer : "given",
    }));
    const state = { ...clarify, clarifications };
    const out = step({ state, result: { kind: "user_answer", question_id: "other", selected: ["continue"] } });
    if (pending) {
      expect(out.state.unmatched_replies).toEqual({ clarification_continue: [expect.any(String)] });
      expect(out.action).toMatchObject({ kind: "ask_user", header: "Asked 8 questions. Proceed?" });
    } else {
      expect(out.state.unmatched_replies).toEqual({});
      expect(out.action).toMatchObject({ kind: "spawn_subagents", batch_id: `clarification_compose_${rounds + 1}` });
    }
  }
});

it("resumes the pending continuation before composing another clarification", () => {
  const clarifications = Array.from({ length: 8 }, (_, i) => ({
    round: i + 1, asked_at: "now", question: "Detail?", answer: i < 7 ? "given" : undefined,
  }));
  const result = { kind: "user_answer" as const, question_id: "clarification_answer", selected: ["new detail"] };
  const pending = step({ state: { ...clarify, clarifications }, result });
  const resumed = step({ state: pending.state });
  expect(resumed.action).toEqual(pending.action);
  const stale = step({ state: resumed.state, result });
  expect(stale.action).toMatchObject({ kind: "ask_user", question_id: "clarification_continue" });
  expect(stale.state.unmatched_replies).toEqual({ clarification_continue: [expect.any(String)] });
  const continued = step({ state: stale.state, result: {
    kind: "user_answer", question_id: "clarification_continue", selected: ["continue"],
  } });
  expect(continued.action).toMatchObject({ kind: "spawn_subagents", batch_id: "clarification_compose_9" });
  const composed = makeCannedDispatcher()(continued.action);
  const next = step({ state: continued.state, result: composed });
  expect(next.action).toMatchObject({ kind: "ask_user", question_id: "clarification_answer" });
  const recorded = step({ state: next.state, result });
  expect(recorded.state.clarifications[8]?.answer).toBe("new detail");
  expect(recorded.action).toMatchObject({ kind: "ask_user", header: "Asked 9 questions. Proceed?" });
});
