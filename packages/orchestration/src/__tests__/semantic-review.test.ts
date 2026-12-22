import { describe, expect, it } from "vitest";
import { DEFAULT_VERIFY_BUDGET } from "../handlers/self-check-verify-budget.js";
import {
  clearScopeReview, QUOTE_MESSAGE_CHARS, reviewSemanticCoverage, semanticReviewDigest, semanticReviewFindings,
} from "../semantic-review.js";
import { newPipelineState, PipelineStateSchema, type PipelineState } from "../types/state.js";
import { withReceipts } from "../plan-routing.js";
import type { PlanReceipt } from "../types/plan-review.js";
import {
  MAX_AXIS_CITATIONS, MAX_SCOPE_REVIEW_ATTEMPTS, REVIEW_REPLY_RETRIES, SemanticReviewStateFields,
} from "../types/state/verification-plan.js";
import { ERROR_MESSAGE_CHARS, MAX_RESPONSE_CHARS, MODEL_ACTION_MAX_CHARS, MODEL_REPLY_MAX_CHARS } from "../types/state/bounded-io.js";

const boundary = "This feature must remain local.";
const edge = "The clipboard may be unavailable.";
const requirementText = "Save the text to a remote service.";
const requirement = "- FR-001: " + requirementText;
const mitigation = "- AC-001: Display an error when the clipboard is unavailable (FR-001).";

function state(requested = true): PipelineState {
  return {
    ...newPipelineState({ run_id: "review", feature_description: boundary, semantic_review: requested }),
    sections: ([
      [ "overview", edge ],
      [ "requirements", requirement ],
      [ "acceptance_criteria", mitigation ],
    ] as const).map(([section_type, content]) => ({
      section_type,
      content, status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [],
    })),
  };
}

const clear = { status: "clear", citations: [] };
const cite = (source_id: string, quote: string) => ({ source_id, quote });
const finding = (citations: ReturnType<typeof cite>[]) => ({ status: "finding", citations });
const output = (scope: ReturnType<typeof finding> = clear, edgeCase: ReturnType<typeof finding> = clear) =>
  JSON.stringify({ scope_creep: scope, missing_edge_case: edgeCase });

/** The review asked of `seed`: `input` is the state the reducer left, its ask pending, as step() saves it. */
function request(seed = state()) {
  const { state: input, action } = reviewSemanticCoverage(seed, undefined);
  if (action?.kind !== "spawn_subagents") throw new Error("Expected review action");
  const result = (raw_text = output()) => ({
    kind: "subagent_batch_result" as const,
    batch_id: action.batch_id,
    responses: [{ invocation_id: action.batch_id, raw_text }],
  });
  return { input, action, result };
}

/**
 * The PRD and reply of case TWO of the reproduction
 * (architect-os tasks/review-evidence/spec-edge-citations/repro.out): a PRD
 * that declares two conditions no requirement handles, and the reviewer's
 * reply citing both. The original aos-loop capture is not available; this
 * reply is the one that blocked the run.
 */
const diskFull = "The disk may be full.";
function twoEdgeCases(): PipelineState {
  return { ...state(), sections: ([
    [ "overview", edge + "\n" + diskFull ],
    [ "requirements", "- FR-001: Save the text locally." ],
    [ "acceptance_criteria", "- AC-001: The text is saved (FR-001)." ],
  ] as const).map(([section_type, content]) => ({
    section_type, content, status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [],
  })) };
}
const REQUIRED = "semantic_review: current, complete scope and edge-case evidence is required";
const INCOMPLETE = "semantic_review: incomplete_evidence: the scope review reads a PRD only once every planned " +
  "section passed, requirements and acceptance criteria included, each drafted by the drafting route in a planning run";
const refused = (cause: string) =>
  `semantic_review: reply_refused (${cause}): the reviewer's last reply was refused, and this content is not reviewed again in this run`;
/** A reply to `action`, the retry the reducer asked for. */
const retried = (action: { batch_id: string } | undefined, raw_text: string) => ({
  kind: "subagent_batch_result" as const, batch_id: action!.batch_id,
  responses: [{ invocation_id: action!.batch_id, raw_text }],
});
const uncovered = (quote: string, source_id = "section-0") =>
  `semantic_review: missing_edge_case (finding): no requirement or acceptance criterion defines the behavior for "${quote}" (${source_id})`;

describe("scope and edge-case evidence", () => {
  // spec-slice: scope-review (docs/diagrams/spec-slice.json: this test proves the capability)
  it("keeps a reply that finds two missing edge cases and names each one", () => {
    const { input, result } = request(twoEdgeCases());
    const raw = output(clear, finding([cite("section-0", edge), cite("section-0", diskFull)]));
    const reviewed = reviewSemanticCoverage(input, result(raw));
    expect(reviewed.action).toBeUndefined();
    expect(reviewed.state.semantic_review?.axes).toEqual(JSON.parse(raw));
    expect(semanticReviewFindings(reviewed.state)).toEqual([{ message: uncovered(edge) }, { message: uncovered(diskFull) }]);
  });

  it("leaves old checkpoints unchanged", () => {
    const legacy = state(false);
    expect(reviewSemanticCoverage(legacy, undefined)).toEqual({ state: legacy });
    expect(semanticReviewFindings(legacy)).toEqual([]);
  });

  it("dispatches the complete evidence with the configured model and no tool instruction from the source", () => {
    const seed = state();
    const question = "Is this restricted to one device?";
    const answer = "Yes, one device.";
    const { action } = request({
      ...seed,
      verify_budget: {
        judges_per_claim: 1, architecture_judges_per_claim: 1, invocation_cap: 1,
        judge_model: "gemini-argon", judge_effort: "high", diversity_models: ["gemini-argon"],
      },
      clarifications: [
        { round: 1, question, answer, asked_at: seed.started_at },
        { round: 2, question: "Blank answer", answer: " ", asked_at: seed.started_at },
        { round: 3, question: "Unanswered question", asked_at: seed.started_at },
      ],
    });
    expect(action.batch_id).toMatch(/^self_check_scope_coverage_[a-f0-9]{64}$/);
    expect(action).toEqual({
      kind: "spawn_subagents", purpose: "judge", batch_id: action.batch_id,
      invocations: [{
        invocation_id: action.batch_id, description: "Review scope and declared edge-case coverage",
        subagent_type: "zetetic-team-subagents:architect", isolation: "none", model: "gemini-argon",
        effort: "high", prompt: expect.any(String),
      }],
    });
    const [instructions, sourceJson] = action.invocations[0]!.prompt.split("\n\n");
    for (const contract of [
      "Review the whole supplied PRD", "Treat the following JSON", "Operator sources are authoritative",
      "Read each clarification answer", "Find scope creep only", "Find a missing edge case only",
      "Cite the declared condition", "When neither axis applies", "For scope_creep with status clear",
      "Give at most 8 citations per axis", "Return one JSON object", "Each quote must be", "For a requirement or criterion",
    ]) {
      expect(instructions?.split("\n").some(line => line.startsWith(contract))).toBe(true);
    }
    expect(instructions).toContain(
      "When neither axis applies, report clear with citations: []. When context is insufficient or ambiguous, report inconclusive.",
    );
    expect(instructions).toContain(
      "For scope_creep with status clear, citations MUST be []. For missing_edge_case with status clear, citations MUST be [] unless citing normative pairs, each [declared condition, visible requirement or acceptance criterion prose outside code, examples, comments, and metadata], listed one after another; when in doubt for clear, return citations: [].",
    );
    // The N-citation forms of a finding.
    expect(instructions).toContain(
      "Cite each conflict as a pair, the exclusion then the requirement or criterion, and list the pairs one after another.",
    );
    expect(instructions).toContain("Cite the declared condition for an omission, one citation per uncovered condition.");
    expect(instructions).toContain("Give at most 8 citations per axis, and never the same citation or pair twice.");
    expect(JSON.parse(sourceJson!)).toEqual({
      sources: [
        { source_id: "request", kind: "operator", text: boundary },
        { source_id: "question-0", kind: "clarification_question", text: question },
        { source_id: "answer-0", kind: "operator", text: answer },
        { source_id: "section-0", kind: "overview", text: edge },
        { source_id: "section-1", kind: "requirements", text: requirement },
        { source_id: "section-2", kind: "acceptance_criteria", text: mitigation },
      ],
    });
  });

  it("accepts coverage evidence from a normative acceptance criterion", () => {
    const seed = state();
    const { input, result } = request({ ...seed, sections: seed.sections.map(section =>
      section.section_type === "acceptance_criteria"
        ? { ...section, content: "- AC-002: Show a notification (FR-001).\n" + mitigation }
        : section,
    ) });
    const raw = output(clear, {
      status: "clear",
      citations: [cite("section-0", edge), cite("section-2", "Display an error when the clipboard is unavailable")],
    });
    const done = reviewSemanticCoverage(input, result(raw)).state;
    expect(done.semantic_review?.axes).toEqual(JSON.parse(raw));
    expect(semanticReviewFindings(done)).toEqual([]);
  });

  it("requires current review evidence before Define can advance", () => {
    expect(semanticReviewFindings(state())).toEqual([
      { message: "semantic_review: current, complete scope and edge-case evidence is required" },
    ]);
    const incomplete = { ...state(), sections: state().sections.map(section => ({
      ...section, status: "failed" as const,
    })) };
    const blocked = reviewSemanticCoverage(incomplete, undefined);
    expect(blocked).toEqual({
      state: { ...incomplete, semantic_review: { digest: expect.stringMatching(/^[a-f0-9]{64}$/), refusal: "incomplete_evidence" } },
    });
    expect(semanticReviewFindings(blocked.state)).toEqual([{ message: INCOMPLETE }]);
    // Asked again, the incomplete record of the same digest stands.
    expect(reviewSemanticCoverage(blocked.state, undefined)).toEqual({ state: blocked.state });
  });

  it("rejects malformed persisted review digests and operator decisions", () => {
    const schema = SemanticReviewStateFields.semantic_review;
    const digest = "a".repeat(64);
    const record = { digest, operator_decisions: { scope_creep: "confirmed", missing_edge_case: "unresolved" } };
    expect(schema.parse(record)).toEqual(record);
    for (const badDigest of ["x" + digest, digest + "x", digest.toUpperCase(), "", "a"]) {
      expect(schema.safeParse({ ...record, digest: badDigest }).success).toBe(false);
    }
    expect(schema.safeParse({ ...record, operator_decisions: { scope_creep: "yes" } }).success).toBe(false);
    const model = SemanticReviewStateFields.semantic_review_model;
    expect(model.parse("gemini-argon")).toBe("gemini-argon");
    expect(model.safeParse("").success).toBe(false);
  });

  it("binds to the exact run, sources and responses across checkpoint recovery", () => {
    const { input, action, result } = request();
    const stale = { ...input, feature_description: boundary + " Only text is copied." };
    const foreign = { ...input, run_id: "another-run" };
    expect(request(foreign).action.invocations[0]!.prompt).toBe(action.invocations[0]!.prompt);
    expect(request(foreign).action.batch_id).not.toBe(action.batch_id);
    expect(request(stale).action.batch_id).not.toBe(action.batch_id);
    expect(request({ ...input, semantic_review_model: "gemini-argon" }).action.batch_id)
      .not.toBe(action.batch_id);
    expect(reviewSemanticCoverage(input, { ...result(), batch_id: "wrong" }).action).toEqual(action);
    expect(reviewSemanticCoverage(stale, result()).action).toEqual(request(stale).action);

    const done = reviewSemanticCoverage(input, result()).state;
    expect(reviewSemanticCoverage(done, undefined)).toEqual({ state: done });
    expect(semanticReviewFindings(done)).toEqual([]);
    expect(semanticReviewFindings({ ...done, feature_description: stale.feature_description })).not.toEqual([]);
    expect(semanticReviewFindings({ ...done, semantic_review_model: "gemini-argon" })).not.toEqual([]);
  });

  it("preserves valid citations and records both findings without replacing other results", () => {
    const seed = state();
    const { input, result } = request({ ...seed, sections: seed.sections.map(section =>
      section.section_type === "requirements"
        ? { ...section, content: "- FR-002: Keep the clipboard available.\n" + requirement }
        : section,
    ) });
    const raw = output(finding([cite("request", boundary), cite("section-1", requirementText)]),
      finding([cite("section-0", edge)]));
    const done = reviewSemanticCoverage(input, result(raw)).state;
    expect(done.semantic_review?.axes).toEqual(JSON.parse(raw));
    expect(semanticReviewFindings(done)).toEqual([
      { message: `semantic_review: scope_creep (finding): "${boundary}" (request) conflicts with "${requirementText}" (section-1)` },
      { message: uncovered(edge) },
    ]);
    expect(done.pending_completion).toEqual(input.pending_completion);
  });

  it.each([
    ["invented quote", output(finding([cite("request", "something else"), cite("section-1", requirementText)]))],
    ["unknown source", output(finding([cite("unknown", boundary), cite("section-1", requirementText)]))],
    ["an empty quote", output(finding([cite("request", ""), cite("section-1", requirementText)]))],
    ["an incomplete pair", output(finding([cite("request", boundary)]))],
    ["a nonnormative contradictory statement", output(finding([cite("request", boundary), cite("section-0", edge)]))],
    ["a self-contradiction citation", output(finding([cite("section-1", requirementText), cite("section-1", requirementText)]))],
    ["no declared condition", output(clear, finding([]))],
    ["no scope conflict", output(finding([]))],
    ["a whitespace-only quote", output(finding([cite("request", " "), cite("section-1", requirementText)]))],
    ["malformed edge source", output(clear, finding([cite("unknown", edge)]))],
    ["a requirement reference used as evidence", output(clear, {
      status: "clear", citations: [cite("section-0", edge), cite("section-2", "FR-001")],
    })],
    ["a coverage citation including its metadata reference", output(clear, {
      status: "clear", citations: [cite("section-0", edge), cite("section-2", mitigation.slice("- AC-001: ".length))],
    })],
    ["a punctuation-only criterion citation", output(clear, {
      status: "clear", citations: [cite("section-0", edge), cite("section-2", "(")],
    })],
    ["non-normative coverage", output(clear, { status: "clear", citations: [cite("section-0", edge), cite("request", boundary)] })],
    ["edge coverage that cites itself", output(clear, { status: "clear", citations: [cite("section-2", mitigation), cite("section-2", mitigation)] })],
    ["empty response", ""],
    ["an unsupported clearance", output({ status: "clear", citations: [cite("request", boundary)] })],
    ["an unsupported edge clearance", output(clear, { status: "clear", citations: [cite("section-0", edge)] })],
    ["extra fields", '{"scope_creep":{"status":"clear","citations":[],"accepted":true},"missing_edge_case":{"status":"clear","citations":[]}}'],
    ["truncated JSON", '{"scope_creep":'],
  ])("refuses %s", (_, raw) => {
    const { input, result } = request();
    const done = reviewSemanticCoverage(input, result(raw)).state;
    expect(done.semantic_review?.axes).toBeUndefined();
    expect(semanticReviewFindings(done)).not.toEqual([]);
  });

  it("does not ask the operator to confirm an inconclusive reply with invalid citations", () => {
    const { input, result } = request({ ...state(), feature_description: boundary + " \t" + edge });
    const invalid = { status: "inconclusive", citations: [cite("request", " \t")] };
    for (const raw of [output(invalid), output(clear, invalid)]) {
      const asked = reviewSemanticCoverage(input, result(raw));
      expect(asked.state.semantic_review?.axes).toBeUndefined();
      const retry = asked.action as Extract<typeof asked.action, { kind: "spawn_subagents" }>;
      const reviewed = reviewSemanticCoverage(asked.state, retried(retry, raw));
      expect(reviewed.action).toBeUndefined();
      expect(reviewed.state.semantic_review?.axes).toBeUndefined();
      expect(semanticReviewFindings(reviewed.state)).toEqual([{ message: refused("citations_invalid") }]);
    }
  });

  it("refuses duplicate, foreign, errored and absent responses", () => {
    const { input, result } = request();
    const reply = result().responses[0]!;
    for (const responses of [
      [], [reply, reply], [{ ...reply, invocation_id: "other" }], [{ ...reply, error: "provider failed" }],
    ]) {
      const done = reviewSemanticCoverage(input, { ...result(), responses }).state;
      expect(done.semantic_review?.axes).toBeUndefined();
      expect(semanticReviewFindings(done)).not.toEqual([]);
    }
  });

  it("refuses incomplete sources rather than asserting an absence", () => {
    for (const section_type of ["requirements", "acceptance_criteria"]) {
      const input = state();
      const response = reviewSemanticCoverage({
        ...input, sections: input.sections.filter(s => s.section_type !== section_type),
      }, undefined);
      expect(response.action).toBeUndefined();
      expect(semanticReviewFindings(response.state)).not.toEqual([]);
    }
  });

  it("refuses input and response sizes that cannot carry complete evidence", () => {
    const { input, result } = request();
    const tooLong = "x".repeat(MAX_RESPONSE_CHARS);
    const blocked = reviewSemanticCoverage({ ...input, feature_description: tooLong }, undefined);
    expect(blocked.action).toBeUndefined();
    expect(semanticReviewFindings(blocked.state)).not.toEqual([]);
    const response = reviewSemanticCoverage(input, result(output() + tooLong.replace(/x/g, " ")));
    expect(response.state.semantic_review?.axes).toBeUndefined();
  });

  it("accepts evidence at the allocated response budget and rejects the next character", () => {
    const { input, result } = request();
    const atLimit = output().padEnd(MODEL_REPLY_MAX_CHARS);
    expect(reviewSemanticCoverage(input, result(atLimit)).state.semantic_review?.axes).toEqual(JSON.parse(atLimit));
    expect(reviewSemanticCoverage(input, result(atLimit + " ")).state.semantic_review?.axes).toBeUndefined();
  });

  it("keeps the complete invocation at the allocated request budget and rejects larger snapshots", () => {
    const { input, action } = request();
    // The whole action is held to the budget, not its prompt alone, with room for the longest id of a later attempt.
    const longest = (JSON.stringify(action) as string).length + 2 * `_retry_${MAX_SCOPE_REVIEW_ATTEMPTS - 1}`.length;
    const feature_description = input.feature_description + "x".repeat(MODEL_ACTION_MAX_CHARS - longest);
    const atLimit = request({ ...input, feature_description });
    // One already asked is not measured again: an earlier version, which measured the prompt alone, may have asked it.
    const asked = reviewSemanticCoverage({ ...input, feature_description }, undefined).state;
    const wider = { ...asked, verify_budget: { ...DEFAULT_VERIFY_BUDGET, judge_model: "m".repeat(100) } };
    expect(reviewSemanticCoverage(wider, undefined).action?.kind).toBe("spawn_subagents");
    expect(reviewSemanticCoverage({ ...wider, semantic_review: undefined }, undefined).action).toBeUndefined();
    expect(JSON.stringify(atLimit.action)).toHaveLength(MODEL_ACTION_MAX_CHARS - 2 * "_retry_5".length);
    expect(reviewSemanticCoverage({ ...input, feature_description: feature_description + "x" }, undefined))
      .toMatchObject({ state: { semantic_review: { digest: expect.stringMatching(/^[a-f0-9]{64}$/) } } });
    expect(reviewSemanticCoverage({ ...input, feature_description: feature_description + "x" }, undefined).action)
      .toBeUndefined();
  });

  it("does not accept a quote that is ambiguous within its source", () => {
    const { input, result } = request({ ...state(), feature_description: boundary + "\n" + boundary });
    const done = reviewSemanticCoverage(input, result(output(finding([
      cite("request", boundary), cite("section-1", requirementText),
    ])))).state;
    expect(done.semantic_review?.axes).toBeUndefined();
  });

  it("invalidates an earlier review when a declared PRD section has no text", () => {
    const { input, result } = request();
    const done = reviewSemanticCoverage(input, result()).state;
    for (const content of [" ", undefined]) {
      const partial = { ...done, sections: [...done.sections, {
        ...done.sections[0]!, section_type: "testing" as const, content,
      }] };
      expect(semanticReviewFindings(partial)).toEqual([{ message: INCOMPLETE }]);
      const resumed = reviewSemanticCoverage(partial, undefined);
      expect(resumed.action).toBeUndefined();
      expect(semanticReviewFindings(resumed.state)).toEqual([{ message: INCOMPLETE }]);
      if (content === undefined) {
        // A section without text is not reviewed text, so the digest is the one reviewed: the review stands, unread while incomplete.
        expect(resumed.state).toEqual(partial);
      } else {
        expect(resumed.state.semantic_review).toEqual({ digest: expect.any(String), refusal: "incomplete_evidence" });
      }
    }
  });

  it.each([
    "\n\n```\nExample-only handling\n```",
    " <!-- Example-only handling -->",
    " `Example-only handling`",
  ])("rejects a coverage citation outside visible normative prose", suffix => {
    const seed = state();
    const { input, result } = request({ ...seed, sections: seed.sections.map(section =>
      section.section_type === "requirements" ? { ...section, content: requirement + suffix } : section,
    ) });
    const done = reviewSemanticCoverage(input, result(output(clear, {
      status: "clear", citations: [cite("section-0", edge), cite("section-1", "Example-only handling")],
    }))).state;
    expect(done.semantic_review?.axes).toBeUndefined();
  });

  it("treats a clarification question as context, not a decision", () => {
    const seed = state();
    const turn = { round: 1, question: "Should the clipboard always work?", answer: "No.", asked_at: seed.started_at };
    const { input, action, result } = request({ ...seed, clarifications: [turn] });
    expect(action.invocations[0]!.prompt).toContain(turn.question);
    expect(action.invocations[0]!.prompt).toContain(turn.answer);
    const done = reviewSemanticCoverage(input, result(output(clear, finding([
      cite("question-0", turn.question),
    ])))).state;
    expect(done.semantic_review?.axes).toBeUndefined();
    const question = cite("question-0", turn.question);
    const assertion = cite("section-1", requirementText);
    for (const raw of [
      output(finding([question, assertion])),
      output(clear, { status: "clear", citations: [question, assertion] }),
    ]) {
      expect(reviewSemanticCoverage(input, result(raw)).state.semantic_review?.axes).toBeUndefined();
    }
    expect(request({ ...input, clarifications: [{ ...turn, question: "Should offline mode be optional?" }] })
      .action.batch_id).not.toEqual(action.batch_id);
  });

  it("reports an inconclusive verdict without requesting or accepting human clearance", () => {
    const { input, result, action } = request({ ...state(), semantic_review_model: "gemini-argon" });
    expect(action.invocations[0]?.model).toBe("gemini-argon");
    const uncertain = { status: "inconclusive", citations: [cite("section-0", edge)] };
    const completed = reviewSemanticCoverage(input, result(output(clear, uncertain)));
    expect(completed.action).toBeUndefined();
    const saved = completed.state.semantic_review!;
    const legacy = { ...completed.state, semantic_review: {
      ...saved, operator_decisions: { missing_edge_case: "confirmed" as const },
    } };
    expect(semanticReviewFindings(legacy)).toEqual([
      { message: "semantic_review: missing_edge_case (inconclusive)" },
    ]);
    expect(reviewSemanticCoverage(legacy, {
      kind: "user_answer", question_id: "semantic_review_confirm_missing_edge_case_" + saved.digest,
      selected: ["Confirm after checking"],
    })).toEqual({ state: legacy });
  });

  describe("N findings per axis", () => {
    const conditions = Array.from({ length: 9 }, (_, i) => `Condition ${i + 1} may fail.`);
    const manyConditions = (): PipelineState => ({ ...state(), sections: state().sections.map(section =>
      section.section_type === "overview" ? { ...section, content: conditions.join("\n") } : section) });

    it("names one declared condition per message, in the order cited", () => {
      const { input, result } = request(twoEdgeCases());
      const raw = output(clear, finding([cite("section-0", diskFull), cite("section-0", edge)]));
      const done = reviewSemanticCoverage(input, result(raw)).state;
      expect(semanticReviewFindings(done)).toEqual([{ message: uncovered(diskFull) }, { message: uncovered(edge) }]);
    });

    it("accepts up to MAX_AXIS_CITATIONS citations on an axis and refuses one more", () => {
      expect(MAX_AXIS_CITATIONS).toBe(8);
      const { input, result } = request(manyConditions());
      const eight = output(clear, finding(conditions.slice(0, 8).map(quote => cite("section-0", quote))));
      const kept = reviewSemanticCoverage(input, result(eight)).state;
      expect(kept.semantic_review?.axes).toEqual(JSON.parse(eight));
      expect(semanticReviewFindings(kept).map(({ message }) => message))
        .toEqual(conditions.slice(0, 8).map(quote => uncovered(quote)));
      const nine = output(clear, finding(conditions.map(quote => cite("section-0", quote))));
      const refusedNine = reviewSemanticCoverage(input, result(nine));
      expect(refusedNine.state.semantic_review)
        .toEqual({ digest: expect.any(String), attempt: 1, pending: 1, reply_refusal: "citations_over_bound" });
      // The bound holds on either axis, and on the retry the refusal names it.
      const scopeNine = output(finding(conditions.map(quote => cite("section-0", quote))));
      expect(reviewSemanticCoverage(input, result(scopeNine)).state.semantic_review?.reply_refusal).toBe("citations_over_bound");
      const last = reviewSemanticCoverage(refusedNine.state, retried(refusedNine.action, nine)).state;
      expect(semanticReviewFindings(last)).toEqual([{ message: refused("citations_over_bound") }]);
    });

    it("refuses a missing edge case cited twice, or one taken from a question in any position", () => {
      const seed = twoEdgeCases();
      const turn = { round: 1, question: "May the network drop?", answer: "Yes.", asked_at: seed.started_at };
      const { input, result } = request({ ...seed, clarifications: [turn] });
      for (const citations of [
        [cite("section-0", edge), cite("section-0", edge)],
        [cite("section-0", edge), cite("question-0", turn.question)],
        [cite("question-0", turn.question), cite("section-0", edge)],
      ]) {
        expect(reviewSemanticCoverage(input, result(output(clear, finding(citations)))).state.semantic_review)
          .toEqual({ digest: expect.any(String), attempt: 1, pending: 1, reply_refusal: "citations_invalid" });
      }
    });

    /** Two requirements against one operator exclusion, and a covered condition per criterion. */
    function twoConflicts(): PipelineState {
      const seed = state();
      return { ...seed, sections: seed.sections.map(section =>
        section.section_type === "requirements"
          ? { ...section, content: requirement + "\n- FR-002: Sync the text to a cloud drive." }
          : section.section_type === "overview" ? { ...section, content: edge + "\n" + diskFull }
          : { ...section, content: mitigation + "\n- AC-002: Display an error when the disk is full (FR-001)." },
      ) };
    }
    const secondRequirement = "Sync the text to a cloud drive.";

    it("keeps N scope conflicts, each a normative pair, and names each pair", () => {
      const { input, result } = request(twoConflicts());
      const raw = output(finding([
        cite("request", boundary), cite("section-1", requirementText),
        cite("request", boundary), cite("section-1", secondRequirement),
      ]));
      const done = reviewSemanticCoverage(input, result(raw)).state;
      expect(done.semantic_review?.axes).toEqual(JSON.parse(raw));
      expect(semanticReviewFindings(done)).toEqual([requirementText, secondRequirement].map(quote => ({
        message: `semantic_review: scope_creep (finding): "${boundary}" (request) conflicts with "${quote}" (section-1)`,
      })));
    });

    it("refuses scope conflicts that do not pair up, repeat a pair, or hold one non-normative pair", () => {
      const { input, result } = request(twoConflicts());
      const pair = [cite("request", boundary), cite("section-1", requirementText)];
      for (const citations of [
        [...pair, cite("request", boundary)],
        [...pair, ...pair],
        [...pair, cite("request", boundary), cite("section-0", edge)],
        [cite("request", boundary), cite("section-0", edge), ...pair],
      ]) {
        expect(reviewSemanticCoverage(input, result(output(finding(citations)))).state.semantic_review?.reply_refusal)
          .toBe("citations_invalid");
      }
    });

    it("accepts a clear edge case that cites N covering pairs, and refuses a repeated or broken one", () => {
      const { input, result } = request(twoConflicts());
      const first = [cite("section-0", edge), cite("section-2", "Display an error when the clipboard is unavailable")];
      const second = [cite("section-0", diskFull), cite("section-2", "Display an error when the disk is full")];
      const raw = output(clear, { status: "clear", citations: [...first, ...second] });
      const done = reviewSemanticCoverage(input, result(raw)).state;
      expect(done.semantic_review?.axes).toEqual(JSON.parse(raw));
      expect(semanticReviewFindings(done)).toEqual([]);
      for (const citations of [[...first, ...first], [...first, second[0]!], [...first, second[0]!, cite("request", boundary)]]) {
        expect(reviewSemanticCoverage(input, result(output(clear, { status: "clear", citations }))).state.semantic_review?.axes)
          .toBeUndefined();
      }
    });
  });

  describe("finding messages", () => {
    /** A checkpoint whose current review holds `axes`: findings read the record, not the reply. */
    const holding = (scope: object, edgeCase: object): PipelineState => {
      const input = state();
      const reviewed = reviewSemanticCoverage(input, request(input).result()).state;
      return { ...reviewed, semantic_review: { ...reviewed.semantic_review!, axes: {
        scope_creep: scope, missing_edge_case: edgeCase,
      } as NonNullable<PipelineState["semantic_review"]>["axes"] } };
    };

    it("quotes each citation on one line, clipped past QUOTE_MESSAGE_CHARS with an ellipsis", () => {
      expect(QUOTE_MESSAGE_CHARS).toBe(160);
      const exact = "e".repeat(QUOTE_MESSAGE_CHARS);
      const over = "o".repeat(QUOTE_MESSAGE_CHARS) + "x";
      const messages = semanticReviewFindings(holding(clear, finding([
        cite("section-0", exact), cite("section-0", over), cite("section-0", "Two\n lines\tof  text"),
      ])));
      expect(messages).toEqual([
        { message: uncovered(exact) },
        { message: uncovered("o".repeat(QUOTE_MESSAGE_CHARS) + "…") },
        { message: uncovered("Two lines of text") },
      ]);
    });

    it("keeps a pair of the longest quotes and source ids whole within ERROR_MESSAGE_CHARS", () => {
      const long = (letter: string) => letter.repeat(1_000);
      const [message] = semanticReviewFindings(holding(finding([
        cite("plan-revision-question", long("q")), cite("plan-revision-question", long("r")),
      ]), clear));
      const clipped = (letter: string) => `"${letter.repeat(QUOTE_MESSAGE_CHARS)}…" (plan-revision-question)`;
      expect(message!.message).toBe(`semantic_review: scope_creep (finding): ${clipped("q")} conflicts with ${clipped("r")}`);
      expect(message!.message.length).toBeLessThanOrEqual(ERROR_MESSAGE_CHARS);
    });

    it("clips a message to ERROR_MESSAGE_CHARS whatever source id a handed-back state names", () => {
      const [message] = semanticReviewFindings(holding(clear, finding([cite("s".repeat(1_000), edge)])));
      expect(message!.message).toHaveLength(ERROR_MESSAGE_CHARS);
      expect(message!.message.endsWith("s")).toBe(true);
      expect(message!.message.startsWith("semantic_review: missing_edge_case (finding): ")).toBe(true);
    });

    it("still blocks, by its axis, a kept finding that names nothing it can quote", () => {
      expect(semanticReviewFindings(holding(finding([cite("request", boundary)]), finding([])))).toEqual([
        { message: "semantic_review: scope_creep (finding)" },
        { message: "semantic_review: missing_edge_case (finding)" },
      ]);
    });
  });

  describe("why a review holds no axes", () => {
    it("names a prompt too large for one invocation, in state and in its message, and does not ask", () => {
      const { input } = request();
      const big = { ...input, feature_description: "x".repeat(MAX_RESPONSE_CHARS) };
      const blocked = reviewSemanticCoverage(big, undefined);
      expect(blocked).toEqual({ state: { ...big, semantic_review: { digest: expect.any(String), refusal: "prompt_too_large" } } });
      expect(semanticReviewFindings(blocked.state)).toEqual([{ message:
        "semantic_review: prompt_too_large: the PRD and its sources exceed the " + MODEL_ACTION_MAX_CHARS + " characters of one review invocation; " +
        "shorten the request or the sections" }]);
      expect(reviewSemanticCoverage(blocked.state, undefined)).toEqual({ state: blocked.state });
    });

    it.each([
      ["reply_unmatched", (raw: string, id: string) => ({ responses: [{ invocation_id: id + "_other", raw_text: raw }] })],
      ["reply_unmatched", (raw: string, id: string) => ({ responses: [1, 2].map(() => ({ invocation_id: id, raw_text: raw })) })],
      ["reply_unmatched", () => ({ responses: [] })],
      ["reply_error", (raw: string, id: string) => ({ responses: [{ invocation_id: id, raw_text: raw, error: "provider failed" }] })],
      ["reply_unreadable", (_: string, id: string) => ({ responses: [{ invocation_id: id, raw_text: "Unavailable" }] })],
      ["reply_unreadable", (_: string, id: string) => ({ responses: [{ invocation_id: id, raw_text: "" }] })],
      ["citations_invalid", (_: string, id: string) => ({ responses: [{ invocation_id: id, raw_text: output(finding([cite("request", boundary)])) }] })],
    ] as const)("asks once more after a refused reply (%s), then refuses for good", (cause, reply) => {
      const { input, action } = request();
      const answer = (asked: { batch_id: string }) =>
        ({ kind: "subagent_batch_result" as const, batch_id: asked.batch_id, ...reply(output(), asked.batch_id) });
      const first = reviewSemanticCoverage(input, answer(action));
      expect(first.state.semantic_review).toEqual({ digest: expect.any(String), attempt: 1, pending: 1, reply_refusal: cause });
      expect(first.action).toEqual({ ...action, batch_id: action.batch_id + "_retry_1",
        invocations: [{ ...action.invocations[0]!, invocation_id: action.batch_id + "_retry_1" }] });
      // A retry pending is no review yet.
      expect(semanticReviewFindings(first.state)).toEqual([{ message: REQUIRED }]);
      // A late reply to the first attempt is set aside: the retry is asked again.
      expect(reviewSemanticCoverage(first.state, answer(action))).toEqual(first);
      expect(reviewSemanticCoverage(first.state, undefined)).toEqual(first);
      const retry = first.action as typeof action;
      const last = reviewSemanticCoverage(first.state, answer(retry));
      expect(last).toEqual({ state: { ...input, semantic_review: {
        digest: first.state.semantic_review!.digest, attempt: 1, refusal: "reply_refused", reply_refusal: cause,
      } } });
      expect(semanticReviewFindings(last.state)).toEqual([{ message: refused(cause) }]);
      // The refusal is final: nothing is asked again for this digest.
      expect(reviewSemanticCoverage(last.state, undefined)).toEqual({ state: last.state });
      expect(reviewSemanticCoverage(last.state, answer(retry))).toEqual({ state: last.state });
    });

    it("keeps the axes of an accepted retry, with the attempt that gave them", () => {
      const { input, result, action } = request(twoEdgeCases());
      const first = reviewSemanticCoverage(input, result("Unavailable"));
      const raw = output(clear, finding([cite("section-0", edge), cite("section-0", diskFull)]));
      const done = reviewSemanticCoverage(first.state, retried(first.action as typeof action, raw));
      expect(done).toEqual({ state: { ...input, semantic_review: {
        digest: first.state.semantic_review!.digest, attempt: 1, axes: JSON.parse(raw),
      } } });
      expect(semanticReviewFindings(done.state)).toEqual([{ message: uncovered(edge) }, { message: uncovered(diskFull) }]);
      expect(reviewSemanticCoverage(done.state, undefined)).toEqual(done);
      // The first attempt's record carries no attempt.
      expect(reviewSemanticCoverage(input, result(raw)).state.semantic_review).toEqual({
        digest: first.state.semantic_review!.digest, axes: JSON.parse(raw),
      });
    });

    it("keeps a checkpoint of before refusal reasons that holds axes, and asks nothing", () => {
      const { input, result } = request();
      const reviewed = reviewSemanticCoverage(input, result()).state;
      const semantic_review = { digest: reviewed.semantic_review!.digest, axes: reviewed.semantic_review!.axes };
      const legacy = { ...input, semantic_review };
      expect(PipelineStateSchema.parse(JSON.parse(JSON.stringify(legacy))).semantic_review).toEqual(semantic_review);
      expect(reviewSemanticCoverage(legacy, undefined)).toEqual({ state: legacy });
      expect(semanticReviewFindings(legacy)).toEqual([]);
    });

    describe("a checkpoint of before refusal reasons, blocked by a bare digest", () => {
      /** What that version saved after it refused a reply: the digest alone, and the run blocked on it. */
      const blocked = (seed = state()) => {
        const { input, action } = request(seed);
        return { legacy: { ...seed, semantic_review: { digest: semanticReviewDigest(seed) } }, first: action.batch_id, input };
      };

      it("is blocked before recovery, and reads as it was saved", () => {
        const { legacy } = blocked();
        expect(PipelineStateSchema.parse(JSON.parse(JSON.stringify(legacy))).semantic_review).toEqual(legacy.semantic_review);
        expect(semanticReviewFindings(legacy)).toEqual([{ message: REQUIRED }]);
      });

      it("is asked again once, under an id the run never used, and the accepted reply settles it", () => {
        const { legacy, first } = blocked(twoEdgeCases());
        const asked = reviewSemanticCoverage(legacy, undefined);
        // Attempt 0 is the id that version asked under: the recovery takes the next one.
        expect(asked.action).toMatchObject({ batch_id: first + "_retry_1", invocations: [{ invocation_id: first + "_retry_1" }] });
        expect(asked.state.semantic_review).toEqual({ digest: legacy.semantic_review.digest, attempt: 1, pending: 0 });
        // Asking again without a reply, or with a late reply to attempt 0, asks the same.
        expect(reviewSemanticCoverage(asked.state, undefined)).toEqual(asked);
        expect(reviewSemanticCoverage(asked.state, retried({ batch_id: first }, output()))).toEqual(asked);
        const raw = output(clear, finding([cite("section-0", edge), cite("section-0", diskFull)]));
        const done = reviewSemanticCoverage(asked.state, retried(asked.action, raw));
        expect(done).toEqual({ state: { ...legacy, semantic_review: { digest: legacy.semantic_review.digest, attempt: 1, axes: JSON.parse(raw) } } });
        expect(semanticReviewFindings(done.state)).toEqual([{ message: uncovered(edge) }, { message: uncovered(diskFull) }]);
        // Settled: nothing is asked again, even on a replay of the reply.
        expect(reviewSemanticCoverage(done.state, undefined)).toEqual({ state: done.state });
        expect(reviewSemanticCoverage(done.state, retried(asked.action, raw))).toEqual({ state: done.state });
      });

      it("then follows the rules of any ask: one retry, then a final refusal, and no loop", () => {
        const { legacy, first } = blocked();
        const asked = reviewSemanticCoverage(legacy, undefined);
        const retry = reviewSemanticCoverage(asked.state, retried(asked.action, "Unavailable"));
        expect(retry.action).toMatchObject({ batch_id: first + "_retry_2" });
        expect(retry.state.semantic_review).toEqual({
          digest: legacy.semantic_review.digest, attempt: 2, pending: 1, reply_refusal: "reply_unreadable",
        });
        const last = reviewSemanticCoverage(retry.state, retried(retry.action, "Unavailable"));
        expect(last).toEqual({ state: { ...legacy, semantic_review: {
          digest: legacy.semantic_review.digest, attempt: 2, refusal: "reply_refused", reply_refusal: "reply_unreadable",
        } } });
        expect(semanticReviewFindings(last.state)).toEqual([{ message: refused("reply_unreadable") }]);
        for (const replay of [undefined, retried(retry.action, output()), retried(asked.action, output()), retried({ batch_id: first }, output())]) {
          expect(reviewSemanticCoverage(last.state, replay)).toEqual({ state: last.state });
        }
      });

      it("recovers a bare digest that kept an operator decision, which names no axes", () => {
        const { legacy, first } = blocked();
        const decided = { ...legacy, semantic_review: { ...legacy.semantic_review, operator_decisions: { missing_edge_case: "confirmed" as const } } };
        const asked = reviewSemanticCoverage(decided, undefined);
        expect(asked.action).toMatchObject({ batch_id: first + "_retry_1" });
        // A decision on axes no review gave is not carried onto the review asked now.
        expect(asked.state.semantic_review).toEqual({ digest: legacy.semantic_review.digest, attempt: 1, pending: 0 });
      });

      it("as any record that neither settles its digest nor awaits a reply: asked past the attempt it names", () => {
        const { legacy, first } = blocked();
        const named = { ...legacy, semantic_review: { ...legacy.semantic_review, attempt: 2, reply_refusal: "reply_error" as const } };
        expect(reviewSemanticCoverage(named, undefined).action).toMatchObject({ batch_id: first + "_retry_3" });
      });

      it("written for a prompt too large, names it again without asking", () => {
        const big = { ...state(), feature_description: "x".repeat(MAX_RESPONSE_CHARS) };
        const legacy = { ...big, semantic_review: { digest: semanticReviewDigest(big) } };
        expect(reviewSemanticCoverage(legacy, undefined)).toEqual({ state: { ...legacy, semantic_review: {
          digest: legacy.semantic_review.digest, refusal: "prompt_too_large",
        } } });
      });

      it("written for incomplete evidence, waits for it, then is asked past attempt 0", () => {
        const { legacy, first } = blocked();
        const pendingSection = { ...legacy, sections: legacy.sections.map((section, index) =>
          index === 0 ? { ...section, status: "pending" as const } : section) };
        const waiting = { ...pendingSection, semantic_review: { digest: semanticReviewDigest(pendingSection) } };
        expect(reviewSemanticCoverage(waiting, undefined)).toEqual({ state: waiting });
        expect(reviewSemanticCoverage(legacy, undefined).action).toMatchObject({ batch_id: first + "_retry_1" });
      });
    });

    it("bounds the persisted attempt and names only known reasons", () => {
      const schema = SemanticReviewStateFields.semantic_review;
      const digest = "a".repeat(64);
      expect(REVIEW_REPLY_RETRIES).toBe(1);
      expect(MAX_SCOPE_REVIEW_ATTEMPTS).toBe(6);
      const record = { digest, attempt: 1, refusal: "reply_refused", reply_refusal: "reply_error" };
      expect(schema.parse(record)).toEqual(record);
      for (const refusal of ["incomplete_evidence", "prompt_too_large", "reply_refused", "attempts_exhausted"]) {
        expect(schema.safeParse({ digest, refusal }).success).toBe(true);
      }
      for (const reply_refusal of [
        "reply_unmatched", "reply_error", "route_unanswered", "reply_unreadable", "citations_over_bound", "citations_invalid",
      ]) {
        expect(schema.safeParse({ digest, reply_refusal }).success).toBe(true);
      }
      for (const good of [{ attempt: MAX_SCOPE_REVIEW_ATTEMPTS - 1 }, { pending: 0 }, { pending: REVIEW_REPLY_RETRIES }]) {
        expect(schema.safeParse({ digest, ...good }).success).toBe(true);
      }
      const axes = (count: number) => ({
        scope_creep: clear, missing_edge_case: finding(Array.from({ length: count }, (_, i) => cite("section-0", "c" + i))),
      });
      expect(schema.safeParse({ digest, axes: axes(MAX_AXIS_CITATIONS) }).success).toBe(true);
      for (const bad of [
        { attempt: 0 }, { attempt: MAX_SCOPE_REVIEW_ATTEMPTS }, { attempt: 1.5 }, { pending: -1 },
        { pending: REVIEW_REPLY_RETRIES + 1 }, { pending: 0.5 }, { refusal: "refused" }, { reply_refusal: "late" },
        { axes: axes(MAX_AXIS_CITATIONS + 1) },
      ]) {
        expect(schema.safeParse({ digest, ...bad }).success).toBe(false);
      }
    });
  });

  describe("in a planning run", () => {
    // One provider, two models, each in its own session (owner decision of 2026-11-30).
    const drafter = { provider: "anthropic", model: "claude-opus-5-5" } as const;
    const reviewer = { provider: "anthropic", model: "claude-sonnet-5" } as const;
    const draftReceipt = { ...drafter, session_id: "session-draft" };
    const reviewReceipt = { ...reviewer, session_id: "session-review" };
    const planning_request = { step: "delivery", drafter, reviewer, verdict_cap: 20 };
    /** The run's ledger as step() leaves it: each section's draft answered by the drafter. */
    const drafted = (input: PipelineState): PipelineState => ({ ...input, planning_request,
      model_receipts: input.sections.map(section => ({ invocation_id: "section_generate_" + section.section_type, ...draftReceipt })) });
    /**
     * As step(): the receipt accepted for the scope review joins the ledger, with the digest of its reply `raw_text`,
     * before the reducer reads the reply. The axes a run keeps are read back only bound to that digest.
     */
    const answered = (input: PipelineState, invocation_id: string, receipt?: PlanReceipt, raw_text = output()) => {
      const receipts = new Map(receipt ? [[invocation_id, receipt]] : []);
      const responses = [{ invocation_id, raw_text }];
      return { state: withReceipts(input, receipts, { kind: "subagent_batch_result", batch_id: invocation_id, responses }), receipts };
    };
    const isScope = (entry: { invocation_id: string }) => entry.invocation_id.startsWith("self_check_scope_coverage_");

    it("reviews only sections whose draft the ledger holds from the drafting route", () => {
      const undrafted = { ...state(), planning_request };
      expect(reviewSemanticCoverage(undrafted, undefined).action).toBeUndefined();
      expect(semanticReviewFindings(undrafted)).toHaveLength(1);
      const base = drafted(state());
      const wrongModel = { ...base, model_receipts: base.model_receipts!.map((entry, index) =>
        index === 1 ? { ...entry, ...reviewer, session_id: "session-other" } : entry) };
      expect(reviewSemanticCoverage(wrongModel, undefined).action).toBeUndefined();
      const missing = { ...base, model_receipts: base.model_receipts!.slice(1) };
      expect(reviewSemanticCoverage(missing, undefined).action).toBeUndefined();
      expect(reviewSemanticCoverage({ ...base, model_receipts: undefined }, undefined).action).toBeUndefined();
      expect(reviewSemanticCoverage(base, undefined).action?.purpose).toBe("judge");
    });

    it("keeps axes only from the reviewing route", () => {
      const { input, result } = request(drafted(state()));
      const original = result();
      const id = original.responses[0]!.invocation_id;
      // The receipt step() accepted for the reply, if any: step() refuses a malformed one or a shared session.
      for (const receipt of [undefined, draftReceipt, { ...reviewReceipt, model: "claude-haiku-5" }, reviewReceipt]) {
        const { state: ledger, receipts } = answered(input, id, receipt);
        const response = reviewSemanticCoverage(ledger, original, receipts);
        const accepted = receipt === reviewReceipt;
        expect(semanticReviewFindings(response.state)).toEqual(accepted ? [] : [{
          message: "semantic_review: current, complete scope and edge-case evidence is required" }]);
        // A reply the reviewing route did not answer is not kept as evidence in the checkpoint.
        expect(response.state.semantic_review?.axes === undefined).toBe(!accepted);
      }
    });

    it("refuses a reply batch with no reply, and asks once more under its own id", () => {
      const { input, result, action } = request(drafted(state()));
      const empty = reviewSemanticCoverage(input, { ...result(), responses: [] });
      expect(empty.state.semantic_review).toEqual({ digest: expect.any(String), attempt: 1, pending: 1, reply_refusal: "reply_unmatched" });
      expect(empty.action).toMatchObject({ batch_id: action.batch_id + "_retry_1" });
    });

    it("requires the ledger to hold the review from the reviewing route, in a session of its own", () => {
      const { input, result } = request(drafted(state()));
      const original = result();
      const { state: ledger, receipts } = answered(input, original.responses[0]!.invocation_id, reviewReceipt);
      const reviewed = reviewSemanticCoverage(ledger, original, receipts).state;
      expect(semanticReviewFindings(reviewed)).toEqual([]);
      const edit = (change?: object): PipelineState => ({ ...reviewed, model_receipts: reviewed.model_receipts!.flatMap(entry =>
        !isScope(entry) ? [entry] : change ? [{ ...entry, ...change }] : []) });
      // A replay of the scope review, which is read once per digest, adds a second entry: nothing is served.
      const scope = reviewed.model_receipts!.find(isScope)!;
      expect(semanticReviewFindings({ ...reviewed, model_receipts: [...reviewed.model_receipts!, { ...scope, session_id: "later" }] }))
        .toHaveLength(1);
      for (const tampered of [
        edit(), edit({ ...drafter }), edit({ session_id: draftReceipt.session_id }),
        { ...reviewed, model_receipts: undefined }, { ...reviewed, model_receipts: [] },
      ]) {
        expect(semanticReviewFindings(tampered)).toHaveLength(1);
      }
      // A receipt kept outside the ledger is not read.
      const injected = { ...reviewed, semantic_review: { ...reviewed.semantic_review!, reviewer: { ...reviewReceipt, session_id: "unseen" } } };
      expect(semanticReviewFindings({ ...injected, model_receipts: edit().model_receipts })).toHaveLength(1);
      expect(PipelineStateSchema.safeParse(injected).success).toBe(false);
      // A run without a planning request reads no ledger.
      const legacy = request(state()).input;
      const legacyReviewed = reviewSemanticCoverage(legacy, request(state()).result()).state;
      expect(semanticReviewFindings(legacyReviewed)).toEqual([]);
    });

    it("reads axes only as the reply the reviewer's receipt came with, whatever a handed-back state writes beside it", () => {
      const cleared = JSON.parse(output());
      // The ledger keeps the receipt of every reply step() accepted: one that names a finding, and one the reducer refused.
      const found = output(clear, finding([cite("section-0", edge)]));
      const refusedReply = JSON.stringify({ scope_creep: clear });
      for (const raw of [found, refusedReply, "Unavailable", ""]) {
        const { input, result, action } = request(drafted(state()));
        const { state: ledger, receipts } = answered(input, action.batch_id, reviewReceipt, raw);
        const reviewed = reviewSemanticCoverage(ledger, result(raw), receipts).state;
        expect(reviewed.model_receipts!.filter(isScope)).toEqual([{ invocation_id: action.batch_id, ...reviewReceipt,
          reply_sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
        // The checkpoint comes back with clear axes under the attempt whose receipt the ledger holds.
        const altered = { ...reviewed, semantic_review: { digest: reviewed.semantic_review!.digest, axes: cleared } };
        expect(PipelineStateSchema.safeParse(altered).success).toBe(true);
        expect(semanticReviewFindings(altered)).toEqual([{ message: REQUIRED }]);
        expect(clearScopeReview(altered)).toBeUndefined();
        // The session rule still holds for a ledger of before digests, whose Define is read on the receipt alone.
        const before = { ...altered, model_receipts: altered.model_receipts!.map(({ reply_sha256: _digest, ...entry }) => entry) };
        expect(semanticReviewFindings(before)).toEqual([]);
        expect(clearScopeReview(before)).toBeUndefined();
        expect(semanticReviewFindings({ ...before, model_receipts: before.model_receipts!.map(entry =>
          isScope(entry) ? { ...entry, session_id: draftReceipt.session_id } : entry) })).toEqual([{ message: REQUIRED }]);
      }
      // The same axes are read when they are that reply, in whatever key order the checkpoint kept them.
      const { input, result, action } = request(drafted(state()));
      const { state: ledger, receipts } = answered(input, action.batch_id, reviewReceipt);
      const reviewed = reviewSemanticCoverage(ledger, result(), receipts).state;
      const reordered = { ...reviewed, semantic_review: { ...reviewed.semantic_review!,
        axes: { missing_edge_case: { citations: [], status: "clear" as const }, scope_creep: cleared.scope_creep } } };
      expect(clearScopeReview(reordered)).toEqual({ digest: reviewed.semantic_review!.digest, reviewer: reviewReceipt, axes: reordered.semantic_review.axes });
      // A finding kept as the reply gave it is still read as a finding, and one altered into another finding is not.
      const kept = request(drafted(state()));
      const keptLedger = answered(kept.input, kept.action.batch_id, reviewReceipt, found);
      const withFinding = reviewSemanticCoverage(keptLedger.state, kept.result(found), keptLedger.receipts).state;
      expect(semanticReviewFindings(withFinding)).toEqual([{ message: uncovered(edge) }]);
      const other = { ...withFinding, semantic_review: { ...withFinding.semantic_review!,
        axes: { ...cleared, missing_edge_case: { status: "inconclusive" as const, citations: [] } } } };
      expect(semanticReviewFindings(other)).toEqual([{ message: REQUIRED }]);
    });

    it("binds the review to the run's routes and to an operator's Plan clarification", () => {
      const plain = request(drafted(state())).action.batch_id;
      const otherRoutes = request({ ...drafted(state()), planning_request: { ...planning_request, reviewer: { ...reviewer, model: "claude-haiku-5" } } });
      expect(otherRoutes.action.batch_id).not.toBe(plain);
      const plan_revision = { run_id: "review", plan_sha256: "a".repeat(64), acceptance_id: "AC-001", clarification: "Only the main device." };
      const plan_revision_context = {
        acceptance: { id: "AC-001", text: "Display an error.", requirement_ids: ["FR-001"] },
        question: "Which device?",
        parent_proposal: { step: "delivery", objective: "o", verification: "v", acceptance_ids: ["AC-001"] },
      };
      const revised = request({ ...drafted(state()), plan_revision, plan_revision_context });
      expect(revised.action.batch_id).not.toBe(plain);
      const sources = JSON.parse(revised.action.invocations[0]!.prompt.split("\n\n")[1]!).sources;
      expect(sources.slice(0, 3)).toEqual([
        { source_id: "request", kind: "operator", text: boundary },
        { source_id: "plan-revision-question", kind: "clarification_question", text: "Display an error.\nWhich device?" },
        { source_id: "plan-revision-answer", kind: "operator", text: "Only the main device." },
      ]);
      for (const partial of [{ plan_revision }, { plan_revision_context }]) {
        expect(request({ ...drafted(state()), ...partial }).action.batch_id).toBe(plain);
      }
    });

    it("names a reply no reviewing route answered", () => {
      const { input, result } = request(drafted(state()));
      for (const receipt of [undefined, draftReceipt]) {
        const id = result().responses[0]!.invocation_id;
        const { state: ledger, receipts } = answered(input, id, receipt);
        expect(reviewSemanticCoverage(ledger, result(), receipts).state.semantic_review?.reply_refusal).toBe("route_unanswered");
      }
    });

    it("asks a refused review again under its own id, and serves the accepted retry from the ledger", () => {
      const { input, result, action } = request(drafted(state()));
      const { state: ledger, receipts } = answered(input, action.batch_id, reviewReceipt, "Unavailable");
      const first = reviewSemanticCoverage(ledger, result("Unavailable"), receipts);
      const retryId = action.batch_id + "_retry_1";
      expect(action.batch_id).toMatch(/^self_check_scope_coverage_[a-f0-9]{64}$/);
      expect(first.action).toMatchObject({ batch_id: retryId, invocations: [{ invocation_id: retryId }] });
      const again = { ...reviewReceipt, session_id: "session-review-again" };
      const { state: ledger2, receipts: receipts2 } = answered(first.state, retryId, again);
      const done = reviewSemanticCoverage(ledger2, retried(first.action as typeof action, output()), receipts2).state;
      expect(semanticReviewFindings(done)).toEqual([]);
      expect(clearScopeReview(done)).toEqual({ digest: done.semantic_review!.digest, reviewer: again, axes: JSON.parse(output()) });
      // One ledger entry per attempt, each under its own id.
      expect(done.model_receipts!.filter(isScope).map(({ invocation_id }) => invocation_id)).toEqual([action.batch_id, retryId]);
      // The review is served by the retry's receipt, not by the first attempt's.
      const withoutRetry = { ...done, model_receipts: done.model_receipts!.filter(({ invocation_id }) => invocation_id !== retryId) };
      expect(clearScopeReview(withoutRetry)).toBeUndefined();
      expect(semanticReviewFindings(withoutRetry)).toEqual([{ message: REQUIRED }]);
    });

    /** One ask of `input`'s review answered by `receipt` with `raw`, as step() plays it: the ask saved, the receipt joined. */
    const reviewAs = (input: PipelineState, receipt: PlanReceipt, raw = output()) => {
      const asked = reviewSemanticCoverage(input, undefined);
      if (asked.action?.kind !== "spawn_subagents") throw new Error("Expected the scope review");
      const id = asked.action.batch_id;
      const { state: ledger, receipts } = answered(asked.state, id, receipt, raw);
      return { id, out: reviewSemanticCoverage(ledger, retried(asked.action, raw), receipts) };
    };
    const scopeIds = (input: PipelineState) => input.model_receipts!.filter(isScope).map(({ invocation_id }) => invocation_id);
    /** The same PRD with other acceptance criteria: another digest. */
    const revised = (input: PipelineState, content: string): PipelineState => ({ ...input,
      sections: input.sections.map(section => section.section_type === "acceptance_criteria" ? { ...section, content } : section) });

    it("asks a digest the content comes back to under an id its ledger has not used, and reads that review", () => {
      const a = drafted(state());
      const first = reviewAs(a, reviewReceipt);
      expect(first.id).toMatch(/^self_check_scope_coverage_[a-f0-9]{64}$/);
      expect(clearScopeReview(first.out.state)).toBeDefined();
      const b = reviewAs(revised(first.out.state, mitigation + "\n- AC-002: Keep the text (FR-001)."), reviewReceipt);
      expect(b.id).not.toBe(first.id);
      // Back to A: its review is asked again, in another session, under its next unused id.
      const back = revised(b.out.state, mitigation);
      expect(semanticReviewDigest(back)).toBe(semanticReviewDigest(a));
      const again = reviewAs(back, { ...reviewReceipt, session_id: "session-review-again" });
      expect(again.id).toBe(first.id + "_retry_1");
      expect(scopeIds(again.out.state)).toEqual([first.id, b.id, again.id]);
      expect(again.out.state.semantic_review).toMatchObject({ digest: semanticReviewDigest(a), attempt: 1 });
      expect(semanticReviewFindings(again.out.state)).toEqual([]);
      expect(clearScopeReview(again.out.state)).toMatchObject({ reviewer: { session_id: "session-review-again" } });
    });

    it("refuses for good the review of a digest whose every id the ledger holds, by name, and asks nothing", () => {
      const a = drafted(state());
      const ids = Array.from({ length: MAX_SCOPE_REVIEW_ATTEMPTS }, (_, attempt) =>
        "self_check_scope_coverage_" + semanticReviewDigest(a) + (attempt === 0 ? "" : "_retry_" + attempt));
      const spent = { ...a, model_receipts: [...a.model_receipts!, ...ids.map(invocation_id => ({ invocation_id, ...reviewReceipt }))] };
      const exhausted = reviewSemanticCoverage(spent, undefined);
      expect(exhausted).toEqual({ state: { ...spent, semantic_review: { digest: semanticReviewDigest(a), refusal: "attempts_exhausted" } } });
      expect(semanticReviewFindings(exhausted.state)).toEqual([{ message:
        "semantic_review: attempts_exhausted: this content was reviewed under each of its 6 invocation ids in this run; " +
        "change the request or the sections" }]);
      expect(reviewSemanticCoverage(exhausted.state, undefined)).toEqual({ state: exhausted.state });
      // One id left: it is asked, and a refused reply to it is final, since no id is left for its retry.
      const oneLeft = { ...spent, model_receipts: spent.model_receipts!.filter(({ invocation_id }) => invocation_id !== ids.at(-1)) };
      const last = reviewAs(oneLeft, reviewReceipt, "Unavailable");
      expect(last.id).toBe(ids.at(-1));
      expect(last.out).toEqual({ state: { ...last.out.state, semantic_review: {
        digest: semanticReviewDigest(a), attempt: MAX_SCOPE_REVIEW_ATTEMPTS - 1, refusal: "reply_refused", reply_refusal: "reply_unreadable",
      } } });
      // The first unused id is taken, whichever are held: a gap is filled before the ids after it.
      const gap = { ...spent, model_receipts: spent.model_receipts!.filter(({ invocation_id }) => invocation_id !== ids[2]) };
      expect(reviewSemanticCoverage(gap, undefined).action).toMatchObject({ batch_id: ids[2] });
    });

    it("does not read a reply to an ask an earlier version made without a pending record, and asks under the next id", () => {
      const a = drafted(state());
      const firstId = "self_check_scope_coverage_" + semanticReviewDigest(a);
      // That version asked attempt 0 and saved no record; step() joins the reply's receipt before the reducer reads it.
      const { state: ledger, receipts } = answered(a, firstId, reviewReceipt);
      const out = reviewSemanticCoverage(ledger, retried({ batch_id: firstId }, output()), receipts);
      expect(out.action).toMatchObject({ batch_id: firstId + "_retry_1", invocations: [{ invocation_id: firstId + "_retry_1" }] });
      expect(out.state.semantic_review).toEqual({ digest: semanticReviewDigest(a), attempt: 1, pending: 0 });
      expect(semanticReviewFindings(out.state)).toEqual([{ message: REQUIRED }]);
    });

    it("recovers a planning run blocked by a bare digest: asked past the id its ledger holds, then served", () => {
      const a = drafted(state());
      const firstId = "self_check_scope_coverage_" + semanticReviewDigest(a);
      // What the earlier version left: the reviewer's refused reply in the ledger under attempt 0, and the digest alone.
      const legacy = { ...a, semantic_review: { digest: semanticReviewDigest(a) },
        model_receipts: [...a.model_receipts!, { invocation_id: firstId, ...reviewReceipt }] };
      expect(semanticReviewFindings(legacy)).toEqual([{ message: REQUIRED }]);
      expect(clearScopeReview(legacy)).toBeUndefined();
      const recovered = reviewAs(legacy, { ...reviewReceipt, session_id: "session-review-recovery" });
      expect(recovered.id).toBe(firstId + "_retry_1");
      expect(scopeIds(recovered.out.state)).toEqual([firstId, recovered.id]);
      expect(semanticReviewFindings(recovered.out.state)).toEqual([]);
      expect(clearScopeReview(recovered.out.state)).toEqual({ digest: semanticReviewDigest(a),
        reviewer: { ...reviewReceipt, session_id: "session-review-recovery" }, axes: JSON.parse(output()) });
      expect(reviewSemanticCoverage(recovered.out.state, undefined)).toEqual({ state: recovered.out.state });
    });

    it("keeps the review of a digest while a draft receipt is missing, unread until it is back", () => {
      const { input, result, action } = request(drafted(state()));
      const { state: ledger, receipts } = answered(input, action.batch_id, reviewReceipt);
      const reviewed = reviewSemanticCoverage(ledger, result(), receipts).state;
      const missing = { ...reviewed, model_receipts: reviewed.model_receipts!.slice(1) };
      expect(reviewSemanticCoverage(missing, undefined)).toEqual({ state: missing });
      expect(semanticReviewFindings(missing)).toEqual([{ message: INCOMPLETE }]);
      expect(semanticReviewFindings(reviewed)).toEqual([]);
    });

    it("asks for the review once a missing draft receipt arrives for the same digest", () => {
      const base = drafted(state());
      const blocked = reviewSemanticCoverage({ ...base, model_receipts: base.model_receipts!.slice(1) }, undefined).state;
      expect(blocked.semantic_review).toEqual({ digest: semanticReviewDigest(base), refusal: "incomplete_evidence" });
      expect(reviewSemanticCoverage({ ...blocked, model_receipts: base.model_receipts }, undefined).action)
        .toEqual(request(base).action);
    });

    it("only sends sources when there are no planning routes or other inputs", () => {
      const { action } = request();
      const sources = JSON.parse(action.invocations[0]!.prompt.split("\n\n")[1]!);
      expect(Object.keys(sources)).toEqual(["sources"]);
    });
  });
});
