/** Planning runs of a few sections, as section-share.ts reads them: before any draft, and once a review refused them. */
import { newPipelineState, SectionStatusSchema, type PipelineState } from "../index.js";
import { MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import type { ReviewFinding } from "../types/state/define-revision.js";

export const FEATURE = "Let clsx accept a Map anywhere it accepts an object, including inside arrays.";

/** The largest count that `fits`, when every smaller one does and a large enough one does not. */
export function mostThat(fits: (count: number) => boolean): number {
  let over = 1;
  while (fits(over)) over *= 2;
  let most = Math.floor(over / 2);
  while (over - most > 1) {
    const middle = Math.floor((most + over) / 2);
    if (fits(middle)) most = middle;
    else over = middle;
  }
  return most;
}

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
export const TOO_LONG = `[review_share] This section takes ${MODEL_ACTION_MAX_CHARS} characters of a model action that reads the PRD ` +
  `(a line break counts 3, a double quote or a backslash 4, a "<" 7), ${MODEL_ACTION_MAX_CHARS} more than it may; ` +
  `its share is ${MODEL_ACTION_MAX_CHARS}. Shorten it: state each item once.`;
