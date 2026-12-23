import type { McpServer, RegisteredTool, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  MAX_RESPONSE_CHARS,
  projectImpact,
  defineEnvelopeText,
  readDefineHandoff,
  readHostedDefineReview,
  buildVerifiedPlan,
  readReviewedPlanReply,
  ReviewIdSchema,
  isLegacyExecutionCheckpoint,
  refreshImplementationGateQuestion,
  awaitsDefineAcceptance,
  DEFINE_NOT_ACCEPTED,
  ARCHITECT_OS_BOUNDARY,
  type PipelineState,
} from "@prd-gen/orchestration";
import { prepareImplementationReview } from "../implementation-review.js";
import { boundFullStateResponse, boundGroundingResponse } from "../bound-full-state.js";
import { BOUNDED_RESULT } from "../bounded-result.js";
import { pageLastAction } from "../page-action-response.js";
import { pagePlanReview } from "../plan-review-page.js";
import { isGivenInOne } from "../reply-pages.js";
import type { KeptRun } from "../run-files.js";
import { pagedReply, type Reply } from "../text-page.js";
import { runs, runNotFound, envelope } from "../pipeline-runs.js";

const getPipelineStateInput = () => ({
  run_id: z.string(),
  format: z
    .enum(["full", "summary", "grounding", "validation", "action", "plan_review", "define_handoff_v1", "define_review_v1", "verified_plan_v1", "reviewed_plan_v1", "implementation_review_v1", "plan_impact_context_v1"])
    .default("summary"),
  invocation_offset: z.number().int().min(0).default(0),
  content_offset: z.number().int().min(0).default(0).describe("For format:'action' on a write_file: the index, in UTF-16 code units, of the first code unit of the content to return; never between the two halves of a surrogate pair."),
  entry_offset: z.number().int().min(0).default(0).describe("For format:'plan_review': the index of the first Plan review reply to return."),
  text_offset: z.number().int().min(0).optional().describe("For any format: the index, in UTF-16 code units, of the first code unit of the reply's text to return. A reply over the budget is paged by its text without it."),
  plan_step: z.string().optional().describe("Operator-selected architect-os Step name for plan and review formats."),
  review_id: ReviewIdSchema.optional().describe("Operator-assigned review dossier identifier."),
});

type StateRequest = {
  readonly invocation_offset?: number; readonly content_offset?: number; readonly entry_offset?: number;
  readonly text_offset?: number; readonly plan_step?: string; readonly review_id?: string;
};

const refusal = (code: string, message: string): Reply => ({ text: JSON.stringify({ error: { code, message } }), isError: true });

/** format:"plan_impact_context_v1": the observations the run was given on its Step. */
function readImpactContext(state: PipelineState, plan_step: string | undefined): Reply {
  const request = state.planning_request;
  const input = request?.impact_evidence_v1;
  const impact = input && plan_step === request.step && projectImpact(input);
  if (!impact) return refusal("plan_impact_unavailable", "No applicable impact context for this run and Step.");
  return { text: JSON.stringify({ run_id: state.run_id, step: request.step, impact }) };
}

const PLAN_FORMATS = ["define_handoff_v1", "define_review_v1", "verified_plan_v1", "reviewed_plan_v1", "implementation_review_v1"] as const;
type PlanFormat = (typeof PLAN_FORMATS)[number];
const isPlanFormat = (format: string): format is PlanFormat => (PLAN_FORMATS as readonly string[]).includes(format);

/** Why a run serves no plan under `format`, or undefined when it may. */
function planRefused(state: PipelineState, action: KeptRun["action"], format: PlanFormat): Reply | undefined {
  // While the operator has not accepted the Define, no Plan is derived, drafted or served from it.
  if (awaitsDefineAcceptance(action) || state.planning_request?.planning_stage) {
    return { text: JSON.stringify({ error: DEFINE_NOT_ACCEPTED }), isError: true };
  }
  if (format === "reviewed_plan_v1") return undefined;
  if (state.planning_request?.reviewed_define_v1) return refusal("reviewed_plan_required", "Hosted Plan serves only reviewed_plan_v1.");
  // The deterministic v1 projections cannot bind the repository policy.
  // Do not silently substitute an unreviewed plan for a reviewed one.
  if (state.planning_request?.policy_skills) {
    return refusal("policy_reviewed_plan_required", "This run binds repository policies. Request reviewed_plan_v1.");
  }
  return undefined;
}

/** The Define, its hosted review, the plan drawn from it or the review of its implementation. */
async function readPlanFormat({ state, action }: KeptRun, format: PlanFormat, { plan_step, review_id }: StateRequest): Promise<Reply> {
  const define = readDefineHandoff(state, action);
  const source = format === "define_review_v1" && "handoff" in define ? readHostedDefineReview(state, plan_step) : define;
  if (!("handoff" in source)) return { text: JSON.stringify(source), isError: "error" in source };
  if (format === "define_handoff_v1") return { text: defineEnvelopeText(source.handoff) };
  const refused = planRefused(state, action, format);
  if (refused) return refused;
  // A reviewed plan is read from the run, a verified plan derived from its Define.
  const plan = format === "reviewed_plan_v1"
    ? readReviewedPlanReply(state, source.handoff, plan_step)
    : buildVerifiedPlan(source.handoff, source.intent, plan_step);
  const verified = "verified_plan" in plan ? plan.verified_plan : undefined;
  if (format !== "implementation_review_v1" || !verified) return { text: JSON.stringify(plan), isError: "error" in plan };
  const review = await prepareImplementationReview(
    {
      authority: process.env.PRD_GEN_REVIEW_AUTHORITY,
      repository: process.env.PRD_GEN_REVIEW_REPOSITORY,
      repositoryId: process.env.PRD_GEN_REVIEW_REPOSITORY_ID,
      git: process.env.PRD_GEN_REVIEW_GIT,
    },
    review_id, verified, source.handoff,
  );
  return { text: JSON.stringify(review), isError: "error" in review };
}

/**
 * format:"full": the state under the response budget, its least relevant
 * detail shed first and every shed recorded in `__bounded` (bound-full-state.ts).
 * The whole state, nothing shed, when the host asks for its pages, or when
 * what is never shed does not fit one response by itself.
 */
function readFullState(state: PipelineState, text_offset: number | undefined): Reply {
  const full = boundFullStateResponse(state);
  // Stryker disable next-line EqualityOperator: equivalent: no response that says its own size has 100,000 characters: 99,999 becomes 100,001 with the sixth digit
  const fits = full.__bounded.final_chars <= MAX_RESPONSE_CHARS;
  const inOne = isGivenInOne({ refusal: false, pageAsked: text_offset !== undefined, servedWhole: false, fits });
  return { text: inOne ? JSON.stringify(full, null, 2) : JSON.stringify(state) };
}

/**
 * format:"action": the last action with its prompts, the recovery path a host
 * follows when an envelope's `__bounded.applied` records a shed. Paged by whole
 * invocations under MAX_RESPONSE_CHARS: the unpaged refetch measured ~112k
 * chars in the 2026-10-10 audit (#125). The action is the one kept with the
 * state, in memory or in the run's file. A pending implementation question can
 * be upgraded to match the current gate policy. source: page-action-response.ts.
 */
function readAction({ state, action }: KeptRun, { invocation_offset, content_offset }: StateRequest): Reply {
  if (isLegacyExecutionCheckpoint(state, action)) return { text: JSON.stringify({ error: ARCHITECT_OS_BOUNDARY }), isError: true };
  // zod applies no default to a direct handler call (tests, in-process hosts).
  const page = pageLastAction(
    state.run_id,
    refreshImplementationGateQuestion(state, action),
    { invocation_offset: invocation_offset ?? 0, content_offset: content_offset ?? 0 },
  );
  if ("error" in page) return { text: JSON.stringify(page), isError: true };
  return { text: JSON.stringify(page, null, 2), whole: true };
}

/** The reply of `format`, whatever its size: pagedReply fits it to the response budget. */
async function readFormat(run: KeptRun, format: string, request: StateRequest): Promise<Reply> {
  const { state } = run;
  if (format === "plan_impact_context_v1") return readImpactContext(state, request.plan_step);
  if (isPlanFormat(format)) return readPlanFormat(run, format, request);
  if (format === "plan_review") {
    // The independent Plan review's replies: the re-fetch path for what
    // format:"full" sheds of state.planning. source: plan-review-page.ts.
    const page = pagePlanReview(state, request.entry_offset ?? 0);
    return { text: JSON.stringify(page), isError: "error" in page };
  }
  if (format === "full") return readFullState(state, request.text_offset);
  // The narrow re-fetch paths for the blobs format:"full" sheds first.
  // The two together can overshoot where each fits, so "grounding" sheds
  // prd_validation first, which "validation" serves alone (bound-full-state.ts).
  if (format === "grounding") return { text: JSON.stringify(boundGroundingResponse(state), null, 2) };
  if (format === "validation") {
    return { text: JSON.stringify({ run_id: state.run_id, prd_validation: state.prd_validation }, null, 2) };
  }
  if (format === "action") return readAction(run, request);
  return { text: JSON.stringify(envelope(state, null), null, 2) };
}

const handleGetPipelineState: ToolCallback<ReturnType<typeof getPipelineStateInput>> =
  async ({ run_id, format, ...request }) => {
    const found = runs.find(run_id);
    if (found.kind !== "found") return runNotFound(run_id, found);
    return pagedReply(run_id, await readFormat(found.run, format, request), request.text_offset);
  };

export function registerGetPipelineState(server: McpServer): RegisteredTool {
  return server.registerTool(
    "get_pipeline_state",
    {
      description:
        "Read the current pipeline state by run_id. format:'summary' (default) returns " +
        "the lightweight envelope; format:'full' returns the whole state, bounded to the " +
        "Claude Code 100,000-char MCP response budget by shedding least-relevant detail " +
        "first (observable __bounded markers; full grounding re-fetchable via " +
        "format:'grounding'); format:'grounding' returns the codebase_grounding (+ " +
        "prd_validation when it fits) blobs format:'full' sheds first; format:'validation' " +
        "returns prd_validation alone (the blob format:'grounding' sheds when the pair " +
        "overshoots); format:'action' returns the last action (refreshing a pending verification question) with " +
        "full spawn_subagents prompts — the recovery path when a start_pipeline/" +
        "submit_action_result response's __bounded.applied records action.invocations[]." +
        "prompt: the prompts from that record's next_offset on are omitted stubs, and " +
        "next_offset is the invocation_offset to read them from. It is " +
        "paged under the same budget: each page holds whole invocations from " +
        "invocation_offset (default 0), and __page.next_offset is the offset of the next " +
        "page, null on the last one; when __page.action_sha256 changes between pages, restart from offset 0. A write_file whose " +
        "content does not fit is shed the same way (__bounded.applied records action.content): its content is paged by " +
        "content_offset (default 0); append each page's action.content until __page.next_offset is null, then check the SHA-256 " +
        "of its UTF-8 bytes against action.content_sha256. format:'plan_review' returns the model replies the Plan review keeps (the parent run's question " +
        "and proposal a clarification answers, each attempt's proposal and verdict, a refused revision's proposal; oldest first) with " +
        "its diagnosis, at any point of the run: the re-fetch path for what format:'full' sheds of planning. It is paged by whole " +
        "replies under the same budget from entry_offset (default 0); __page.next_offset is the offset of the next page, null on " +
        "the last one; when __page.record_sha256 changes between pages, restart from entry_offset 0. format:'define_handoff_v1' returns validated planning data, with the generated tickets' estimates, prerequisites and criteria " +
        "(structurally checked, not judged) when the run generated them, from the pending specification question, from the pending " +
        "define_acceptance question, at the end of a passed hosted Define (which serves no Plan), or, once the gate advanced, " +
        "from the Define it kept while the checkpoint still projects it (until the finished run is dropped); a run started with plan_step " +
        "serves it after that question only when it is the Define the operator accepted (define_not_accepted otherwise), and serves no plan " +
        "format while the question is pending. format:'define_review_v1' returns the hosted Define review bound to the handoff and plan_step. " +
        "format:'verified_plan_v1' derives and verifies a one-Step plan from that checkpoint. " +
        "format:'reviewed_plan_v1' returns, for plan_step, the plan a run started with plan_step drafted, its independent clear review " +
        "and the clear scope and edge-case review of its Define, each role named by provider and model. " +
        "format:'implementation_review_v1' reads the operator-approved plan and its pinned Git comparison for review. " +
        "A reply over the budget is never refused: it is answered as {run_id, text, __page}, a page of its text. Join the text of " +
        "the pages, passing __page.next_offset as text_offset until it is null (restart from 0 when __page.text_sha256 changes), check the SHA-256 of its UTF-8 " +
        "bytes against __page.text_sha256, and read it as JSON. text_offset 0 asks any format for its pages: with format:'full' they hold " +
        "the whole state, nothing shed; with format:'action' they hold a page whose one invocation, question or report is over the " +
        "budget by itself, which is answered whole without it (__page.final_chars over budget_chars).",
      inputSchema: getPipelineStateInput(),
      annotations: { readOnlyHint: true },
      _meta: BOUNDED_RESULT,
    },
    handleGetPipelineState,
  );
}
