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

/**
 * precondition:  `zeroChars` is the serialized size of a response whose
 *                `final_chars` is 0, an integer >= 1.
 * postcondition: the size `s` of that response once `final_chars` holds `s`
 *                itself: `s = zeroChars - 1 + digits(s)`, since replacing the
 *                one-character `0` by `s` changes nothing but that number's
 *                digits. The smallest such `s` is returned; one exists
 *                because `zeroChars - 1 + d` has at most `d` digits as soon
 *                as `d` reaches the digit count of `zeroChars`, plus one.
 *
 * Computed, not re-measured: the size was found by serializing the page
 * again until the value was stable (two or three passes), which tripled the
 * serialization cost of every probe of every page.
 */
export function selfMeasuredChars(zeroChars: number): number {
  for (let digits = 1; ; digits++) {
    const size = zeroChars - 1 + digits;
    if (String(size).length === digits) return size;
  }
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
  const end = offset + count;
  const draft: ActionPage = {
    run_id: runId,
    action,
    __page: {
      offset,
      count,
      total,
      next_offset: end < total ? end : null,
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
  // zod enforces this over MCP; an in-process call does not go through zod,
  // and NaN or a negative offset would make slice() drop or misplace
  // invocations while next_offset still reported a complete walk.
  if (!Number.isSafeInteger(offset) || offset < 0) {
    return { error: `invocation_offset ${offset} is not a non-negative integer` };
  }
  const digest = actionSha256(action);
  if (!isSpawnAction(action)) {
    if (offset !== 0) {
      return { error: `invocation_offset ${offset} out of range: the last action is not a spawn_subagents batch` };
    }
    return pageOf(runId, action, { offset: 0, count: 0, total: 0 }, budgetChars, digest);
  }

  const all = action.invocations;
  const total = all.length;
  if (total === 0 && offset === 0) {
    return pageOf(runId, action, { offset: 0, count: 0, total: 0 }, budgetChars, digest);
  }
  if (offset >= total) {
    return { error: `invocation_offset ${offset} out of range: the batch has ${total} invocations` };
  }

  const build = (count: number) =>
    pageOf(
      runId,
      { ...action, invocations: all.slice(offset, offset + count) },
      { offset, count, total },
      budgetChars,
      digest,
    );
  return largestFittingPage(build, total - offset, budgetChars);
}

/**
 * precondition:  `build(n)` is the page holding the next `n` units (whole
 *                invocations here, whole Plan review replies in
 *                plan-review-page.ts), for 1 <= n <= remaining, and its size
 *                grows with `n`.
 * postcondition: the page for the largest `n` that fits the budget, or the
 *                page for `n = 1` when none does.
 */
export function largestFittingPage<Page extends { readonly __page: { readonly final_chars: number } }>(
  build: (count: number) => Page,
  remaining: number,
  budgetChars: number,
): Page {
  // The serialized size grows with `count`. The largest slice that fits is
  // bracketed by doubling from 1, then found by binary search inside the
  // bracket, so no probe serializes more than about twice a page (a binary
  // search over the whole remainder would serialize half the batch first).
  // At least one invocation is always returned so a walk along next_offset
  // makes progress.
  let best = build(1);
  let fit = 1;
  let over = remaining + 1;
  for (let probe = 2; probe <= remaining; probe *= 2) {
    const candidate = build(probe);
    if (candidate.__page.final_chars > budgetChars) {
      over = probe;
      break;
    }
    best = candidate;
    fit = probe;
  }
  if (over === remaining + 1 && fit < remaining) {
    const last = build(remaining);
    if (last.__page.final_chars <= budgetChars) return last;
    over = remaining;
  }
  let lo = fit + 1;
  let hi = over - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const candidate = build(mid);
    if (candidate.__page.final_chars <= budgetChars) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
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
  if (!Number.isSafeInteger(offset) || offset < 0) {
    return { error: `content_offset ${offset} is not a non-negative integer` };
  }
  const { content } = action;
  const total = content.length;
  const digest = actionSha256(action);
  if (total === 0 && offset === 0) return pageOf(runId, action, { offset: 0, count: 0, total: 0 }, budgetChars, digest);
  if (offset >= total) {
    return { error: `content_offset ${offset} out of range: the content has ${total} UTF-16 code units` };
  }
  if (isHighSurrogate(content.charCodeAt(offset - 1)) && isLowSurrogate(content.charCodeAt(offset))) {
    return { error: `content_offset ${offset} falls between the two halves of a surrogate pair: no page starts there` };
  }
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
    if (offsets.invocation_offset !== 0) {
      return { error: `invocation_offset ${offsets.invocation_offset} out of range: the last action is a write_file, paged by content_offset` };
    }
    return pageWriteContent(runId, action, offsets.content_offset, budgetChars);
  }
  if (offsets.content_offset !== 0) {
    return { error: `content_offset ${offsets.content_offset} out of range: the last action is not a write_file` };
  }
  return pageActionResponse(runId, action, offsets.invocation_offset, budgetChars);
}
