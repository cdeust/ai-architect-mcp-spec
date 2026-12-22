/**
 * Each section of a run whose scope review is requested is drafted within
 * its share of the review's one invocation, so the whole PRD fits it (#485).
 *
 * source: architect-os rehearsal of 2026-12-18, run run_mxsas2x9_3116kp: a
 * standard PRD of eleven sections passed every section and 55 judged claims,
 * then its review refused it as prompt_too_large, after every paid step.
 */
import { createHash } from "node:crypto";
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { describe, expect, it } from "vitest";
import { NO_REVIEW_SHARE } from "../handlers/section-generation.js";
import { validateAndAdvance } from "../handlers/section-generation/validate-and-advance.js";
import { newPipelineState, plannedSections, SectionStatusSchema, step, type PipelineState, type SectionStatus } from "../index.js";
import { planJudges } from "../handlers/self-check-dispatch.js";
import { CLAIM_PROBES, revisionOverrun, reviewChars, sectionOverrun, sectionShare } from "../section-share.js";
import { sectionDraft, sectionStrategy } from "../handlers/section-generation/section-draft.js";
import { revisionRefusal } from "../handlers/define-findings.js";
import { routeBatch } from "../plan-routing.js";
import { reviewSemanticCoverage, scopeReviewChars } from "../semantic-review.js";
import { MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import type { ReviewFinding } from "../types/state/define-revision.js";

const FEATURE = "Let clsx accept a Map anywhere it accepts an object, including inside arrays.";

/** A standard feature run with eight answered clarifications, its eleven sections planned, as a review reads it. */
function standard(content: (section: string) => string | undefined, semantic_review = true): PipelineState {
  const seed = newPipelineState({ run_id: "run_review_share", feature_description: FEATURE, semantic_review });
  return {
    ...seed,
    current_step: "section_generation",
    prd_context: "feature",
    clarifications: Array.from({ length: 8 }, (_, round) => ({
      round: round + 1,
      question: `Round ${round + 1}: how should a Map key that is not a string become a class name? `.repeat(4),
      answer: "Coerce the key to a string by concatenation, the same way object keys end up as strings.",
      asked_at: seed.started_at,
      answered_at: seed.started_at,
    })),
    sections: plannedSections("feature", "standard").map((section_type) => {
      const text = content(section_type);
      return SectionStatusSchema.parse({
        section_type, status: text === undefined ? "pending" : "passed", attempt: 1, violation_count: 0,
        ...(text !== undefined && { content: text }),
      });
    }),
  };
}

/**
 * A text of exactly `chars` review characters that the Define projection and the review both read: one "a",
 * so that no section is blank, then `fill` as often as it fits.
 */
function sized(section: string, chars: number, fill = "a"): string {
  const head = (section === "requirements" ? "- **FR-1**: Map entries add their keys.\n"
    : section === "acceptance_criteria" ? "- **AC-1**: a truthy entry adds its key (FR-1).\n" : "") + "a";
  const room = chars - reviewChars(head);
  const fills = Math.floor(room / reviewChars(fill));
  return head + fill.repeat(fills) + "a".repeat(room - fills * reviewChars(fill));
}

describe("reviewChars", () => {
  // The prompt carries the evidence as prompt data: "<", U+2028 and U+2029 are escaped as \uXXXX, then once more.
  it.each([["", 0], ["x", 1], ["\n", 3], ["\"", 4], ["\\", 4], ["é", 1], ["<", 7], ["\u2028", 7], ["\u2029", 7], [">", 1]] as const)("counts %j as %i", (text, chars) => {
    expect(reviewChars(text)).toBe(chars);
  });

  it("adds up over a document", () => {
    expect(reviewChars("a \"b\"\nc\\")).toBe(reviewChars("a ") + 2 * reviewChars("\"") + reviewChars("b") + reviewChars("\n") +
      reviewChars("c") + reviewChars("\\"));
  });
});

const N = plannedSections("feature", "standard").length;

describe("sectionShare", () => {
  it("is undefined for a run whose scope review is not requested, before its sections are planned, and for a section it does not plan", () => {
    expect(sectionShare(standard(() => undefined, false), "overview")).toBeUndefined();
    expect(sectionShare({ ...standard(() => undefined), sections: [] }, "overview")).toBeUndefined();
    expect(sectionShare(standard(() => undefined), "deployment")).toBeUndefined();
  });

  it("gives the first section an even share of what the request and its answers leave, and the last what is left", () => {
    const state = standard(() => undefined);
    const first = sectionShare(state, "overview")!;
    expect(sectionShare({ ...state, run_id: "r" }, "overview")).toBe(first);
    expect(first).toBeGreaterThan(2_000);
    expect(first).toBeLessThan(MODEL_ACTION_MAX_CHARS / N);
    // Nothing drafted yet: each later section's share counts the even shares of fewer sections after it.
    const shares = plannedSections("feature", "standard").map((section) => sectionShare(state, section)!);
    const even = shares[1]! - shares[0]!;
    expect(even).toBeGreaterThan(0);
    expect(shares.slice(1).map((share, i) => share - shares[i]!)).toEqual(Array(N - 1).fill(even));
    expect(first).toBeGreaterThanOrEqual(even);
    expect(first).toBeLessThan(even + N);
  });

  it("leaves to a section what the sections before it did not take", () => {
    const empty = standard(() => undefined);
    const even = sectionShare(empty, "goals")! - sectionShare(empty, "overview")!;
    const brief = standard((section) => section === "overview" ? "a".repeat(100) : undefined);
    expect(sectionShare(brief, "goals")).toBe(sectionShare(empty, "goals")! - 100);
    // Its even share, and what the overview left of its own.
    expect(sectionShare(brief, "goals")).toBe(even + sectionShare(empty, "overview")! - 100);
  });

  it.each(["a", "<", "\n"])("is exact: sections of %j each at their share fit the review, one character more does not", (fill) => {
    const sections = plannedSections("feature", "standard");
    const empty = standard(() => undefined);
    const even = sectionShare(empty, "goals")! - sectionShare(empty, "overview")!;
    // Each section but the last takes an even share; the last takes all it is left, then one more.
    const at = (extra: number) => standard((section) => {
      if (section !== "testing") return sized(section, even, fill);
      const before = standard((other) => other === "testing" ? undefined : sized(other, even, fill));
      return sized(section, sectionShare(before, "testing")! + extra, fill);
    });
    expect(sections.at(-1)).toBe("testing");
    const fits = reviewSemanticCoverage(at(0), undefined);
    expect(fits.state.semantic_review?.refusal).toBeUndefined();
    expect(fits.action?.kind).toBe("spawn_subagents");
    expect(reviewSemanticCoverage(at(1), undefined).state.semantic_review?.refusal).toBe("prompt_too_large");
  });

  it("leaves the sections what the operator's scope decision does not take, as it reads it", () => {
    const empty = standard(() => undefined);
    const scope_decision = { question: "This looks like an epic. Pick one focus.", answer: "a".repeat(1_000) };
    const decided = { ...empty, scope_decision };
    const taken = (sectionShare(empty, "testing")! - sectionShare(decided, "testing")!);
    // The question and the answer, each with the wrapper of its source.
    expect(taken).toBeGreaterThan(reviewChars(scope_decision.question) + reviewChars(scope_decision.answer));
    expect(taken).toBeLessThan(reviewChars(scope_decision.question) + reviewChars(scope_decision.answer) + 200);
  });

  it("counts only the sections planned before it", () => {
    const drafted = standard((section) => sized(section, 1_000));
    expect(sectionShare(drafted, "overview")).toBe(sectionShare(standard(() => undefined), "overview"));
    const firstTwo = standard((section) => ["overview", "goals"].includes(section) ? sized(section, 1_000) : undefined);
    expect(sectionShare(drafted, "requirements")).toBe(sectionShare(firstTwo, "requirements"));
  });

  it("counts no section a revision has yet to draft again", () => {
    // In a revision every section from the first it drafts again is pending, and keeps its earlier text until then.
    const state = standard((section) => sized(section, 1_000));
    const revising = { ...state, sections: state.sections.map((section, i) => i < 2 ? section : { ...section, status: "pending" as const }) };
    const fresh = standard((section) => ["overview", "goals"].includes(section) ? sized(section, 1_000) : undefined);
    expect(sectionShare(revising, "requirements")).toBe(sectionShare(fresh, "requirements"));
    expect(sectionShare(revising, "testing")).toBe(sectionShare(fresh, "testing"));
  });
});

/** A planning run of two sections, the requirements then the criteria, whose judges have room for them beside a claim. */
function planning(requirements?: string, planning_request: object = {}): PipelineState {
  const seed = newPipelineState({ run_id: "run_judge_share", feature_description: FEATURE, prd_context: "feature", planning_request: {
    step: "delivery", drafter: { provider: "anthropic", model: "claude-sonnet-5-5" }, reviewer: { provider: "anthropic", model: "claude-opus-5-5" },
    verdict_cap: 20, ...planning_request,
  } });
  const section = (section_type: "requirements" | "acceptance_criteria", content?: string) => SectionStatusSchema.parse({
    section_type, status: content === undefined ? "pending" : "passed", attempt: 1, violation_count: 0, ...(content !== undefined && { content }),
  });
  return { ...seed, current_step: "section_generation", sections: [section("requirements", requirements), section("acceptance_criteria")] };
}

/** The size of the action that asks the judge of `claim` about it alone, under the ids of a retry, and that of the scope review. */
function reviewed(state: PipelineState, criteria: string, claim: string) {
  const sections = state.sections.map((section) => ({ ...section, status: "passed" as const, content: section.content ?? criteria }));
  const judging: PipelineState = { ...state, sections, semantic_review_requested: undefined, current_step: "self_check" };
  const { state: asked, action } = step({ state: judging });
  if (action.kind !== "spawn_subagents") throw new Error(`Expected the judges, got ${action.kind}`);
  let sessions = 0;
  const { action: again } = step({ state: asked, dispatched: action, result: {
    kind: "subagent_batch_result", batch_id: action.batch_id,
    responses: action.invocations.map(({ invocation_id, model_route, prompt }) => ({
      invocation_id, model_receipt: { ...model_route!, session_id: `share-${sessions++}` },
      raw_text: JSON.stringify(claimIdsInJudgePrompt(prompt).filter((id) => id !== claim)
        .map((claim_id) => ({ claim_id, verdict: "PASS", rationale: "Checked.", caveats: [], confidence: 1 }))),
    })),
  } });
  return JSON.stringify(again).length;
}

/** A run once a review refused it: no share is kept for what a review may add. */
function refused(state: PipelineState, findings: ReviewFinding[] = []): PipelineState {
  return {
    ...state, sections: state.sections.map((section) => ({ ...section, revises: "x" })),
    define_revision: { rounds: [{ reviewed_sha256: "a".repeat(64), findings, frozen: [] }] },
  };
}

/** The refused run whose requirements are drafted again, its criteria not yet. */
const revising = (requirements: string, findings?: ReviewFinding[]) => refused(planning(requirements), findings);

describe("the room of the judges of a planning run", () => {
  const FR = "- FR-001: Map entries add their keys.";
  const AC = "- AC-001: a truthy entry adds its key (FR-001).\n\n\n";

  it("is reserved with that of the drafter who revises, beside that of the scope review, and only in a planning run", () => {
    const state = planning();
    const { planning_request: _none, ...kept } = state;
    const alone = kept as PipelineState;
    // The drafter that revises the criteria reads the requirements, its own text three times, its findings, and what a repair
    // adds: six shares of its room, where the scope review of a run that revises nothing has two.
    const share = sectionShare(state, "requirements")!;
    expect(share).toBeLessThan(sectionShare(alone, "requirements")! * 2 / 6);
    expect(share).toBeGreaterThan(sectionShare(alone, "requirements")! * 0.3);
  });

  it("measures one claim of each kind the extractor reads", () => {
    const kinds = CLAIM_PROBES.map((probe) => {
      const claims = new Map(planJudges(planning(), [probe]).judge_requests.map(({ claim }) => [claim.claim_id, claim.claim_type]));
      return [...claims.values()];
    });
    expect(kinds).toEqual([
      ["fr_traceability"], ["story_point_arithmetic"], ["architecture"], ["acceptance_criteria_completeness"], ["data_model"],
      ["security"], ["performance"], ["test_coverage"], ["risk"],
    ]);
  });

  it("counts the observations and the request its judges read", () => {
    const sha = createHash("sha256").update(FEATURE).digest("hex");
    const hosted = (qualified_name: string) => refused(planning(undefined, {
      planning_stage: "define", accepted_intent_v1: { source_sha256: sha, feature_sha256: sha },
      define_grounding_v1: {
        commit: "a".repeat(40), tree: "b".repeat(40), producer: { version: "0.15.0", binary_sha256: "c".repeat(64) },
        graph_stats: { nodes: 1, edges: 1, communities: 1, processes: 0 },
        matched_symbols: [{ qualified_name, file_path: "src/a.ts", match_mode: "exact_name" as const }],
      },
    }));
    const less = (longer: PipelineState, shorter: PipelineState) => sectionShare(shorter, "requirements")! - sectionShare(longer, "requirements")!;
    // A section to draft again, its claim's text and its evidence: a third of what the judges' room loses: to the symbol alone, then to the two excerpts around it.
    expect(less(hosted("s".repeat(321)), hosted("s"))).toBe(107);
    expect(less(hosted("s"), refused(planning()))).toBeGreaterThan(100);
  });

  it("holds a draft to what its own claims take: exact, one character more does not fit", () => {
    const state = revising(FR);
    const share = sectionShare(state, "acceptance_criteria")!;
    // The criterion's evidence ends two lines after it, so the text that follows costs the document alone.
    const text = (size: number) => AC + "a".repeat(size - reviewChars(AC));
    let size = share;
    while (sectionOverrun(state, "acceptance_criteria", text(size)) === 0) size += 1_000;
    size -= sectionOverrun(state, "acceptance_criteria", text(size));
    expect(size).toBeGreaterThan(2 * share);
    expect(sectionOverrun(state, "acceptance_criteria", text(size))).toBe(0);
    expect(sectionOverrun(state, "acceptance_criteria", text(size + 1))).toBe(1);
    expect(reviewed(state, text(size), "AC-001")).toBe(MODEL_ACTION_MAX_CHARS);
  });

  it("holds a draft within its share, whatever its one claim repeats", () => {
    const state = revising(FR);
    const share = sectionShare(state, "acceptance_criteria")!;
    const line = (size: number) => "- AC-001: " + "a".repeat(size - 10);
    expect(sectionOverrun(state, "acceptance_criteria", line(share))).toBe(0);
    // The bound is close: past it by the words the probes measure at their longest, the claim no longer fits.
    expect(sectionOverrun(state, "acceptance_criteria", line(share + 200))).toBeGreaterThan(0);
    expect(reviewed(state, line(share), "AC-001")).toBeGreaterThan(MODEL_ACTION_MAX_CHARS - 400);
  });

  it("keeps for each section after it an even share and the claims it may hold", () => {
    const state = planning();
    const share = sectionShare(state, "requirements")!;
    const full = FR + "a".repeat(share - reviewChars(FR));
    expect(sectionOverrun(state, "requirements", full)).toBe(0);
    // Two short claims leave the rest of the section to the document: it may pass its share, until the criteria lose theirs.
    const long = (size: number) => FR + "\n\n\n" + "a".repeat(size - reviewChars(FR + "\n\n\n"));
    const over = sectionOverrun(state, "requirements", long(2 * share));
    expect(over).toBeGreaterThan(0);
    const most = 2 * share - over;
    expect(sectionOverrun(state, "requirements", long(most))).toBe(0);
    expect(sectionOverrun(state, "requirements", long(most + 1))).toBe(1);
    // Nothing was drafted before them: the two sections share evenly, to the rounding of a third.
    expect(Math.abs(sectionShare(planning(long(most)), "acceptance_criteria")! - share)).toBeLessThanOrEqual(3);
  });

  it("counts a costly claim already drafted against the sections after it", () => {
    const share = sectionShare(planning(), "requirements")!;
    const one = FR + "a".repeat(share - reviewChars(FR));
    const spread = FR + "\n\n\n" + "a".repeat(share - reviewChars(FR + "\n\n\n"));
    const text = (size: number) => AC + "a".repeat(size - reviewChars(AC));
    const over = (requirements: string) => sectionOverrun(revising(requirements), "acceptance_criteria", text(5 * share));
    expect(over(one) - over(spread)).toBeGreaterThan(share);
    expect(sectionShare(revising(one), "acceptance_criteria")).toBeLessThanOrEqual(sectionShare(revising(spread), "acceptance_criteria")!);
  });

  it("tells a section no more than a costly claim before it leaves", () => {
    // An identifier is repeated in its claim, so this claim costs more than the bound of its section, and still fits.
    const named = "- FR-" + "1".repeat(8_000) + ": keys.";
    const state = revising(named);
    expect(sectionOverrun(state, "requirements", named)).toBe(0);
    const share = sectionShare(state, "acceptance_criteria")!;
    const text = (size: number) => AC + "a".repeat(size - reviewChars(AC));
    expect(sectionOverrun(state, "acceptance_criteria", text(share))).toBe(0);
    expect(sectionOverrun(state, "acceptance_criteria", text(share + 1))).toBe(1);
  });

  it("refuses, within its share, a section whose identifier outgrows what a claim may cost, and names the excess", () => {
    const state = planning(FR);
    const share = sectionShare(state, "acceptance_criteria")!;
    const draft = "- AC-" + "1".repeat(share - 100) + ": keys (FR-001).";
    const over = sectionOverrun(state, "acceptance_criteria", draft);
    expect(reviewChars(draft)).toBeLessThan(share);
    expect(over).toBeGreaterThan(0);
    const active = { ...state.sections[1]!, status: "generating" as const };
    const retried = validateAndAdvance({ ...state, sections: [state.sections[0]!, active] }, active, draft,
      () => ({ kind: "emit_message" as const, message: "again" }));
    expect(retried.state.sections[1]!.last_violations).toContain(
      `[review_share] This section takes ${reviewChars(draft)} characters of a model action that reads the PRD ` +
        `(a line break counts 3, a double quote or a backslash 4, a "<" 7), ${over} more than the rest of the PRD leaves it; ` +
        `its share is ${share}. Shorten it: state each item once.`);
  });

  it("keeps, beside the costliest claim of a first draft, an even share for what a repair may add", () => {
    const named = (digits: number) => "- FR-" + "1".repeat(digits) + ": keys.";
    let digits = 1;
    for (let more = 8_192; more >= 1; more /= 2) if (sectionOverrun(planning(), "requirements", named(digits + more)) === 0) digits += more;
    const state = planning(named(digits));
    const share = sectionShare(planning(), "requirements")!;
    // The criteria take their share too: the judge of that claim still has a share left.
    const criteria = AC + "a".repeat(share - reviewChars(AC));
    expect(MODEL_ACTION_MAX_CHARS - reviewed(state, criteria, "FR-" + "1".repeat(digits))).toBeGreaterThan(share);
  });

  it("excludes nothing where no share is given", () => {
    const state = planning(FR);
    expect(sectionOverrun(state, "testing", "a".repeat(MODEL_ACTION_MAX_CHARS))).toBe(0);
    expect(sectionOverrun({ ...state, semantic_review_requested: undefined }, "acceptance_criteria", "a".repeat(MODEL_ACTION_MAX_CHARS))).toBe(0);
  });
});

const FR_LINE = "- FR-001: Map entries add their keys.";

describe("the room of the drafter of a revision", () => {
  const texts = { requirements: "- FR-001: Map entries add their keys.", acceptance_criteria: "- AC-001: a truthy entry adds its key (FR-001)." };
  /** A run that has just opened a revision, for one finding on its criteria whose reason has `size` characters. */
  const opened = (size: number): PipelineState => {
    const state = revising(texts.requirements, [{
      subject: "AC-001", text: "The key is added.", claims: ["AC-001"], spans: [{ section: "acceptance_criteria", span: texts.acceptance_criteria }],
      verdicts: [{ reviewer: "genius:borges", verdict: "FAIL", reason: "r".repeat(size) }],
    }]);
    return { ...state, sections: state.sections.map((section) => {
      const text = texts[section.section_type as keyof typeof texts];
      return { ...section, status: "pending", content: text, revises: text };
    }) };
  };
  const most = MODEL_ACTION_MAX_CHARS - revisionOverrun(opened(MODEL_ACTION_MAX_CHARS));

  it("is measured on the draft a retry sends, with its findings and what it is told of them: exact, one character more does not fit", () => {
    expect(most).toBeGreaterThan(20_000);
    expect(revisionOverrun(opened(most))).toBe(0);
    expect(revisionOverrun(opened(most + 1))).toBe(1);
    // The requirements drafted again as they were, and the criteria once with the refused text: the draft asked for again
    // is one whole model action. It is measured with a share of five digits, the longest there is, and may be told a shorter one.
    const state = opened(most);
    const [requirements, criteria] = state.sections;
    const asked = step({ state: { ...state, sections: [{ ...requirements!, status: "passed" }, criteria!] } });
    if (asked.action.kind !== "spawn_subagents") throw new Error(`Expected a draft, got ${asked.action.kind}`);
    const [{ invocation_id, model_route }] = asked.action.invocations as [typeof asked.action.invocations[number]];
    const { action } = step({ state: asked.state, dispatched: asked.action, result: { kind: "subagent_batch_result", batch_id: asked.action.batch_id,
      responses: [{ invocation_id, raw_text: texts.acceptance_criteria, model_receipt: { ...model_route!, session_id: "revision-0" } }] } });
    expect(action).toMatchObject({ kind: "spawn_subagents", batch_id: "section_generate_acceptance_criteria" });
    expect(JSON.stringify(action)).toContain("[define_revision] refused text must change or go: ");
    expect(JSON.stringify(action).length).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
    expect(JSON.stringify(action).length).toBeGreaterThan(MODEL_ACTION_MAX_CHARS - String(MODEL_ACTION_MAX_CHARS).length);
  });

  it("refuses the revision by name, with its excess, at the first character too many", () => {
    expect(revisionRefusal(opened(most))).toBeUndefined();
    expect(revisionRefusal(opened(most + 1))).toBe("define_revision: the findings of this review, their answers and the text to revise take " +
      "1 characters more than the 50000 of one model action, so no revision was drafted");
  });

  it("is a sixth for each section of two when nothing is drafted, measured with one character of each", () => {
    // The criteria's drafter reads the requirements, its own text three times, its findings and what a repair adds.
    const state = planning();
    const blank = { ...state.sections[1]!, status: "generating" as const, attempt: 1, revises: "", strategy_assignment: sectionStrategy(state, state.sections[1]!) };
    const action = sectionDraft({
      ...state, define_revision: { rounds: [{ reviewed_sha256: "", findings: [], frozen: [] }] },
      sections: [{ ...state.sections[0]!, status: "passed", content: "" }, blank],
    }, blank, { recall_summary: "", prior_violations: [], review_share: MODEL_ACTION_MAX_CHARS });
    const room = MODEL_ACTION_MAX_CHARS - JSON.stringify(routeBatch(action, state.planning_request!)).length;
    expect(sectionShare(state, "requirements")).toBe(room - 5 * Math.floor(room / 6));
  });

  it("counts the strategies a section was assigned", () => {
    const state = planning();
    const [requirements, criteria] = state.sections;
    const assigned = sectionStrategy(state, criteria!);
    const none = { ...assigned, required: [], optional: [], forbidden: [] };
    const less = { ...state, sections: [requirements!, { ...criteria!, strategy_assignment: none }] };
    expect(sectionShare(less, "requirements")).toBeGreaterThan(sectionShare(state, "requirements")!);
  });

  it("refuses a draft one character too long, however many times its reviser reads it", () => {
    for (const padding of ["", "a", "aa"]) {
      const state = planning(FR_LINE + padding);
      const share = sectionShare(state, "acceptance_criteria")!;
      expect(sectionOverrun(state, "acceptance_criteria", "a".repeat(share))).toBe(0);
      expect(sectionOverrun(state, "acceptance_criteria", "a".repeat(share + 1))).toBe(1);
    }
  });

  it("tells a section it may be as long as the text it revises, when a claim as long as its share would not fit", () => {
    // Many lines, each a claim of its own: together they take more than a third of the judges' room.
    const long = Array.from({ length: 340 }, (_, n) => `- AC-${String(n + 1).padStart(3, "0")}: it adds the key number ${n} (FR-001).`).join("\n");
    const state = refused(planning(FR_LINE));
    const again = { ...state, sections: [state.sections[0]!, { ...state.sections[1]!, revises: long }] };
    expect(sectionOverrun(again, "acceptance_criteria", long)).toBe(0);
    expect(sectionShare(state, "acceptance_criteria")).toBeLessThan(reviewChars(long));
    expect(sectionShare(again, "acceptance_criteria")).toBe(reviewChars(long));
  });

  it("leaves the scope review its room when the operator's answers fill it before the judges' own", () => {
    const answered = planning(FR_LINE);
    const turns = Array.from({ length: 45 }, (_, n) => ({
      round: n + 1, question: "q".repeat(200), answer: "a".repeat(200), asked_at: answered.started_at, answered_at: answered.started_at,
    }));
    const state = refused({ ...answered, clarifications: turns });
    let size = 1;
    for (let step = 16_384; step >= 1; step /= 2) {
      if (sectionOverrun(state, "acceptance_criteria", "a".repeat(size + step)) === 0) size += step;
    }
    const drafted = (length: number): PipelineState => ({
      ...state, sections: [state.sections[0]!, { ...state.sections[1]!, status: "passed", content: "a".repeat(length) }],
    });
    expect(scopeReviewChars(drafted(size))).toBe(MODEL_ACTION_MAX_CHARS);
  });

  it("leaves the section before it no character more than the text it revises, and tells it so", () => {
    const state = opened(most);
    expect(sectionShare(state, "requirements")).toBe(reviewChars(texts.requirements));
    expect(sectionOverrun(state, "requirements", texts.requirements)).toBe(0);
    expect(sectionOverrun(state, "requirements", texts.requirements + "a")).toBe(1);
  });
});

describe("a section over its share is drafted again, before the review is paid for", () => {
  const draftAction = (_state: PipelineState, section: SectionStatus, _recall: string, prior: readonly string[]) =>
    ({ kind: "emit_message" as const, message: `${section.section_type} again: ${prior.join(" | ")}` });

  it("retries an overview over its share, naming its size and share, and passes one within it", () => {
    const state = standard(() => undefined);
    const share = sectionShare(state, "overview")!;
    const active = { ...state.sections[0]!, status: "generating" as const };
    const drafting = { ...state, sections: [active, ...state.sections.slice(1)] };
    const retried = validateAndAdvance(drafting, active, "a".repeat(share + 1), draftAction);
    expect(retried.state.sections[0]!.status).toBe("generating");
    expect(retried.state.sections[0]!.last_violations).toEqual([
      `[review_share] This section takes ${share + 1} characters of a model action that reads the PRD ` +
        `(a line break counts 3, a double quote or a backslash 4, a "<" 7), 1 more than the rest of the PRD leaves it; its share is ${share}. Shorten it: state each item once.`,
    ]);
    const within = validateAndAdvance(drafting, active, "a".repeat(share), draftAction);
    expect(within.state.sections[0]!.status).toBe("passed");
  });

  it("checks nothing for a run whose scope review is not requested", () => {
    const state = standard(() => undefined, false);
    const active = { ...state.sections[0]!, status: "generating" as const };
    const passed = validateAndAdvance({ ...state, sections: [active, ...state.sections.slice(1)] }, active,
      "Clsx accepts a Map.\n".repeat(3_000), draftAction);
    expect(passed.state.sections[0]!.status).toBe("passed");
  });

  it.each([0, -1])("stops the run before any draft when the request leaves a share of %i", (share) => {
    const state = standard(() => undefined);
    // Nothing drafted, the last section's share is the whole room: the request is padded until the room is `share`.
    const filled = { ...state, feature_description: FEATURE + "a".repeat(sectionShare(state, "testing")! - share) };
    expect(sectionShare(filled, "overview")).toBe(share);
    const { state: next, action } = step({ state: filled });
    expect(action).toEqual({ kind: "failed", reason: NO_REVIEW_SHARE, step: "section_generation" });
    expect(next.current_step).toBe("complete");
    expect(next.error_kinds.at(-1)).toBe("structural");
    expect(next.sections.every(({ status }) => status === "pending")).toBe(true);
  });

  it("goes on to draft with a share of 1", () => {
    const state = standard(() => undefined);
    const filled = { ...state, feature_description: FEATURE + "a".repeat(sectionShare(state, "testing")! - 1) };
    expect(sectionShare(filled, "overview")).toBe(1);
    const { state: next, action } = step({ state: filled });
    expect(action.kind).not.toBe("failed");
    expect(next.sections[0]!.status).toBe("retrieving");
  });
});

describe("the drafter is told its share", () => {
  // A draft the host is asked again for, the run's first section at its first attempt.
  const drafting = (state: PipelineState) => {
    const active = { ...state.sections[0]!, status: "generating" as const };
    return JSON.stringify(step({ state: { ...state, sections: [active, ...state.sections.slice(1)] } }).action);
  };

  it("in the draft it is asked for, when the run's scope review is requested", () => {
    const state = standard(() => undefined);
    expect(drafting(state)).toContain(`This section may take at most ${sectionShare(state, "overview")} characters of that`);
    expect(drafting(standard(() => undefined, false))).not.toContain("<length>");
  });
});
