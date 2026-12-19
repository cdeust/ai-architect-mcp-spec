/**
 * The operator's acceptance of a planning run's Define, before its Plan is
 * drafted (Anthropic's AI-native SDLC playbook, p. 15: "accepting the spec is
 * what starts the plan mode play").
 *
 * Once the Define of a planning run has passed its review, the run stops on
 * one fixed question (DEFINE_ACCEPTANCE_QUESTION). While it waits there, the
 * Define is readable (`define_handoff_v1`, define-handoff.ts) and no Plan
 * format is served. Only an answer to that pending question is read, and only
 * in its exact form: `selected: ["accept"]` or `selected: ["stop"]`, with no
 * words. `accept` records the digest of the Define the operator read
 * (`accepted_define.define_sha256`), and the Plan is drafted from that
 * Define; `stop` ends the run `failed` with DEFINE_DECLINED, and no Plan is
 * drafted. Any other answer leaves the question pending, unchanged, with a
 * named warning. After the acceptance, a Define that is not the accepted one
 * ends the run (DEFINE_CHANGED) and is never served (define-handoff.ts).
 */
import { isDeepStrictEqual } from "node:util";
import type { DefineHandoffV1 } from "@prd-gen/core";
import { defineEnvelopeText } from "./define-envelope.js";
import { fileSha256 } from "./verified-plan.js";
import type { ActionResult, AskUserAction, NextAction } from "./types/actions.js";
import type { PipelineState } from "./types/state.js";

export const DEFINE_ACCEPTANCE_QUESTION_ID = "define_acceptance";
export const ACCEPT_DEFINE = "accept";
export const STOP_DEFINE = "stop";

/** The one question of the pause: its bytes are the same for every run and every Define. */
export const DEFINE_ACCEPTANCE_QUESTION: AskUserAction = {
  kind: "ask_user",
  question_id: DEFINE_ACCEPTANCE_QUESTION_ID,
  header: "Accept the specification?",
  description: "The independent review passed this specification; read it with get_pipeline_state format " +
    "define_handoff_v1, then accept it to draft the Plan from it unchanged, or stop to end the run.",
  options: [
    { label: ACCEPT_DEFINE, description: "Draft the Plan from this specification" },
    { label: STOP_DEFINE, description: "End this run; the specification is not accepted" },
  ],
  multi_select: false,
};

/** The reason of the `failed` action that ends a run whose operator stopped on its Define. */
export const DEFINE_DECLINED = "define_declined";
/** The reason of the `failed` action that ends a run whose Define is no longer the one accepted. */
export const DEFINE_CHANGED = "define_changed_after_acceptance";
/** The warning of an answer that is neither exact option: the question stays pending, unchanged. */
export const DEFINE_ACCEPTANCE_UNREAD =
  `${DEFINE_ACCEPTANCE_QUESTION_ID}: the answer is not selected ["${ACCEPT_DEFINE}"] or ["${STOP_DEFINE}"] without words; the question is still pending.`;
/** Why a Plan format, or a Define of a planning run that was never accepted, is not served. */
export const DEFINE_NOT_ACCEPTED = {
  code: "define_not_accepted",
  message: "The operator has not accepted this Define: no Plan is drafted or served from it.",
} as const;

/**
 * The digest of a Define as the host stores it: SHA-256 of the UTF-8 bytes of
 * the `define_handoff_v1` text followed by LF, the `define_sha256` a reviewed
 * plan binds (verified-plan.ts).
 */
export function defineSha256(handoff: DefineHandoffV1): string {
  return fileSha256(defineEnvelopeText(handoff));
}

/** Whether `action` is the pending pause, byte for byte the question the run asked. */
export function awaitsDefineAcceptance(action: NextAction | null | undefined): boolean {
  return isDeepStrictEqual(action, DEFINE_ACCEPTANCE_QUESTION);
}

/** The option an answer chooses, read only in its exact form: one label, under the pause's id, with no words. */
function exactChoice(answer: Extract<ActionResult, { kind: "user_answer" }>): string | undefined {
  const [label, ...others] = answer.selected;
  return answer.question_id === DEFINE_ACCEPTANCE_QUESTION_ID && others.length === 0 && !answer.freeform
    ? label : undefined;
}

/** What the gate returns instead of drafting the Plan. */
export interface Held {
  readonly state: PipelineState;
  readonly action: NextAction;
  readonly warning?: string;
}

/** The gate holds the run, or, the Define accepted, goes on to the Plan with `state`. */
export type AcceptanceStep = Held | { readonly state: PipelineState; readonly action?: undefined };

/** The run ends on `reason`: nothing is read or drafted after it. */
function ended(state: PipelineState, reason: string): Held {
  return {
    state: { ...state, current_step: "complete" },
    action: { kind: "failed", step: "implementation_gate", reason },
  };
}

/**
 * Hold a passed Define of a planning run until the operator accepts it, and
 * let through only the Define accepted.
 *
 * precondition:  `handoff` is the run's verified Define (projectVerifiedDefine)
 *                and the run has a planning request.
 * postcondition: for an accepted run, the state unchanged and no action, so
 *                the Plan is drafted, when `handoff` is the Define accepted,
 *                and the end of the run with DEFINE_CHANGED otherwise; for a
 *                run that accepted nothing, the pause, its answer read only
 *                when `dispatched` is the pause: `accept` records the
 *                Define's digest and returns no action, `stop` ends the run
 *                with DEFINE_DECLINED, anything else asks again.
 */
export function holdForAcceptance(state: PipelineState, handoff: DefineHandoffV1,
  result: ActionResult | undefined, dispatched: NextAction | null | undefined): AcceptanceStep {
  const define_sha256 = defineSha256(handoff);
  if (state.accepted_define) return state.accepted_define.define_sha256 === define_sha256 ? { state } : endOnChangedDefine(state);
  if (result?.kind !== "user_answer" || !awaitsDefineAcceptance(dispatched)) {
    return { state, action: DEFINE_ACCEPTANCE_QUESTION };
  }
  const choice = exactChoice(result);
  if (choice === ACCEPT_DEFINE) return { state: { ...state, accepted_define: { define_sha256 } } };
  if (choice === STOP_DEFINE) return ended(state, DEFINE_DECLINED);
  return { state, action: DEFINE_ACCEPTANCE_QUESTION, warning: DEFINE_ACCEPTANCE_UNREAD };
}

/**
 * The end of an accepted run whose Define is not the one accepted: a Define
 * that no longer projects, or another Define.
 */
export function endOnChangedDefine(state: PipelineState): Held {
  return ended(state, DEFINE_CHANGED);
}
