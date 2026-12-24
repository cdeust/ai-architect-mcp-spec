import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { heldGroup } from "./proof-channel.js";
import { posixTest, tempDirectory } from "./real-run-cli-harness.js";
import { join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { makeClaudeInvoker } from "../real-run/claude-cli-invoker.js";
import { loadArms } from "../real-run/plan-file.js";
import { runBench } from "../real-run/run-bench.js";
import { fileURLToPath } from "node:url";

// The real spawn, observed: a case waits for the events of the process it started.
vi.mock(import("node:child_process"), { spy: true });

// The deadline of a call is a timer of this process. The cases hold that timer and fire it once the stand-in has
// done what the deadline is to interrupt, so that no case depends on how long a process takes to start: a call that
// has its answer never meets its deadline, and one that hangs always does. A case waits for its children's events
// (a line, an exit, the end of the stream a process group holds) and has no wall-clock bound of its own.
vi.setConfig({ testTimeout: 0 });
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); });

const DEADLINE_MS = 1500;

posixTest("kills a hanging executable and records the timeout on its invocation", async () => {
  const dir = await tempDirectory("bench-timeout-");
  // The stand-in and its descendant never end on their own, and say so if anything but the kill of the group ends
  // them (proof-channel.ts).
  await using group = await heldGroup(dir);
  const [{ plan }] = await loadArms(fileURLToPath(new URL("../../real-run/plans/pilot.json", import.meta.url)));
  const run = runBench(plan, {
    invoke: makeClaudeInvoker(DEADLINE_MS, dir, join(dir, "claude"), undefined, group.env),
    record: () => {},
    clock: Date.now,
  });
  try {
    const [line] = await group.readLines(1, run, "the stand-in of claude");
    vi.advanceTimersByTime(DEADLINE_MS);
    const record = await run;
    expect(record.rows[0]).toMatchObject({ error: "Claude CLI timed out after 1500 ms", usage: null });
    expect((await readdir(dir)).filter(name => name.startsWith("call-"))).toEqual([]);
    // The end of both processes is the end of the stream they share. Their PIDs would say when the parent of an
    // orphan has collected it, which is the init of the host and takes the time it takes.
    await group.stopped();
    const leader = Number(line!.split(" ")[0]);
    expect(() => process.kill(leader, 0)).toThrow(/ESRCH/);
  } finally {
    await group.unblock();
    await run;
  }
});

posixTest.each(["complete", "incomplete", "billed error"])("handles %s output when a descendant holds stdout after exit", async output => {
  const dir = await tempDirectory("bench-inherited-pipe-");
  const program = join(dir, "stand-in");
  // Open for reading and writing here, so that the descendant's read neither fails nor returns before the release.
  expect(await end(spawn("mkfifo", [program + ".release"], { stdio: "ignore" }))).toEqual([0, null]);
  const release = await open(program + ".release", "r+");
  let closed: Promise<unknown> | undefined;
  try {
    const answer = output === "complete"
      ? await readFile(new URL("./fixtures/claude-cli-result.json", import.meta.url), "utf8")
      : output === "billed error"
        ? '{"type":"result","subtype":"provider_error","is_error":true,"result":"quota","total_cost_usd":0.25}\n'
        : "{\n";
    const status = output === "billed error" ? 1 : 0;
    await writeFile(program + ".answer", answer);
    await writeFile(program, [
      "#!/bin/sh",
      // Consume the prompt before exiting so this fixture exercises the inherited output pipe alone.
      "/bin/cat >/dev/null",
      '( read line < "$0.release"; echo released > "$0.survivor" ) &',
      '/bin/cat "$0.answer" || exit 3',
      `exit ${status}`,
    ].join("\n"), { mode: 0o700 });
    const [{ plan }] = await loadArms(fileURLToPath(new URL("../../real-run/plans/smoke.json", import.meta.url)));
    plan.limits.max_invocations = 1;
    const invoke = makeClaudeInvoker(DEADLINE_MS, dir, program);
    const started = Promise.withResolvers<ChildProcess>();
    const run = runBench(plan, { record: () => {}, clock: Date.now, invoke: (...call) => {
      const reply = invoke(...call);
      started.resolve(vi.mocked(spawn).mock.results.at(-1)!.value as ChildProcess);
      return reply;
    } });
    const child = await started.promise;
    // The leader has exited, all it wrote has been read, and the descendant still holds the pipe: a call that has
    // its answer has settled by now, and one that has not is left to its deadline.
    const read = textOf(child, answer.length);
    closed = once(child, "close");
    expect(await once(child, "exit")).toEqual([status, null]);
    expect(await read).toBe(answer);
    vi.advanceTimersByTime(DEADLINE_MS);
    const record = await run;
    expect(record.rows[0]).toMatchObject(output === "complete"
      ? { error: null, usage: { input_tokens: 2 } }
      : output === "billed error"
        ? { error: "provider_error: quota: Claude CLI exited with 1", usage: { cost_usd: 0.25 } }
        : { error: "Claude CLI timed out after 1500 ms", usage: null });
    // The kill came before the call settled, so a release now finds nobody: a descendant that was not killed takes
    // it, says so and ends, and the pipe closes in both cases.
    await release.write("\n");
    await closed;
    expect(existsSync(program + ".survivor")).toBe(false);
  } finally {
    await release.write("\n");
    await closed;
    await release.close();
    await rm(dir, { recursive: true, force: true });
  }
});

/** The exit code and signal of a process, once it has ended and its pipes have closed. */
const end = (child: ChildProcess) => once(child, "close");

/** What a process writes on its stdout, once it has written `length` characters. */
function textOf(child: ChildProcess, length: number) {
  return new Promise<string>(resolve => {
    let text = "";
    child.stdout!.on("data", (chunk: string) => {
      text += chunk;
      if (text.length >= length) resolve(text);
    });
  });
}

posixTest.each(["ESRCH", "EPERM"])("keeps the parsed result when the group probe returns %s", async code => {
  const dir = await tempDirectory("bench-group-");
  const kill = vi.spyOn(process, "kill");
  if (code === "EPERM") kill.mockImplementation(() => { throw Object.assign(new Error("EPERM"), { code }); });
  try {
    const program = join(dir, "stand-in");
    const fixture = fileURLToPath(new URL("./fixtures/claude-cli-result.json", import.meta.url));
    await writeFile(program, `#!/bin/sh\n/bin/cat >/dev/null\necho $$ > "$0.pid"\nexec /bin/cat "${fixture}"\n`, { mode: 0o700 });
    const [{ plan }] = await loadArms(fileURLToPath(new URL("../../real-run/plans/smoke.json", import.meta.url)));
    plan.limits.max_invocations = 1;
    const record = await runBench(plan, { invoke: makeClaudeInvoker(DEADLINE_MS, dir, program), record: () => {}, clock: Date.now });
    expect(record.rows[0]).toMatchObject({ error: null, usage: { input_tokens: 2 } });
    if (code === "EPERM") expect(record.rows[0].notes).toEqual([expect.stringContaining("EPERM")]);
    const pid = Number(await readFile(program + ".pid", "utf8"));
    expect(kill).not.toHaveBeenCalledWith(-pid, "SIGKILL");
  } finally {
    kill.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

posixTest("passes the prompt and isolated environment to the executable in its call directory", async () => {
  const dir = await tempDirectory("bench-stdin-");
  try {
    const program = join(dir, "stand-in");
    const fixture = fileURLToPath(new URL("./fixtures/claude-cli-result.json", import.meta.url));
    await writeFile(program, [
      "#!/bin/sh", '/bin/cat > "$OUT/input"', 'pwd > "$OUT/cwd"',
      'echo "$CLAUDE_CODE_DISABLE_CLAUDE_MDS/$CLAUDE_CODE_DISABLE_AUTO_MEMORY/$MARK" > "$OUT/settings"',
      'exec /bin/cat "$FIXTURE"',
    ].join("\n"), { mode: 0o700 });
    const [{ plan }] = await loadArms(fileURLToPath(new URL("../../real-run/plans/smoke.json", import.meta.url)));
    plan.limits.max_invocations = 1;
    const env = { FIXTURE: fixture, OUT: dir, MARK: "supplied", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0" };
    const invoke = makeClaudeInvoker(DEADLINE_MS, dir, program, undefined, env);
    let prompt = "";
    const record = await runBench(plan, { clock: Date.now, record: () => {}, invoke: (inv, used, row) => {
      prompt = inv.prompt;
      return invoke(inv, used, row);
    } });
    expect(record.rows[0].error).toBeNull();
    expect(prompt).not.toBe("");
    expect(await readFile(join(dir, "input"), "utf8")).toBe(prompt);
    expect(await readFile(join(dir, "settings"), "utf8")).toBe("1/1/supplied\n");
    const cwd = (await readFile(join(dir, "cwd"), "utf8")).trim();
    expect(cwd.startsWith(join(dir, "call-"))).toBe(true);
    await expect(readdir(cwd)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
