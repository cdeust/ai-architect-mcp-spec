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
  // One subscription spans both waits, including the microtask between a
  // deadline and its continuation. A late exit still proves scratch is free.
  let exited = false;
  let wake: () => void;
  const onExit = () => { exited = true; wake(); };
  const signalAndJoin = (signal: "SIGTERM" | "SIGKILL") => new Promise<boolean>(resolve => {
    const guard = setTimeout(() => resolve(false), SHUTDOWN_MS);
    wake = () => { clearTimeout(guard); resolve(true); };
    try {
      if (!child.kill(signal)) record(new Error(`stdio server: ${signal} not sent`));
    } catch (error) { record(error); }
  });

  // events.once(child, "exit") also rejects on "error". Keep the error but
  // wait for actual exit: removing scratch on a failed kill can race SQLite.
  child.on("error", record);
  child.once("exit", onExit);
  try {
    if (!await signalAndJoin("SIGTERM")) {
      record(new Error(`stdio server did not stop after SIGTERM within ${SHUTDOWN_MS} ms`));
      if (!exited) await signalAndJoin("SIGKILL");
      if (!exited) {
        throw new AggregateError(errors, "stdio server exit unconfirmed after SIGKILL; scratch retained");
      }
    }
  } finally {
    child.off("exit", onExit);
    child.off("error", record);
  }
  try { cleanup(); } catch (error) { record(error); }
  if (errors.length) throw new AggregateError(errors, "stdio server teardown failed");
}
