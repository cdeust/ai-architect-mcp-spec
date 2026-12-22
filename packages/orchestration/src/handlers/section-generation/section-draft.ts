/**
 * The prompt and the action of one section draft, first or revised.
 */
import { SECTION_DISPLAY_NAMES } from "@prd-gen/core";
import { buildSectionPrompt, type CodebaseGrounding } from "@prd-gen/meta-prompting";
import { selectStrategy, type StrategyAssignment } from "@prd-gen/strategy";
import { renderDefineDecisions } from "../../define-decisions.js";
import { draftRevision, revisionLabel } from "../../define-revision.js";
import { groundingDraft } from "../../impact-evidence.js";
import { policyDraft } from "../../policy-skills.js";
import { renderPlanClarification } from "../../reviewed-plan.js";
import type { NextAction } from "../../types/actions.js";
import type { PipelineState, SectionStatus } from "../../types/state.js";
import { SECTION_GENERATE_INV_PREFIX } from "../protocol-ids.js";

type DraftBatch = Extract<NextAction, { kind: "spawn_subagents" }>;

/** What a draft is given beside the state. */
interface DraftInput {
  readonly recall_summary: string;
  /** The violations of the attempt before this one, each said to the drafter. */
  readonly prior_violations: readonly string[];
  /** The characters the section may take (section-share.ts); undefined says nothing of it. */
  readonly review_share: number | undefined;
}

/**
 * The strategies of a section: those it was assigned, or, before its first
 * draft, those its claim signal selects.
 *
 * source: Phase 4 strategy-wiring (2026-04).
 */
export function sectionStrategy(
  state: PipelineState,
  { section_type, strategy_assignment }: SectionStatus,
): StrategyAssignment {
  if (strategy_assignment) return strategy_assignment;
  const display = SECTION_DISPLAY_NAMES[section_type];
  return selectStrategy({
    claim: `${display}: ${state.feature_description}`,
    context: section_type,
    hasCodebase: state.codebase_indexed,
  });
}

/**
 * Normalize the opaque `state.codebase_grounding` into the grounding shape the
 * section prompt renders.
 *
 * AP's feature-mode `prepare_prd_input` returns a RESPONSE object that CONTAINS
 * the grounding under `.prd_context`. `state.codebase_grounding` is stored as
 * that whole response (the orchestration layer is a pure passthrough — see
 * state.ts), so the grounding is `state.codebase_grounding.prd_context`. Fall
 * back to the object itself if `.prd_context` is absent (already-flat payloads),
 * and to `undefined` when no grounding exists at all.
 *
 * precondition: `raw` is `state.codebase_grounding` (Record<string, unknown> | null).
 * postcondition: returns a CodebaseGrounding (possibly empty-but-typed) when a
 *   grounding object is present, else `undefined`. An `undefined` result makes
 *   `renderGroundingBlock` emit nothing → byte-identical pre-grounding prompt.
 *
 * source: AP feature-mode prepare_prd_input contract — response carries
 * `prd_context` (the grounding); shipped 2026-06.
 */
function normalizeGrounding(
  raw: Record<string, unknown> | null | undefined,
): CodebaseGrounding | undefined {
  if (!raw) return undefined;
  const nested = (raw as { prd_context?: unknown }).prd_context;
  const grounding =
    nested && typeof nested === "object" ? nested : raw;
  return grounding as CodebaseGrounding;
}

/**
 * The action that asks a drafter for `section`, as the state holds it. It is
 * the only builder of a draft: section-generation.ts sends what it returns,
 * and section-share.ts measures it before a section is drafted.
 */
export function sectionDraft(
  state: PipelineState,
  section: SectionStatus,
  { recall_summary, prior_violations, review_share }: DraftInput,
): DraftBatch {
  const display = SECTION_DISPLAY_NAMES[section.section_type];
  if (!state.prd_context) {
    throw new Error(`section-generation reached without prd_context`);
  }

  const prompt = buildSectionPrompt({
    ...(review_share !== undefined && { review_share }),
    section_type: section.section_type,
    feature_description: state.feature_description,
    prd_context: state.prd_context,
    recall_summary,
    decision_register: renderDefineDecisions(state),
    prior_violations: [...prior_violations],
    attempt: section.attempt,
    // Phase 4 strategy-wiring (2026-04): pass the persisted assignment
    // so every retry uses the SAME strategies the selector chose at the
    // pending → retrieving transition.
    strategy_assignment: section.strategy_assignment,
    // Thread AP's code-graph grounding (state.codebase_grounding, possibly
    // wrapped in a prepare_prd_input response) into the prompt so drafts
    // reference real symbols/files/communities/processes. `undefined` when no
    // codebase grounding exists → prompt is byte-identical to before.
    codebase_grounding: normalizeGrounding(state.codebase_grounding),
    // Run-level Cortex memory recall (Phase 1a, fetched once in
    // input_analysis on feature_description), distinct from `recall_summary`
    // above (per-section, template-driven). `undefined`/"" when Cortex
    // returned nothing or the run predates the field → prompt is
    // byte-identical to before.
    global_recall_summary: state.global_recall_summary ?? undefined,
    // git-historian investigation report (Phase 2, fetched once in
    // input_analysis after code-graph grounding settles). `undefined`/""
    // when no codebase, the investigation returned nothing, or the run
    // predates the field → prompt is byte-identical to before.
    git_history_summary: state.git_history_summary ?? undefined,
    // The sections already passed, which this one must stay consistent with
    // (an AC traces the FR IDs Requirements defined). None before the first
    // pass → prompt is byte-identical to before. The section being drafted is
    // never passed, and a passed section always holds its content
    // (SectionStatusSchema: "populated after generation passes validation").
    prior_sections: state.sections
      .filter((prior) => prior.status === "passed")
      .map(({ section_type, content }) => ({ section_type, content: content! })),
    // A planning run drafting its Define again after a refused review: the
    // text the review refused, its findings with the operator's answers, and
    // the claims of this section the review accepted, which the draft keeps
    // as they are (validate-and-advance.ts checks it). Undefined for any
    // other draft → prompt is byte-identical to before.
    revision: draftRevision(state, section),
  });

  return {
    kind: "spawn_subagents",
    purpose: "draft",
    batch_id: SECTION_GENERATE_INV_PREFIX + section.section_type,
    invocations: [
      {
        invocation_id: SECTION_GENERATE_INV_PREFIX + section.section_type,
        subagent_type: "zetetic-team-subagents:engineer",
        description: `Draft section: ${display}${revisionLabel(state)}`,
        prompt: prompt + renderPlanClarification(state) + policyDraft(state.planning_request?.policy_skills) +
          groundingDraft(state.planning_request?.define_grounding_v1),
        isolation: "none",
      },
    ],
  };
}
