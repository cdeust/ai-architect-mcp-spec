/**
 * Response bounding for `get_pipeline_state(run_id, format:"action")` (#125).
 *
 * THE BUG THIS FIXES
 * -------------------
 * `boundEnvelopeResponse` sheds the `spawn_subagents` prompts that do not fit
 * from an oversized `start_pipeline` / `submit_action_result` envelope and
 * points the host at `get_pipeline_state(run_id, format:"action")` to recover
 * them (when this was written it shed every prompt of the batch). That
 * recovery path returned the whole unbounded action in one response, so a
 * judge batch whose envelope overshot the 100,000-char budget overshot it
 * again on the refetch: the 2026-10-10 audit of v0.8.0 measured about 112k
 * characters on that path, above the budget the server itself declares in
 * `__bounded.budget_chars`.
 *
 * THE FIX
 * -------
 * The refetch is paged by invocation. Each page carries the action with a
 * contiguous slice of `invocations`, starting at `invocation_offset`: the
 * longest slice whose serialized response stays within MAX_RESPONSE_CHARS.
 * The host refetches when the normal envelope's `__bounded.applied` records
 * `action.invocations[].prompt`: the prompts from that record's `next_offset`
 * on arrive as `omitted` stubs, and `next_offset` is the `invocation_offset`
 * to read them from. `__bounded` itself is present on every envelope.
 * Prompts are never cut: a host needs each prompt whole, so the unit of a page
 * is one invocation. A `__page` marker states where the slice sits in the
 * batch (`offset`, `count`, `total`, `next_offset`) and its measured size; the
 * host follows `next_offset` until it is `null`, then dispatches the batch.
 *
 * A page overshoots only when a single invocation, with the envelope around
 * it, does not fit: a long document read by one reviewer. It is returned
 * whole (cutting it would hand the judge a corrupt prompt), and the overshoot
 * is observable: `final_chars > budget_chars`. A host whose client refuses a
 * response that long reads the same page by its text, with `text_offset`
 * (text-page.ts). Until 2026-12-23 a planning run under a repository policy
 * stopped on such an action instead (`plan_policy_action_too_large`).
 */

import { createHash } from "node:crypto";
import { MAX_RESPONSE_CHARS } from "@prd-gen/orchestration";
import { largestFittingPage, selfMeasuredChars } from "./fit-page.js";
import { nextOffset, offsetRefusal } from "./reply-pages.js";

/**
 * Where a page sits in the action. For a batch the unit is one invocation;
 * for a `write_file` it is one UTF-16 code unit of `content` (JavaScript's
 * `string.length`), not a byte nor a code point.
 */
export interface ActionPageMarker {
  /** Index of the first unit on this page. */
  readonly offset: number;
  /** Number of units on this page. */
  readonly count: number;
  /** Number of units in the whole action. */
  readonly total: number;
  /** Offset of the next page (`invocation_offset` or `content_offset`), or `null` on the last page. */
  readonly next_offset: number | null;
  /**
   * SHA-256 of the compact JSON of the whole action the page was cut from.
   * Every page of one action carries the same digest: a host that sees it
   * change between pages was reading an action that has since been
   * replaced, and restarts from offset 0.
   */
  readonly action_sha256: string;
  /** Serialized size of this response, `__page` included. */
  readonly final_chars: number;
  readonly budget_chars: number;
}

export interface ActionPage {
  readonly run_id: string;
  readonly action: unknown;
  readonly __page: ActionPageMarker;
}

export interface ActionPageError {
  readonly error: string;
}

/** The exact wire format pipeline-tools.ts ships (pretty-printed JSON). */
function wireChars(value: unknown): number {
  return JSON.stringify(value, null, 2).length;
}

type SpawnAction = { kind: "spawn_subagents"; invocations: unknown[] } & Record<string, unknown>;

function isSpawnAction(action: unknown): action is SpawnAction {
  if (action === null || typeof action !== "object") return false;
  const a = action as { kind?: unknown; invocations?: unknown };
  return a.kind === "spawn_subagents" && Array.isArray(a.invocations);
}

/** A `write_file` action whose content is text: the action whose content a page slices. */
export type WriteFileAction = { kind: "write_file"; content: string } & Record<string, unknown>;

export function isWriteFileAction(action: unknown): action is WriteFileAction {
  if (action === null || typeof action !== "object") return false;
  const a = action as { kind?: unknown; content?: unknown };
  return a.kind === "write_file" && typeof a.content === "string";
}

interface Slice {
  readonly offset: number;
  readonly count: number;
  readonly total: number;
}

/** The digest `__page.action_sha256` names: SHA-256 of the UTF-8 encoding (a string's default) of the action's compact JSON, "null" for no action. */
export function actionSha256(action: unknown): string {
  return createHash("sha256").update(JSON.stringify(action) ?? "null").digest("hex");
}

function pageOf(
  runId: string,
  action: unknown,
  { offset, count, total }: Slice,
  budgetChars: number,
  digest: string,
): ActionPage {
  const draft: ActionPage = {
    run_id: runId,
    action,
    __page: {
      offset,
      count,
      total,
      next_offset: nextOffset(offset, count, total),
      action_sha256: digest,
      final_chars: 0,
      budget_chars: budgetChars,
    },
  };
  // final_chars is part of the payload it measures: the page is serialized
  // once with a 0 placeholder, and the shipped size follows from it.
  const finalChars = selfMeasuredChars(wireChars(draft));
  return { ...draft, __page: { ...draft.__page, final_chars: finalChars } };
}

/**
 * precondition:  `action` is the unbounded last action cached for `runId`
 *                (or `null` when none is cached); `offset` is an integer >= 0;
 *                `budgetChars` is the response budget, the server's declared
 *                MAX_RESPONSE_CHARS unless a caller states another (the
 *                tests sweep page sizes at a smaller one: the search
 *                compares sizes with the budget and nothing else).
 * postcondition: for a `spawn_subagents` action, the returned page holds the
 *                invocations [offset, offset + count) of the batch, every
 *                other field of the action unchanged, and
 *                `__page.final_chars <= budgetChars` unless the single
 *                invocation at `offset` alone exceeds the budget (count = 1,
 *                overshoot visible in `final_chars`). Following `next_offset`
 *                from 0 visits every invocation exactly once. Any other
 *                action is returned whole on one page (offset must be 0).
 *                An offset past the end of the batch is an error.
 */
export function pageActionResponse(
  runId: string,
  action: unknown,
  offset: number,
  budgetChars: number = MAX_RESPONSE_CHARS,
): ActionPage | ActionPageError {
  const batch = isSpawnAction(action) ? action : undefined;
  const total = batch?.invocations.length ?? 0;
  const refused = offsetRefusal({
    name: "invocation_offset", offset, total,
    holds: batch ? `the batch has ${total} invocations` : "the last action is not a spawn_subagents batch",
  });
  if (refused) return refused;
  const digest = actionSha256(action);
  const build = (count: number) =>
    pageOf(
      runId,
      batch ? { ...batch, invocations: batch.invocations.slice(offset, offset + count) } : action,
      { offset, count, total },
      budgetChars,
      digest,
    );
  return largestFittingPage(build, total - offset, budgetChars);
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/**
 * The end of the slice of `count` UTF-16 code units of `content` from
 * `offset`, moved so it never falls between the two halves of a surrogate
 * pair (a high surrogate followed by a low one): back by one, or forward by
 * one when the slice holds that high half alone. A lone surrogate, which a
 * content may hold, pairs with nothing and does not move the end; past the
 * end of `content` there is no low half (charCodeAt reads NaN). A page is
 * parsed alone by the host, and a lone half of a pair is not text every JSON
 * reader accepts.
 */
export function contentEnd(content: string, offset: number, count: number): number {
  const end = offset + count;
  if (!isHighSurrogate(content.charCodeAt(end - 1)) || !isLowSurrogate(content.charCodeAt(end))) return end;
  return count > 1 ? end - 1 : end + 1;
}

/**
 * precondition:  `action` is a `write_file` action; `offset` is an integer
 *                >= 0; `budgetChars` as for pageActionResponse.
 * postcondition: the page holds the action with `content` cut to the slice
 *                [offset, offset + count) of the content (UTF-16 code units,
 *                never between the halves of a surrogate pair), every other
 *                field unchanged, `__page.total` the content's length and
 *                `__page.final_chars <= budgetChars` unless one code unit (or
 *                pair) with the action around it exceeds the budget.
 *                Appending the slices along next_offset from 0 gives the
 *                content back exactly. An empty content is one page at 0; an
 *                offset at or past the end of a non-empty content, or between
 *                the halves of a surrogate pair (no page starts there), is an
 *                error. Every page carries `__page.action_sha256`, the
 *                digest of the whole action, and the action's own
 *                `content_sha256` (set by step()), which the host checks the
 *                content it put together against.
 */
export function pageWriteContent(
  runId: string,
  action: WriteFileAction,
  offset: number,
  budgetChars: number = MAX_RESPONSE_CHARS,
): ActionPage | ActionPageError {
  const { content } = action;
  const total = content.length;
  const refused = offsetRefusal({ name: "content_offset", offset, total, holds: `the content has ${total} UTF-16 code units` });
  if (refused) return refused;
  if (isHighSurrogate(content.charCodeAt(offset - 1)) && isLowSurrogate(content.charCodeAt(offset))) {
    return { error: `content_offset ${offset} falls between the two halves of a surrogate pair: no page starts there` };
  }
  const digest = actionSha256(action);
  const build = (count: number) => {
    const end = contentEnd(content, offset, count);
    return pageOf(
      runId, { ...action, content: content.slice(offset, end) }, { offset, count: end - offset, total }, budgetChars, digest,
    );
  };
  return largestFittingPage(build, total - offset, budgetChars);
}

/**
 * The page of the last action a host reads with format:"action": a
 * `write_file` action is paged by its content from `content_offset`, any other
 * by its invocations from `invocation_offset` (pageActionResponse). The offset
 * that does not apply to the action must be 0: a host that sends it was
 * following another action's pages.
 */
export function pageLastAction(
  runId: string,
  action: unknown,
  offsets: { readonly invocation_offset: number; readonly content_offset: number },
  budgetChars: number = MAX_RESPONSE_CHARS,
): ActionPage | ActionPageError {
  if (isWriteFileAction(action)) {
    const holds = "the last action is a write_file, paged by content_offset";
    return offsetRefusal({ name: "invocation_offset", offset: offsets.invocation_offset, total: 0, holds }) ??
      pageWriteContent(runId, action, offsets.content_offset, budgetChars);
  }
  return offsetRefusal({ name: "content_offset", offset: offsets.content_offset, total: 0, holds: "the last action is not a write_file" }) ??
    pageActionResponse(runId, action, offsets.invocation_offset, budgetChars);
}
