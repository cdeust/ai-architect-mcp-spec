/**
 * A finding of the scope review on the Define of a planning run opens a
 * repair round, as a judge's refusal does, and the summary names which
 * deterministic violations block.
 *
 * The fixture is the architect-os rehearsal of 2026-12-18
 * (fixtures/rehearsal-2026-12-18-gate.json): runs 1 and 2 drafted a Define
 * that declared a case the operator had not decided, the scope review
 * refused it (missing_edge_case), and the run ended `needs_attention` with no
 * question. Each run's saved state is rewound to the entry of the gate; no
 * model is called.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractClaimSpansFromDocument } from "@prd-gen/verification";
import { step } from "../index.js";
import type { ActionResult, NextAction, PipelineState } from "../index.js";
import { projectJudgedDefine, projectVerifiedDefine, readDefineHandoff } from "../define-handoff.js";
import { revisionSectionViolations } from "../define-revision.js";
import { DEFINE_FINDING_PREFIX, REPAIR_FROM_REVIEW, STOP_REVISION } from "../handlers/define-findings.js";
import { deterministicViolationsLine } from "../handlers/deterministic-violations.js";
import { replyDigest } from "../plan-routing.js";
import { documentSections } from "../section-plan.js";
import { PipelineStateSchema } from "../types/state.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/rehearsal-2026-12-18-gate.json", import.meta.url), "utf8")) as {
  runs: Record<"r1" | "r2", unknown>;
};
const run = (label: "r1" | "r2"): PipelineState => PipelineStateSchema.parse(fixture.runs[label]);

const FINDINGS = {
  r1: "semantic_review: missing_edge_case (finding): no requirement or acceptance criterion defines the behavior for " +
    "\"Indexing in progress, or a partial or failed run:** the intent does not decide what the counts reflect in these cases\" (section-1)",
  r2: "semantic_review: missing_edge_case (finding): no requirement or acceptance criterion defines the behavior for " +
    "\"the recorded answers do not say whether a language column that contains only whitespace is \"empty\"\" (section-1)",
} as const;
const CITED = {
  r1: { source_id: "section-1", quote: "Indexing in progress, or a partial or failed run:** the intent does not decide what the counts reflect in these cases" },
  r2: { source_id: "section-1", quote: "the recorded answers do not say whether a language column that contains only whitespace is \"empty\"" },
} as const;
const REVIEWER_REASON = "A concrete condition is declared, and no requirement or acceptance criterion defines its expected behavior.";

/** The gate writes its report, then reads the host's acknowledgement. */
function throughReport(state: PipelineState) {
  const written = step({ state });
  if (written.action.kind !== "write_file") throw new Error(JSON.stringify(written.action));
  const reported = step({ state: written.state, result: { kind: "file_written", path: written.action.path } });
  return { written, reported };
}

function answer(action: NextAction, words: { freeform?: string; selected?: string[] }): ActionResult {
  if (action.kind !== "ask_user") throw new Error(JSON.stringify(action));
  return { kind: "user_answer", question_id: action.question_id, selected: words.selected ?? [], ...(words.freeform !== undefined && { freeform: words.freeform }) };
}

/** The scope review's axes replaced, and the receipt of its reply bound to them, as the reviewer would have answered. */
function reviewed(state: PipelineState, axes: NonNullable<NonNullable<PipelineState["semantic_review"]>["axes"]>): PipelineState {
  const id = "self_check_scope_coverage_" + state.semantic_review!.digest;
  return {
    ...state,
    semantic_review: { ...state.semantic_review!, axes },
    model_receipts: state.model_receipts.map(receipt => receipt.invocation_id === id ? { ...receipt, reply_sha256: replyDigest(axes) } : receipt),
  };
}

describe("a scope review finding on the rehearsal's Define", () => {
  it.each(["r1", "r2"] as const)("asks the operator about it in %s instead of ending the run", (label) => {
    const { written, reported } = throughReport(run(label));
    expect(written.state.pending_completion?.outcome).toEqual({ status: "needs_attention", reasons: [FINDINGS[label]] });
    expect(reported.action).toMatchObject({
      kind: "ask_user",
      question_id: expect.stringMatching(new RegExp(`^${DEFINE_FINDING_PREFIX}[a-f0-9]{64}$`)),
      header: "Review finding 1 of 1: missing_edge_case finding",
      description: expect.stringContaining(`missing_edge_case: ${FINDINGS[label]}\nfinding (scope_review, claude-opus-5-5): ${REVIEWER_REASON}`),
      options: [{ label: REPAIR_FROM_REVIEW }, { label: STOP_REVISION }].map(option => expect.objectContaining(option)),
    });
    expect(reported.state.current_step).toBe("implementation_gate");
    expect(reported.state.define_revision?.rounds).toEqual([{
      reviewed_sha256: run(label).semantic_review!.digest,
      findings: [{
        subject: "missing_edge_case", text: FINDINGS[label], claims: [], spans: [],
        verdicts: [{ reviewer: "scope_review, claude-opus-5-5", verdict: "finding", reason: REVIEWER_REASON }],
        cited: CITED[label],
      }],
      frozen: expect.any(Array),
    }]);
    // Every claim the judges accepted stays verbatim; the cited line is in no claim, so nothing is unfrozen.
    const judged = new Set(run(label).pending_completion!.verification!.judge_verdicts!.map(({ claim_id }) => claim_id));
    const spans = extractClaimSpansFromDocument(documentSections(run(label).sections)).filter(({ claim_id }) => judged.has(claim_id));
    expect(reported.state.define_revision!.rounds[0]!.frozen).toHaveLength(new Set(spans.map(({ section_type, span }) => section_type + "\0" + span)).size);
  });

  it("drafts the Define again from the operator's decision, recorded as the answer to the finding", () => {
    const { reported } = throughReport(run("r1"));
    const decision = "While indexing runs, index_status reads the graph as it stands: the counts are those of the symbol nodes already written.";
    const revised = step({ state: reported.state, result: answer(reported.action, { freeform: decision }) });
    expect(revised.state.current_step).toBe("section_generation");
    expect(revised.state.sections.every(section => section.revises !== undefined)).toBe(true);
    expect(revised.state.clarifications.at(-1)).toMatchObject({
      round: 5, question: `Review finding on missing_edge_case: ${FINDINGS.r1}\nfinding (scope_review, claude-opus-5-5): ${REVIEWER_REASON}`,
      answer: decision,
    });
    expect(revised.state.define_revision!.rounds[0]!.findings[0]!.resolution).toEqual({ by: "operator", clarification: 4 });
  });

  // spec-slice: finding-revision
  it("leaves the repair to the drafter, or ends the run when the operator stops", () => {
    const { reported } = throughReport(run("r2"));
    const drafter = step({ state: reported.state, result: answer(reported.action, { selected: [REPAIR_FROM_REVIEW] }) });
    expect(drafter.state.define_revision!.rounds[0]!.findings[0]!.resolution).toEqual({ by: "drafter" });
    expect(drafter.state.current_step).toBe("section_generation");
    const stopped = step({ state: reported.state, result: answer(reported.action, { selected: [STOP_REVISION] }) });
    expect(stopped.state.define_revision?.stopped).toBe(true);
    expect(stopped.action.kind).toBe("done");
    // The run that ended says why its Define is not served, read with its last action or after it: the finding the operator left.
    for (const action of [stopped.action, null]) {
      expect(readDefineHandoff(stopped.state, action)).toEqual({ error: { code: "define_not_ready", message: FINDINGS.r2 } });
    }
  });

  it("asks the operator about it after any number of turns", () => {
    // Unanswered turns are not sources of the review: its digest, and so its record, holds.
    const unanswered = { round: 1, question: "q", asked_at: "2026-12-18T08:00:00.000Z" };
    const state = run("r1");
    const long = { ...state, clarifications: [...state.clarifications, ...Array<typeof unanswered>(1_000).fill(unanswered)] };
    const { written, reported } = throughReport(long);
    expect(written.state.pending_completion?.outcome?.reasons).toEqual([FINDINGS.r1]);
    expect(reported.action).toMatchObject({ kind: "ask_user", header: "Review finding 1 of 1: missing_edge_case finding" });
    const revised = step({ state: reported.state, result: answer(reported.action, { freeform: "The counts are those already written." }) });
    expect(revised.state.current_step).toBe("section_generation");
    expect(revised.state.clarifications).toHaveLength(long.clarifications.length + 1);
  });
});

describe("what no repair round answers", () => {
  it("ends the run on an axis the review could not decide", () => {
    const state = run("r1");
    // Citations the reviewer gave an axis it could not decide name no finding.
    const citations = [{ source_id: "request", quote: "they are not part of this change" }, { source_id: "section-1", quote: "FR-001" }];
    const axes = { ...state.semantic_review!.axes!, scope_creep: { status: "inconclusive" as const, citations } };
    const { written, reported } = throughReport(reviewed(state, axes));
    expect(written.state.pending_completion?.outcome?.reasons).toEqual(["semantic_review: scope_creep (inconclusive)", FINDINGS.r1]);
    expect(reported.state.define_revision).toBeUndefined();
    expect(reported.action.kind).toBe("done");
  });

  it("ends the run on a review that is not the one of this document", () => {
    const state = run("r1");
    const stale = { ...state, semantic_review: { ...state.semantic_review!, digest: "0".repeat(64) } };
    expect(projectJudgedDefine(stale)).toEqual({
      error: { code: "define_not_ready", message: "semantic_review: current, complete scope and edge-case evidence is required" },
    });
    const { reported } = throughReport(stale);
    expect(reported.state.define_revision).toBeUndefined();
    expect(reported.action.kind).toBe("done");
  });

  it("judges the Define in full apart from the findings, which only the verified projection refuses", () => {
    const state = run("r1");
    expect(projectJudgedDefine(state)).toHaveProperty("handoff");
    expect(projectVerifiedDefine(state)).toEqual({ error: { code: "define_not_ready", message: FINDINGS.r1 } });
    const refused = (outcome: { status: "passed" | "needs_attention"; reasons: string[] } | undefined) =>
      projectJudgedDefine({ ...state, pending_completion: { ...state.pending_completion!, outcome } });
    const notReady = { error: { code: "define_not_ready",
      message: "Define requires passed PRD sections, a passed self-check and detailed verification evidence." } };
    expect(refused({ status: "needs_attention", reasons: [FINDINGS.r1] })).toHaveProperty("handoff");
    expect(refused({ status: "needs_attention", reasons: [] })).toEqual(notReady);
    expect(refused({ status: "needs_attention", reasons: [FINDINGS.r1, "1 section(s) failed validation"] })).toEqual(notReady);
    expect(refused(undefined)).toEqual(notReady);
  });

  it("names a document refusal before the review's findings", () => {
    const state = run("r1");
    const broken = { ...state, sections: state.sections.map(section => section.section_type === "requirements" ? { ...section, content: "No requirement." } : section) };
    for (const projection of [projectJudgedDefine(broken), readDefineHandoff({ ...broken, current_step: "complete" }, null)]) {
      expect(projection).toHaveProperty("error.code", "define_document_invalid");
    }
  });
});

describe("two citations of one passage", () => {
  it("are two findings, each asked with its quote whole", () => {
    const state = run("r1");
    const content = documentSections(state.sections)[1]!.content;
    const start = content.indexOf("Indexing in progress");
    // Both quotes appear once, and one goes further than the other.
    const quotes = [content.slice(start, start + 170), content.slice(start, start + 185)];
    expect(quotes.map(quote => content.split(quote).length)).toEqual([2, 2]);
    const axes = {
      scope_creep: { status: "clear" as const, citations: [] },
      missing_edge_case: { status: "finding" as const, citations: quotes.map(quote => ({ source_id: "section-1", quote })) },
    };
    const { written, reported } = throughReport(reviewed(state, axes));
    expect(written.state.pending_completion!.outcome!.reasons).toHaveLength(2);
    expect(new Set(written.state.pending_completion!.outcome!.reasons).size).toBe(2);
    expect(reported.state.define_revision!.rounds[0]!.findings.map(({ cited }) => cited?.quote)).toEqual(quotes);
    let at = reported;
    for (const [index, quote] of quotes.entries()) {
      expect(at.action).toMatchObject({ kind: "ask_user", header: `Review finding ${index + 1} of 2: missing_edge_case finding`,
        description: expect.stringContaining(`"${quote}"`) });
      at = step({ state: at.state, result: answer(at.action, { selected: [REPAIR_FROM_REVIEW] }) });
    }
    expect(at.state.current_step).toBe("section_generation");
  });
});

describe("a scope creep pair that cites an accepted requirement", () => {
  it("lets the revision change that requirement, and only it, instead of keeping it verbatim", () => {
    const state = run("r1");
    const sections = documentSections(state.sections);
    const requirements = sections.findIndex(({ type }) => type === "requirements");
    const fr = extractClaimSpansFromDocument(sections).find(({ claim_id }) => claim_id === "FR-001")!;
    const quote = fr.span.slice(fr.span.indexOf("languages"), fr.span.indexOf("languages") + 20);
    const exclusion = { source_id: "request", quote: "they are not part of this change" };
    // A condition cited in a requirement names it; a quote of a criterion cited as the requirements' names nothing.
    const fr2 = extractClaimSpansFromDocument(sections).find(({ claim_id }) => claim_id === "FR-002")!.span;
    const ac = extractClaimSpansFromDocument(sections).find(({ claim_id }) => claim_id === "AC-001")!.span;
    expect(sections[requirements]!.content.includes(ac)).toBe(false);
    const axes = {
      scope_creep: { status: "finding" as const, citations: [exclusion, { source_id: `section-${requirements}`, quote }] },
      missing_edge_case: { status: "finding" as const, citations: [
        { source_id: `section-${requirements}`, quote: fr2.slice(0, 30) }, { source_id: `section-${requirements}`, quote: ac },
      ] },
    };
    const { written, reported } = throughReport(reviewed(state, axes));
    const round = reported.state.define_revision!.rounds[0]!;
    expect(round.findings.map(({ verdicts }) => verdicts.map(({ reason }) => reason))).toEqual([
      ["An explicit exclusion conflicts with a normative requirement or acceptance criterion."], [REVIEWER_REASON], [REVIEWER_REASON],
    ]);
    expect(round.findings.map(({ subject, claims, spans }) => ({ subject, claims, spans }))).toEqual([
      { subject: "scope_creep", claims: ["FR-001"], spans: [] },
      { subject: "missing_edge_case", claims: ["FR-002"], spans: [] },
      { subject: "missing_edge_case", claims: [], spans: [] },
    ]);
    // The report names each finding by what it cites, not by its axis alone.
    if (written.action.kind !== "write_file") throw new Error("no report");
    const listed = written.action.content.split("\n").filter(line => line.startsWith("- semantic_review: ") && line.endsWith(": the operator is asked next"));
    expect(listed).toEqual(round.findings.map(({ text }) => `- ${text} (finding, scope_review, claude-opus-5-5): the operator is asked next`));
    expect(new Set(listed).size).toBe(3);
    expect(round.frozen.some(({ span }) => span === fr.span)).toBe(false);
    expect(round.frozen.some(({ section }) => section === "requirements")).toBe(true);
    let revising = reported.state;
    for (let action = reported.action; revising.current_step === "implementation_gate"; ) {
      const next = step({ state: revising, result: answer(action, { selected: [REPAIR_FROM_REVIEW] }) });
      revising = next.state;
      action = next.action;
    }
    const section = revising.sections.find(({ section_type }) => section_type === "requirements")!;
    const draft = section.revises!.replace(fr.span, fr.span.replace("languages", "per-language counts"));
    expect(revisionSectionViolations(revising, section, draft).filter(v => v.includes("must stay verbatim"))).toEqual([]);
    const other = round.frozen.find(({ section: type }) => type === "requirements")!.span;
    expect(revisionSectionViolations(revising, section, draft.replace(other, "")))
      .toContain('[define_revision] these items of "frozen" must stay verbatim: 1');
  });
});

describe("the deterministic violations of the rehearsal's Define", () => {
  it("say that the five are advisory, where each section passed with no blocking one", () => {
    const { written } = throughReport(run("r1"));
    expect(written.state.pending_completion!.summary.split("\n").slice(0, 3)).toEqual([
      `Self-check complete: NEEDS ATTENTION (${FINDINGS.r1}).`,
      "Hard-output score: 1.00 / 1.00",
      "Deterministic violations: 5 in the whole document (0 blocking, 0 of them critical; 5 advisory, which block nothing)",
    ]);
    if (written.action.kind !== "write_file") throw new Error("no report");
    for (const name of ["Overview", "Requirements", "Acceptance Criteria", "Testing Strategy"]) {
      expect(written.action.content).toContain(`- **${name}**: passed (attempt 1, 0 blocking violation(s) in its last draft)`);
    }
  });

  it("count blocking, critical and advisory violations apart", () => {
    const violation = (isCritical: boolean, isAdvisory?: boolean) =>
      ({ rule: "x", sectionType: null, message: "m", offendingContent: null, location: null, isCritical, scorePenalty: 0, isAdvisory }) as never;
    expect(deterministicViolationsLine({ violations: [violation(true), violation(false), violation(false, false), violation(false, true)] }))
      .toBe("Deterministic violations: 4 in the whole document (3 blocking, 1 of them critical; 1 advisory, which block nothing)");
    expect(deterministicViolationsLine({ violations: [] }))
      .toBe("Deterministic violations: 0 in the whole document (0 blocking, 0 of them critical; 0 advisory, which block nothing)");
  });
});
