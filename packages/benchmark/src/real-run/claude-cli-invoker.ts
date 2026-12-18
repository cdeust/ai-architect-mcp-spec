import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { SemanticReviewReplySchema } from "@prd-gen/orchestration";
import { z } from "zod";
import { appendStderr, settleOutput, type readResult } from "./claude-result.js";
export { parseClaudeResult } from "./claude-result.js";
import type { Ports, Row, Settings } from "./types.js";

// Source: Claude Code CLI reference (--json-schema). Only the Define scope
// reviewer has this response contract; other roles retain their exact CLI.
// Claude Code 2.1.352 refused the default draft-2020-12 meta-schema before making a call.
const scopeReplySchema = JSON.stringify(z.toJSONSchema(SemanticReviewReplySchema, { target: "draft-07" }));
export function claudeArgs(settings: Settings, structured = false): string[] {
  const args = ["-p", "--output-format", "json"];
  if (settings.model !== "session") {
    args.push("--model", settings.model);
  }
  if (settings.effort !== "session") {
    args.push("--effort", settings.effort);
  }
  if (structured) args.push("--json-schema", scopeReplySchema);
  return [...args, "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--setting-sources", ""];
}

/**
 * The stop of a call's process group, once. postcondition: true when nothing of
 * the group can outlive the call: SIGKILL was delivered to it (it cannot be
 * caught or ignored, so the leader's `exit` follows), or no member was left
 * (ESRCH); false when the signal could not be delivered (EPERM, for instance),
 * noted in the row as a stop that was not confirmed. Later calls return the
 * first answer.
 */
export function groupKiller(child: ChildProcessWithoutNullStreams, row: Row) {
  let stopped: boolean | undefined;
  return (): boolean => {
    if (stopped !== undefined) return stopped;
    if (child.pid === undefined) return (stopped = true);
    try {
      // The leader can be reaped before inherited pipes close. Probe for surviving
      // group members before signalling. PID reuse cannot be excluded, but for
      // a complete result we signal immediately after leader exit, leaving a negligible window.
      if (child.exitCode !== null || child.signalCode !== null) process.kill(-child.pid, 0);
      process.kill(-child.pid, "SIGKILL");
      stopped = true;
    } catch (error) {
      stopped = (error as NodeJS.ErrnoException).code === "ESRCH";
      if (!stopped) (row.notes ??= []).push(`Process stop not confirmed: ${String(error)}`);
    }
    return stopped;
  };
}

type TrackCall = (row: Row, kill: () => boolean, cleanup: () => void) => void;

/**
 * The output of one call. `kill` stops the process group and says whether
 * nothing of it can outlive the call (groupKiller). At the deadline the group
 * is stopped; the call then settles on the leader's `exit`, or at once when the
 * stop was not confirmed, with an error that says so: no other bound and no
 * timer, since a SIGKILL that was delivered always ends in an `exit`.
 */
export function collectOutput(child: ChildProcessWithoutNullStreams, timeoutMs: number, kill: () => boolean, structured = false) {
  return new Promise<ReturnType<typeof readResult>>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let failure: string | undefined;
    let settled = false;
    let exited = false;
    // Set when the call ran out of time: the group is signalled at once, and the
    // call settles when the leader has exited, so a caller never sees a timed-out
    // call whose process is still there (real-run-timeout.test.ts read the leader
    // alive right after the call had returned).
    let timedOut: Error | undefined;
    function finish(result: ReturnType<typeof readResult> | Error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      kill();
      if (result instanceof Error) reject(result);
      else resolve(result);
    }
    function read(final: boolean) {
      if (settled || timedOut !== undefined) return;
      const result = settleOutput(stdout, stderr, failure, final, structured);
      if (result) finish(result);
    }
    const timer = setTimeout(() => {
      const error = new Error([`Claude CLI timed out after ${timeoutMs} ms`, stderr.trim()].filter(Boolean).join(": "));
      if (exited) {
        finish(error);
        return;
      }
      timedOut = error;
      if (!kill()) finish(new Error(`${error.message}; process stop not confirmed`));
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", chunk => {
      stdout += chunk;
      if (exited) read(false);
    });
    child.stderr.setEncoding("utf8").on("data", chunk => {
      stderr = appendStderr(stderr, chunk);
    });
    child.once("error", finish);
    child.stdin.on("error", error => {
      failure ??= error.message;
    });
    child.once("exit", (code, signal) => {
      exited = true;
      if (timedOut !== undefined) {
        finish(timedOut);
        return;
      }
      if (code !== 0) failure = [`Claude CLI exited with ${signal ?? code}`, failure].filter(Boolean).join(": ");
      read(false);
    });
    child.once("close", () => read(true));
  });
}

export function makeClaudeInvoker(timeoutMs: number, directory: string, program = "claude", track?: TrackCall, env = process.env, remove = rmSync): Ports["invoke"] {
  return async (inv, settings, row) => {
    const cwd = mkdtempSync(resolve(realpathSync(directory), "call-"));
    const cleanup = () => {
      try {
        remove(cwd, { recursive: true, force: true });
      } catch (error) {
        row.workspace_kept = true;
        row.workspace_path = cwd;
        row.workspace_removal_error = String(error);
      }
    };
    let tracked = false;
    try {
      const structured = inv.purpose === "judge" && inv.invocation_id.startsWith("self_check_scope_coverage_");
      const child = spawn(program, claudeArgs(settings, structured), {
        cwd,
        detached: true,
        env: {
          ...env,
          CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
        },
      });
      const kill = groupKiller(child, row);
      if (track) {
        track(row, kill, cleanup);
        tracked = true;
      }
      const result = collectOutput(child, timeoutMs, kill, structured);
      child.stdin.end(inv.prompt);
      const reply = await result;
      if (structured && !reply.error && !reply.text) (row.notes ??= []).push("Define reviewer: missing structured output");
      return reply;
    } finally {
      if (!tracked) cleanup();
    }
  };
}
