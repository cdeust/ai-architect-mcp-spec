// Owned test processes only. Each holder records any natural release before closing its proof
// descriptor. Neither ordinary completion nor a guard expiry can be mistaken for cancellation.
const { spawn } = require("node:child_process");
const { appendFileSync, statSync, watch, writeSync } = require("node:fs");
const { PROOF_PORT, PROOF_TAG, RELEASE, SURVIVOR } = process.env;
// source: failure-only watchdog; earlier than the smoke plan's independent 180 s call timeout.
const WATCHDOG_MS = 30_000;
function survived(reason) {
  appendFileSync(SURVIVOR, process.pid + ": " + reason + "\n");
  process.exit(1);
}
// Directory watches use FSEvents on macOS and fail with EMFILE in the gate.
// Only the owned file matters. Subscribe before checking its latched state:
// either a prior release is already visible or a later write notifies us.
function checkRelease() {
  if (statSync(RELEASE).size !== 0) survived("released");
}
watch(RELEASE, checkRelease).on("error", error => survived("watch " + error.code));
checkRelease();
setTimeout(() => survived("watchdog"), WATCHDOG_MS);
if (process.argv[2] === "leaf") {
  // The leader keeps its end open; this child holds a duplicate of that
  // same stream at fd 3. Its line proves inheritance, not just a connection.
  writeSync(3, PROOF_TAG + " " + process.ppid + " " + process.pid + "\n");
} else {
  const writer = require("node:net").connect(Number(PROOF_PORT), "127.0.0.1", () => {
    spawn(process.execPath, [__filename, "leaf"], { stdio: ["ignore", "ignore", "ignore", writer] })
      .once("error", error => survived("spawn " + error.code));
  });
  writer.once("error", error => survived("stream " + error.code));
}
