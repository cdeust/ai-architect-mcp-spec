import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  contentSha256,
  FileWrittenSchema,
  judgeFileWritten,
  newPipelineState,
  NextActionSchema,
  recordFileWritten,
  step,
  withContentDigest,
  type NextAction,
  type PipelineState,
} from "../index.js";

function stateAtFileExport(): PipelineState {
  const s = newPipelineState({ run_id: "test_write_integrity", feature_description: "x" });
  return {
    ...s,
    current_step: "file_export",
    prd_context: "feature",
    sections: [
      { section_type: "overview", status: "passed", attempt: 1, violation_count: 0, last_violations: [], content: "Overview “content” 😀" },
    ],
  };
}

/** The first write of the export and the state that dispatched it. */
function pendingWrite(): { state: PipelineState; write: Extract<NextAction, { kind: "write_file" }> } {
  const out = step({ state: stateAtFileExport() });
  if (out.action.kind !== "write_file") throw new Error(`expected a write, got ${out.action.kind}`);
  return { state: out.state, write: out.action };
}

function answer(write: Extract<NextAction, { kind: "write_file" }>, overrides: Partial<{ path: string; content_sha256: string }> = {}) {
  return {
    kind: "file_written" as const,
    path: write.path,
    bytes: Buffer.byteLength(write.content, "utf8"),
    content_sha256: contentSha256(write.content),
    ...overrides,
  };
}

const OTHER_DIGEST = "0".repeat(64);
const QUESTION: NextAction = { kind: "ask_user", question_id: "q", header: "h", description: "d", options: null, multi_select: false };

/** The refusal `judgeFileWritten` gives `result` against `pending` on a run that accepted no write, or null when it steps. */
function refuseFileWritten(result: Parameters<typeof judgeFileWritten>[0], pending: NextAction | null) {
  const verdict = judgeFileWritten(result, pending, null);
  if (verdict.kind === "replay") throw new Error("no write was accepted: nothing to replay");
  return verdict.kind === "refuse" ? verdict.refusal : null;
}

describe("contentSha256", () => {
  it("is the SHA-256 of the UTF-8 bytes, a lone surrogate encoded as U+FFFD", () => {
    expect(contentSha256("é😀")).toBe(createHash("sha256").update(Buffer.from("é😀", "utf8")).digest("hex"));
    expect(contentSha256("a\uD800b")).toBe(createHash("sha256").update(Buffer.from([0x61, 0xef, 0xbf, 0xbd, 0x62])).digest("hex"));
  });
});

describe("step() and the digest of a write_file", () => {
  it("returns every write with the digest of its content", () => {
    const { write } = pendingWrite();
    expect(write.content_sha256).toBe(contentSha256(write.content));
    expect(NextActionSchema.parse(write)).toEqual(write);
  });

  it("records the write the boundary accepted, and moves on", () => {
    const { state, write } = pendingWrite();
    expect(refuseFileWritten(answer(write), write)).toBeNull();
    const out = step({ state, result: answer(write), dispatched: write });
    expect(out.state.written_files).toEqual([write.path]);
    expect(out.action.kind === "write_file" ? out.action.path : out.action.kind).not.toBe(write.path);
  });
});

describe("judgeFileWritten, refusals", () => {
  it("steps any other result, a write pending or not", () => {
    const { write } = pendingWrite();
    const last = { path: write.path, content_sha256: contentSha256(write.content) };
    for (const pending of [write, QUESTION, null]) {
      expect(judgeFileWritten({ kind: "user_answer", question_id: "q", selected: ["a"] }, pending, last)).toEqual({ kind: "step" });
    }
  });

  it.each([
    ["another digest", { content_sha256: OTHER_DIGEST }, `content_sha256 ${OTHER_DIGEST} is not`],
    ["another path", { path: "prd-output/elsewhere.md" }, `it names "prd-output/elsewhere.md"`],
  ])("refuses %s, naming both paths and both digests", (_name, overrides, cause) => {
    const { write } = pendingWrite();
    const result = answer(write, overrides);
    const refusal = refuseFileWritten(result, write);
    expect(refusal).toEqual({
      code: "write_mismatch",
      message: expect.stringContaining(cause),
      path: write.path,
      expected_sha256: contentSha256(write.content),
      received_path: result.path,
      received_sha256: result.content_sha256,
    });
    expect(refusal?.message).toContain(`the pending write is ${JSON.stringify(write.path)}`);
    expect(refusal?.message).toContain("Nothing was recorded. Read the content again from content_offset 0");
  });

  it("checks a kept write without a digest (an earlier version's) against its content", () => {
    const { write } = pendingWrite();
    const { content_sha256: _dropped, ...legacy } = write;
    expect(refuseFileWritten(answer(write), legacy)).toBeNull();
    expect(refuseFileWritten(answer(write, { content_sha256: OTHER_DIGEST }), legacy)?.code).toBe("write_mismatch");
  });

  it.each([
    ["no kept action", null],
    ["another kept action", QUESTION],
  ])("refuses a file_written when there is %s, naming the pending action", (_name, pending) => {
    const { write } = pendingWrite();
    const refusal = refuseFileWritten(answer(write), pending);
    expect(refusal).toEqual({
      code: "no_pending_write",
      message: expect.stringContaining(`the pending action is ${pending?.kind ?? "none"}`),
      pending_action: pending?.kind ?? null,
    });
    expect(refusal?.message).toContain(JSON.stringify(write.path));
  });
});

describe("withContentDigest", () => {
  it("emits a lone surrogate as U+FFFD, so the content sent and its digest are one well-formed text", () => {
    const action = withContentDigest({ kind: "write_file", path: "p", content: "a\uD800b\uDC00" });
    expect(action).toEqual({ kind: "write_file", path: "p", content: "a\uFFFDb\uFFFD", content_sha256: contentSha256("a\uFFFDb\uFFFD") });
    expect(action.kind === "write_file" && action.content_sha256)
      .toBe(createHash("sha256").update(Buffer.from([0x61, 0xef, 0xbf, 0xbd, 0x62, 0xef, 0xbf, 0xbd])).digest("hex"));
  });

  it("leaves any other action as it is", () => {
    const ask: NextAction = { kind: "ask_user", question_id: "q", header: "h", description: "d", options: null, multi_select: false };
    expect(withContentDigest(ask)).toBe(ask);
  });
});

describe("a digest in upper case", () => {
  it("is accepted by the schema and compared without regard to case", () => {
    const { write } = pendingWrite();
    const upper = answer(write, { content_sha256: contentSha256(write.content).toUpperCase() });
    expect(FileWrittenSchema.parse(upper)).toEqual(upper);
    expect(refuseFileWritten(upper, write)).toBeNull();
    expect(refuseFileWritten({ ...upper, content_sha256: OTHER_DIGEST.replace(/0/g, "A") }, write)?.code).toBe("write_mismatch");
  });
});

describe("recordFileWritten", () => {
  it("keeps the last accepted write, its digest in lower case", () => {
    const { state, write } = pendingWrite();
    const digest = contentSha256(write.content);
    expect(state.last_file_written).toBeNull();
    expect(recordFileWritten(state, answer(write, { content_sha256: digest.toUpperCase() })).last_file_written)
      .toEqual({ path: write.path, content_sha256: digest });
  });

  it("forgets it when the run accepts any other result", () => {
    const { state, write } = pendingWrite();
    const accepted = recordFileWritten(state, answer(write));
    const next = recordFileWritten(accepted, { kind: "user_answer", question_id: "q", selected: ["a"] });
    expect(next).toEqual({ ...accepted, last_file_written: null });
  });
});

describe("judgeFileWritten, a repeat of the last accepted write", () => {
  /** The run after it accepted the first write of the export: its state, the write and the action it emitted next. */
  function accepted() {
    const { state, write } = pendingWrite();
    const out = step({ state, result: answer(write), dispatched: write });
    if (out.action.kind !== "write_file" || out.action.path === write.path) throw new Error("expected a write to another path next");
    return { last: recordFileWritten(out.state, answer(write)).last_file_written, write, next: out.action };
  }

  it("is answered with the action pending, whatever that action, in any case", () => {
    const { last, write, next } = accepted();
    expect(judgeFileWritten(answer(write), next, last)).toEqual({ kind: "replay", pending: next });
    expect(judgeFileWritten(answer(write), QUESTION, last)).toEqual({ kind: "replay", pending: QUESTION });
    expect(judgeFileWritten(answer(write, { content_sha256: contentSha256(write.content).toUpperCase() }), next, last))
      .toEqual({ kind: "replay", pending: next });
  });

  it("is only an exact repeat: another digest or another path is refused", () => {
    const { last, write, next } = accepted();
    expect(judgeFileWritten(answer(write, { content_sha256: OTHER_DIGEST }), next, last)).toMatchObject({ kind: "refuse", refusal: { code: "write_mismatch" } });
    expect(judgeFileWritten(answer(write, { path: "prd-output/elsewhere.md" }), QUESTION, last)).toMatchObject({ kind: "refuse", refusal: { code: "no_pending_write" } });
  });

  it("is refused once the run accepted something else, or keeps no action", () => {
    const { write, next } = accepted();
    expect(judgeFileWritten(answer(write), next, null)).toMatchObject({ kind: "refuse", refusal: { code: "write_mismatch" } });
    const { last } = accepted();
    expect(judgeFileWritten(answer(write), null, last)).toMatchObject({ kind: "refuse", refusal: { code: "no_pending_write", pending_action: null } });
  });

  it("is judged as the answer to a pending write of the same path, newer content refused", () => {
    const { last, write } = accepted();
    const newer = withContentDigest({ kind: "write_file", path: write.path, content: `${write.content} v2` });
    expect(judgeFileWritten(answer(write), newer, last)).toEqual({
      kind: "refuse",
      refusal: expect.objectContaining({ code: "write_mismatch", path: write.path, expected_sha256: contentSha256(`${write.content} v2`), received_sha256: contentSha256(write.content) }),
    });
    const same = withContentDigest({ kind: "write_file", path: write.path, content: write.content });
    expect(judgeFileWritten(answer(write), same, last)).toEqual({ kind: "step" });
  });
});

describe("the schemas", () => {
  it("require the digest of a file_written, in 64 hexadecimal digits", () => {
    const base = { kind: "file_written", path: "p", bytes: 1 };
    expect(FileWrittenSchema.safeParse(base).success).toBe(false);
    expect(FileWrittenSchema.safeParse({ ...base, content_sha256: "g".repeat(64) }).success).toBe(false);
    expect(FileWrittenSchema.safeParse({ ...base, content_sha256: OTHER_DIGEST.slice(1) }).success).toBe(false);
    expect(FileWrittenSchema.safeParse({ ...base, content_sha256: OTHER_DIGEST }).success).toBe(true);
  });
});
