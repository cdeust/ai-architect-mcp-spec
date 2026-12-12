/**
 * Each owned stand-in announces itself on a stream, not a path re-opened
 * for each end of a FIFO. The sender inherits only this run's address and
 * tag. The listener binds to IPv4 loopback on a port assigned by the OS.
 */
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, appendFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** An unterminated tail is not a readiness record, even when it already contains a PID. */
export function completeLines(text: string): string[] {
  return text.split("\n").slice(0, -1).filter(Boolean);
}

async function proofChannel() {
  const tag = randomUUID();
  const prefix = tag + " ";
  const peers = new Set<Socket>();
  const records = new Map<Socket, string>();
  let error: Error | undefined;
  let notify: (() => void) | undefined;
  let closing: Promise<void> | undefined;
  const server = createServer(peer => {
    if (closing) { peer.destroy(); return; }
    peers.add(peer);
    peer.once("close", () => peers.delete(peer));
    peer.on("error", err => {
      if (records.has(peer)) { error = err; notify?.(); }
    });
    let text = "";
    // One complete record per peer. Never stitch two partial records
    // from distinct writers together, or count a writer twice.
    peer.setEncoding("utf8").on("data", chunk => {
      if (closing || records.has(peer)) return;
      text += chunk;
      // A single PID pair or workspace name fits within one stream buffer.
      if (text.length > peer.readableHighWaterMark) { peer.destroy(); return; }
      const [line] = completeLines(text);
      if (!line) return;
      if (!line.startsWith(prefix) || line.length === prefix.length) { peer.destroy(); return; }
      records.set(peer, line.slice(prefix.length));
      notify?.();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.on("error", err => { error = err; notify?.(); });
  function seal() {
    closing ??= new Promise<void>(resolve => server.close(() => resolve()));
    for (const peer of peers) if (!records.has(peer)) peer.destroy();
    return closing;
  }
  const address = server.address();
  if (!address || typeof address === "string") {
    await seal();
    throw new Error("Missing proof port");
  }
  return {
    env: { PROOF_PORT: String(address.port), PROOF_TAG: tag },
    readLines(count: number, ended: Promise<unknown>, what: string): Promise<string[]> {
      return new Promise((resolve, reject) => {
        notify = () => {
          if (error) return reject(error);
          if (records.size >= count) {
            void seal();
            resolve([...records.values()].slice(0, count));
          }
        };
        notify();
        void ended.then(
          () => reject(new Error(`${what}: ended before writing ${count} line(s), read ${records.size}`)),
          reject,
        );
      });
    },
    async hasSharedEOF() {
      // Only peer EOF counts. Never force-close this stream as evidence of
      // process exit. The holders have their own failure-only watchdog.
      await seal();
      if (error) throw error;
      const [shared] = records.keys();
      return records.size === 1 && shared?.readableEnded && !shared.errored;
    },
    async close() {
      const closed = seal();
      for (const peer of peers) peer.destroy();
      await closed;
    },
  };
}

/** As in the stdio fixture, report setup first, then its failed cleanup. */
async function setupFailed(error: unknown, cleanup: () => Promise<void>): Promise<never> {
  try { await cleanup(); }
  catch (stop) { throw new AggregateError([error, stop], "proof initialization and teardown failed"); }
  throw error;
}

/** Take ownership of a fresh test directory. Even a failed listen/spawn
 * or an early settlement releases both the channel and the scratch. */
export async function proofFixture(out: string) {
  const remove = () => rm(out, { recursive: true, force: true });
  const proof = await proofChannel().catch(error => setupFailed(error, remove));
  return {
    ...proof,
    async [Symbol.asyncDispose]() {
      try { await proof.close(); }
      finally { await remove(); }
    },
  };
}

/** Both holders stay live until the host stops them. A release or independent guard latches failure before EOF. */
export async function heldGroup(out: string) {
  const proof = await proofFixture(out);
  const release = join(out, "release"), survivor = join(out, "survivor");
  try {
    const fixture = fileURLToPath(new URL("./fixtures/held-group.cjs", import.meta.url));
    await writeFile(join(out, "claude"), '#!/bin/sh\nexec "$NODE" "$FIXTURE"\n', { mode: 0o700 });
    // The host owns the latch. A release remains observable even by a late holder.
    await writeFile(release, "");
    return {
      readLines: proof.readLines,
      env: { ...proof.env, PATH: out, RELEASE: release, SURVIVOR: survivor, NODE: process.execPath, FIXTURE: fixture },
      async stopped() {
        // A holder can see an early release before opening any stream.
        const eof = await proof.hasSharedEOF();
        try { await access(survivor); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          if (!eof) throw new Error("Missing EOF of the shared stand-in stream");
          return;
        }
        throw new Error("A stand-in survived cancellation and took the fixture release or guard");
      },
      unblock: () => appendFile(release, "1"),
      async [Symbol.asyncDispose]() {
        // Even when an assertion failed, join the announced holders before
        // reclaiming the files they may still need for their release.
        try { await proof.hasSharedEOF(); }
        finally { await proof[Symbol.asyncDispose](); }
      },
    };
  } catch (error) {
    return setupFailed(error, proof[Symbol.asyncDispose]);
  }
}
