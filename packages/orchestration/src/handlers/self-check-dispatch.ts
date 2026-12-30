import { createHash } from "node:crypto";
import { agentSubagentType, type JudgeRequest, type SectionType } from "@prd-gen/core";
import type { PlanModel, PlanningRequest } from "../types/plan-review.js";
import { buildBatchedJudgePrompt, planDocumentVerification } from "@prd-gen/verification";
import { groundingExcerpts } from "../impact-evidence.js";
import { prdSections } from "../section-plan.js";
import type { NextAction } from "../types/actions.js";
import type { PipelineState, VerifyBudgetConfig } from "../types/state.js";
import { largestActionChars, MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import type { VerificationPlanSnapshot } from "../types/state/verification-plan.js";
import { buildJudgeIndex, groupJudgeIndex, judgeSlots, type JudgeIndexEntry, type JudgeSlot } from "./self-check-verdicts.js";

export const VERIFY_BATCH_ID = "self_check_verify";

/** A section as its judges read it. */
export interface JudgedSection {
  readonly type: SectionType;
  readonly content: string;
}

/**
 * postcondition: the sections whose claims self-check judges — every section
 *                with content, except jira_tickets (generated outside the
 *                section validation loop; no claim extractor is defined for
 *                ticket format) and failed sections. failSection keeps a
 *                failed draft in `content`, but that draft is not a
 *                deliverable (file_export withholds it, #122), so judging
 *                its claims would count them in the verification report as
 *                if they were part of the PRD. The failure itself is still
 *                reported: finalize() counts failed sections and sets
 *                outcome "needs_attention".
 */
export function gatherSections(state: PipelineState): JudgedSection[] {
  return prdSections(state.sections)
    .filter((s) => s.content && s.status !== "failed")
    .map((s) => ({ type: s.section_type, content: s.content! }));
}

/**
 * The claims of the document a run holds (or of `sections`), each with the judges it may have
 * and what they read beside the document: the host's observations of the code
 * and the accepted request (impact-evidence.ts groundingExcerpts). Every phase
 * of the self-check derives its judges from here, so a batch asked again, or
 * read back, is the one that was asked.
 */
export function planJudges(state: PipelineState, sections: readonly JudgedSection[] = gatherSections(state)) {
  return planDocumentVerification(sections, {
    codebase_excerpts: groundingExcerpts(state.feature_description, state.planning_request?.define_grounding_v1),
  });
}

type JudgeBatch = Extract<NextAction, { kind: "spawn_subagents" }>;

/** The id of a run's judge batch and the ending of its invocation ids. */
export interface VerifyIds {
  readonly batch_id: string;
  readonly invocation_suffix: string;
}

const PLAIN_IDS: VerifyIds = { batch_id: VERIFY_BATCH_ID, invocation_suffix: "" };

/**
 * The ids of the judge batch of the document a run holds, in its reading of
 * that rank (refusal-confirmation.ts), asked again `retries` times.
 *
 * A planning run may judge more than one document (a Define drafted again
 * after a refused review, handlers/define-findings.ts): its ids end with the
 * digest of the run, of the sections the judges read and of the number of
 * reviews that refused it before, as the ids of its scope review and of its
 * Plan end with the digest of their inputs. A reply to the batch of one
 * document is then never read as the verdicts of another (step() sets a reply
 * to another batch aside), and the run's ledger names, by invocation, which
 * sessions judged which document. A reading after the first and a retry each
 * add their rank, as the scope review's does: the ledger holds one entry per id, and
 * a host never runs again a batch it answered. The number of refused reviews
 * is in the digest because the same text may be judged again: when the
 * operator answers a finding that refuses no text, the next Define may keep
 * every word (define-revision.ts revisionViolations refuses only a text
 * reviewed with the same answers). Any other run judges one document, once,
 * and keeps the plain ids.
 */
export function verifyIds(state: PipelineState, retries = 0, reading = 1): VerifyIds {
  if (!state.planning_request) return PLAIN_IDS;
  const refusals = state.define_revision?.rounds.length;
  const document = createHash("sha256")
    .update(JSON.stringify({ run_id: state.run_id, sections: gatherSections(state), refusals })).digest("hex");
  const ending = `_${document}${reading === 1 ? "" : `_reading_${reading}`}${retries === 0 ? "" : `_retry_${retries}`}`;
  return { batch_id: VERIFY_BATCH_ID + ending, invocation_suffix: ending };
}

/** The ids of the batch a plan describes: which reading it is of, and which retry of that reading. */
export function planIds(state: PipelineState, { retry, confirming }: Pick<VerificationPlanSnapshot, "retry" | "confirming">): VerifyIds {
  return verifyIds(state, retry?.count, (confirming?.readings.length ?? 0) + 1);
}

/** The judge batch the run awaits a reply to, when it is one of the document it holds. */
export function pendingVerification(state: PipelineState): VerificationPlanSnapshot | undefined {
  const plan = state.verification_plan;
  return plan && plan.batch_id === planIds(state, plan).batch_id ? plan : undefined;
}

/**
 * precondition:  `index` is non-empty (buildJudgeIndex output).
 * postcondition: one spawn_subagents invocation per group of `index`, in
 *                order of first appearance: the judge sees all the claims of
 *                the group in one prompt that embeds the PRD once (issue
 *                #119). Each invocation carries `model`/`effort`: the model
 *                of its slots (assignJudgeModels: architecture claims cycle
 *                through `config.diversity_models`, every other claim takes
 *                `config.diversity_models[0]`), so no judge invocation is
 *                dispatched under the session model by default (source:
 *                measured e2e run run_mrlqa0aj_u2rh15; see
 *                self-check-verify-budget.ts module doc). In a planning run
 *                each also carries its route.
 */
export function verifyAction(
  index: readonly JudgeIndexEntry[],
  config: VerifyBudgetConfig,
  routing: PlanningRequest | undefined,
  batch_id: string,
): JudgeBatch {
  return {
    kind: "spawn_subagents",
    purpose: "judge",
    batch_id,
    invocations: groupJudgeIndex(index).map((group) => {
      const built = buildBatchedJudgePrompt(group.map((e) => e.request));
      return {
        invocation_id: group[0].invocation_id,
        subagent_type: agentSubagentType(group[0].request.judge),
        description: built.description,
        prompt: built.prompt,
        isolation: "none" as const,
        model: group[0].model,
        ...(routing ? { model_route: judgeRoute(routing, group[0].model) } : {}),
        effort: config.judge_effort,
      };
    }),
  };
}

/**
 * The invocations of the batch `plan` names: every slot of the panel, or
 * those its retry or its confirmation of a refusal asks again.
 *
 * postcondition: in a planning run, no action of the batch exceeds one model
 *                action (MODEL_ACTION_MAX_CHARS) by the claims it groups: a
 *                claim that would make it so opens the judge's next
 *                invocation. The size is measured on the action itself. An
 *                invocation of one claim fits because each section was
 *                drafted within its share (section-share.ts).
 */
export function judgeIndex(state: PipelineState, plan: VerificationPlanSnapshot, slots: readonly JudgeSlot[],
  config: VerifyBudgetConfig): readonly JudgeIndexEntry[] {
  const { retry, batch_id } = plan;
  const awaited = retry ? slots.filter((_, slot) => retry.verdicts[slot] === null) : slots;
  const fits = (group: readonly JudgeIndexEntry[]) =>
    largestActionChars(verifyAction(group, config, state.planning_request, batch_id)) <= MODEL_ACTION_MAX_CHARS;
  return buildJudgeIndex(awaited, planIds(state, plan).invocation_suffix, plan.fitted && fits);
}

/** The batch of `plan` that asks again the slots `retry` holds no verdict of, under the ids of that batch. */
export function askAgain(state: PipelineState, plan: VerificationPlanSnapshot, slots: readonly JudgeSlot[], config: VerifyBudgetConfig) {
  return askJudges(state, { ...plan, batch_id: planIds(state, plan).batch_id }, slots, config);
}

/** The batch `plan` names, asked of its judges, and the run that awaits it. */
export function askJudges(state: PipelineState, plan: VerificationPlanSnapshot, slots: readonly JudgeSlot[], config: VerifyBudgetConfig) {
  return {
    state: { ...state, verification_plan: plan },
    action: verifyAction(judgeIndex(state, plan, slots, config), config, state.planning_request, plan.batch_id),
  };
}

/**
 * Assemble the snapshot + spawn_subagents action for a final invocation set.
 *
 * precondition:  `requests` is non-empty and already reduced (reduceJudgeRequests)
 *                and, if the budget gate fired, sampled or explicitly
 *                overridden. No further filtering is done here.
 * postcondition: verification_plan.claim_ids/judges are parallel arrays,
 *                index-aligned with the final request set (invariant enforced
 *                by VerificationPlanSnapshotSchema's refine); several requests
 *                share one invocation when buildJudgeIndex batches them.
 */
export function dispatchVerify(
  state: PipelineState,
  requests: readonly JudgeRequest[],
  config: VerifyBudgetConfig,
  sampled: boolean,
) {
  return askJudges(state, {
    batch_id: verifyIds(state).batch_id,
    claim_ids: requests.map((r) => r.claim.claim_id),
    judges: requests.map((r) => r.judge),
    sampled,
    ...(state.planning_request && { fitted: true as const }),
  }, judgeSlots(requests, config), config);
}

/**
 * The judge budget of a planning run: its reviewer, and its panel reviewer
 * for the second judge of an architecture claim, as the judge models, and the
 * operator's `verdict_cap` as the cap on verdicts. Other runs keep `config`.
 */
export function planPanelBudget(state: PipelineState, config: VerifyBudgetConfig): VerifyBudgetConfig {
  const route = state.planning_request;
  if (!route) return config;
  const panel = route.panel_reviewer;
  return { ...config, invocation_cap: route.verdict_cap,
    diversity_models: panel ? [route.reviewer.model, panel.model] : [route.reviewer.model] };
}

/**
 * A planning run without a panel reviewer cannot judge an architecture claim
 * twice under two independent models: the reason it stops, or undefined.
 * start_pipeline refuses such a run when its plan holds a section that yields
 * architecture claims (plansArchitectureClaims); this guards a state built
 * another way (a checkpoint, a benchmark), at the self-check that needs it.
 */
export function missingPanelRoute(state: PipelineState, requests: readonly JudgeRequest[]): string | undefined {
  const route = state.planning_request;
  if (!route || route.panel_reviewer) return undefined;
  const architecture = requests.filter(({ claim }) => claim.claim_type === "architecture").map(({ claim }) => claim.claim_id);
  return new Set(architecture).size < architecture.length
    ? "architecture_panel_route_required: configure a second independent review model for the architecture panel."
    : undefined;
}

/** The route of a judge model: planPanelBudget gives a planning run's panel only its two review models. */
function judgeRoute(routing: PlanningRequest, model: string): PlanModel {
  return model === routing.panel_reviewer?.model ? routing.panel_reviewer : routing.reviewer;
}

/** The route each judge invocation of a planning run must be answered on. */
export function judgeRoutes(index: readonly JudgeIndexEntry[], routing: PlanningRequest): ReadonlyMap<string, PlanModel> {
  return new Map(index.map(({ invocation_id, model }) => [invocation_id, judgeRoute(routing, model)]));
}
