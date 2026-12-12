/**
 * How the work of the regular expressions of a function grows with its input,
 * counted, not timed: a complexity test asserts a count, so its verdict is the
 * same on an idle host and on one running other jobs.
 *
 * The function runs once per size in a child node whose regular expressions
 * are all interpreted and trace each bytecode they execute (one line that
 * starts with `pc` per step), with no compiler and no background thread
 * (ENGINE_FLAGS).
 * The lines are counted as they stream, never kept. The count of a size less
 * the count of size 0 (the start of node and the constant work of the
 * function) is its steps; the exponent of a doubling is log2 of the ratio of
 * the steps: 1 for linear work, 2 for quadratic, 3 for cubic. The count is the
 * engine's own and repeats exactly on one node; another V8 may count other
 * steps, and the exponent, a ratio, is what is asserted.
 *
 * What is counted is the work of regular expressions, `split` and `matchAll`
 * by a pattern included: a loop of plain JavaScript that rescans its input is
 * not seen (the CPU-time growth of growth.ts remains for those cases).
 *
 * The function runs from the built dist (`pnpm build`), which the gate and CI
 * build before the tests. Each child is bounded by STEP_CHILD_TIMEOUT_MS, a
 * hang guard; a case has no wall-clock bound of its own. A child whose count
 * passes the steps the ceiling allows for its size is stopped there: its
 * exponent is then reported at the ceiling, and the case fails without
 * waiting for a quadratic or cubic run to end.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * The exponent a doubling of a case's input must stay under.
 * source: measured on 2026-12-10 at commit 998d6a45 with node 26.11.1: the six
 * cases of test-claims-steps.test.ts read 0.987 to 1.025 over 32, 64 and 128
 * (three runs, the same counts); quadratic work reads 2. The ceiling is the
 * midpoint of the highest measured exponent and 2, 1.51, written 1.5.
 */
export const STEP_EXPONENT_CEILING = 1.5;

/** source: a hang guard, not a cost: one child counts a case of size 128 in 0.1 to 0.3 s on an idle macOS host (2026-12-10). */
export const STEP_CHILD_TIMEOUT_MS = 60_000;

const DRIVER = fileURLToPath(new URL("./regexp-steps-driver.mjs", import.meta.url));

/**
 * The flags of the child, each needed for the count to repeat exactly. Without --jitless and --single-threaded,
 * whether a caller is compiled, by a background thread at a time the host decides, changes which path of
 * `String.prototype.split` runs, and one run in about ten counted one more execution of its pattern (measured on
 * 2026-12-10: 3661 or 3665 steps for one input; 3641 in fifteen of fifteen runs with both flags, four CPU burners
 * beside them included). The results cache of the engine is emptied by the collector, at a time the host decides
 * too. Every pattern is interpreted, so that each step is traced.
 */
const ENGINE_FLAGS = [
  "--jitless", "--single-threaded", "--regexp-interpret-all", "--no-regexp-results-cache", "--trace-regexp-bytecodes",
] as const;

/** The steps of `fn(...args)` from `module`, or `limit` when the count reaches it (the child is then stopped). */
export function regexpSteps(module: URL, fn: string, args: readonly unknown[], limit = Infinity): Promise<number> {
  return countSteps({ module: module.href, fn, args }, limit);
}

/** The steps of the child's run of `request`, or `limit` when the count reaches it (the child is then stopped). */
function countSteps(request: object, limit = Infinity): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...ENGINE_FLAGS, DRIVER], {
      stdio: ["pipe", "pipe", "pipe"], timeout: STEP_CHILD_TIMEOUT_MS,
    });
    let count = 0;
    // Where the reader is in the current line: 0 at its start, 1 after a `p` there, 2 anywhere else. A chunk of
    // the stream may end between the `p` and the `c` of a step's line, so the state carries over from one to the next.
    let state = 0;
    let stopped = false;
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.stdout.on("data", (chunk: Buffer) => {
      for (const byte of chunk) {
        // A step's line starts with "pc" (0x70 0x63); a line ends with 0x0a.
        if (byte === 0x0a) state = 0;
        else if (state === 0 && byte === 0x70) state = 1;
        else {
          if (state === 1 && byte === 0x63) count++;
          state = 2;
        }
      }
      if (!stopped && count >= limit) {
        stopped = true;
        child.kill();
      }
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (stopped) resolve(limit);
      else if (code === 0) resolve(count);
      else reject(new Error(`the step count ended with ${signal ?? `status ${code}`}: ${stderr.trim()}`));
    });
    child.stdin.end(JSON.stringify(request));
  });
}

let probed: Promise<void> | undefined;

/**
 * Whether this node counts the steps of a pattern: the probe, /a*a*b/ on 16
 * then 32 `a`, takes more than three times as many steps on twice the subject
 * (it read 8135 and 50791 on node 26.11.1). The trace that is counted prints on node 26.11.1 and not on a
 * release build of node 24.22.3 (measured 2026-12-10, the official builds),
 * where every count is 0.
 * postcondition: resolves when the probe reads its growth; rejects otherwise,
 *                with "regexp step counter unavailable on node <version>: …",
 *                so a count that cannot be taken never passes.
 */
export function probeStepCounter(): Promise<void> {
  probed ??= (async () => {
    const [small, large] = [await countSteps({ probe: 16 }), await countSteps({ probe: 32 })];
    if (!(small > 0 && large > 3 * small)) {
      throw new Error(`regexp step counter unavailable on node ${process.version}: the probe /a*a*b/ read ${small} ` +
        `steps on 16 a and ${large} on 32, not more than three times as many (--trace-regexp-bytecodes prints no ` +
        "step on this build)");
    }
  })();
  return probed;
}

/**
 * The exponents of the doublings of `sizes` (each twice the one before) for
 * `fn(...argsOf(n))`, after the count of size 0. A count that reaches the
 * steps the ceiling allows (its size's steps at the ceiling) stops there.
 * postcondition: one exponent per doubling, in order.
 */
export async function stepExponents(module: URL, fn: string, argsOf: (n: number) => readonly unknown[],
  sizes: readonly number[]): Promise<number[]> {
  await probeStepCounter();
  const base = await regexpSteps(module, fn, argsOf(0));
  const steps: number[] = [];
  const counts: string[] = [];
  for (const n of sizes) {
    const previous = steps.at(-1);
    // The count at which this size reads the ceiling: there the child is stopped and the exponent is the ceiling.
    const limit = previous === undefined ? Infinity : base + Math.ceil(previous * 2 ** STEP_EXPONENT_CEILING);
    const count = await regexpSteps(module, fn, argsOf(n), limit);
    counts.push(count === limit ? `>=${count} (stopped)` : String(count));
    steps.push(count - base);
  }
  const exponents = steps.slice(1).map((step, i) => Math.log2(step / steps[i]!));
  // Printed, so a run on any host reports its counts: the same node prints the same ones.
  console.log(`steps ${fn}: n=0/${sizes.join("/")} counts=${base}/${counts.join("/")} ` +
    `exponents=${exponents.map((e) => e.toFixed(3)).join("/")}`);
  return exponents;
}
