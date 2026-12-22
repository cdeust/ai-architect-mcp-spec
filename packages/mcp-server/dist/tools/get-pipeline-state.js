import { z } from "zod";
import { MAX_RESPONSE_CHARS, projectImpact, defineEnvelopeText, readDefineHandoff, readHostedDefineReview, buildVerifiedPlan, readReviewedPlanReply, ReviewIdSchema, isLegacyExecutionCheckpoint, refreshImplementationGateQuestion, awaitsDefineAcceptance, DEFINE_NOT_ACCEPTED, } from "@prd-gen/orchestration";
import { prepareImplementationReview } from "../implementation-review.js";
import { boundFullStateResponse, boundGroundingResponse } from "../bound-full-state.js";
import { BOUNDED_RESULT } from "../bounded-result.js";
import { pageLastAction } from "../page-action-response.js";
import { pagePlanReview } from "../plan-review-page.js";
import { runs, runNotFound, planningSizeError, architectOsRequired, envelope } from "../pipeline-runs.js";
const getPipelineStateInput = () => ({
    run_id: z.string(),
    format: z
        .enum(["full", "summary", "grounding", "validation", "action", "plan_review", "define_handoff_v1", "define_review_v1", "verified_plan_v1", "reviewed_plan_v1", "implementation_review_v1", "plan_impact_context_v1"])
        .default("summary"),
    invocation_offset: z.number().int().min(0).default(0),
    content_offset: z.number().int().min(0).default(0).describe("For format:'action' on a write_file: the index, in UTF-16 code units, of the first code unit of the content to return; never between the two halves of a surrogate pair."),
    entry_offset: z.number().int().min(0).default(0).describe("For format:'plan_review': the index of the first Plan review reply to return."),
    plan_step: z.string().optional().describe("Operator-selected architect-os Step name for plan and review formats."),
    review_id: ReviewIdSchema.optional().describe("Operator-assigned review dossier identifier."),
});
const handleGetPipelineState = async ({ run_id, format, invocation_offset, content_offset, entry_offset, plan_step, review_id }) => {
    const found = runs.find(run_id);
    if (found.kind !== "found")
        return runNotFound(run_id, found);
    const state = found.run.state;
    if (format === "plan_impact_context_v1") {
        const request = state.planning_request;
        const input = request?.impact_evidence_v1;
        const impact = input && plan_step === request.step && projectImpact(input);
        const payload = impact ? { run_id, step: request.step, impact } : {
            error: { code: "plan_impact_unavailable", message: "No applicable impact context for this run and Step." },
        };
        return { content: [{ type: "text", text: JSON.stringify(payload) }], isError: !impact };
    }
    if (format === "define_handoff_v1" || format === "define_review_v1" || format === "verified_plan_v1" || format === "reviewed_plan_v1" ||
        format === "implementation_review_v1") {
        const define = readDefineHandoff(state, found.run.action);
        const source = format === "define_review_v1" && "handoff" in define
            ? readHostedDefineReview(state, plan_step) : define;
        const sourceText = "handoff" in source ? defineEnvelopeText(source.handoff) : JSON.stringify(source);
        if (sourceText.length > MAX_RESPONSE_CHARS)
            return planningSizeError("define");
        if (format === "define_handoff_v1" || !("handoff" in source)) {
            return { content: [{ type: "text", text: sourceText }], isError: "error" in source };
        }
        // While the operator has not accepted the Define, no Plan is derived, drafted or served from it.
        if (awaitsDefineAcceptance(found.run.action) || state.planning_request?.planning_stage) {
            return { content: [{ type: "text", text: JSON.stringify({ error: DEFINE_NOT_ACCEPTED }) }], isError: true };
        }
        if (state.planning_request?.reviewed_define_v1 && format !== "reviewed_plan_v1") {
            const error = { code: "reviewed_plan_required", message: "Hosted Plan serves only reviewed_plan_v1." };
            return { content: [{ type: "text", text: JSON.stringify({ error }) }], isError: true };
        }
        // The deterministic v1 projections cannot bind the repository policy.
        // Do not silently substitute an unreviewed plan for a reviewed one.
        if (state.planning_request?.policy_skills && format !== "reviewed_plan_v1") {
            const error = {
                code: "policy_reviewed_plan_required",
                message: "This run binds repository policies. Request reviewed_plan_v1.",
            };
            return { content: [{ type: "text", text: JSON.stringify({ error }) }], isError: true };
        }
        // A reviewed plan is read from the run, a verified plan derived from its Define; one budget bounds either reply.
        const plan = format === "reviewed_plan_v1"
            ? readReviewedPlanReply(state, source.handoff, plan_step)
            : buildVerifiedPlan(source.handoff, source.intent, plan_step);
        const text = JSON.stringify(plan);
        if (text.length > MAX_RESPONSE_CHARS)
            return planningSizeError("plan");
        const verified = "verified_plan" in plan ? plan.verified_plan : undefined;
        if (format !== "implementation_review_v1" || !verified) {
            return { content: [{ type: "text", text }], isError: "error" in plan };
        }
        const review = await prepareImplementationReview({
            authority: process.env.PRD_GEN_REVIEW_AUTHORITY,
            repository: process.env.PRD_GEN_REVIEW_REPOSITORY,
            repositoryId: process.env.PRD_GEN_REVIEW_REPOSITORY_ID,
            git: process.env.PRD_GEN_REVIEW_GIT,
        }, review_id, verified, source.handoff);
        const reviewText = JSON.stringify(review);
        if (reviewText.length > MAX_RESPONSE_CHARS)
            return planningSizeError("review");
        return { content: [{ type: "text", text: reviewText }], isError: "error" in review };
    }
    if (format === "plan_review") {
        // The independent Plan review's replies, paged under the budget: the
        // re-fetch path for what format:"full" sheds of state.planning, at any
        // point of the run. Compact, as measured. source: plan-review-page.ts.
        const page = pagePlanReview(state, entry_offset ?? 0);
        return { content: [{ type: "text", text: JSON.stringify(page) }], isError: "error" in page };
    }
    let payload;
    if (format === "full") {
        // Bound the full-state serialization to the 100,000-char MCP budget.
        // The per-field input caps (Phase 1c) overlap, so a worst-case state
        // overshoots the AGGREGATE budget; boundFullStateResponse degrades by
        // priority (grounding → clarifications → section content → the Plan
        // review's replies → tickets and the kept Define), recording
        // every shed in __bounded. source: bound-full-state.ts.
        const full = boundFullStateResponse(state);
        // The private policy must stay intact. If even the diagnostic floor cannot
        // travel, keep the checkpoint and its narrow, paged selectors available.
        const request = state.planning_request;
        if ((request?.policy_skills || request?.impact_evidence_v1 || request?.define_grounding_v1 || request?.reviewed_define_v1) && full.__bounded.final_chars > MAX_RESPONSE_CHARS)
            return planningSizeError("policy_state");
        payload = full;
    }
    else if (format === "grounding") {
        // The narrow re-fetch path for the blobs format:"full" sheds first.
        // Each blob is bounded at the input contract (codebase_grounding ≈ 90k
        // via PrdInputBundleSchema; prd_validation ≈ 10k). Each fits ALONE, but
        // the two together at their caps reach ~100,257 wire chars — over budget.
        // So this selector is itself bounded: codebase_grounding (the named
        // purpose of this format) is kept; prd_validation rides only if it fits,
        // else it is shed to a stub pointing at format:"validation". source:
        // measured 2026-06-10 — grounding+validation at input caps = 100,257 >
        // 100,000; boundGroundingResponse in bound-full-state.ts.
        payload = boundGroundingResponse(state);
    }
    else if (format === "validation") {
        // Narrow re-fetch for prd_validation alone (the blob format:"grounding"
        // sheds when grounding+validation together overshoot). Fits standalone:
        // prd_validation is input-capped ≈ 10k. source: bound-full-state.ts.
        payload = {
            run_id: state.run_id,
            prd_validation: state.prd_validation,
        };
    }
    else if (format === "action") {
        // Narrow re-fetch for the last action with its prompts — the
        // recovery path a host follows when a start_pipeline/
        // submit_action_result envelope's __bounded.applied records
        // action.invocations[].prompt. Paged by whole invocations under
        // MAX_RESPONSE_CHARS: the unpaged refetch measured ~112k chars in the
        // 2026-10-10 audit (#125). The action is the one kept with the state,
        // in memory or in the run's file. A pending implementation question
        // can be upgraded to match the current gate policy. source: page-action-response.ts.
        if (isLegacyExecutionCheckpoint(state, found.run.action))
            return architectOsRequired();
        // zod applies the default over MCP; a direct handler call (tests,
        // in-process hosts) may omit the field.
        const page = pageLastAction(state.run_id, refreshImplementationGateQuestion(state, found.run.action), { invocation_offset: invocation_offset ?? 0, content_offset: content_offset ?? 0 });
        if ("error" in page) {
            return {
                content: [{ type: "text", text: JSON.stringify(page) }],
                isError: true,
            };
        }
        payload = page;
    }
    else {
        payload = envelope(state, null);
    }
    return {
        content: [
            { type: "text", text: JSON.stringify(payload, null, 2) },
        ],
    };
};
export function registerGetPipelineState(server) {
    return server.registerTool("get_pipeline_state", {
        description: "Read the current pipeline state by run_id. format:'summary' (default) returns " +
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
            "format:'implementation_review_v1' reads the operator-approved plan and its pinned Git comparison for review.",
        inputSchema: getPipelineStateInput(),
        annotations: { readOnlyHint: true },
        _meta: BOUNDED_RESULT,
    }, handleGetPipelineState);
}
//# sourceMappingURL=get-pipeline-state.js.map