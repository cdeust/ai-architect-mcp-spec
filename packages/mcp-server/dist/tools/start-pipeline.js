import { z } from "zod";
import { DefineGroundingSchema, readReviewedDefine, ReviewedDefineFilesSchema, admission, observations } from "@prd-gen/orchestration";
import { ImpactEvidenceInputSchema, projectImpact, PolicySkillsSchema, AcceptedIntentV1Schema, contentSha256, newPipelineState, plansArchitectureClaims, step, PlanStepNameSchema, PlanningRequestSchema } from "@prd-gen/orchestration";
import { PRDContextSchema, RequestSizeSchema, REQUEST_SIZE_CONFIGS, REQUEST_SIZE_DEFAULT } from "@prd-gen/core";
import { drainEvidenceQueues } from "../evidence-drain.js";
import { withRetryPolicy } from "../retry-policy-wiring.js";
import { BOUNDED_RESULT } from "../bounded-result.js";
import { boundEnvelopeResponse } from "../bound-envelope-action.js";
import { runLimit, runs, generateRunId, envelope, planRefusal } from "../pipeline-runs.js";
/**
 * postcondition: one sentence per size that changes a run, built from
 *                REQUEST_SIZE_CONFIGS so that the description a host reads
 *                cannot give other numbers than the ones the run uses.
 */
function describeRequestSizes() {
    const sentences = RequestSizeSchema.options.flatMap((size) => {
        const { displayName, plan } = REQUEST_SIZE_CONFIGS[size];
        if (plan === null)
            return [];
        const { sections, clarificationRange, notFor } = plan;
        // Stryker disable next-line StringLiteral: equivalent: one kind is exempt today, so the separator joins nothing
        const exempt = notFor.join(", ");
        return [
            `'${size}' (${displayName}) is the fast path for a small, self-contained change: ${sections.length} sections (${sections.join(", ")}) and ${clarificationRange[0]} to ${clarificationRange[1]} clarification rounds as a rule, in place of those of the kind. It is not for: ${exempt}, which keeps the rounds and sections of its kind.`,
        ];
    });
    // Stryker disable next-line StringLiteral: equivalent: one size has a plan today, so the separator joins nothing
    return sentences.join(" ");
}
const startPipelineInput = () => ({
    reviewed_define_v1: ReviewedDefineFilesSchema.optional()
        .describe("Start Plan alone from the host-accepted Define. Supply both exact compact JSON files with terminal LF, plan_step and accepted_intent_v1. The host verifies the Git merge."),
    define_grounding_v1: DefineGroundingSchema.optional()
        .describe("For plan_step only, with or without planning_stage: host-supplied Codebase graph counts, exact matches, cited paths and unresolved references at the selected commit. A run started with reviewed_define_v1 takes none: the receipt of its Define carries their digest."),
    planning_stage: z.literal("define").optional()
        .describe("Run Define alone from a complete accepted_intent_v1 with plan_step and prd_context. Ends after independent review without asking questions or drafting a Plan."),
    impact_evidence_v1: ImpactEvidenceInputSchema.optional()
        .describe("Planning-only, supplied Codebase observations and separately expected snapshot; never an authority."),
    policy_skills: PolicySkillsSchema.optional()
        .describe("For plan_step only: ordered repository policy data supplied by the caller, not verified by Spec against Git."),
    accepted_intent_v1: AcceptedIntentV1Schema.optional()
        .describe("For plan_step only: host attestation of the accepted source revision and exact UTF-8 feature_description. No raw draft or path."),
    feature_description: z
        .string()
        .describe("What the PRD is about — passed to all prompts"),
    plan_step: PlanStepNameSchema.optional()
        .describe("Draft a plan for the named architect-os Step and have it reviewed independently. The drafting and reviewing routes are the server's PRD_GEN_PLAN_DRAFTER and PRD_GEN_PLAN_REVIEWER (provider/model). Takes no codebase_path."),
    cortex_enabled: z.boolean().optional()
        .describe("Whether the run calls Cortex (probe, memory recall, remember). A run started with plan_step never calls Cortex and takes only false; any other run takes only true. Omitted, it follows the kind of run."),
    semantic_review: z.boolean().optional()
        .describe("Request one additional host judge for scope and declared edge-case coverage. Define requires a clear result for both checks."),
    codebase_path: z
        .string()
        .optional()
        .describe("Absolute path to the codebase. Triggers index_codebase via ai-architect-mcp-codebase."),
    skip_preflight: z
        .boolean()
        .optional()
        .describe("If true, skip the preflight step that probes Cortex (and ai-architect when codebase_path is set). Default false. Use only when you accept degraded section generation without persistent memory recall."),
    prd_context: PRDContextSchema
        .optional()
        .describe("The kind of PRD the request calls for, declared by the host, which has the whole conversation where the server has only feature_description. Omit it and the server reads the kind from the words of feature_description, or asks the user. get_prd_context_info gives the clarification range and the section count of a kind."),
    request_size: RequestSizeSchema
        .optional()
        .describe(`The size of the request, declared by the host: the server never reads a size from feature_description. ${describeRequestSizes()} Declare prd_context with it: the exemption holds for a kind the run knows, and a kind read from the words of feature_description can miss an incident. Omit it for a request of ordinary size.`),
});
/**
 * The operator's limit on the runs in progress (pipeline-runs.ts): past it a
 * new run is refused by name, and can be asked again. No queue: a tool call
 * is one request and one response, so a queue would hold the connection.
 *
 * postcondition: the refusal, or undefined when a run may start.
 */
function capacityRefusal() {
    const limit = runLimit();
    const in_flight = runs.inFlightCount();
    const admitted = admission({ limited: limit !== undefined, isNumber: limit !== null, hasRoom: in_flight < (limit ?? 0) });
    if (admitted === "starts")
        return undefined;
    const refusal = (body) => ({
        content: [{ type: "text", text: JSON.stringify(body, null, 2) }], isError: true,
    });
    if (admitted === "run_limit_invalid") {
        return refusal({
            error: admitted,
            message: "PRD_MAX_CONCURRENT_RUNS must be a positive whole number, or be left unset for no limit.",
            retryable: false,
        });
    }
    return refusal({
        error: admitted,
        message: `pipeline run capacity reached: ${in_flight}/${limit} runs in flight, the limit the operator set. ` +
            "Retry after an in-flight run completes (current_step:'complete') or has been idle for 30 minutes, " +
            "or raise PRD_MAX_CONCURRENT_RUNS.",
        in_flight,
        max_concurrent_runs: limit,
        retryable: true,
    });
}
const handleStartPipeline = async ({ feature_description, codebase_path, skip_preflight, prd_context, request_size, semantic_review, planning_stage, reviewed_define_v1, plan_step, cortex_enabled, accepted_intent_v1, policy_skills, impact_evidence_v1, define_grounding_v1, }) => {
    const atCapacity = capacityRefusal();
    if (atCapacity)
        return atCapacity;
    // A planning run talks to its host alone (runner.ts): no codebase, no Cortex.
    const planningRun = plan_step !== undefined;
    const observed = observations({
        given: define_grounding_v1 !== undefined, planning: planningRun, reviewed: reviewed_define_v1 !== undefined,
    });
    if (observed !== "absent" && observed !== "read")
        return planRefusal(observed);
    if (planning_stage && (!accepted_intent_v1 || !prd_context || !feature_description.trim())) {
        return planRefusal("plan_stage_incomplete");
    }
    if (impact_evidence_v1 && (!planningRun || !projectImpact(impact_evidence_v1))) {
        return { isError: true, content: [{ type: "text", text: JSON.stringify({
                        error: { code: "plan_impact_not_applicable", message: "Impact evidence requires a planning run with the matching fresh snapshot and scope." },
                    }) }] };
    }
    if (policy_skills && !planningRun)
        return planRefusal("plan_policy_requires_step");
    if (accepted_intent_v1 && (!planningRun || accepted_intent_v1.feature_sha256 !== contentSha256(feature_description))) {
        return planRefusal("plan_intent_mismatch");
    }
    if (cortex_enabled === planningRun)
        return planRefusal("cortex_mode_unsupported");
    if (planningRun && codebase_path !== undefined)
        return planRefusal("plan_external_codebase_unsupported");
    const planning = planningRun ? configuredPlanRoutes(plan_step) : undefined;
    if (planning === null)
        return planRefusal("plan_models_unavailable");
    // The second judge of an architecture claim is known to be needed from the plan alone: refuse before any model call.
    if (!reviewed_define_v1 && planning && !planning.panel_reviewer && plansArchitectureClaims(prd_context ?? null, request_size ?? REQUEST_SIZE_DEFAULT)) {
        return planRefusal("plan_panel_route_required");
    }
    const planning_request = planning && { ...planning, ...(planning_stage && { planning_stage }),
        ...(accepted_intent_v1 && { accepted_intent_v1 }), ...(policy_skills && { policy_skills }),
        ...(impact_evidence_v1 && { impact_evidence_v1 }), ...(define_grounding_v1 && { define_grounding_v1 }),
        ...(reviewed_define_v1 && { reviewed_define_v1 }) };
    if (reviewed_define_v1 && (!planning_request || !feature_description.trim() || !readReviewedDefine(planning_request))) {
        return planRefusal("plan_define_mismatch");
    }
    const run_id = generateRunId();
    const reviewModel = process.env.PRD_GEN_SEMANTIC_REVIEW_MODEL?.trim() || undefined;
    const initial = newPipelineState({
        run_id,
        feature_description,
        codebase_path: codebase_path ?? null,
        skip_preflight: skip_preflight ?? false,
        prd_context: prd_context ?? null,
        request_size: request_size ?? REQUEST_SIZE_DEFAULT,
        semantic_review: semantic_review || Boolean(reviewModel),
        semantic_review_model: reviewModel,
        planning_request,
    });
    const initialWithPolicy = withRetryPolicy(initial);
    const { state, action, messages } = step({ state: initialWithPolicy });
    // Drain BEFORE persist — same invariant as submit_action_result.
    // The first step is currently `banner` which produces no
    // strategy_executions, but the invariant "every persisted state has
    // an empty queue" must hold at every storage boundary or the queue
    // grows silently when future handlers move toward the entry point
    // (cross-audit feynman CRIT-1 + dijkstra H2, Phase 4 wiring, 2026-04).
    const drained = drainEvidenceQueues(state);
    // The state, with the UNBOUNDED action: kept before boundEnvelopeResponse
    // potentially sheds its prompts. source: bound-envelope-action.ts.
    runs.keep(drained, action);
    return {
        content: [
            {
                type: "text",
                text: JSON.stringify(boundEnvelopeResponse(envelope(drained, action, messages)), null, 2),
            },
        ],
    };
};
/** One route from the server's environment, `provider/model`, for PlanningRequestSchema to check; null, which it refuses, otherwise. */
function trustedPlanRoute(value) {
    if (value === undefined)
        return null;
    const [provider, model, ...extra] = value.split("/");
    return extra.length === 0 ? { provider, model } : null;
}
/**
 * The verdicts the operator pays for, from the server's environment: none set
 * (absent or empty) means that every claim is judged. A positive whole number
 * in decimal bounds them; null, which PlanningRequestSchema refuses, otherwise.
 */
function trustedVerdictCap(value) {
    if (value === undefined || value === "")
        return undefined;
    return /^[1-9][0-9]*$/.test(value) ? Number(value) : null;
}
/**
 * The planning request for `step` under the routes, and the verdict bound
 * when there is one (PRD_GEN_PLAN_VERDICT_CAP), the operator configured
 * in the server's environment (never from the tool's caller); null when they
 * are missing, malformed or not independent (PlanningRequestSchema).
 */
function configuredPlanRoutes(step) {
    const panel = process.env.PRD_GEN_PLAN_PANEL_REVIEWER;
    const parsed = PlanningRequestSchema.safeParse({
        step,
        drafter: trustedPlanRoute(process.env.PRD_GEN_PLAN_DRAFTER),
        reviewer: trustedPlanRoute(process.env.PRD_GEN_PLAN_REVIEWER),
        verdict_cap: trustedVerdictCap(process.env.PRD_GEN_PLAN_VERDICT_CAP),
        ...(panel !== undefined ? { panel_reviewer: trustedPlanRoute(panel) } : {}),
    });
    return parsed.success ? parsed.data : null;
}
export function registerStartPipeline(server) {
    return server.registerTool("start_pipeline", {
        description: "Initialize a new PRD pipeline run. Returns run_id and the first NextAction the host must execute.",
        inputSchema: startPipelineInput(),
        annotations: { destructiveHint: true },
        _meta: BOUNDED_RESULT,
    }, handleStartPipeline);
}
//# sourceMappingURL=start-pipeline.js.map