/**
 * Waits on what a stand-in process does, by event: a named pipe (FIFO) the
 * stand-in writes to, read as the bytes arrive, in place of a file polled
 * against a deadline. A test then takes as long as its children's work; the
 * children keep their own guards (the invoker's call timeout, a spawn
 * `timeout`), and when they end first the wait fails by name.
 */
import { spawnSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { access, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
 * The first `count` lines written to the pipe at `path`, by one writer or
 * several. The pipe is opened for reading and writing, so it never reads an
 * end of file between two writers. Rejects, naming `what`, when `ended`
 * settles first (the run or the child that should have written them is over).
 */
export function readLines(path: string, count: number, ended: Promise<unknown>, what: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const stream = createReadStream(path, { flags: "r+", encoding: "utf8" });
    let text = "";
    let done = false;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      stream.destroy();
      settle();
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
 * `closed` settles when every process that holds the pipe at `path` open for
 * writing has closed it, which is when the last of them has exited: a
 * stand-in opens it on a descriptor its own children inherit. Open the reader
 * before the stand-in starts: a writer's open waits for one. `release` opens
 * and closes the pipe once for writing, so that a reader whose stand-in never
 * started (a test that failed before it) is not left waiting.
 */
export function allWritersClosed(path: string): { closed: Promise<void>; release: () => Promise<void> } {
  const stream = createReadStream(path, { flags: "r" });
  let ended = false;
  const closed = new Promise<void>((resolve, reject) => {
    stream.on("data", () => {});
    stream.on("end", () => {
      ended = true;
      resolve();
    });
    stream.on("error", reject);
  });
  const release = async () => {
    // Past its end the reader is gone, and an open for writing would wait for another.
    if (ended) return;
    await (await open(path, "w")).close();
    await closed;
  };
  return { closed, release };
}

/** Both holders stay live until the host stops them. A release or independent guard latches failure before EOF. */
export async function heldGroup(out: string) {
  const marker = join(out, "pids"), alive = join(out, "alive"), release = join(out, "release");
  const survivor = join(out, "survivor");
  makeFifo(marker);
  makeFifo(alive);
  const fixture = fileURLToPath(new URL("./fixtures/held-group.cjs", import.meta.url));
  await writeFile(join(out, "claude"), '#!/bin/sh\nexec "$NODE" "$FIXTURE"\n', { mode: 0o700 });
  const group = allWritersClosed(alive);
  return {
    marker,
    env: { PATH: out, ALIVE: alive, MARKER: marker, RELEASE: release, SURVIVOR: survivor, NODE: process.execPath, FIXTURE: fixture },
    async stopped() {
      await group.closed;
      try { await access(survivor); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
      throw new Error("A stand-in survived cancellation and took the fixture release or guard");
    },
    unblock: () => writeFile(release, ""),
    close: group.release,
  };
}
