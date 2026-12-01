/**
 * CPU time this process has run, user and system, in milliseconds.
 *
 * The growth ratios of the *.perf.ts files compare the cost of an input with
 * the cost of twice that input. The wall clock also counts the time the
 * process waited for a core: on a shared runner that wait lands unevenly on
 * the two sizes, and a linear workload read 3.08 and 3.14 against a ceiling
 * of 3.0 on gate-macos (run 46556596148; 1.3 and 2.0 on an idle workstation).
 * CPU time counts the cycles the process ran and not the wait, so the load
 * drops out of the quotient, and a quadratic worker still costs about four
 * times the cycles per doubling.
 *
 * source: process.cpuUsage() (Node.js, getrusage of the process), as in the
 * helper of closed PR #407 (packages/validation/src/__tests__/cpu-clock.ts on
 * fix/process-test-timeouts); the load measurement is in the commit that adds
 * this file.
 */
export function cpuMillis(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}
