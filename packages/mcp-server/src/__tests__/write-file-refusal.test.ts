/**
 * submit_action_result's boundary for a `file_written` (write-integrity.ts),
 * in process: a result that does not answer the pending write is refused as
 * an invalid input, and the run kept for it does not move; an exact repeat of
 * the last accepted write gets the run as it stands. The stdio test
 * (write-file-integrity-stdio.test.ts) drives the same rule as a host does.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contentSha256, newPipelineState, step, withContentDigest, type NextAction, type PipelineState } from "@prd-gen/orchestration";
import { registerPipelineTools } from "../pipeline-tools.js";
import { runs } from "../pipeline-runs.js";
import { RunFiles, RUNS_DIR } from "../run-files.js";

let client: Client;
beforeAll(async () => {
  const server = new McpServer({ name: "test", version: "0" });
  registerPipelineTools(server);
  const [c, s] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "c", version: "0" });
  await Promise.all([server.connect(s), client.connect(c)]);
});
afterAll(async () => { await client.close(); });
type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

/** A run kept at its file export with `action` pending (by default its first write). */
function keepRun(run_id: string, action?: NextAction): { state: PipelineState; write: Extract<NextAction, { kind: "write_file" }> } {
  const base = newPipelineState({ run_id, feature_description: "x" });
  const out = step({
    state: {
      ...base, current_step: "file_export", prd_context: "feature",
      sections: [
        { section_type: "overview", status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [], content: "Overview" },
        { section_type: "technical_specification", status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [], content: "Technical specification" },
      ],
    },
  });
  if (out.action.kind !== "write_file") throw new Error(`expected a write, got ${out.action.kind}`);
  runs.keep(out.state, action ?? out.action);
  return { state: out.state, write: out.action };
}

async function submit(run_id: string, result: Record<string, unknown>) {
  const reply = (await client.callTool({ name: "submit_action_result", arguments: { run_id, result } })) as ToolResult;
  return { isError: reply.isError === true, body: JSON.parse(reply.content[0]!.text) as Record<string, unknown> };
}

function kept(run_id: string) {
  const found = runs.find(run_id);
  if (found.kind !== "found") throw new Error(`run ${run_id} not kept`);
  return found.run;
}

describe("submit_action_result and a file_written", () => {
  it("refuses another digest with write_mismatch, the run and its pending write unchanged, then accepts the right one", async () => {
    const run_id = "run_write_refusal_digest";
    const { state, write } = keepRun(run_id);
    const before = kept(run_id);
    const wrong = { kind: "file_written", path: write.path, bytes: 1, content_sha256: "0".repeat(64) };
    const refused = await submit(run_id, wrong);
    expect(refused).toEqual({
      isError: true,
      body: { error: expect.objectContaining({ code: "write_mismatch", path: write.path, expected_sha256: contentSha256(write.content), received_sha256: wrong.content_sha256 }) },
    });
    expect(kept(run_id)).toEqual(before);

    const accepted = await submit(run_id, { ...wrong, content_sha256: contentSha256(write.content).toUpperCase() });
    expect(accepted.isError).toBe(false);
    expect((kept(run_id).state as PipelineState).written_files).toEqual([...state.written_files, write.path]);
    expect((kept(run_id).state as PipelineState).last_file_written).toEqual({ path: write.path, content_sha256: contentSha256(write.content) });
  });

  it("answers an exact repeat of the accepted write, its answer lost, with the next write and the run unchanged", async () => {
    const run_id = "run_write_replay_next";
    const { write } = keepRun(run_id);
    const right = { kind: "file_written", path: write.path, bytes: 1, content_sha256: contentSha256(write.content) };
    const first = await submit(run_id, right);
    expect(first.isError).toBe(false);
    const after = kept(run_id);
    expect(after.action).toMatchObject({ kind: "write_file" });
    expect((after.action as { path: string }).path).not.toBe(write.path);

    const repeated = await submit(run_id, right);
    expect(repeated.isError).toBe(false);
    expect(repeated.body).toEqual(first.body);
    expect(kept(run_id)).toEqual(after);

    const other = await submit(run_id, { ...right, content_sha256: "0".repeat(64) });
    expect(other).toEqual({ isError: true, body: { error: expect.objectContaining({ code: "write_mismatch" }) } });
    expect(kept(run_id)).toEqual(after);
  });

  it("refuses a file_written while no write is pending with no_pending_write, naming the pending action", async () => {
    const run_id = "run_write_refusal_none";
    const question: NextAction = { kind: "ask_user", question_id: "q", header: "h", description: "d", options: null, multi_select: false };
    const { write } = keepRun(run_id, question);
    const before = kept(run_id);
    const refused = await submit(run_id, { kind: "file_written", path: write.path, bytes: 1, content_sha256: contentSha256(write.content) });
    expect(refused).toEqual({ isError: true, body: { error: expect.objectContaining({ code: "no_pending_write", pending_action: "ask_user" }) } });
    expect(kept(run_id)).toEqual(before);
  });

  it("answers a repeat of the write that finished a run with its verdict, and refuses any other file_written", async () => {
    const run_id = "run_write_refusal_finished";
    const { state, write } = keepRun(run_id);
    const digest = contentSha256(write.content);
    const done: NextAction = { kind: "done", summary: "finished", artifacts: [] };
    runs.keep({ ...state, current_step: "complete", last_file_written: { path: write.path, content_sha256: digest } }, done);
    const before = kept(run_id);
    const repeated = await submit(run_id, { kind: "file_written", path: write.path, bytes: 1, content_sha256: digest });
    expect(repeated.isError).toBe(false);
    expect(repeated.body).toMatchObject({ run_id, current_step: "complete", action: done });
    expect(kept(run_id)).toEqual(before);

    const refused = await submit(run_id, { kind: "file_written", path: "prd-output/elsewhere.md", bytes: 1, content_sha256: digest });
    expect(refused).toEqual({ isError: true, body: { error: expect.objectContaining({ code: "no_pending_write", pending_action: "done" }) } });
    expect(kept(run_id)).toEqual(before);
  });

  it("preserves the final write when a finished run returns its kept verdict without stepping", async () => {
    const run_id = "run_wrterminal_kept";
    const { state, write } = keepRun(run_id);
    const result = { kind: "file_written", path: write.path, bytes: Buffer.byteLength(write.content), content_sha256: contentSha256(write.content) };
    const done: NextAction = { kind: "done", summary: "finished", artifacts: [] };
    runs.keep({ ...state, current_step: "complete", semantic_review_requested: true, last_file_written: { path: result.path, content_sha256: result.content_sha256 } }, done);
    const before = kept(run_id);
    const files = new RunFiles(RUNS_DIR);
    const saved = files.read(run_id);
    expect(saved).toMatchObject({
      kind: "found",
      run: { action: before.action, state: { last_file_written: before.state.last_file_written } },
    });

    const finished = await submit(run_id, { kind: "user_answer", question_id: "q", selected: ["a"] });
    expect(finished.isError).toBe(false);
    expect(finished.body).toMatchObject({ run_id, current_step: "complete", action: done });
    expect(kept(run_id)).toEqual(before);

    const replay = await submit(run_id, result);
    expect(replay).toEqual(finished);
    expect(kept(run_id)).toEqual(before);
    expect(files.read(run_id)).toEqual(saved);
  });

  it("refuses a repeat once the run accepted another result since", async () => {
    const run_id = "run_wrreplay_stale";
    const { state, write } = keepRun(run_id);
    const first = { kind: "file_written", path: write.path, bytes: Buffer.byteLength(write.content), content_sha256: contentSha256(write.content) };
    expect((await submit(run_id, first)).isError).toBe(false);
    const second = kept(run_id).action;
    if (second?.kind !== "write_file") throw new Error("expected a second write");
    const secondDigest = contentSha256(second.content);
    expect((await submit(run_id, { kind: "file_written", path: second.path, bytes: Buffer.byteLength(second.content), content_sha256: secondDigest })).isError).toBe(false);
    const before = kept(run_id);
    const files = new RunFiles(RUNS_DIR);
    const saved = files.read(run_id);
    expect(saved).toMatchObject({
      kind: "found",
      run: { action: before.action, state: { last_file_written: before.state.last_file_written } },
    });
    expect(before.state.written_files).toEqual([...state.written_files, first.path, second.path]);
    expect(before.state.last_file_written).toEqual({ path: second.path, content_sha256: secondDigest });
    expect(before.action?.kind).toBe("write_file");

    const stale = await submit(run_id, first);
    expect(stale).toEqual({
      isError: true,
      body: { error: expect.objectContaining({ code: "write_mismatch", received_path: first.path, received_sha256: first.content_sha256 }) },
    });
    expect(kept(run_id)).toEqual(before);
    expect(files.read(run_id)).toEqual(saved);
  });

  it("judges a repeat against a pending write of the same path: the older content is refused", async () => {
    const run_id = "run_write_replay_same_path";
    const { state, write } = keepRun(run_id);
    const older = contentSha256(write.content);
    const newer = withContentDigest({ kind: "write_file", path: write.path, content: `${write.content} v2` });
    runs.keep({ ...state, last_file_written: { path: write.path, content_sha256: older } }, newer);
    const before = kept(run_id);
    const refused = await submit(run_id, { kind: "file_written", path: write.path, bytes: 1, content_sha256: older });
    expect(refused).toEqual({
      isError: true,
      body: { error: expect.objectContaining({ code: "write_mismatch", path: write.path, expected_sha256: contentSha256(`${write.content} v2`), received_sha256: older }) },
    });
    expect(kept(run_id)).toEqual(before);
  });

  it("reads a run saved without last_file_written (an earlier version's) with none", () => {
    const { state, write } = keepRun("run_wrnolast_seed");
    const { last_file_written: _dropped, ...saved } = { ...state, run_id: "run_wrnolast_disk" };
    new RunFiles(RUNS_DIR).write(saved as PipelineState, write);
    expect((kept("run_wrnolast_disk").state as PipelineState).last_file_written).toBeNull();
  });

  it("refuses a file_written to a run kept with no action, naming none, the run unchanged", async () => {
    const { state, write } = keepRun("run_wrnull_seed");
    new RunFiles(RUNS_DIR).write({ ...state, run_id: "run_wrnull_disk" }, null);
    const before = kept("run_wrnull_disk");
    const refused = await submit("run_wrnull_disk", { kind: "file_written", path: write.path, bytes: 1, content_sha256: contentSha256(write.content) });
    expect(refused).toEqual({ isError: true, body: { error: expect.objectContaining({ code: "no_pending_write", pending_action: null }) } });
    expect(kept("run_wrnull_disk")).toEqual(before);
  });

  it("gives a write kept by an earlier version, read back from disk, the digest of its content", async () => {
    const run_id = "run_wrlegacy_disk";
    const { state, write } = keepRun("run_wrlegacy_seed");
    const { content_sha256: _dropped, ...legacy } = write;
    new RunFiles(RUNS_DIR).write({ ...state, run_id }, legacy);
    expect(kept(run_id).action).toEqual({ ...legacy, content_sha256: contentSha256(write.content) });
    const accepted = await submit(run_id, { kind: "file_written", path: write.path, bytes: 1, content_sha256: contentSha256(write.content) });
    expect(accepted.isError).toBe(false);
  });
});
