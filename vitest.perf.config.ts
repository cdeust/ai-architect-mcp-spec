import { defineConfig } from "vitest/config";

/**
 * Timing-sensitive assertions, run alone.
 *
 * The growth (anti-ReDoS) checks in `*.perf.ts` compare how long a validator
 * takes on an input and on twice that input. That ratio is only a property of
 * the code when the process is not fighting ~97 other test files for the CPU;
 * inside the parallel workspace it measured the scheduler often enough to fail
 * one full-suite run in six on an unchanged tree.
 *
 * So they are excluded from the default `*.test.ts` glob and run here instead:
 *
 *   fileParallelism: false   nothing else runs while a timing sample is taken
 *   maxWorkers: 1            no sibling worker competes inside this run either
 *   --single-threaded        V8 runs no background compiler or garbage collector
 *                            thread, so the process's CPU time is the work of the
 *                            case and node's own threads (growth.ts refuses to
 *                            measure otherwise)
 *   --expose-gc              growth.ts collects the heap before each sample, so a
 *                            sample pays for its own garbage only
 *
 * Invoked as `pnpm test:perf`, and as its own CI step so a regression is still
 * caught on every push — just not measured through a noisy instrument.
 */
export default defineConfig({
  test: {
    name: "perf",
    include: ["packages/*/src/**/*.perf.ts"],
    exclude: ["**/dist/**", "**/node_modules/**", "**/.claude/**"],
    pool: "forks",
    execArgv: ["--single-threaded", "--expose-gc"],
    fileParallelism: false,
    maxWorkers: 1,
    minWorkers: 1,
  },
});
