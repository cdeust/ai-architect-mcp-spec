import type { ChildProcess } from "node:child_process";
import { once } from "node:events";

// source: StdioClientTransport.close in @modelcontextprotocol/sdk (client/stdio.js)
// allows 2 s between SIGTERM and SIGKILL. A forced stop here fails the test.
const SHUTDOWN_MS = 2_000;

/** Join only the owned child, before deleting its database (Windows, #126).
 * SIGTERM lets index.ts flush and close. A server ignoring it must neither
 * hang the hook nor turn a forced cleanup into a passing assertion. */
export async function stopStdioServer(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  let forced = false;
  const guard = setTimeout(() => {
    forced = child.kill("SIGKILL");
  }, SHUTDOWN_MS);
  try {
    child.kill("SIGTERM");
    await exited;
  } finally { clearTimeout(guard); }
  if (forced) throw new Error(`stdio server did not stop after SIGTERM within ${SHUTDOWN_MS} ms`);
}
