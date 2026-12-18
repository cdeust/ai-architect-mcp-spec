import { ChildProcess, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { makeClaudeInvoker } from "../real-run/claude-cli-invoker.js";
import type { Invocation, Row } from "../real-run/types.js";

vi.mock(import("node:child_process"), async original => ({ ...await original(), spawn: vi.fn() }));
vi.mock(import("node:fs"), async original => ({ ...await original(), mkdtempSync: vi.fn(), realpathSync: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

function invocation(pid?: number, fields: Partial<Invocation> = {}) {
  const child = Object.assign(new ChildProcess(), {
    pid, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  }) as ChildProcessWithoutNullStreams;
  vi.mocked(spawn).mockReturnValue(child);
  vi.mocked(realpathSync).mockReturnValue("/bench");
  vi.mocked(mkdtempSync).mockReturnValue("/bench/call-test");
  const signal = vi.spyOn(process, "kill").mockReturnValue(true);
  const track = vi.fn<NonNullable<Parameters<typeof makeClaudeInvoker>[3]>>();
  const remove = vi.fn();
  const row = { workspace_kept: false } as Row;
  const invoke = makeClaudeInvoker(1000, "/bench", undefined, track, {}, remove);
  const pending = invoke({ prompt: "hello", ...fields } as Invocation, { model: "session", effort: "session" }, row);
  const [, kill, cleanup] = track.mock.calls[0];
  async function close() {
    child.emit("close");
    await expect(pending).rejects.toThrow(/^Claude CLI returned invalid or incomplete JSON$/);
  }
  return { child, signal, kill, cleanup, close, remove, row, pending };
}

it("runs claude by default and leaves tracked cleanup to its owner", async () => {
  const call = invocation(123);
  await call.close();
  expect(vi.mocked(spawn).mock.lastCall?.[0]).toBe("claude");
  expect(call.remove).not.toHaveBeenCalled();
  call.cleanup();
  expect(call.remove).toHaveBeenCalledExactlyOnceWith("/bench/call-test", { recursive: true, force: true });
});

it("never signals an unassigned process group", async () => {
  const call = invocation();
  call.kill();
  await call.close();
  expect(call.signal).not.toHaveBeenCalled();
});

it.each([
  [null, null, [[-123, "SIGKILL"]]],
  [0, null, [[-123, 0], [-123, "SIGKILL"]]],
  [null, "SIGTERM", [[-123, 0], [-123, "SIGKILL"]]],
] as const)("signals the group once with exitCode=%s and signalCode=%s", async (exitCode, signalCode, calls) => {
  const call = invocation(123);
  Object.assign(call.child, { exitCode, signalCode });
  call.kill();
  await call.close();
  expect(call.signal.mock.calls).toEqual(calls);
});

it("keeps a missing process group out of the cleanup notes", async () => {
  const call = invocation(123);
  call.signal.mockImplementation(() => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); });
  await call.close();
  expect(call.signal.mock.calls).toEqual([[-123, "SIGKILL"]]);
  expect(call.row.notes).toBeUndefined();
});

const metering = JSON.parse(readFileSync(new URL("./fixtures/claude-cli-result.json", import.meta.url), "utf8"));
const scopeId = "self_check_scope_coverage_" + "a".repeat(64);

it("uses the CLI structured payload only for a Define judge, without changing its verdict", async () => {
  const subject = invocation(undefined, { invocation_id: scopeId + "_retry_1", purpose: "judge" });
  const argv = vi.mocked(spawn).mock.lastCall?.[1] as string[];
  const schema = JSON.parse(argv[argv.indexOf("--json-schema") + 1]!);
  expect(schema).toMatchObject({
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object", required: ["scope_creep", "missing_edge_case"], additionalProperties: false,
  });
  const structured_output = {
    scope_creep: { status: "finding", citations: [{ source_id: "request", quote: "literal quote" }] },
    missing_edge_case: { status: "inconclusive", citations: [] },
  };
  subject.child.stdout.write(JSON.stringify({ ...metering, result: undefined, structured_output }));
  subject.child.emit("close");
  const reply = await subject.pending;
  expect(JSON.parse(reply.text)).toEqual(structured_output);
  expect(reply.usage).toMatchObject({ cost_usd: metering.total_cost_usd });
  expect(subject.row.notes).toBeUndefined();
});

it("does not mistake even a well-shaped narrative for structured output or lose its accounting", async () => {
  const subject = invocation(undefined, { invocation_id: scopeId, purpose: "judge" });
  const clear = { status: "clear", citations: [] };
  subject.child.stdout.write(JSON.stringify({ ...metering, result: JSON.stringify({ scope_creep: clear, missing_edge_case: clear }) }));
  subject.child.emit("close");
  expect(await subject.pending).toMatchObject({ text: "", usage: { cost_usd: metering.total_cost_usd } });
  expect(subject.row.notes).toEqual(["Define reviewer: missing structured output"]);
});

it.each([{ invocation_id: scopeId, purpose: "draft" }, { invocation_id: "spec_plan_review", purpose: "judge" }] as const)(
  "leaves other roles and review contracts alone (%j)", async fields => {
    const subject = invocation(undefined, fields);
    expect(vi.mocked(spawn).mock.lastCall?.[1]).not.toContain("--json-schema");
    subject.child.stdout.write(JSON.stringify({ ...metering, structured_output: { unused: "yes" } }));
    subject.child.emit("close");
    expect(await subject.pending).toMatchObject({ text: "ok", usage: { cost_usd: metering.total_cost_usd } });
    expect(subject.row.notes).toBeUndefined();
  },
);

it("preserves an actual structured-call error without mislabelling it as a missing payload", async () => {
  const subject = invocation(undefined, { invocation_id: scopeId, purpose: "judge" });
  subject.child.stdout.write(JSON.stringify({
    ...metering, subtype: "error_during_execution", is_error: true, errors: ["provider unavailable"], result: undefined,
  }));
  subject.child.emit("close");
  expect(await subject.pending).toMatchObject({
    text: "", error: "error_during_execution: provider unavailable", usage: { cost_usd: metering.total_cost_usd },
  });
  expect(subject.row.notes).toBeUndefined();
});

it("does not label an empty legacy answer as a missing structured payload", async () => {
  const subject = invocation(undefined, { invocation_id: "spec_plan_review", purpose: "judge" });
  subject.child.stdout.write(JSON.stringify({ ...metering, result: "" }));
  subject.child.emit("close");
  expect(await subject.pending).toMatchObject({ text: "", error: undefined });
  expect(subject.row.notes).toBeUndefined();
});
