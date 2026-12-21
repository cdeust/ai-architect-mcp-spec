// Contract: ci.json must exercise its built bundle through the existing runtime
// and MCPB entrypoints. Sources: scripts/smoke-portable-hosts.mjs and
// scripts/release/smoke-mcpb.sh; no model or native client account is involved.
import { afterEach, expect, test } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ci = JSON.parse(readFileSync(join(ROOT, "ci.json"), "utf8"));
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const COMMAND = ci.e2e;
const installer = /\bnpm install -g (pnpm\S*)/g;
const packageManager = manifest.packageManager ?? [...ci.unit.matchAll(installer)][0]?.[1];
const REQUIRED = [
  ["npm", "install", "-g", packageManager],
  ["pnpm", "install", "--frozen-lockfile"],
  ["node", "scripts/check-dist-in-sync.mjs", "--rebuild"],
  ["node", "scripts/check-dist-in-sync.mjs"],
  ["pnpm", "run", "test:portable"],
  ["pnpm", "run", "test:portable:runtime"],
  ["bash", "scripts/release/smoke-mcpb.sh"],
];
const temporary = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "spec-ci-e2e-"));
  temporary.push(root);
  const log = join(root, "calls.jsonl");
  const stub = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const call = [path.basename(process.argv[1]), ...process.argv.slice(2)];
fs.appendFileSync(process.env.CI_E2E_CALLS, JSON.stringify(call) + '\\n');
if (JSON.stringify(call) === process.env.CI_E2E_FAIL) process.exit(42);
`;
  for (const executable of ["npm", "pnpm", "bash", "node"]) {
    const path = join(root, executable);
    writeFileSync(path, stub);
    chmodSync(path, 0o755);
  }
  return { root, log };
}

// source: a hang guard of one run of the command, not a cost: a run took about 0.5 s under the delivery gate.
const COMMAND_TIMEOUT_MS = 30_000;

function execute({ root, log }, fail = null) {
  writeFileSync(log, "");
  const result = spawnSync("/bin/bash", ["-eo", "pipefail", "-c", COMMAND], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    env: {
      ...process.env,
      PATH: `${root}:${process.env.PATH}`,
      CI_E2E_CALLS: log,
      CI_E2E_FAIL: JSON.stringify(fail),
    },
  });
  const lines = readFileSync(log, "utf8").trim();
  return { result, calls: lines ? lines.split("\n").map(JSON.parse) : [] };
}

// The e2e job runs on Linux only, and this harness is POSIX: /bin/bash, and
// stand-in executables that are shebang scripts. The same steps run on macOS
// and Windows inside the environment command (scripts/tests/test_ci_platforms.py).
const posix = process.platform !== "win32";

test.skipIf(!posix)("E2E builds once and tests manifest, portable runtime and staged MCPB in order", () => {
  expect(packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
  // Dependabot reads engines before guessing the writer from lockfileVersion.
  // pnpm 11 drops the patch path that frozen pnpm 10 installs require (#498, #499).
  expect(manifest.engines.pnpm).toBe("^" + packageManager.slice("pnpm@".length));
  for (const command of Object.values(ci).filter((value) => typeof value === "string")) {
    for (const [, declaration] of command.matchAll(installer)) {
      expect(declaration).toBe(packageManager);
    }
  }
  const { result, calls } = execute(fixture());
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(calls).toEqual(REQUIRED);
});

// The case runs the E2E command once per required step, each run a bash and its stand-ins, each bounded by
// COMMAND_TIMEOUT_MS; the case has no wall-clock bound of its own. It had 30 s, set after a run over vitest's 5 s
// default on a loaded machine (3425 ms, 3596 ms, then over 5000 ms under the delivery gate, 2026-11-18): a bound
// that timed the host.
test.skipIf(!posix)("each failed E2E prerequisite or acceptance check stops all later commands", { timeout: 0 }, () => {
  const files = fixture();
  for (const [index, failure] of REQUIRED.entries()) {
    const { result, calls } = execute(files, failure);
    expect(result.error).toBeUndefined();
    expect(result.status, JSON.stringify(failure)).toBe(42);
    expect(calls).toEqual(REQUIRED.slice(0, index + 1));
  }
});
