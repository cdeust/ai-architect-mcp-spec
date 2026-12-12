/**
 * Waits on what a stand-in process does, by event: a named pipe (FIFO) the
 * stand-in writes to, read as the bytes arrive, in place of a file polled
 * against a deadline. A test then takes as long as its children's work; the
 * children keep their own guards (the invoker's call timeout, a spawn
 * `timeout`), and when they end first the wait fails by name.
 */
import { spawnSync } from "node:child_process";
import { closeSync, constants, createReadStream, openSync } from "node:fs";
import { access, appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";

/** source: a hang guard of `mkfifo`, not a cost. */
const MKFIFO_TIMEOUT_MS = 10_000;

/** Creates the named pipe at `path`. */
export function makeFifo(path: string): void {
  const made = spawnSync("mkfifo", [path], { encoding: "utf8", timeout: MKFIFO_TIMEOUT_MS });
  if (made.error || made.status !== 0) throw new Error(`mkfifo ${path} failed: ${made.error?.message ?? made.stderr}`);
}

/** An unterminated tail is not a readiness record, even when it already contains a PID. */
export function completeLines(text: string): string[] {
  return text.split("\n").slice(0, -1).filter(Boolean);
}

/**
 * Own the temporary writer separately from the reader. The anchor lets the
 * read-only open complete even before any stand-in starts and prevents EOF
 * between short writes. Closing it needs no second open after the reader
 * has gone, and lets a native read finish even when its stream is destroyed.
 */
function anchoredReader(path: string, encoding?: BufferEncoding) {
  const anchor = openSync(path, constants.O_RDWR | constants.O_NONBLOCK);
  let holding = true;
  const release = () => {
    if (!holding) return;
    holding = false;
    closeSync(anchor);
  };
  try {
    const read = createReadStream(path, { fd: openSync(path, "r"), encoding });
    read.once("close", release);
    return { read, release };
  } catch (error) {
    release();
    throw error;
  }
}

/**
 * The first `count` lines written to the pipe at `path`, by one writer or
 * several. The owned anchor prevents an end of file between two writers. Rejects, naming `what`, when `ended`
 * settles first (the run or the child that should have written them is over).
 */
export function readLines(path: string, count: number, ended: Promise<unknown>, what: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const { read: stream, release } = anchoredReader(path, "utf8");
    let text = "";
    let done = false;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      release();
      if (stream.closed) settle();
      else {
        stream.once("close", settle);
        stream.destroy();
      }
    };
    stream.on("data", (chunk) => {
      text += chunk;
      const lines = completeLines(text);
      if (lines.length >= count) finish(() => resolve(lines.slice(0, count)));
    });
    stream.on("error", (error) => finish(() => reject(error)));
    void ended.then(
      () => finish(() => reject(new Error(`${what}: ended before writing ${count} line(s), read: ${JSON.stringify(text)}`))),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

/**
 * Before observing EOF, drop our own writer. Thereafter only the stand-in's
 * inherited writers can keep the read alive. If it never started, dropping
 * the anchor still drains the pending read and closes the descriptor.
 */
export function allWritersClosed(path: string): { release: () => Promise<void> } {
  const { read, release } = anchoredReader(path);
  const closed = finished(read, { cleanup: true });
  // The stream can finish before the test enters its finally block; retain
  // the rejection for the caller without emitting an unhandled rejection.
  void closed.catch(() => {});
  read.resume();
  return {
    release() {
      release();
      return closed;
    },
  };
}

/** Both holders stay live until the host stops them. A release or independent guard latches failure before EOF. */
export async function heldGroup(out: string) {
  const marker = join(out, "pids"), alive = join(out, "alive"), release = join(out, "release");
  const survivor = join(out, "survivor");
  makeFifo(marker);
  makeFifo(alive);
  const fixture = fileURLToPath(new URL("./fixtures/held-group.cjs", import.meta.url));
  await writeFile(join(out, "claude"), '#!/bin/sh\nexec "$NODE" "$FIXTURE"\n', { mode: 0o700 });
  // The host owns the latch. A release remains observable even by a late holder.
  await writeFile(release, "");
  const group = allWritersClosed(alive);
  return {
    marker,
    env: { PATH: out, ALIVE: alive, MARKER: marker, RELEASE: release, SURVIVOR: survivor, NODE: process.execPath, FIXTURE: fixture },
    async stopped() {
      await group.release();
      try { await access(survivor); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
      throw new Error("A stand-in survived cancellation and took the fixture release or guard");
    },
    unblock: () => appendFile(release, "1"),
    close: group.release,
  };
}
