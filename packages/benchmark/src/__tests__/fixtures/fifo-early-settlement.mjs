import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { allWritersClosed, makeFifo, readLines } from "../fifo.js";

// An owned stand-in ends without writing, immediately after the real native
// read has been submitted. The test also joins this child, so a rejected
// promise with a still-blocked reader cannot masquerade as cleanup.
let ended;
const childFinished = new Promise(resolve => { ended = resolve; });
const original = fs.read;
let readWasSubmitted = false;
fs.read = function (...args) {
  const result = original.apply(this, args);
  if (!readWasSubmitted) {
    readWasSubmitted = true;
    queueMicrotask(ended);
  }
  return result;
};
syncBuiltinESMExports();
try {
  const marker = join(process.argv[2], "marker");
  makeFifo(marker);
  await assert.rejects(readLines(marker, 1, childFinished, "stand-in"), /ended before writing/);
  assert.equal(readWasSubmitted, true);
} finally {
  fs.read = original;
  syncBuiltinESMExports();
}

const alive = join(process.argv[2], "alive");
makeFifo(alive);
const group = allWritersClosed(alive);
await group.release(); // No stand-in opened this FIFO.
await group.release(); // Cleanup remains safe after EOF.
