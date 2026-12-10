/**
 * The host of a planning run as architect-os drives it: its routes, the
 * start it sends (architect-os tools/define/src/application/drive-spec.ts:243-253)
 * and a host that answers every model action in a session of its own, from
 * the recorded delivery-command fixture and the canned dispatcher.
 */
import { contentSha256, makeCannedDispatcher, type ActionResult, type NextAction } from "@prd-gen/orchestration";
import fixture from "./define-delivery-command.json";

// architect-os specPlanningConfig also requires distinct providers (spec-pipeline.ts:94-99): these routes meet both rules.
export const drafter = { provider: "openai", model: "gpt-6.2-sol" } as const;
export const reviewer = { provider: "anthropic", model: "claude-opus-5-5" } as const;
export const panel = { provider: "google", model: "gemini-3-pro" } as const;
export const routeEnv = ({ provider, model }: { provider: string; model: string }) => `${provider}/${model}`;
export const PLAN_STEP = "delivery";

/** The operator's verdict bound for the self-check of a planning run. */
export const PLANNING_VERDICT_CAP = 30;

/** The routes and the verdict bound as architect-os gives them to the server (prd-gen.ts). */
export const PLANNING_ENV = {
  PRD_GEN_PLAN_DRAFTER: routeEnv(drafter),
  PRD_GEN_PLAN_REVIEWER: routeEnv(reviewer),
  PRD_GEN_PLAN_VERDICT_CAP: String(PLANNING_VERDICT_CAP),
};

/** The start architect-os sends, Cortex off. */
export const PLANNING_START = {
  feature_description: fixture.request.feature_description,
  plan_step: PLAN_STEP,
  prd_context: fixture.request.prd_context,
  request_size: fixture.request.request_size,
  cortex_enabled: false,
};

type Batch = Extract<NextAction, { kind: "spawn_subagents" }>;

/** The data of a Plan action's prompt: the JSON after the instructions (reviewed-plan.ts planAction). */
function promptData(prompt: string) {
  return JSON.parse(prompt.slice(prompt.indexOf("\n\n") + 2)) as {
    define: { acceptance: Array<{ id: string }> };
    plan?: { plan_sha256: string };
  };
}

/**
 * A host that answers every model in a session of its own, and the operator
 * from the fixture. `named` is what its drafter adds to each proposal after
 * acceptance_ids (the files and the risks); nothing by default, as a drafter
 * of before those fields.
 */
export function makePlanningHost(named: { files?: string[]; risks?: string[] } = {}): (action: NextAction) => ActionResult {
  const drafts: Readonly<Record<string, string>> = fixture.drafts;
  const canned = makeCannedDispatcher({
    fake_section_draft: (section) => section === "testing"
      ? "Replay AC-001 with a failed check, AC-002 with a CI-only stop, and AC-003 with an already published ref whose ruleset failed."
      : drafts[section]!,
  });
  let answered = 0;
  const reply = (batch: Batch, text: (invocation: { invocation_id: string; prompt: string }) => string) => ({
    kind: "subagent_batch_result" as const,
    batch_id: batch.batch_id,
    responses: batch.invocations.map((invocation) => ({
      invocation_id: invocation.invocation_id,
      raw_text: text(invocation),
      model_receipt: { ...invocation.model_route!, session_id: "session-" + invocation.model_route!.model },
    })),
  });
  return (action) => {
    if (action.kind === "ask_user" && action.question_id === "clarification_answer") {
      const turn = fixture.clarifications[answered++];
      if (!turn) throw new Error("Unrecorded question " + action.question_id);
      return { kind: "user_answer", question_id: action.question_id, selected: [], freeform: turn.answer };
    }
    if (action.kind === "write_file") {
      return { kind: "file_written", path: action.path, bytes: Buffer.byteLength(action.content), content_sha256: contentSha256(action.content) };
    }
    if (action.kind !== "spawn_subagents") {
      const answer = canned(action);
      if (!answer) throw new Error("Unexpected action " + action.kind);
      return answer;
    }
    if (action.batch_id.startsWith("clarification_compose_")) {
      const turn = fixture.clarifications[answered];
      return reply(action, () => JSON.stringify({ question: turn!.question, options: null }));
    }
    if (action.batch_id.startsWith("self_check_scope_coverage_")) {
      const clear = { status: "clear", citations: [] };
      return reply(action, () => JSON.stringify({ scope_creep: clear, missing_edge_case: clear }));
    }
    if (action.batch_id.startsWith("spec_plan_draft_")) {
      return reply(action, ({ prompt }) => JSON.stringify({
        step: PLAN_STEP, objective: "Deliver the verified commit.", verification: "Replay each acceptance criterion.",
        acceptance_ids: promptData(prompt).define.acceptance.map(({ id }) => id), ...named,
      }));
    }
    if (action.batch_id.startsWith("spec_plan_review_")) {
      return reply(action, ({ prompt }) => JSON.stringify({ plan_sha256: promptData(prompt).plan!.plan_sha256, status: "clear", findings: [] }));
    }
    const cannedResult = canned(action);
    if (cannedResult?.kind !== "subagent_batch_result") throw new Error("Unhandled model action " + action.batch_id);
    const texts = new Map(cannedResult.responses.map((response) => [response.invocation_id, response.raw_text ?? ""]));
    return reply(action, ({ invocation_id }) => texts.get(invocation_id)!);
  };
}
