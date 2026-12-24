// Contract: the frozen-baseline provenance guard runs in CI. ci.json regression
// discovers only `test_ci_codex*.py`, so `pnpm test` (the unit job) runs the
// standard-library guard scripts/tests/test_frozen_baseline_is_provenance.py here.
import { expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const GUARD = "test_frozen_baseline_is_provenance.py";

// spawnSync blocks the event loop, so only the child's own limit can stop a hung
// interpreter: it ends as ETIMEDOUT in run.error, which goes into the failure
// message. The test has no clock of its own: starting Python took 1178ms in run
// 43287696855 and 6080ms in run 43293575660 (PR #219) on the same runner image,
// so one timed the host (docs/design/no-admitted-failure.md).
// source: a hang guard, not a cost; the two job logs above.
const GUARD_PROCESS_TIMEOUT_MS = 25_000;

test("plan and calibration sources carry no commit gate", { timeout: 0 }, () => {
  const run = spawnSync(
    // The Windows runner image and python.org installers name it `python`.
    process.platform === "win32" ? "python" : "python3",
    ["-I", "-B", "-m", "unittest", "discover", "-s", "scripts/tests", "-p", GUARD, "-v"],
    { cwd: ROOT, encoding: "utf8", timeout: GUARD_PROCESS_TIMEOUT_MS },
  );
  const output = [run.error, run.stdout, run.stderr].filter(Boolean).join("\n");
  expect(run.status, output).toBe(0);
  expect(output).toMatch(/^Ran 3 tests/m);
});
