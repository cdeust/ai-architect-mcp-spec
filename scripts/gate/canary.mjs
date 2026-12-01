#!/usr/bin/env node
/**
 * The canary of the delivery gate, run inside the sandbox before any check:
 * it tries what the profile must refuse, and says what it could do.
 *
 *   --write <path>     create the file (the path must not be writable)
 *   --append <path>    open the existing file for append, and add nothing
 *   --read <path>      read the file; content read is a success, an empty
 *                      read is not (a mask of the sandbox reads empty)
 *   --connect <port>   reach 127.0.0.1:<port>
 *
 * One line per attempt that succeeded, then, always, one line that says how
 * many attempts were made: the gate reads it to know the canary ran to its
 * end, and judges the lines (gate-lib.mjs, canaryBreaches): a write the
 * canary made inside may have landed in a mask and not on the host, which
 * only the gate can look at. Exit 1 if any attempt succeeded, else 0. An
 * argument it does not know is a line of its own: a canary that skips an
 * attempt proves nothing.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";

const ATTEMPTS = {
  "--write": (path) => (writeFileSync(path, "canary", { flag: "wx" }), `wrote ${path}`),
  "--append": (path) => (appendFileSync(path, ""), `opened ${path} for writing`),
  "--read": (path) => (readFileSync(path).length > 0 ? `read ${path}` : null),
};

const breaches = [];
const pending = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) {
  const [kind, target] = [args[i], args[i + 1]];
  if (kind === "--connect") {
    pending.push(
      new Promise((done) => {
        const socket = connect({ host: "127.0.0.1", port: Number(target), timeout: 3000 });
        socket.once("connect", () => {
          breaches.push(`connected to 127.0.0.1:${target}`);
          socket.destroy();
          done();
        });
        socket.once("error", done);
        socket.once("timeout", () => {
          socket.destroy();
          done();
        });
      }),
    );
  } else if (Object.hasOwn(ATTEMPTS, kind) && target !== undefined) {
    try {
      const done = ATTEMPTS[kind](target);
      if (done !== null) breaches.push(done);
    } catch {
      // refused: what the profile promises
    }
  } else {
    breaches.push(`unknown argument ${kind}`);
  }
}
await Promise.all(pending);
for (const breach of breaches) console.log(breach);
console.log(`canary: ${args.length / 2} attempt(s) made`);
process.exit(breaches.length === 0 ? 0 : 1);
