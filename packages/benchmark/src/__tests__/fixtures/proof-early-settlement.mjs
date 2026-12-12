import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { proofFixture } from "../proof-channel.js";

const scratch = () => mkdtemp(join(process.argv[2], "owned-"));
const open = ({ env }) => connect(Number(env.PROOF_PORT), "127.0.0.1");

// A short writer actually connects, writes only part of its line and
// exits. Join its real close before rejecting the outstanding read.
const directory = await scratch();
{
  await using proof = await proofFixture(directory);
  const sender = open(proof);
  const closed = once(sender, "close");
  sender.end(proof.env.PROOF_TAG + " 42");
  await assert.rejects(proof.readLines(1, closed, "stand-in"), /ended before writing/);
  assert.equal(await proof.hasSharedEOF(), false);
}
assert.equal(existsSync(directory), false);
{
  // No writer means no shared EOF. This check seals its listener.
  await using noWriter = await proofFixture(await scratch());
  assert.equal(await noWriter.hasSharedEOF(), false);
  // A second listener must also be reclaimed by disposal alone, without a read or seal.
  await using idle = await proofFixture(await scratch());
  assert.ok(Number(idle.env.PROOF_PORT) > 0);
}

// Unterminated bytes from a short writer cannot be joined to another one.
// A complete record before readLines and a split one count exactly once.
{
  await using proof = await proofFixture(await scratch());
  const partial = open(proof);
  const ended = once(partial, "close");
  partial.end(proof.env.PROOF_TAG + " 42");
  await ended;
  const first = open(proof);
  const closed = once(first, "close");
  first.end(proof.env.PROOF_TAG + " one\n");
  await closed;
  const lines = proof.readLines(2, new Promise(() => {}), "batch");
  const second = open(proof);
  const drained = once(second, "close");
  second.write(proof.env.PROOF_TAG + " se");
  second.end("cond\ntrailing");
  assert.deepEqual(await lines, ["one", "second"]);
  await drained;
}
