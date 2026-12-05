/**
 * Whether a `file_written` answers the pending write.
 *
 * THE HOLE THIS CLOSES
 * --------------------
 * A `write_file` whose content does not fit one response is read back by the
 * host in slices (get_pipeline_state format:"action", content_offset) and put
 * together before it is written. A slice dropped, repeated, or read from
 * another action is a wrong file, and the `file_written` that answered it
 * said only `path` and `bytes`; no handler compared them with the write it
 * had asked for. A wrong `path` was worse: during an export the file asked
 * for was never marked written, so the same write came back for ever.
 *
 * THE RULE
 * --------
 * Every write `step()` returns carries `content_sha256`, the SHA-256 of the
 * UTF-8 encoding of its content. The host hashes the bytes it wrote and
 * returns that digest in `file_written.content_sha256`. A `file_written` is a
 * valid input only as the answer to the pending write: same path, and the
 * digest of the pending write's content, recomputed here from the content (a
 * write kept by an earlier version has no digest on it).
 *
 * Anything else is an invalid input, refused at the tool's boundary like a
 * result the schema rejects: nothing is consumed and the run does not move.
 * No count, no retry, no failure of the run: the pages a host reads come from
 * the kept action, which does not change until the host submits a result, so
 * a host that follows the contract cannot produce another digest; one that
 * does wrote another content, and only it can write the right one.
 *
 * One exception, for a reply lost on the way back: a `file_written` equal to
 * the last one the run accepted (`last_file_written`) is the same answer
 * delivered twice, and the tool answers it with the run as it stands, without
 * stepping. `recordFileWritten` sets `last_file_written` when the tool accepts
 * a `file_written` and clears it when it accepts any other result, so only a
 * repeat that arrives before the run has moved on is one: a duplicate that
 * comes after another accepted step is refused. And never while a write to
 * that same path is pending: a digest of that path then answers that write,
 * right or wrong, and is judged against it (a host that wrote the older
 * content again is told so, not handed the run as if nothing happened).
 *
 * A write emitted again with the very content just accepted is the one case
 * the server cannot tell from a repeat: same path, same bytes. Its answer is
 * taken as the answer to the new write, which it is byte for byte.
 *
 * The content is emitted well formed (`toWellFormed`): a lone surrogate in a
 * JS string has no UTF-8 encoding, and a host outside JS that decodes the JSON
 * cannot encode it the way Node does (U+FFFD), so its digest would never match.
 * Emitting U+FFFD in the content itself makes the text sent, the pages and the
 * digest one and the same.
 *
 * Digests are compared in lower case; the schema accepts either case.
 *
 * This checks what the host attests, not the disk: the server never executes
 * an action, so it never reads the file. A host that hashes the buffer it
 * wrote proves that buffer; the host contract (SKILL.md) asks it to hash the
 * bytes it wrote, or the file read back.
 */

import { createHash } from "node:crypto";
import type { ActionResult, NextAction } from "./types/actions.js";
import type { PipelineState } from "./types/state/index.js";

/** SHA-256, in lower-case hexadecimal, of the UTF-8 encoding of `content` (a lone surrogate encodes as U+FFFD). */
export function contentSha256(content: string): string {
  // A string is hashed as UTF-8, Node's default encoding for update().
  return createHash("sha256").update(content).digest("hex");
}

/**
 * `action` with its content made well formed (each lone surrogate replaced by
 * U+FFFD) and the digest of that content, when it is a `write_file`; any other
 * action unchanged.
 */
export function withContentDigest(action: NextAction): NextAction {
  if (action.kind !== "write_file") return action;
  const content = action.content.toWellFormed();
  return { ...action, content, content_sha256: contentSha256(content) };
}

/**
 * `state` after the tool accepted `result`: `last_file_written` is `result`
 * (its digest in lower case) when it is a `file_written`, null otherwise, so a
 * repeat is recognised only until the run accepts something else.
 */
export function recordFileWritten(state: PipelineState, result: ActionResult): PipelineState {
  const last = result.kind === "file_written"
    ? { path: result.path, content_sha256: result.content_sha256.toLowerCase() }
    : null;
  return { ...state, last_file_written: last };
}

/** Why a `file_written` is not a valid input. */
export type WriteRefusal =
  /** No write is pending: `pending_action` names what is (null when the run keeps none). */
  | { readonly code: "no_pending_write"; readonly message: string; readonly pending_action: NextAction["kind"] | null }
  /** A write is pending and the result names another path, or another digest than its content's. */
  | {
      readonly code: "write_mismatch";
      readonly message: string;
      readonly path: string;
      readonly expected_sha256: string;
      readonly received_path: string;
      readonly received_sha256: string;
    };

type FileWritten = Extract<ActionResult, { kind: "file_written" }>;

/** What the tool does with a result, as far as writes go. */
export type FileWrittenVerdict =
  /** Step the run: `result` is not a `file_written`, or answers the pending write. */
  | { readonly kind: "step" }
  /** Answer with the run as it stands, `pending` unchanged: `result` repeats the last accepted write. */
  | { readonly kind: "replay"; readonly pending: NextAction }
  /** Refuse `result` as an invalid input: nothing is consumed. */
  | { readonly kind: "refuse"; readonly refusal: WriteRefusal };

const STEP: FileWrittenVerdict = { kind: "step" };

/**
 * precondition:  `pending` is the action the run keeps and `result` would
 *                answer (null when the run keeps none); `last` is the run's
 *                `last_file_written`.
 * postcondition: "step" when `result` is not a `file_written`, or is one
 *                whose path is the pending write's and whose digest is the
 *                digest of its content. Otherwise "replay" when `result`
 *                repeats `last` (same path, same digest in any case), an
 *                action is pending and it is not a write to `last.path`.
 *                Otherwise "refuse": "no_pending_write" when the pending
 *                action is not a `write_file`, "write_mismatch" (both paths,
 *                both digests) when it is.
 *                Pure: reads its arguments only.
 */
export function judgeFileWritten(
  result: ActionResult,
  pending: NextAction | null,
  last: PipelineState["last_file_written"],
): FileWrittenVerdict {
  if (result.kind !== "file_written") return STEP;
  const refusal = writeRefusal(result, pending);
  if (refusal === null) return STEP;
  if (pending !== null && isRepeat(result, pending, last)) return { kind: "replay", pending };
  return { kind: "refuse", refusal };
}

/** Whether `result` repeats `last` while `pending`, the action emitted after it, is not a write to the same path. */
function isRepeat(result: FileWritten, pending: NextAction, last: PipelineState["last_file_written"]): boolean {
  if (last === null) return false;
  const sameReceipt = result.path === last.path && result.content_sha256.toLowerCase() === last.content_sha256;
  switch (pending.kind) {
    case "write_file":
      return pending.path !== last.path && sameReceipt;
    default:
      return sameReceipt;
  }
}

/** Why `result` does not answer `pending`, or null when it does. */
function writeRefusal(result: FileWritten, pending: NextAction | null): WriteRefusal | null {
  if (pending?.kind !== "write_file") {
    const kind = pending?.kind ?? null;
    return {
      code: "no_pending_write",
      message:
        `file_written for ${JSON.stringify(result.path)} refused: no write is pending ` +
        `(the pending action is ${kind ?? "none"}). Read it with get_pipeline_state.`,
      pending_action: kind,
    };
  }
  const expected = contentSha256(pending.content);
  const received = result.content_sha256.toLowerCase();
  if (result.path === pending.path && received === expected) return null;
  const cause = result.path !== pending.path
    ? `it names ${JSON.stringify(result.path)}`
    : `content_sha256 ${received} is not ${expected}, the digest of the content`;
  return {
    code: "write_mismatch",
    message:
      `file_written refused: the pending write is ${JSON.stringify(pending.path)} and ${cause}. ` +
      `Nothing was recorded. Read the content again from content_offset 0, write it whole, and submit its digest.`,
    path: pending.path,
    expected_sha256: expected,
    received_path: result.path,
    received_sha256: received,
  };
}
