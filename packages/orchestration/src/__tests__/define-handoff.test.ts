import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { initialPostSpecs, newPipelineState, readDefineHandoff, step, type NextAction, type PipelineState } from "../index.js";

import { reviewSemanticCoverage } from "../semantic-review.js";
import { buildVerificationReportFile, VERIFICATION_REPORT_FILENAME } from "../handlers/verification-report.js";
import { REMEMBER_CORRELATION_ID } from "../handlers/finalize.js";
import { evaluateRunPolicy, refreshDefineOutcome } from "../handlers/verification-policy.js";
import { defineRefusalReasons, withPassedDefine } from "../define-handoff.js";
import { defineSha256 } from "../define-acceptance.js";
import { PipelineStateSchema } from "../types/state/core-state.js";

const run_id = "run_define_v1";
const pending: NextAction = {
  kind: "ask_user", question_id: "implementation_gate", header: "Proceed?",
  description: "Choose", multi_select: false, options: [{ label: "PRD only" }, { label: "Implement" }],
};

function ready(): PipelineState {
  const sections = [
    ["requirements", "- FR-001: Keep the validated commit."],
    ["acceptance_criteria", "- AC-001: Verify the saved commit (FR-001)."],
    ["testing", "Replay AC-001 against the same commit."],
  ] as const;
  return {
    ...newPipelineState({ run_id, feature_description: "Verify the delivery" }),
    current_step: "implementation_gate",
    sections: sections.map(([section_type, content]) => ({
      section_type, content, status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [],
    })),
    pending_completion: {
      summary: "Self-check complete.",
      artifacts: [],
      outcome: { status: "passed", reasons: [] },
      verification: {
        claims_evaluated: 2, distribution_suspicious: false, total_subjective_claims: 0,
        distribution: { PASS: 2, FAIL: 0, INCONCLUSIVE: 0, "NEEDS-RUNTIME": 0, "SPEC-COMPLETE": 0 },
        judge_verdicts: ["FR-001", "AC-001"].map(claim_id => ({
          claim_id, judge: { kind: "genius", name: "dijkstra" }, verdict: "PASS",
          confidence: 0.9, rationale: "Synthetic evidence.", caveats: [],
        })),
      },
    },
  };
}

// Exercise the source that owns the checkpoint. An MCP consumer may legitimately load the built package.
it("round-trips the exact accepted revision privately and retains the historical shape without one", () => {
  const input = ready();
  const hash = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
  const accepted_intent_v1 = {
    source_sha256: hash("<!-- requested correction -->\r\n" + input.feature_description),
    feature_sha256: hash(input.feature_description),
  };
  const planning_request = {
    step: "delivery", verdict_cap: 20,
    drafter: { provider: "anthropic", model: "claude-sonnet-5-5" },
    reviewer: { provider: "anthropic", model: "claude-opus-5-5" },
  } as const;
  const legacy = withPassedDefine({ ...input, planning_request });
  expect(legacy.passed_define).toBeDefined();
  expect(legacy.passed_define).not.toHaveProperty("accepted_intent_v1");

  // The operator accepted this Define (define-acceptance.ts): a planning run serves no other.
  const accepted_define = { define_sha256: defineSha256(legacy.passed_define!.handoff) };
  const state = withPassedDefine({ ...input, planning_request: { ...planning_request, accepted_intent_v1 }, accepted_define });
  expect(state.passed_define).toStrictEqual({ ...legacy.passed_define, accepted_intent_v1 });
  const restored = PipelineStateSchema.parse(JSON.parse(JSON.stringify(state)));
  expect(restored.passed_define).toStrictEqual(state.passed_define);
  expect(readDefineHandoff(restored, null)).toStrictEqual(legacy.passed_define);
  expect(readDefineHandoff({ ...restored, planning_request }, null)).toHaveProperty("error.code", "define_not_ready");

  const revised = PipelineStateSchema.safeParse({ ...restored, feature_description: input.feature_description + "." });
  expect(revised.error?.issues.map((issue) => issue.message)).toEqual([
    "PipelineState: feature_description differs from the accepted intent.",
  ]);
});

it("projects without mutating the saved checkpoint or granting execution controls", () => {
  const state = ready();
  const prior = structuredClone(state);
  expect(readDefineHandoff(state, pending)).toEqual({
    handoff: {
      version: 1, run_id,
      requirements: [{ id: "FR-001", text: "Keep the validated commit." }],
      acceptance: [{ id: "AC-001", text: "Verify the saved commit (FR-001).", requirement_ids: ["FR-001"] }],
    },
    intent: "Verify the delivery",
  });
  expect(state).toEqual(prior);
  expect(readDefineHandoff({ ...state, post_specs: initialPostSpecs() }, pending))
    .toEqual(readDefineHandoff(state, pending));
});

it("requires the saved implementation question and an undecided gate", () => {
  const source = ready();
  for (const [state, action] of [
    [{ ...source, current_step: "file_export" }, pending],
    [source, null],
    [source, { kind: "done", summary: "Done", artifacts: [] }],
    [source, { ...pending, question_id: "other" }],
    [{ ...source, post_specs: { ...initialPostSpecs(), decision: "implement" } }, pending],
    [{ ...source, post_specs: { ...initialPostSpecs(), decision: "prd_only" } }, pending],
  ] satisfies Array<[PipelineState, NextAction | null]>) {
    expect(readDefineHandoff(state, action)).toEqual({
      error: { code: "define_not_pending", message: "Define requires a pending implementation decision or a Define kept when the run finished." },
    });
  }
});

it("never infers readiness from old or incomplete evidence or an override question", () => {
  const state = ready();
  const completion = state.pending_completion!;
  const override = { ...pending, options: [{ label: "Override policy (explicit)" }, { label: "PRD only" }] };
  const failed: PipelineState = { ...state, sections: [...state.sections, {
    section_type: "goals", status: "failed", attempt: 1, violation_count: 1, last_violations: [], attempt_log: [],
  }] };
  for (const [input, action] of [
    [{ ...state, pending_completion: null }, pending],
    [{ ...state, pending_completion: { ...completion, outcome: undefined } }, pending],
    [{ ...state, pending_completion: { ...completion, outcome: { status: "needs_attention", reasons: ["Failed"] } } }, pending],
    [{ ...state, pending_completion: { ...completion, verification: undefined } }, pending],
    [failed, pending],
  ] satisfies Array<[PipelineState, NextAction]>) {
    expect(readDefineHandoff(input, action)).toEqual({
      error: { code: "define_not_ready", message: "Define requires passed PRD sections, a passed self-check and detailed verification evidence." },
    });
  }
  for (const action of [override,
    { ...pending, options: null },
    { ...pending, options: [{ label: "Implement" }, { label: "Implement" }] },
    { ...pending, options: [...pending.options, { label: "Override policy (explicit)" }] },
    { ...pending, options: [{ label: "PRD only" }, { label: "PRD only" }] },
  ]) {
    expect(readDefineHandoff(state, action)).toEqual({
      error: { code: "define_not_ready", message: "The pending question does not permit a verified planning handoff." },
    });
  }
});

it("checks present-day verification evidence even if a saved gate looked ready", () => {
  const state = ready();
  const completion = state.pending_completion!;
  state.pending_completion = { ...completion, verification: {
    ...completion.verification!, total_subjective_claims: 5,
  } };
  expect(readDefineHandoff(state, pending)).toEqual({
    error: { code: "define_not_ready", message: "The current verification policy requires attention." },
  });
});

it("refuses the old aggregate FAIL, zero evidence and partial individual evidence", () => {
  const state = ready();
  const completion = state.pending_completion!;
  const verification = completion.verification!;
  for (const broken of [
    { ...verification, distribution: { ...verification.distribution, PASS: 1, FAIL: 1 }, judge_verdicts: undefined },
    { ...verification, claims_evaluated: 0, judge_verdicts: [] },
    { ...verification, judge_verdicts: verification.judge_verdicts!.slice(0, 1) },
  ]) {
    expect(readDefineHandoff({ ...state, pending_completion: { ...completion, verification: broken } }, pending)).toEqual({
      error: { code: "define_not_ready", message: "Define requires passed PRD sections, a passed self-check and detailed verification evidence." },
    });
  }
});

it("revalidates the document rather than trusting a stale passed score", () => {
  const source = ready();
  source.sections[0]!.content = "- FR-001: The link expires after one hour.";
  source.sections.push({
    section_type: "overview", content: "- NFR-002: The link expires after three hours.",
    status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [],
  });
  expect(readDefineHandoff(source, pending)).toMatchObject({
    error: { code: "define_document_invalid", message: expect.stringContaining("contradictory_requirements") },
  });
});

it("cannot project a required section that never existed", () => {
  const source = ready();
  source.sections = source.sections.filter(section => section.section_type !== "acceptance_criteria");
  expect(readDefineHandoff(source, pending)).toMatchObject({
    error: { code: "define_document_invalid", message: expect.stringContaining("acceptance") },
  });
});

it("returns contract-level issues for present definitions with bad references", () => {
  const source = ready();
  source.sections[1]!.content = "- AC-001: Confirm the receipt (FR-002).";
  expect(readDefineHandoff(source, pending)).toMatchObject({
    error: { code: "define_document_invalid", message: expect.stringContaining("These requirements are referenced and never defined: FR-002.") },
  });
});

it("blocks a stale passed gate when an otherwise valid acceptance policy contradicts a saved decision", () => {
  const state = ready();
  state.feature_description = "With `--until ci`, never publish the verified commit.";
  const draft = "With `--until ci`, publish the verified commit automatically (FR-001).";
  state.sections[1]!.content = `- AC-001: ${draft}`;
  const finding = `acceptance_criteria/AC-001 says "${draft}", opposing the user publication decision from user-request.`;
  expect(readDefineHandoff(state, pending)).toEqual({
    error: { code: "define_document_invalid", message: `sourced_publication_policy: ${finding}` },
  });
  expect(evaluateRunPolicy(state)).toMatchObject({ status: "blocked", reasons: [finding] });
  state.sections[1]!.content = state.sections[1]!.content!.replace("verified commit", "verification report");
  expect(readDefineHandoff(state, pending)).toHaveProperty("handoff.version", 1);
  expect(evaluateRunPolicy(state)).toMatchObject({ status: "pass", reasons: [] });
});

it("checks an ordinary HTML wrapper around a requirement using the same definition as Define v1", () => {
  const checkpoint = ready();
  checkpoint.feature_description = "With `--until ci`, never publish the verified commit.";
  checkpoint.sections[0]!.content = "<div>\n- FR-001: With `--until ci`, publish the verified commit automatically.\n</div>";
  expect(readDefineHandoff(checkpoint, pending)).toMatchObject({
    error: { code: "define_document_invalid", message: expect.stringContaining("requirements/FR-001") },
  });
});

it("does not offer quoted requirements as planning input and detaches table source metadata", () => {
  const checkpoint = ready();
  checkpoint.sections[0]!.content = "> - FR-001: The previous version published automatically.";
  expect(readDefineHandoff(checkpoint, pending)).toMatchObject({
    error: { code: "define_document_invalid" },
  });
  checkpoint.sections[0]!.content = [
    '<div><blockquote>',
    '',
    'A literal `</blockquote>` tag.',
    '',
    '<!--',
    '</blockquote>',
    '-->',
    '',
    '~~~html',
    '</blockquote>',
    '~~~',
    '',
    '<blockquote>',
    '- FR-002: An older version published automatically.',
    '</blockquote>',
    '',
    '- FR-003: A rejected design published automatically.',
    '',
    '</blockquote>',
    '</div>',
    '',
    '- FR-001: Verify the saved commit.',
  ].join("\n");
  expect(readDefineHandoff(checkpoint, pending)).toMatchObject({
    handoff: { requirements: [{ id: "FR-001", text: "Verify the saved commit." }] },
  });
  checkpoint.sections[0]!.content = "| ID | Requirement | Source |\n| --- | --- | --- |\n| FR-001 | Verify the saved commit. | user-request |";
  expect(readDefineHandoff(checkpoint, pending)).toMatchObject({
    handoff: { requirements: [{ id: "FR-001", text: "Verify the saved commit." }] },
  });
});

it("preserves both requirements and traced criteria when their normative text surrounds an illustrative quote", () => {
  const checkpoint = ready();
  checkpoint.sections[0]!.content += "\n- FR-002: Retain the signed receipt. <blockquote>Legacy rule.</blockquote>";
  checkpoint.sections[1]!.content += "\n- AC-002: Preserve the receipt. <blockquote>Legacy note.</blockquote> (FR-002).";
  checkpoint.sections[2]!.content += " Replay AC-002 against the saved receipt.";
  expect(readDefineHandoff(checkpoint, pending)).toMatchObject({
    handoff: {
      requirements: [
        { id: "FR-001", text: "Keep the validated commit." },
        { id: "FR-002", text: "Retain the signed receipt." },
      ],
      acceptance: [
        { id: "AC-001", requirement_ids: ["FR-001"] },
        { id: "AC-002", requirement_ids: ["FR-002"] },
      ],
    },
  });
  checkpoint.sections[0]!.content = "| ID | Requirement | Source |\n| --- | --- | --- |\n| FR-001 | Keep the validated commit. | user-request |\n| FR-002 | <blockquote>Legacy requirement.</blockquote> | Prior design |";
  expect(readDefineHandoff(checkpoint, pending)).toMatchObject({ error: { code: "define_document_invalid" } });
});

it("preserves the Define payload for the new gate and honors a persisted legacy refusal", () => {
  const state = ready();
  const safe = { ...pending, options: [{ label: "PRD only" }, { label: "Review verification findings" }] };
  expect(readDefineHandoff(state, safe)).toEqual(readDefineHandoff(state, pending));
  expect(readDefineHandoff({ ...state, post_specs: { ...initialPostSpecs(), legacy_define_refusal: true } }, safe))
    .toEqual({ error: { code: "define_not_ready",
      message: "The pending question does not permit a verified planning handoff." } });
});

it("blocks a ready-looking implementation checkpoint with missing semantic evidence", () => {
  const state = { ...ready(), semantic_review_requested: true as const };
  const message = "semantic_review: current, complete scope and edge-case evidence is required";
  expect(readDefineHandoff(state, pending)).toEqual({ error: { code: "define_not_ready", message } });
  expect(evaluateRunPolicy(state)).toMatchObject({ status: "blocked", reasons: [message] });
});

it("names every finding of the scope review in the refusal of the Define", () => {
  const enabled = { ...ready(), semantic_review_requested: true as const };
  const conditions = ["The clipboard may be unavailable.", "The disk may be full."];
  const declared = { ...enabled, sections: [...enabled.sections, {
    ...enabled.sections[0]!, section_type: "overview" as const, content: conditions.join("\n"),
  }] };
  const { action } = reviewSemanticCoverage(declared, undefined);
  if (action?.kind !== "spawn_subagents") throw new Error("Expected an independent reviewer");
  const source_id = JSON.parse(action.invocations[0]!.prompt.split("\n\n")[1]!).sources
    .find((source: { text: string }) => source.text === conditions.join("\n")).source_id;
  // A reply refused for the first time is asked again with its one reason, whether the ask was recorded or not.
  const unread = reviewSemanticCoverage(declared, {
    kind: "subagent_batch_result", batch_id: action.batch_id, responses: [{ invocation_id: action.batch_id, raw_text: "Unavailable" }],
  });
  expect(unread.state.semantic_review).toMatchObject({ attempt: 1, pending: ["reply_unreadable"] });
  const reviewed = reviewSemanticCoverage(declared, {
    kind: "subagent_batch_result", batch_id: action.batch_id,
    responses: [{ invocation_id: action.batch_id, raw_text: JSON.stringify({
      scope_creep: { status: "clear", citations: [] },
      missing_edge_case: { status: "finding", citations: conditions.map(quote => ({ source_id, quote })) },
    }) }],
  }).state;
  const messages = conditions.map(quote => "semantic_review: missing_edge_case (finding): " +
    `no requirement or acceptance criterion defines the behavior for "${quote}" (${source_id})`);
  expect(readDefineHandoff(reviewed, pending)).toEqual({ error: { code: "define_not_ready", message: messages.join("\n") } });
  expect(evaluateRunPolicy(reviewed)).toMatchObject({ status: "blocked", reasons: messages });
  // The automatic gate records each finding once, and its summary line stays one line, whatever N >= 2 is.
  const gated = step({ state: { ...reviewed, written_files: [`prd-output/${run_id}/01-prd.md`] } }).state.pending_completion!;
  expect(gated.outcome).toEqual({ status: "needs_attention", reasons: messages });
  expect(gated.summary.split("\n").filter(line => line.startsWith("Self-check complete")))
    .toEqual([`Self-check complete: NEEDS ATTENTION (${messages.join("; ")}).`]);
  expect(defineRefusalReasons(reviewed, { error: { code: "define_not_ready", message: messages.join("\n") } })).toEqual(messages);
  // Any other refusal is its one message, of several lines or not, and so is a list the review does not hold.
  for (const message of ["Another refusal.", "Two\nlines.", messages[0]!, [...messages].reverse().join("\n")]) {
    expect(defineRefusalReasons(reviewed, { error: { code: "define_not_ready", message } })).toEqual([message]);
  }
  expect(defineRefusalReasons(enabled, { error: { code: "define_document_invalid", message: "Two\nlines." } })).toEqual(["Two\nlines."]);
  // A refusal is never without a reason: where no review is asked for, and so none holds a finding, a message that says nothing is named by its code.
  expect(defineRefusalReasons(ready(), { error: { code: "define_document_invalid", message: "" } })).toEqual(["define_document_invalid"]);
});

it("writes a reason of several lines on the one summary line it is read back from", () => {
  const state = ready();
  // The reason is kept as the finding wrote it; its blank line and the blanks around its lines are not in the summary.
  const reason = "✖ Invalid input \n\n  → at requirements";
  const first = refreshDefineOutcome(state, [{ message: reason }]);
  expect(first.pending_completion!.outcome!.reasons).toEqual([reason]);
  expect(first.pending_completion!.summary.split("\n")[0]).toBe("Self-check complete: NEEDS ATTENTION (✖ Invalid input → at requirements).");
  // A later refresh replaces that line whole: no fragment of the earlier one stays in the summary.
  const second = refreshDefineOutcome(first, [{ message: "Another finding." }]);
  expect(second.pending_completion!.summary.split("\n").filter(line => line.includes("Invalid input")))
    .toEqual(["Self-check complete: NEEDS ATTENTION (✖ Invalid input → at requirements; Another finding.)."]);
});

function reviewedCheckpoint() {
  const enabled = {
    ...ready(), semantic_review_requested: true as const,
    written_files: [`prd-output/${run_id}/01-prd.md`],
  };
  const { action } = reviewSemanticCoverage(enabled, undefined);
  if (action?.kind !== "spawn_subagents") throw new Error("Expected an independent reviewer");
  return reviewSemanticCoverage(enabled, {
    kind: "subagent_batch_result", batch_id: action.batch_id,
    responses: [{
      invocation_id: action.batch_id,
      raw_text: JSON.stringify({
        scope_creep: { status: "clear", citations: [] }, missing_edge_case: { status: "clear", citations: [] },
      }),
    }],
  }).state;
}

it("reaches a terminal Define checkpoint without awaiting a user", () => {
  const reviewed = reviewedCheckpoint();
  const first = step({ state: reviewed });
  if (first.action.kind !== "write_file") throw new Error("Expected a verification report write");
  expect(first.action.content).toContain("Automatic Define outcome: passed.");
  const recorded = step({ state: first.state, result: {
    kind: "file_written", path: first.action.path, bytes: Buffer.byteLength(first.action.content),
  } });
  expect(recorded.action).toMatchObject({ kind: "call_cortex_tool", correlation_id: REMEMBER_CORRELATION_ID });
  const complete = finishRemember(recorded.state);
  expect(complete.action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
  expect(complete.state.post_specs).toMatchObject({ automatic_define: 1, decision: "prd_only" });
  expect(complete.state.pending_completion).toEqual(reviewed.pending_completion);
  expect(readDefineHandoff(complete.state, complete.action)).toEqual(readDefineHandoff(ready(), pending));
  // The automatic exit keeps the passed Define too.
  expect(complete.state.passed_define).toEqual(readDefineHandoff(ready(), pending));
  if (complete.action.kind !== "done") throw new Error("Expected terminal action");
  for (const action of [
    { ...complete.action, outcome: { status: "needs_attention" as const, reasons: ["Blocked"] } },
    { ...complete.action, verification: undefined },
    { ...complete.action, outcome: undefined },
  ]) {
    expect(readDefineHandoff(complete.state, action)).toEqual({ error: {
      code: "define_not_ready", message: "The completed verification action and retained evidence disagree.",
    } });
  }

  // A checkpoint completed before the snapshot existed is projected from its state.
  const state = { ...complete.state, passed_define: undefined };
  expect(readDefineHandoff(state, complete.action)).toEqual(readDefineHandoff(complete.state, complete.action));
  for (const action of [
    { ...complete.action, outcome: { status: "needs_attention" as const, reasons: ["Blocked"] } },
    { ...complete.action, verification: undefined },
  ]) {
    expect(readDefineHandoff(state, action)).toMatchObject({ error: { code: "define_not_ready" } });
  }
  const incomplete = { ...state, sections: state.sections.filter(s => s.section_type !== "acceptance_criteria") };
  expect(readDefineHandoff(incomplete, { ...complete.action, outcome: undefined }))
    .toMatchObject({ error: { code: "define_document_invalid" } });
  const post_specs = state.post_specs!;
  for (const [checkpoint, action] of [
    [{ ...state, semantic_review_requested: undefined }, complete.action],
    [{ ...state, post_specs: { ...post_specs, automatic_define: undefined } }, complete.action],
    [{ ...state, post_specs: { ...post_specs, decision: "implement" } }, complete.action],
    [{ ...state, current_step: "finalize" }, complete.action],
    [state, pending],
    [state, null],
  ] satisfies Array<[PipelineState, NextAction | null]>) {
    expect(readDefineHandoff(checkpoint, action)).toMatchObject({ error: { code: "define_not_pending" } });
  }
});

function finishRemember(state: PipelineState) {
  return step({ state, result: {
    kind: "tool_result", correlation_id: REMEMBER_CORRELATION_ID, success: true,
  } });
}

it("clears transient completion evidence when the legacy run finishes", () => {
  const state = { ...ready(), current_step: "finalize" as const };
  expect(state.post_specs).toBeNull();
  expect(finishRemember(state).state.pending_completion).toBeNull();
});

it("fails closed if an automatic gate is missing its saved self-check", () => {
  const state = { ...reviewedCheckpoint(), pending_completion: null };
  const stopped = step({ state });
  expect(stopped.action).toEqual({
    kind: "failed", step: "implementation_gate", reason: "Define requires saved self-check evidence.",
  });
  expect(stopped.state.current_step).toBe("complete");
});

it("records a blocked terminal outcome when the standard judge evidence is incomplete", () => {
  const state = reviewedCheckpoint();
  state.pending_completion = { ...state.pending_completion!, verification: undefined };
  const result = step({ state });
  expect(result.action).toMatchObject({
    kind: "write_file", content: expect.stringContaining(
      "Automatic Define outcome: needs_attention.\n- Define requires passed PRD sections",
    ),
  });
  expect(result.state.pending_completion?.outcome).toEqual({
    status: "needs_attention",
    reasons: ["Define requires passed PRD sections, a passed self-check and detailed verification evidence."],
  });
});

it("writes the automatic refusal report even if a legacy report already exists", () => {
  const state = reviewedCheckpoint();
  const saved = state.pending_completion!;
  const verification = saved.verification!;
  state.pending_completion = {
    ...saved,
    verification: { ...verification, judge_verdicts: verification.judge_verdicts!.map(verdict => ({
      ...verdict, verdict: "FAIL" as const,
    })) },
  };
  state.written_files.push(`prd-output/${run_id}/${VERIFICATION_REPORT_FILENAME}`);
  const result = step({ state });
  expect(result.action).toMatchObject({
    kind: "write_file",
    content: expect.stringContaining("Automatic Define outcome: needs_attention.\n- 2 claim(s) carry a blocked verdict (FAIL)"),
  });
});

it("reports the legacy pending decision for older runs", () => {
  const state = { ...ready(), written_files: [`prd-output/${run_id}/01-prd.md`] };
  const report = buildVerificationReportFile(state);
  expect(report?.content()).toContain("Human decision: pending (gate not yet answered).");
  expect(report?.content()).not.toContain("Automatic Define outcome");
});
