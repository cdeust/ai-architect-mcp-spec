/**
 * A hosted Define driven through `step()` by a scripted host: the text of
 * each draft, and the raw reply of each judge. Every reply carries the
 * receipt of its route in a session of its own, and the host refuses, as
 * architect-os does, to run again a batch it already answered: judges by
 * their batch id, any other by its whole action.
 */
import { createHash } from "node:crypto";
import {
  claimIdsInJudgePrompt, makeCannedDispatcher, newPipelineState, step, type ActionResult, type NextAction, type PipelineState,
} from "../index.js";

export const drafter = { provider: "anthropic", model: "claude-sonnet-5-5" } as const;
export const reviewer = { provider: "anthropic", model: "claude-opus-5-5" } as const;
export const panel_reviewer = { provider: "anthropic", model: "claude-haiku-5-5" } as const;

export type Batch = Extract<NextAction, { kind: "spawn_subagents" }>;
export type Invocation = Batch["invocations"][number];
type BatchResult = Extract<ActionResult, { kind: "subagent_batch_result" }>;

export const JUDGES = "self_check_verify_";
export const DRAFT = "section_generate_";
const FEATURE = "Let clsx accept a Map anywhere it accepts an object, including inside arrays.";
const SHA = createHash("sha256").update(FEATURE).digest("hex");

export const DOCUMENT: Readonly<Record<string, string>> = {
  overview: "Clsx accepts a Map.",
  requirements: "- FR-001: Keep the validated commit.\n- FR-002: Stop before publication when asked.",
  acceptance_criteria: [
    "- AC-001: Verify the saved commit (FR-001).",
    "- AC-002: Stop with `--until ci` before any publication (FR-002).",
    "- AC-003: Report the stop on standard output (FR-002).",
  ].join("\n"),
  testing: "Replay AC-001, AC-002 and AC-003 against the same commit.",
};

export const pass = (claim_id: string) => ({ claim_id, verdict: "PASS", rationale: `Checked ${claim_id}.`, caveats: [] as string[], confidence: 0.9 });
/** The reply of a judge that passes every claim it is asked about. */
export const passing = ({ prompt }: Invocation) => JSON.stringify(claimIdsInJudgePrompt(prompt).map(pass));

export interface HostScript {
  readonly draft?: (section: string, state: PipelineState, prompt: string) => string | undefined;
  /** The raw reply of a judge invocation; `round` counts the judge batches of the run from 0. */
  readonly judge?: (invocation: Invocation, round: number, state: PipelineState) => string | undefined;
}

export function hostedState(planning: object = {}, request_size: "tiny" | "standard" = "tiny"): PipelineState {
  return newPipelineState({
    run_id: "run_hosted_judges", feature_description: FEATURE, prd_context: "feature", skip_preflight: true, request_size,
    planning_request: {
      step: "delivery", drafter, reviewer, panel_reviewer, verdict_cap: 1_000, planning_stage: "define",
      accepted_intent_v1: { source_sha256: SHA, feature_sha256: SHA }, ...planning,
    },
  });
}

let sessions = 0;
/** The host's reply to `action`: one text per invocation, on its route, in a session of its own. */
export function answer(action: Batch, text: (invocation: Invocation) => string | undefined): BatchResult {
  return {
    kind: "subagent_batch_result", batch_id: action.batch_id,
    responses: action.invocations.map((invocation) => {
      const raw_text = text(invocation);
      return {
        invocation_id: invocation.invocation_id, ...(raw_text !== undefined && { raw_text }),
        model_receipt: { ...invocation.model_route!, session_id: `hosted-session-${sessions++}` },
      };
    }),
  };
}

/** Drive `state` until it ends or `stop` holds for the pending action, which is then the last of `actions`. */
export function drive(state: PipelineState, script: HostScript = {}, stop: (action: NextAction) => boolean = () => false) {
  const canned = makeCannedDispatcher({ freeform_answer: "ok" });
  const clear = { status: "clear", citations: [] };
  const answered = new Set<string>();
  let round = 0;
  let out = step({ state });
  const actions: NextAction[] = [out.action];
  while (out.action.kind !== "done" && out.action.kind !== "failed" && !stop(out.action)) {
    if (actions.length > 300) throw new Error("The run did not reach its end");
    const { action } = out;
    let result = canned(action);
    if (action.kind === "spawn_subagents") {
      const key = action.batch_id.startsWith(JUDGES) ? action.batch_id : JSON.stringify(action);
      if (answered.has(key)) throw new Error(`Batch reissued: ${action.batch_id}`);
      answered.add(key);
      const texts = new Map((result as BatchResult).responses.map(({ invocation_id, raw_text }) => [invocation_id, raw_text]));
      const judged = action.batch_id.startsWith(JUDGES) ? round++ : 0;
      result = answer(action, (invocation) => {
        if (action.batch_id.startsWith(DRAFT)) {
          const section = action.batch_id.slice(DRAFT.length);
          return script.draft?.(section, out.state, invocation.prompt) ?? DOCUMENT[section] ?? texts.get(invocation.invocation_id);
        }
        if (action.batch_id.startsWith(JUDGES)) return script.judge ? script.judge(invocation, judged, out.state) : passing(invocation);
        if (action.batch_id.startsWith("self_check_scope_")) return JSON.stringify({ scope_creep: clear, missing_edge_case: clear });
        return texts.get(invocation.invocation_id);
      });
    }
    out = step({ state: out.state, result, dispatched: action });
    actions.push(out.action);
  }
  return { state: out.state, action: out.action, actions };
}

export const batches = (actions: readonly NextAction[], prefix: string): Batch[] =>
  actions.filter((action): action is Batch => action.kind === "spawn_subagents" && action.batch_id.startsWith(prefix));
export const isBatch = (prefix: string) => (action: NextAction) => batches([action], prefix).length > 0;
