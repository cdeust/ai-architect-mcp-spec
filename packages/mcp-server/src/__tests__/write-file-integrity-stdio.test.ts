/**
 * A `write_file` too large for one response, driven through the stdio server
 * as a host drives it: the envelope sheds the content into a stub, the host
 * reads it back in pages (`format:"action"`, `content_offset`), puts it
 * together, checks it against `content_sha256`, and answers `file_written`
 * with the digest of what it wrote. A digest or a path that is not the
 * pending write's, or a file_written while no write is pending, is an invalid
 * input: the tool refuses it and the run does not move (write-integrity.ts).
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  MAX_RESPONSE_CHARS, newPipelineState, step, type ActionResult, type PipelineState,
} from "@prd-gen/orchestration";
import { startStdioServer, type StdioServer } from "./stdio-server.js";
import { RunFiles } from "../run-files.js";

interface Envelope {
  readonly run_id: string;
  readonly current_step: string;
  readonly messages: ReadonlyArray<{ text: string; level: string }>;
  readonly action: { kind: string; path?: string; content?: unknown; content_sha256?: string };
  readonly __bounded: { applied: ReadonlyArray<{ field: string }>; final_chars: number; budget_chars: number };
}

interface Page {
  readonly action: { kind: string; path: string; content: string; content_sha256: string };
  readonly __page: { offset: number; next_offset: number | null; action_sha256: string; final_chars: number; budget_chars: number };
}

const sha256 = (text: string) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

async function call<T>(server: StdioServer, tool: string, args: Record<string, unknown>): Promise<T> {
  const response = await server.call(tool, args);
  expect(response.isError, `${tool}: ${response.text}`).toBe(false);
  return JSON.parse(response.text) as T;
}

/** The refusal of an invalid submission, and the run as it was: same step, same pending write, nothing written. */
async function refused(server: StdioServer, run_id: string, result: unknown, sent: { path: string }) {
  const response = await server.call("submit_action_result", { run_id, result });
  expect(response.isError).toBe(true);
  const { error } = JSON.parse(response.text) as { error: Record<string, unknown> };
  const full = await call<{ state: PipelineState }>(server, "get_pipeline_state", { run_id, format: "full" });
  expect(full.state.current_step).toBe("file_export");
  expect(full.state.written_files).toEqual([]);
  const pending = await call<Page>(server, "get_pipeline_state", { run_id, format: "action", content_offset: 0 });
  expect(pending.action).toMatchObject({ kind: "write_file", path: sent.path });
  return error;
}

/** A run at its file export whose first file is larger than one response, kept on disk with that write pending. */
function seed(home: string, run_id: string): { path: string; content: string } {
  const base = newPipelineState({ run_id, feature_description: "A report larger than one response" });
  const overview = Array.from({ length: 3_000 }, (_, i) => `- finding ${i}: "quoted" détail 😀 ${"d".repeat(30)}`).join("\n");
  const state: PipelineState = {
    ...base,
    current_step: "file_export",
    prd_context: "feature",
    sections: [{ section_type: "overview", status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [], content: overview }],
  };
  const out = step({ state });
  if (out.action.kind !== "write_file") throw new Error(`expected a write, got ${out.action.kind}`);
  expect(out.action.content.length).toBeGreaterThan(MAX_RESPONSE_CHARS);
  new RunFiles(join(home, ".prd-gen", "runs")).write(out.state, out.action);
  return { path: out.action.path, content: out.action.content };
}

/** The content as a host puts it together: every page from content_offset 0, appended along next_offset. */
async function readBack(server: StdioServer, run_id: string): Promise<{ content: string; digest: string; pages: number }> {
  let offset: number | null = 0;
  let content = "";
  let pages = 0;
  let digest: string | undefined;
  let actionDigest: string | undefined;
  while (offset !== null) {
    const page: Page = await call<Page>(server, "get_pipeline_state", { run_id, format: "action", content_offset: offset });
    expect(page.__page.offset).toBe(offset);
    expect(page.__page.final_chars).toBeLessThanOrEqual(page.__page.budget_chars);
    actionDigest ??= page.__page.action_sha256;
    expect(page.__page.action_sha256).toBe(actionDigest);
    digest ??= page.action.content_sha256;
    expect(page.action.content_sha256).toBe(digest);
    content += page.action.content;
    offset = page.__page.next_offset;
    pages += 1;
  }
  return { content, digest: digest!, pages };
}

// spec-slice: write-receipts (docs/diagrams/spec-slice.json: this test proves the capability)
it("reads a write back in pages, checks it, and has its file_written accepted only with the digest of its content", async () => {
  const home = mkdtempSync(join(tmpdir(), "prd-gen-write-integrity-"));
  const run_id = "run_write_integrity";
  const sent = seed(home, run_id);
  let server: StdioServer | undefined;
  try {
    server = await startStdioServer(undefined, { cwd: home, env: { HOME: home, USERPROFILE: home } });
    const submit = (result: ActionResult) => call<Envelope>(server!, "submit_action_result", { run_id, result });

    const read = await readBack(server, run_id);
    expect(read.pages).toBeGreaterThan(1);
    expect(read.content).toBe(sent.content);
    expect(sha256(read.content)).toBe(read.digest);

    // A slice dropped while putting it together: refused, nothing recorded, the same write still pending.
    const short = read.content.slice(0, -10);
    const error = await refused(server, run_id, { kind: "file_written", path: sent.path, bytes: Buffer.byteLength(short), content_sha256: sha256(short) }, sent);
    expect(error).toEqual({
      code: "write_mismatch", message: expect.stringContaining("Read the content again from content_offset 0"),
      path: sent.path, expected_sha256: read.digest, received_path: sent.path, received_sha256: sha256(short),
    });

    // Read again from 0 and written whole: accepted, and the export moves on to its next file.
    const again = await readBack(server, run_id);
    expect(again.content).toBe(sent.content);
    const accepted = await submit({
      kind: "file_written", path: sent.path, bytes: Buffer.byteLength(again.content), content_sha256: sha256(again.content),
    });
    expect(accepted.messages.filter((m) => m.level === "warn")).toEqual([]);
    expect(accepted.action.path).not.toBe(sent.path);
    const full = await call<{ state: PipelineState }>(server, "get_pipeline_state", { run_id, format: "full" });
    expect(full.state.written_files).toEqual([sent.path]);
  } finally {
    await server?.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);

it("refuses, as often as it comes, a file_written for another file, the run unchanged", async () => {
  const home = mkdtempSync(join(tmpdir(), "prd-gen-write-refused-"));
  const run_id = "run_write_refused";
  const sent = seed(home, run_id);
  let server: StdioServer | undefined;
  try {
    server = await startStdioServer(undefined, { cwd: home, env: { HOME: home, USERPROFILE: home } });
    const wrong = { kind: "file_written" as const, path: "prd-output/elsewhere.md", bytes: 1, content_sha256: sha256(sent.content) };
    for (let attempt = 0; attempt < 3; attempt++) {
      const error = await refused(server, run_id, wrong, sent);
      expect(error).toMatchObject({ code: "write_mismatch", path: sent.path, received_path: wrong.path });
    }
  } finally {
    await server?.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);

it("refuses a file_written without its digest at the tool's schema, the run unchanged", async () => {
  const home = mkdtempSync(join(tmpdir(), "prd-gen-write-schema-"));
  const run_id = "run_write_schema";
  const sent = seed(home, run_id);
  let server: StdioServer | undefined;
  try {
    server = await startStdioServer(undefined, { cwd: home, env: { HOME: home, USERPROFILE: home } });
    const response = await server.call("submit_action_result", {
      run_id, result: { kind: "file_written", path: sent.path, bytes: Buffer.byteLength(sent.content) },
    });
    expect(response.isError).toBe(true);
    expect(response.text).toContain("content_sha256");
    const read = await readBack(server, run_id);
    expect(read.content).toBe(sent.content);
  } finally {
    await server?.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);
