// Owned test processes only. Each holder records any natural release before closing its proof
// descriptor. Neither ordinary completion nor a guard expiry can be mistaken for cancellation.
const { spawn } = require("node:child_process");
const { appendFileSync, openSync, statSync, watch } = require("node:fs");
const { ALIVE, MARKER, RELEASE, SURVIVOR } = process.env;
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
  // The leader registered its release watch before spawning us; both now hold the proof FIFO.
  appendFileSync(MARKER, process.ppid + " " + process.pid + "\n");
} else {
  const writer = openSync(ALIVE, "w");
  spawn(process.execPath, [__filename, "leaf"], { stdio: ["ignore", "ignore", "ignore", writer] });
}
