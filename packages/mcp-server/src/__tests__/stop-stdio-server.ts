import type { ChildProcess } from "node:child_process";

// source: StdioClientTransport.close in @modelcontextprotocol/sdk (client/stdio.js)
// allows 2 s between SIGTERM and SIGKILL. Bound the evidence wait after each
// signal, too: neither a successful kill nor an error proves the child exited.
const SHUTDOWN_MS = 2_000;

/** Join only the owned child, before deleting its database (Windows, #126).
 * SIGTERM lets index.ts flush and close. A server ignoring it must neither
 * hang the hook nor turn a forced cleanup into a passing assertion. */
export async function stopStdioServer(child: ChildProcess | undefined, cleanup: () => void): Promise<void> {
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return cleanup();

  const errors: unknown[] = [];
  const record = (error: unknown) => { errors.push(error); };
  const signalAndJoin = (signal: "SIGTERM" | "SIGKILL") => new Promise<boolean>(resolve => {
    const exited = () => { clearTimeout(guard); resolve(true); };
    const guard = setTimeout(() => {
      child.off("exit", exited);
      resolve(false);
    }, SHUTDOWN_MS);
    child.once("exit", exited);
    try {
      if (!child.kill(signal)) record(new Error(`stdio server: ${signal} not sent`));
    } catch (error) { record(error); }
  });

  // events.once(child, "exit") also rejects on "error". Keep the error but
  // wait for actual exit: removing scratch on a failed kill can race SQLite.
  child.on("error", record);
  try {
    if (!await signalAndJoin("SIGTERM")) {
      record(new Error(`stdio server did not stop after SIGTERM within ${SHUTDOWN_MS} ms`));
      if (!await signalAndJoin("SIGKILL")) {
        throw new AggregateError(errors, "stdio server exit unconfirmed after SIGKILL; scratch retained");
      }
    }
  } finally { child.off("error", record); }
  try { cleanup(); } catch (error) { record(error); }
  if (errors.length) throw new AggregateError(errors, "stdio server teardown failed");
}
