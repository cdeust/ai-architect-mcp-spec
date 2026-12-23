/**
 * A server of git that takes the connection and says nothing ends the job that merges, which every other merge waits
 * for (docs/design/proved-ci-decisions.md, "One merge at a time"). What the job does then is tested with the resolver,
 * scripts/tests/test_ci_merge_result.py. This is here because it opens a local port, and the check that runs those
 * tests gets none (delivery-gate.json, `ci-contract`).
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const WORKFLOW = new URL("../../.github/workflows/pipeline-post-merge.yml", import.meta.url);

it("git gives up on a server that goes silent, by the limits of the job that merges", async () => {
  const lines = readFileSync(WORKFLOW, "utf8").matchAll(/^ {6}(GIT_\w+): (\d+)\r?$/gm);
  const given = Object.fromEntries([...lines].map(([, name, value]) => [name, value]));
  expect(given).toEqual({ GIT_HTTP_LOW_SPEED_LIMIT: "1", GIT_HTTP_LOW_SPEED_TIME: "60" });
  const sockets = [];
  const server = createServer((socket) => sockets.push(socket));
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  try {
    // Two seconds in place of its sixty.
    const env = { ...process.env, ...given, GIT_HTTP_LOW_SPEED_TIME: "2", LC_ALL: "C", NO_PROXY: "*", no_proxy: "*" };
    const asked = promisify(execFile)("git", ["ls-remote", `http://127.0.0.1:${server.address().port}/`], { env });
    await expect(asked).rejects.toMatchObject({ code: 128, stderr: expect.stringMatching(/too slow|timed out/) });
    expect(sockets.length).toBeGreaterThan(0);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((closed) => server.close(closed));
  }
});
