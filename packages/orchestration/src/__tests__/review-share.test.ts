/**
 * Each section of a run whose scope review is requested is drafted within
 * its share of the review's one invocation, so the whole PRD fits it (#485).
 *
 * source: architect-os rehearsal of 2026-12-18, run run_mxsas2x9_3116kp: a
 * standard PRD of eleven sections passed every section and 55 judged claims,
 * then its review refused it as prompt_too_large, after every paid step.
 */
import { describe, expect, it } from "vitest";
import { NO_REVIEW_SHARE } from "../handlers/section-generation.js";
import { validateAndAdvance } from "../handlers/section-generation/validate-and-advance.js";
import { newPipelineState, plannedSections, SectionStatusSchema, step, type PipelineState, type SectionStatus } from "../index.js";
import { reviewChars, reviewSemanticCoverage, sectionReviewShare } from "../semantic-review.js";
import { MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";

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

describe("sectionReviewShare", () => {
  it("is undefined for a run whose scope review is not requested, before its sections are planned, and for a section it does not plan", () => {
    expect(sectionReviewShare(standard(() => undefined, false), "overview")).toBeUndefined();
    expect(sectionReviewShare({ ...standard(() => undefined), sections: [] }, "overview")).toBeUndefined();
    expect(sectionReviewShare(standard(() => undefined), "deployment")).toBeUndefined();
  });

  it("gives the first section an even share of what the request and its answers leave, and the last what is left", () => {
    const state = standard(() => undefined);
    const first = sectionReviewShare(state, "overview")!;
    expect(sectionReviewShare({ ...state, run_id: "r" }, "overview")).toBe(first);
    expect(first).toBeGreaterThan(2_000);
    expect(first).toBeLessThan(MODEL_ACTION_MAX_CHARS / N);
    // Nothing drafted yet: each later section's share counts the even shares of fewer sections after it.
    const shares = plannedSections("feature", "standard").map((section) => sectionReviewShare(state, section)!);
    const even = shares[1]! - shares[0]!;
    expect(even).toBeGreaterThan(0);
    expect(shares.slice(1).map((share, i) => share - shares[i]!)).toEqual(Array(N - 1).fill(even));
    expect(first).toBeGreaterThanOrEqual(even);
    expect(first).toBeLessThan(even + N);
  });

  it("leaves to a section what the sections before it did not take", () => {
    const empty = standard(() => undefined);
    const even = sectionReviewShare(empty, "goals")! - sectionReviewShare(empty, "overview")!;
    const brief = standard((section) => section === "overview" ? "a".repeat(100) : undefined);
    expect(sectionReviewShare(brief, "goals")).toBe(sectionReviewShare(empty, "goals")! - 100);
    // Its even share, and what the overview left of its own.
    expect(sectionReviewShare(brief, "goals")).toBe(even + sectionReviewShare(empty, "overview")! - 100);
  });

  it.each(["a", "<", "\n"])("is exact: sections of %j each at their share fit the review, one character more does not", (fill) => {
    const sections = plannedSections("feature", "standard");
    const empty = standard(() => undefined);
    const even = sectionReviewShare(empty, "goals")! - sectionReviewShare(empty, "overview")!;
    // Each section but the last takes an even share; the last takes all it is left, then one more.
    const at = (extra: number) => standard((section) => {
      if (section !== "testing") return sized(section, even, fill);
      const before = standard((other) => other === "testing" ? undefined : sized(other, even, fill));
      return sized(section, sectionReviewShare(before, "testing")! + extra, fill);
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
    const taken = (sectionReviewShare(empty, "testing")! - sectionReviewShare(decided, "testing")!);
    // The question and the answer, each with the wrapper of its source.
    expect(taken).toBeGreaterThan(reviewChars(scope_decision.question) + reviewChars(scope_decision.answer));
    expect(taken).toBeLessThan(reviewChars(scope_decision.question) + reviewChars(scope_decision.answer) + 200);
  });

  it("counts only the sections planned before it", () => {
    const drafted = standard((section) => sized(section, 1_000));
    expect(sectionReviewShare(drafted, "overview")).toBe(sectionReviewShare(standard(() => undefined), "overview"));
    const firstTwo = standard((section) => ["overview", "goals"].includes(section) ? sized(section, 1_000) : undefined);
    expect(sectionReviewShare(drafted, "requirements")).toBe(sectionReviewShare(firstTwo, "requirements"));
  });

  it("counts no section a revision has yet to draft again", () => {
    // In a revision every section from the first it drafts again is pending, and keeps its earlier text until then.
    const state = standard((section) => sized(section, 1_000));
    const revising = { ...state, sections: state.sections.map((section, i) => i < 2 ? section : { ...section, status: "pending" as const }) };
    const fresh = standard((section) => ["overview", "goals"].includes(section) ? sized(section, 1_000) : undefined);
    expect(sectionReviewShare(revising, "requirements")).toBe(sectionReviewShare(fresh, "requirements"));
    expect(sectionReviewShare(revising, "testing")).toBe(sectionReviewShare(fresh, "testing"));
  });
});

describe("a section over its share is drafted again, before the review is paid for", () => {
  const draftAction = (_state: PipelineState, section: SectionStatus, _recall: string, prior: readonly string[]) =>
    ({ kind: "emit_message" as const, message: `${section.section_type} again: ${prior.join(" | ")}` });

  it("retries an overview over its share, naming its size and share, and passes one within it", () => {
    const state = standard(() => undefined);
    const share = sectionReviewShare(state, "overview")!;
    const active = { ...state.sections[0]!, status: "generating" as const };
    const drafting = { ...state, sections: [active, ...state.sections.slice(1)] };
    const retried = validateAndAdvance(drafting, active, "a".repeat(share + 1), draftAction);
    expect(retried.state.sections[0]!.status).toBe("generating");
    expect(retried.state.sections[0]!.last_violations).toEqual([
      `[review_share] This section takes ${share + 1} characters of the independent review's invocation ` +
        `(a line break counts 3, a double quote or a backslash 4, a "<" 7); its share is ${share}. Shorten it: state each item once.`,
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
    const filled = { ...state, feature_description: FEATURE + "a".repeat(sectionReviewShare(state, "testing")! - share) };
    expect(sectionReviewShare(filled, "overview")).toBe(share);
    const { state: next, action } = step({ state: filled });
    expect(action).toEqual({ kind: "failed", reason: NO_REVIEW_SHARE, step: "section_generation" });
    expect(next.current_step).toBe("complete");
    expect(next.error_kinds.at(-1)).toBe("structural");
    expect(next.sections.every(({ status }) => status === "pending")).toBe(true);
  });

  it("goes on to draft with a share of 1", () => {
    const state = standard(() => undefined);
    const filled = { ...state, feature_description: FEATURE + "a".repeat(sectionReviewShare(state, "testing")! - 1) };
    expect(sectionReviewShare(filled, "overview")).toBe(1);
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
    expect(drafting(state)).toContain(`This section may take at most ${sectionReviewShare(state, "overview")} characters of it`);
    expect(drafting(standard(() => undefined, false))).not.toContain("<length>");
  });
});
