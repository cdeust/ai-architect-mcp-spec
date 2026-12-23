/**
 * Response bounding for `submit_action_result` / `start_pipeline` envelopes
 * that carry a `spawn_subagents` action (Phase 1e).
 *
 * THE BUG THIS FIXES
 * -------------------
 * self_check's judge-verification batch can spawn dozens of judge subagents
 * in one `spawn_subagents` action, each carrying a multi-KB prompt (built by
 * `buildJudgePrompt` — full section content + claim + judge instructions). A
 * batch of 89 invocations at ~37K chars each measured a 3.5MB serialized
 * envelope — 35x the Claude Code 100,000-char MCP response budget
 * (MAX_RESPONSE_CHARS, `@prd-gen/orchestration` bounded-io.ts) that
 * `get_pipeline_state format:"full"` already respects via
 * `boundFullStateResponse`. `envelope()` in pipeline-tools.ts (the shared
 * response builder for `start_pipeline` and `submit_action_result`) had NO
 * equivalent bound — the host had to grep a spilled file to recover the
 * batch.
 * source: e2e run_mrlqa0aj_u2rh15 (2026-07-15) — measured 3.5MB response.
 *
 * THE FIX
 * -------
 * Mirror `bound-full-state.ts`'s degrade-observably pattern at the ENVELOPE
 * boundary. When the response would exceed MAX_RESPONSE_CHARS and the action
 * is `spawn_subagents`, the envelope keeps every invocation (with its
 * `invocation_id`, `subagent_type`, `description` and `isolation`) and the
 * whole prompts of the longest prefix of invocations that fits the budget.
 * The prompt of every later invocation is replaced by an `OmittedStub`, and
 * the shed is recorded in the top-level `__bounded` marker (present on EVERY
 * envelope, empty `applied` when no degradation occurred — same invariant
 * `boundFullStateResponse` establishes). The record's `next_offset` is the
 * index of the first stub: the host reads the missing prompts with
 * `get_pipeline_state(run_id, format:"action", invocation_offset: next_offset)`,
 * served from an in-memory per-run cache that pipeline-tools.ts updates on
 * every start_pipeline/submit_action_result call BEFORE bounding is applied —
 * no silent truncation, no filesystem spooling required. That refetch is
 * itself paged under MAX_RESPONSE_CHARS by whole invocations
 * (page-action-response.ts, #125).
 *
 * Until #125 the prompts were shed all together, and the host read every one
 * of them back: three calls to hold the prompts of 3 invocations of 37,000
 * chars (the ~112k batch of the 2026-10-10 audit), where the first two fit in
 * the envelope (measured 2026-11-13 on main @ efd9e2e).
 *
 * What is kept is always a prefix, never an arbitrary subset, and a prompt is
 * never cut: a prompt in the envelope is either the string the pipeline
 * built or a stub that says, in place, where to read it. A host that reads
 * the whole batch back from offset 0 gets it, as before.
 *
 * THE SIZES ARE THOSE OF THE SHIPPED RESPONSE
 * -------------------------------------------
 * `final_chars` is the serialized size of the response as shipped,
 * `__bounded` included, and that size is what is compared with the budget.
 * The comparison used to be made on the payload without its marker, which
 * was added afterwards: a 99,904-char payload shipped as 100,027 chars with
 * an empty `applied` (measured 2026-11-13 on main @ efd9e2e).
 */

import { MAX_RESPONSE_CHARS, isReplaced, leftOut } from "@prd-gen/orchestration";
import type { Degradation, OmittedStub } from "./bound-full-state.js";
import { largestFittingCount, selfMeasuredChars } from "./fit-page.js";
import { isWriteFileAction, type WriteFileAction } from "./page-action-response.js";

export interface EnvelopePayload {
  readonly run_id: string;
  readonly current_step: string;
  readonly messages: unknown;
  /**
   * `unknown` — mirrors envelope()'s own `action: unknown` parameter
   * (pipeline-tools.ts). Callers pass either a NextAction or a raw
   * HandlerAction (get_pipeline_state's format:"summary" path passes
   * `null`); narrowed internally via a runtime shape check, never trusted
   * by static type alone.
   */
  readonly action: unknown;
  readonly state_summary: unknown;
}

/**
 * The record of what an envelope shed of its action: the prompts of a
 * `spawn_subagents` batch (`action.invocations[].prompt`), the content of
 * a `write_file` (`action.content`), or any other action (`action`).
 */
export interface ActionOmission extends Degradation {
  /**
   * Where the format:"action" refetch resumes: for prompts, the index of the
   * first invocation whose prompt is a stub (`invocation_offset`), 0 when no
   * prompt could be kept; for a content, always 0 (`content_offset`), the
   * content being shed whole.
   */
  readonly next_offset: number;
}

export interface BoundedEnvelope extends EnvelopePayload {
  readonly __bounded: {
    /** Serialized size of the payload before bounding, without `__bounded`. */
    readonly original_chars: number;
    /** Serialized size of this response, `__bounded` included. */
    readonly final_chars: number;
    readonly budget_chars: number;
    readonly applied: ReadonlyArray<Degradation | ActionOmission>;
  };
}

/**
 * Measure the payload the way the host will — `JSON.stringify(payload, null, 2)`
 * is the exact wire format pipeline-tools.ts ships (see envelope() callers).
 */
function wireChars(value: unknown): number {
  return JSON.stringify(value, null, 2).length;
}

/**
 * postcondition: `payload` with its `__bounded` marker, whose `final_chars`
 *                is the serialized size of the returned object itself.
 */
function sealed(
  payload: EnvelopePayload,
  originalChars: number,
  applied: ReadonlyArray<Degradation | ActionOmission>,
  budgetChars: number,
): BoundedEnvelope {
  const marker = {
    original_chars: originalChars,
    final_chars: 0,
    budget_chars: budgetChars,
    applied,
  };
  // final_chars is part of the payload it measures: the response is
  // serialized once with a 0 placeholder, and the shipped size follows.
  const finalChars = selfMeasuredChars(wireChars({ ...payload, __bounded: marker }));
  return { ...payload, __bounded: { ...marker, final_chars: finalChars } };
}

type SpawnAction = { kind: "spawn_subagents"; invocations: Array<Record<string, unknown>> } & Record<
  string,
  unknown
>;

function isSpawnAction(action: unknown): action is SpawnAction {
  if (action === null || typeof action !== "object") return false;
  const a = action as { kind?: unknown; invocations?: unknown };
  return a.kind === "spawn_subagents" && Array.isArray(a.invocations);
}

function stubFor(chars: number, nextOffset: number): OmittedStub {
  return {
    omitted: true,
    chars,
    hint:
      `re-fetch via get_pipeline_state(run_id, format:"action", invocation_offset: ${nextOffset}) — ` +
      `the invocations from that offset with their prompts, paged under the response budget: ` +
      `follow __page.next_offset as invocation_offset until it is null; an invocation over the budget by itself comes whole, ` +
      `or by pages of its text with text_offset: 0`,
  };
}

/**
 * The envelope of a `write_file` whose content is shed whole: a file is
 * written once it is whole, so the host reads its content back in pages
 * from offset 0 and appends them. The verification report has no bound of
 * its own (every finding of every review is kept), so its write action
 * outgrew one response (Codex review of #435: three Plan review attempts of
 * 39,000-char findings made a 117,516-char section).
 */
function withContentShed(payload: EnvelopePayload, action: WriteFileAction, seal: Seal): BoundedEnvelope {
  // `chars` is the size the content took in this response, JSON-escaped,
  // like every stub's; the pages count the content itself, in UTF-16 code
  // units (`__page.total`), so the two differ when the content has quotes,
  // backslashes or control characters.
  const chars = wireChars(action.content);
  const stub: OmittedStub = {
    omitted: true,
    chars,
    hint:
      `re-fetch via get_pipeline_state(run_id, format:"action", content_offset: 0) — the file's content in slices, ` +
      `paged under the response budget: append each page's action.content and follow __page.next_offset as ` +
      `content_offset until it is null (restart from 0 if __page.action_sha256 changes), check the SHA-256 of ` +
      `the UTF-8 bytes against action.content_sha256, then write the whole content`,
  };
  const omission: ActionOmission = { field: "action.content", kind: "omitted", reclaimed_chars: chars, next_offset: 0 };
  return seal({ ...payload, action: { ...action, content: stub } }, [omission]);
}

/**
 * The envelope of any other action, shed whole: a question that quotes every
 * finding of a review, a report that names every claim, a batch of hundreds
 * of invocations whose names alone fill a response. Its kind stays, so the
 * host knows what it is reading. The larger envelope is kept when the
 * overshoot is not the action's.
 */
function withActionShed(payload: EnvelopePayload, whole: BoundedEnvelope, seal: Seal): BoundedEnvelope {
  const chars = wireChars(payload.action);
  const stub: OmittedStub & { readonly kind: unknown } = {
    kind: (payload.action as { kind?: unknown } | null)?.kind,
    omitted: true,
    chars,
    hint:
      `re-fetch via get_pipeline_state(run_id, format:"action"), which serves it whole, a batch by pages of whole invocations ` +
      `(follow __page.next_offset as invocation_offset until it is null); with text_offset: 0, by pages of its text`,
  };
  const shed = seal({ ...payload, action: stub }, [{ field: "action", kind: "omitted", reclaimed_chars: chars, next_offset: 0 }]);
  return isReplaced({ stays: false, longer: whole.__bounded.final_chars > shed.__bounded.final_chars }) ? shed : whole;
}

/** `sealed`, with the sizes of one response already bound. */
type Seal = (
  payload: EnvelopePayload,
  applied: ReadonlyArray<Degradation | ActionOmission>,
) => BoundedEnvelope;

/** An oversized batch, with what the search needs about each prompt. */
interface Batch {
  readonly payload: EnvelopePayload;
  readonly action: SpawnAction;
  /**
   * Serialized size of each invocation's prompt, 0 when there is nothing to
   * shed (not a string, or empty). Measured once: every probe of the search
   * sheds a different tail of the same prompts, and measuring them again on
   * each probe serialized 5.03 times the payload in one call (3.3 MB batch of
   * 89 prompts, measured 2026-11-13; review of #233).
   */
  readonly promptChars: readonly number[];
}

function batchOf(payload: EnvelopePayload, action: SpawnAction): Batch {
  const promptChars = action.invocations.map((inv) =>
    typeof inv.prompt === "string" && inv.prompt.length > 0 ? wireChars(inv.prompt) : 0,
  );
  return { payload, action, promptChars };
}

/**
 * What a stub takes in place of a prompt. JSON.stringify indents each line of
 * it four levels deeper than `wireChars` measures it alone: action,
 * invocations, the invocation, prompt.
 */
function stubChars(stub: OmittedStub): number {
  const text = JSON.stringify(stub, null, 2);
  return text.length + (text.split("\n").length - 1) * 4 * 2;
}

/**
 * precondition:  0 <= kept.
 * postcondition: the envelope whose invocations [0, kept) are unchanged and
 *                whose later invocations carry a stub in place of a prompt
 *                longer than that stub (a shorter one stays: replacing it
 *                would make the response larger). When no later invocation
 *                has such a prompt it sheds nothing, and is longer than the
 *                whole envelope by what it says of the omission.
 */
function withPromptsKept(batch: Batch, kept: number, seal: Seal): BoundedEnvelope {
  const { payload, action, promptChars } = batch;
  let reclaimed = 0;
  const invocations = action.invocations.map((inv, index) => {
    const chars = promptChars[index];
    const stub = stubFor(chars, kept);
    if (!isReplaced({ stays: index < kept, longer: chars > stubChars(stub) })) return inv;
    reclaimed += chars;
    return { ...inv, prompt: stub };
  });
  const omission: ActionOmission = {
    field: "action.invocations[].prompt",
    kind: "omitted",
    reclaimed_chars: reclaimed,
    next_offset: kept,
  };
  return seal({ ...payload, action: { ...action, invocations } }, [omission]);
}

/**
 * precondition:  `payload` is the envelope object about to be returned to
 *                the host over MCP — NOT YET serialized; `budgetChars` is the
 *                response budget, the server's declared MAX_RESPONSE_CHARS
 *                unless a caller states another (the tests sweep prefixes at
 *                a smaller one: the search compares sizes with the budget
 *                and nothing else).
 * postcondition: `__bounded.final_chars` is the serialized size of the
 *                result. It is `<= budgetChars` whenever the payload fits
 *                with its marker (returned unchanged, `applied` empty), or
 *                the action is `spawn_subagents` and the envelope fits once
 *                every prompt longer than its stub is a stub. In that second
 *                case the prompts of the invocations [0, next_offset) are the
 *                payload's own, every later prompt longer than its stub is
 *                one, and `next_offset` is the largest such prefix that fits.
 *                The full action stays recoverable via
 *                `get_pipeline_state(run_id, format:"action")`, paged by
 *                `invocation_offset`.
 *                A `write_file` over budget has its content shed whole
 *                (field `action.content`, `next_offset` 0), read back by
 *                `content_offset` pages of format:"action". As for prompts,
 *                the content is shed even when the envelope stays over
 *                budget without it (the overshoot then comes from the
 *                messages or the state summary, and stays visible in
 *                `final_chars`): the response is smaller, and the content
 *                is read back whole from the pages, never cut with the
 *                rest of an oversized response.
 *                Any other action, and a batch of so many invocations that
 *                its stubs alone are over the budget, is shed whole (field
 *                `action`), its kind kept, when that makes the response
 *                smaller. Otherwise the overshoot is NOT hidden:
 *                `final_chars > budget_chars`. It is then that of the
 *                messages or of the state summary.
 */
export function boundEnvelopeResponse(
  payload: EnvelopePayload,
  budgetChars: number = MAX_RESPONSE_CHARS,
): BoundedEnvelope {
  const originalChars = wireChars(payload);
  const seal: Seal = (p, applied) => sealed(p, originalChars, applied, budgetChars);
  const whole = seal(payload, []);
  const { action } = payload;
  const fits = whole.__bounded.final_chars <= budgetChars;
  const file = isWriteFileAction(action) && action.content.length > 0 ? action : undefined;
  // The prompts of a batch are measured only when it is too long with them.
  const batch = !fits && isSpawnAction(action) ? batchOf(payload, action) : undefined;
  const withKept = (kept: number) => (batch ? withPromptsKept(batch, kept, seal) : whole);
  const sizeOf = (kept: number) => withKept(kept).__bounded.final_chars;
  const fitsWith = (kept: number) => sizeOf(kept) <= budgetChars;
  switch (leftOut({
    fits,
    isFile: file !== undefined,
    // Stryker disable next-line ConditionalExpression: equivalent: any other action too long to fit does not fit bare either.
    isBatch: batch !== undefined,
    fitsBare: fitsWith(0),
    fitsWithOne: fitsWith(1),
  })) {
    case "nothing": return whole;
    case "content": return withContentShed(payload, file!, seal);
    case "action": return withActionShed(payload, whole, seal);
    case "prompts": return withKept(0);
    case "later_prompts": return withKept(largestFittingCount(sizeOf, batch!.action.invocations.length, budgetChars));
  }
}
