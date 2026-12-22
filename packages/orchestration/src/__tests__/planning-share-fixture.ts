/** Planning runs of a few sections, as section-share.ts reads them: before any draft, and once a review refused them. */
import { newPipelineState, SectionStatusSchema, type PipelineState } from "../index.js";
import type { ReviewFinding } from "../types/state/define-revision.js";

export const FEATURE = "Let clsx accept a Map anywhere it accepts an object, including inside arrays.";

/** A planning run of two sections, the requirements then the criteria, whose judges have room for them beside a claim. */
export function planning(requirements?: string, planning_request: object = {}): PipelineState {
  const seed = newPipelineState({ run_id: "run_judge_share", feature_description: FEATURE, prd_context: "feature", planning_request: {
    step: "delivery", drafter: { provider: "anthropic", model: "claude-sonnet-5-5" }, reviewer: { provider: "anthropic", model: "claude-opus-5-5" },
    verdict_cap: 20, ...planning_request,
  } });
  const section = (section_type: "requirements" | "acceptance_criteria", content?: string) => SectionStatusSchema.parse({
    section_type, status: content === undefined ? "pending" : "passed", attempt: 1, violation_count: 0, ...(content !== undefined && { content }),
  });
  return { ...seed, current_step: "section_generation", sections: [section("requirements", requirements), section("acceptance_criteria")] };
}

/** A run once a review refused it: no share is kept for what a review may add. */
export function refused(state: PipelineState, findings: ReviewFinding[] = []): PipelineState {
  return {
    ...state, sections: state.sections.map((section) => ({ ...section, revises: "x" })),
    define_revision: { rounds: [{ reviewed_sha256: "a".repeat(64), findings, frozen: [] }] },
  };
}

/** The refused run whose requirements are drafted again, its criteria not yet. */
export const revising = (requirements: string, findings?: ReviewFinding[]) => refused(planning(requirements), findings);

/** What every draft measured keeps room to be told: that it is too long, by numbers of five digits. */
export const TOO_LONG = "[review_share] This section takes 50000 characters of a model action that reads the PRD " +
  '(a line break counts 3, a double quote or a backslash 4, a "<" 7), 50000 more than the rest of the PRD leaves it; ' +
  "its share is 50000. Shorten it: state each item once.";
