/**
 * CPU time this thread has run, user and system, in milliseconds.
 *
 * The growth exponents of the *.perf.ts files (growth.ts) compare the cost of
 * one case on four sizes of its input. The wall clock also counts the time the
 * process waited for a core: on a shared runner that wait lands unevenly on the
 * sizes, and a linear workload read 3.08 and 3.14 against the old ratio
 * ceiling of 3.0 on gate-macos (run 46556596148). The CPU time of the process
 * (process.cpuUsage) still counts the threads the engine runs beside the code
 * (the concurrent collector, the compiler), whose work lands on any sample; the
 * CPU time of this thread counts the code that runs the case.
 *
 * source: process.threadCpuUsage() (Node.js 23.9 and later; this repository
 * runs 26.11.1), owner decision on #419 (2026-12-01).
 */
export function cpuMillis(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}
