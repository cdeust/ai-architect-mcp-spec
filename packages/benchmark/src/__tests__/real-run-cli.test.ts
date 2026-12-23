import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { appendFile, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SpawnSubagentsActionSchema } from "@prd-gen/orchestration";
import { loadArms } from "../real-run/plan-file.js";
import { runBench } from "../real-run/run-bench.js";
import { cannedInvoke } from "../real-run/canned-ports.js";
import type { Row, RunRecord } from "../real-run/types.js";
import { expect, it, vi } from "vitest";

import { harness, localCli, posixTest, tempDirectory } from "./real-run-cli-harness.js";

// The compiled entry is bounded by this guard, which fails its case by name, and the calls of a plan by its
// call_timeout_ms; a case has no clock of its own (docs/design/no-admitted-failure.md).
// source: a hang guard, not a cost: the entry takes 1 s of processor time (2026-12-23).
const ENTRY_GUARD_MS = 30_000;
vi.setConfig({ testTimeout: 0 });

const cwd = fileURLToPath(new URL("../../", import.meta.url));
function cli(...args: string[]) {
  return spawnSync(process.execPath, ["dist/src/real-run/cli.js", ...args], {
    cwd, encoding: "utf8", env: { PATH: "" }, timeout: ENTRY_GUARD_MS,
  });
}

it("wires process arguments, error output and exit code in the compiled entry", () => {
  const result = cli("--dry-run");
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stderr).toBe("Expected --plan <file.json> --out <dir>\n");
});

it("requires explicit cost acceptance before opening a live plan", async () => {
  const result = await localCli({}, "--plan", "absent.json", "--out", ".");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Live runs require --i-accept-model-cost");
  expect(result.stdout).toBe("");
});

it("refuses a native Windows live run before reading the plan or acquiring resources", async () => {
  const loadArms = vi.fn();
  const invoker = vi.fn();
  const once = vi.fn();
  const result = await harness({}, { platform: "win32", loadArms, invoker, once }).run(
    "--i-accept-model-cost", "--plan", "absent.json", "--out", "out",
  );
  expect(result).toEqual({
    status: 1, stdout: "", stderr: "Live runs require macOS or Linux; use --dry-run on this host.",
  });
  expect(loadArms).not.toHaveBeenCalled();
  expect(invoker).not.toHaveBeenCalled();
  expect(once).not.toHaveBeenCalled();
});

function collectDryRunJournal() {
  // Exercise the dry-run contract, not the disk's per-row flush latency.
  // Keep each append and its requested flush, then batch one fixture flush per arm.
  const journals = new Map<string, string[]>();
  const append: ReturnType<typeof harness>["io"]["append"] = (path, data, options) => {
    expect(options).toEqual({ flush: true });
    if (typeof path !== "string" || typeof data !== "string") throw new Error("Expected a text journal append");
    expect(data.endsWith("\n")).toBe(true);
    expect(data.indexOf("\n")).toBe(data.length - 1); // Exactly one JSON line per append.
    const rows = journals.get(path) ?? [];
    rows.push(data);
    journals.set(path, rows);
  };
  return { append, journals };
}

type DryRunRecord = RunRecord & { dry_run: boolean; arm_order_so_far: string[] };

async function readDryRunArm(out: string, arm: string, journals: ReadonlyMap<string, string[]>) {
  const file = (name: string) => join(out, arm, name);
  const journal = file("rows.jsonl");
  expect(await readFile(journal, "utf8")).toBe(""); // The CLI, not the fixture, opened it.
  const entries = journals.get(journal);
  if (!entries) throw new Error(`No rows appended to ${journal}`);
  const expectedJournal = entries.join("");
  await appendFile(journal, expectedJournal, { flush: true });
  const record = JSON.parse(await readFile(file("record.json"), "utf8")) as DryRunRecord;
  const sections: unknown = JSON.parse(await readFile(file("sections.json"), "utf8"));
  const rows = await readFile(journal, "utf8");
  expect(rows).toBe(expectedJournal); // Preserve the actual append order on disk.
  return { arm, appendCount: entries.length, record, sections,
    rows: rows.trimEnd().split("\n").map(line => JSON.parse(line) as Row) };
}

function expectDryRunSummary(stdout: string, summary: string, arms: readonly string[]) {
  expect(stdout).toMatch(/standard-as-emitted:[^\n]*\n  Expected by model: session=20, haiku=6, sonnet=1/);
  expect(stdout).toMatch(/standard-tiered:[^\n]*\n  Expected by model: session=0, haiku=6, sonnet=21/);
  for (const output of [stdout, summary]) {
    expect(output).toContain("Unmetered calls count as zero toward arm dollar limits and the plan cap");
    expect(output).toContain("max_unmetered_calls");
  }
  expect(summary).toContain("Reported models");
  expect(summary).toContain("Later arms can read the prompt cache earlier arms wrote.");
  expect(summary).toContain(`Arm execution order: ${arms.join(" → ")}`);
  expect(summary).toContain("Reducer quality columns are diagnostics. Inspect sections.json");
  expect(summary).toContain("| canned |");
}

function expectDryRunArm(
  { arm, appendCount, record, sections, rows }: Awaited<ReturnType<typeof readDryRunArm>>,
  arms: readonly string[], stdout: string, summary: string,
) {
  const count = arm.startsWith("tiny") ? 12 : 27;
  expect(stdout).toContain(`${arm}: ${count} expected invocations (canned)`);
  expect(record).toMatchObject({ dry_run: true, totals: { invocations: count, cost_usd: 0, errors: 0 },
    quality: { hard_output_score: 0.85, outcome: { status: "needs_attention" } } });
  expect(record.measurement_scope).toContain("Host session cost is not measured");
  expect(summary).toContain(record.measurement_scope);
  expect(record.arm_order_so_far).toEqual(arms.slice(0, arms.indexOf(arm) + 1));
  expect(record.rows[0]).toMatchObject({ isolation: "none", agent_type: expect.any(String) });
  expect(sections).toEqual(record.sections);
  expect(sections).toContainEqual({
    section_type: "overview",
    status: expect.any(String),
    attempt: expect.any(Number),
    violation_count: expect.any(Number),
    content: expect.stringMatching(/\S/),
  });
  // Parallel journals append as calls complete, while the record keeps plan order.
  const byInvocation = (entries: readonly Row[]) =>
    new Map(entries.map(row => [JSON.stringify([row.batch_id, row.invocation_id]), row]));
  expect(record.rows).toHaveLength(count);
  const recorded = byInvocation(record.rows);
  expect(appendCount).toBe(count);
  expect(rows).toHaveLength(count);
  const journaled = byInvocation(rows);
  expect(journaled.size).toBe(count);
  expect(journaled).toEqual(recorded);
  const draft = record.rows.find(row => row.purpose === "draft");
  expect(draft?.used.model).toBe(arm.includes("tiered") ? "sonnet" : "session");
  expect(summary).toContain(`| ${arm} | 0 | 0 |`);
}

it("writes five dry-run records and the comparison without an installed model CLI", async () => {
  const out = await tempDirectory("real-run-test-");
  try {
    const once = vi.fn();
    const invoker = vi.fn();
    const { append, journals } = collectDryRunJournal();
    const result = await harness({}, { platform: "win32", once, invoker, append }).run(
      "--dry-run", "--plan", "real-run/plans/pilot.json", "--out", out,
    );
    expect(once).not.toHaveBeenCalled();
    expect(invoker).not.toHaveBeenCalled();
    expect(result.status, result.stderr).toBe(0);
    const arms = ["standard-as-emitted", "tiny-as-emitted", "standard-tiered", "tiny-tiered", "standard-tiered-parallel"];
    expect((await readdir(out)).sort()).toEqual([...arms, "summary.md"].sort());
    expect(journals.size).toBe(arms.length);
    const summary = await readFile(join(out, "summary.md"), "utf8");
    expectDryRunSummary(result.stdout, summary, arms);
    for (const arm of arms) {
      expectDryRunArm(await readDryRunArm(out, arm, journals), arms, result.stdout, summary);
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

it("loads a bounded smoke arm with Haiku at low effort for every reducer purpose", async () => {
  const arms = await loadArms(join(cwd, "real-run/plans/smoke.json"));
  expect(arms).toHaveLength(1);
  const { plan } = arms[0];
  expect(plan).toMatchObject({
    prd_context: "feature",
    request_size: "tiny",
    mode: "sequential",
    limits: { max_invocations: 30, max_cost_usd: 1, max_steps: 120 },
    call_timeout_ms: 180000,
  });
  for (const purpose of SpawnSubagentsActionSchema.shape.purpose.options) {
    expect(plan.policy).toHaveProperty(purpose, { model: "haiku", effort: "low" });
  }
  const dry = await runBench(plan, { invoke: cannedInvoke, record: () => {}, clock: Date.now });
  expect(dry.terminal.kind).toBe("done");
  expect(dry.rows).toHaveLength(12);
});

it("requires plan limits, merges per-arm overrides, and journals a stopped CLI run", async () => {
  const out = await tempDirectory("bench-limits-");
  try {
    const file = join(out, "plan.json");
    const pilot = JSON.parse(await readFile(join(cwd, "real-run/plans/pilot.json"), "utf8"));
    expect(pilot.limits).toEqual({ max_invocations: 60, max_cost_usd: 6, max_unmetered_calls: 2, max_steps: 200 });
    expect(pilot.call_timeout_ms).toBe(600000);
    pilot.arms = [{ ...pilot.arms[0], limits: { max_invocations: 1 } }];
    await writeFile(file, JSON.stringify({ ...pilot, limits: undefined }));
    await expect(loadArms(file)).rejects.toThrow(/limits/);
    await writeFile(file, JSON.stringify(pilot));
    const result = await localCli({}, "--dry-run", "--plan", file, "--out", out);
    expect(result.status).toBe(1);
    const dir = join(out, pilot.arms[0].name);
    const record = JSON.parse(await readFile(join(dir, "record.json"), "utf8"));
    expect(record.plan.limits).toEqual({ ...pilot.limits, max_invocations: 1 });
    expect(record.terminal).toEqual({ kind: "stopped", reason: "max_invocations" });
    expect(record.rows).toHaveLength(1);
    expect(JSON.parse(await readFile(join(dir, "rows.jsonl"), "utf8"))).toEqual(record.rows[0]);
    expect(JSON.parse(await readFile(join(dir, "sections.json"), "utf8"))).toEqual(record.sections);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

posixTest("journals a metered stand-in response through the CLI before the cost stop", async () => {
  const out = await tempDirectory("bench-stand-in-");
  try {
    const plan = JSON.parse(await readFile(join(cwd, "real-run/plans/smoke.json"), "utf8"));
    plan.limits.max_cost_usd = 0.0001;
    const file = join(out, "plan.json");
    await writeFile(file, JSON.stringify(plan));
    const fixture = join(cwd, "src/__tests__/fixtures/claude-cli-result.json");
    const executable = join(out, "claude");
    await writeFile(executable, '#!/bin/sh\n/bin/cat >/dev/null\nexec /bin/cat "$FIXTURE"\n', { mode: 0o700 });
    const result = await localCli({ PATH: out, FIXTURE: fixture }, "--plan", file, "--out", out, "--i-accept-model-cost");
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toContain("session=0, haiku=12");
    const dir = join(out, "smoke");
    const row = JSON.parse(await readFile(join(dir, "rows.jsonl"), "utf8"));
    expect(row).toMatchObject({ purpose: "probe", used: { model: "haiku", effort: "low" },
      usage: { model_reported: "claude-haiku-5-5", input_tokens: 2, output_tokens: 4 } });
    const record = JSON.parse(await readFile(join(dir, "record.json"), "utf8"));
    expect(record.terminal).toEqual({ kind: "stopped", reason: "max_cost_usd" });
    expect(record.rows).toEqual([row]);
    expect((await readdir(dir)).filter(name => name.startsWith("call-"))).toEqual([]);
    const summary = await readFile(join(out, "summary.md"), "utf8");
    expect(summary).toContain("| 3777 | 1.00× |");
    expect(summary).toContain("| claude-haiku-5-5 |");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

it.each([["tiny-as-emitted"], ["summary.md"], ["tiny-as-emitted", "summary.md"]])(
  "refuses existing outputs before the first arm (%s)", async (...names) => {
    const out = await tempDirectory("bench-conflict-");
    try {
      for (const name of names) {
        if (name === "summary.md") await writeFile(join(out, name), "original");
        else await mkdir(join(out, name));
      }
      const result = await localCli({}, "--dry-run", "--plan", "real-run/plans/pilot.json", "--out", out);
      expect(result.status).toBe(1);
      const existing = ["summary.md", "tiny-as-emitted"].filter(name => names.includes(name));
      expect(result.stderr).toBe(`Output already exists in ${out}: ${existing.join(", ")}`);
      expect(await readdir(out)).toEqual([...names].sort());
      expect(result.stdout).toBe("");
      if (names.includes("summary.md")) expect(await readFile(join(out, "summary.md"), "utf8")).toBe("original");
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  },
);

posixTest("journals mixed-model billing and the whole stderr of an unsuccessful CLI", async () => {
  const out = await tempDirectory("bench-cli-error-");
  try {
    const fixture = JSON.parse(await readFile(join(cwd, "src/__tests__/fixtures/claude-cli-result.json"), "utf8"));
    fixture.is_error = true;
    fixture.subtype = "error_during_execution";
    fixture.errors = ["provider message"];
    delete fixture.result;
    fixture.modelUsage.other = { inputTokens: 3, costUSD: 0.25 };
    await writeFile(join(out, "response"), JSON.stringify(fixture));
    await writeFile(join(out, "diagnostic"), "retry detail " + "x".repeat(12000) + "end-marker");
    await writeFile(join(out, "claude"), '#!/bin/sh\n/bin/cat "$DATA/diagnostic" >&2\n/bin/cat "$DATA/response"\nexit 1\n', { mode: 0o700 });
    const result = await localCli({ PATH: out, DATA: out }, "--i-accept-model-cost",
      "--plan", "real-run/plans/smoke.json", "--out", out);
    expect(result.status).toBe(1);
    const row = JSON.parse(await readFile(join(out, "smoke/rows.jsonl"), "utf8"));
    expect((await readdir(join(out, "smoke"))).filter(name => name.startsWith("call-"))).toEqual([]);
    for (const message of ["error_during_execution", "provider message", "retry detail"]) expect(row.error).toContain(message);
    expect(row.error).toContain("x".repeat(12000) + "end-marker");
    expect(row.usage.per_model.other).toEqual(fixture.modelUsage.other);
    expect(row.usage.cost_usd).toBe(fixture.total_cost_usd);
    const summary = await readFile(join(out, "summary.md"), "utf8");
    expect(summary).toContain(`${row.batch_id}/${row.invocation_id}`);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

posixTest("checks the summed reported spend between arms in execution order and uses fresh call directories", async () => {
  const out = await tempDirectory("bench-plan-cap-");
  try {
    const plan = JSON.parse(await readFile(join(cwd, "real-run/plans/smoke.json"), "utf8"));
    plan.arms = ["a", "b", "c"].map(name => ({ ...plan.arms[0], name }));
    plan.order = "reversed";
    plan.plan_max_cost_usd = 0.5;
    const file = join(out, "plan.json");
    await writeFile(file, JSON.stringify(plan));
    const fixture = JSON.parse(await readFile(join(cwd, "src/__tests__/fixtures/claude-cli-result.json"), "utf8"));
    fixture.is_error = true;
    fixture.total_cost_usd = 0.5;
    await writeFile(join(out, "response"), JSON.stringify(fixture));
    const script = ['#!/bin/sh', 'pwd >> "$DATA/cwds"', '/bin/ls -A >> "$DATA/contents"', '/bin/cat "$DATA/response"'].join("\n");
    await writeFile(join(out, "claude"), script, { mode: 0o700 });
    const result = await localCli({ PATH: out, DATA: out }, "--i-accept-model-cost",
      "--plan", file, "--out", out);
    expect(result.status).toBe(1);
    expect(result.stdout.split("\n")[0]).toContain("3 × 1 = 3 USD across arms. Plan cap 0.5 USD");
    const dirs = (await readFile(join(out, "cwds"), "utf8")).trim().split("\n");
    expect(dirs).toHaveLength(1);
    expect(dirs[0]).toMatch(/\/c\/call-[^/]+$/);
    expect(await readdir(out)).not.toContain("b");
    expect(await readFile(join(out, "contents"), "utf8")).toBe("");
    expect(await readdir(out)).not.toContain("a");
    const summary = await readFile(join(out, "summary.md"), "utf8");
    for (const name of ["b", "a"]) expect(summary).toContain(`${name}: skipped because the plan cap is exhausted`);
    expect(summary).toContain("Arm execution order: c");
    for (const missing of ["max_unmetered_calls", "plan_max_cost_usd"]) {
      const invalid = structuredClone(plan);
      delete (missing === "max_unmetered_calls" ? invalid.limits : invalid)[missing];
      await writeFile(file, JSON.stringify(invalid));
      await expect(loadArms(file)).rejects.toThrow(missing);
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

posixTest.each([[0.9, 0.2], [0.90000005, 0.199999]])("floors the remaining plan budget after two $%s calls", async (cost, remainder) => {
  const out = await tempDirectory("bench-remainder-");
  try {
    const plan = JSON.parse(await readFile(join(cwd, "real-run/plans/smoke.json"), "utf8"));
    plan.arms = ["first", "second"].map(name => ({ ...plan.arms[0], name }));
    const file = join(out, "plan.json");
    await writeFile(file, JSON.stringify(plan));
    const fixture = JSON.parse(await readFile(join(cwd, "src/__tests__/fixtures/claude-cli-result.json"), "utf8"));
    await writeFile(join(out, "response"), JSON.stringify({ ...fixture, total_cost_usd: cost }));
    await writeFile(join(out, "claude"), '#!/bin/sh\n/bin/cat >/dev/null\n/bin/cat "$DATA/response"\n', { mode: 0o700 });
    const result = await localCli({ PATH: out, DATA: out }, "--i-accept-model-cost",
      "--plan", file, "--out", out);
    expect(result.status).toBe(1);
    const [first, second] = await Promise.all(plan.arms.map(async ({ name }: { name: string }) =>
      JSON.parse(await readFile(join(out, name, "record.json"), "utf8"))));
    expect(first.totals.cost_usd).toBe(2 * cost);
    expect(first.configured_limits).toEqual(plan.limits);
    expect(first.effective_limits).toEqual(plan.limits);
    expect(second.configured_limits).toEqual(plan.limits);
    expect(second.effective_limits).toEqual({ ...plan.limits, max_cost_usd: remainder });
    expect(second.plan.limits).toEqual(second.effective_limits);
    expect(second.rows).toHaveLength(1);
    expect(first.totals.cost_usd + second.totals.cost_usd).toBeLessThanOrEqual(2 + cost);
    expect(result.stdout.split("\n")[0]).toContain("plus at most one in-flight batch or call");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

posixTest("journals a timeout and removes its call directory", async () => {
  const out = await tempDirectory("bench-cli-timeout-");
  try {
    const plan = JSON.parse(await readFile(join(cwd, "real-run/plans/smoke.json"), "utf8"));
    const file = join(out, "plan.json");
    await writeFile(file, JSON.stringify({ ...plan, call_timeout_ms: 200 }));
    await writeFile(join(out, "claude"), "#!/bin/sh\nexec /bin/sleep 10\n", { mode: 0o700 });
    const result = await localCli({ PATH: out }, "--i-accept-model-cost",
      "--plan", file, "--out", out);
    expect(result.status).toBe(1);
    const dir = join(out, "smoke");
    expect(JSON.parse(await readFile(join(dir, "rows.jsonl"), "utf8")).error).toBe("Claude CLI timed out after 200 ms");
    expect((await readdir(dir)).filter(name => name.startsWith("call-"))).toEqual([]);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
posixTest("journals a failed workspace removal and runs the next arm", async () => {
  const out = await tempDirectory("bench-kept-");
  const marker = join(out, "first-workspace");
  try {
    const alias = join(out, "alias");
    await symlink(out, alias);
    const plan = JSON.parse(await readFile(join(cwd, "real-run/plans/smoke.json"), "utf8"));
    plan.arms = ["first", "second"].map(name => ({ ...plan.arms[0], name, limits: { max_invocations: 1 } }));
    const file = join(out, "plan.json");
    await writeFile(file, JSON.stringify(plan));
    await writeFile(join(out, "claude"), [
      "#!/bin/sh", '/bin/cat >/dev/null', 'if [ ! -f "$MARKER" ]; then', '  pwd > "$MARKER"', 'fi',
      'exec /bin/cat "$FIXTURE"',
    ].join("\n"), { mode: 0o700 });
    const fixture = join(cwd, "src/__tests__/fixtures/claude-cli-result.json");
    // The removal is refused by the port that removes (production-io.ts gives it rmSync), for whichever account runs
    // this: a folder whose mode forbids its removal refuses no removal to uid 0, which modes do not bind.
    const refusal = (path: unknown) => `EACCES: permission denied, rmdir '${path}'`;
    const host = harness({ PATH: out, MARKER: marker, FIXTURE: fixture }, {
      rm(path, options) {
        if (path === readFileSync(marker, "utf8").trim()) throw Object.assign(new Error(refusal(path)), { code: "EACCES" });
        rmSync(path, options);
      },
    });
    const result = await host.run("--i-accept-model-cost", "--plan", file, "--out", alias);
    const kept = (await readFile(marker, "utf8")).trim();
    for (const name of ["first", "second"]) {
      const dir = join(out, name);
      const row = JSON.parse(await readFile(join(dir, "rows.jsonl"), "utf8"));
      expect(row).toMatchObject({ error: null, workspace_kept: name === "first" });
      if (name === "first") expect(row.workspace_path).toBe(kept);
      if (name === "first") expect(row.workspace_removal_error).toBe(`Error: ${refusal(kept)}`);
      expect((await readdir(dir)).filter(entry => entry.startsWith("call-"))).toEqual(name === "first" ? [basename(kept)] : []);
      const record = JSON.parse(await readFile(join(dir, "record.json"), "utf8"));
      expect(record.rows).toEqual([row]);
      expect(JSON.parse(await readFile(join(dir, "sections.json"), "utf8"))).toEqual(record.sections);
    }
    expect(result.status).toBe(1); // Both arms stop at one invocation.
    expect(await readFile(join(out, "summary.md"), "utf8")).toContain(kept);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
it("reports a configured zero arm limit while the plan still has budget", async () => {
  const out = await tempDirectory("bench-zero-arm-");
  try {
    const plan = JSON.parse(await readFile(join(cwd, "real-run/plans/smoke.json"), "utf8"));
    plan.arms[0].limits = { max_cost_usd: 0 };
    await writeFile(join(out, "plan.json"), JSON.stringify(plan));
    const result = await localCli({}, "--dry-run", "--plan", join(out, "plan.json"), "--out", out);
    const reason = "smoke: skipped because the configured arm limit is zero";
    expect(result.stderr).toContain(reason);
    expect(await readFile(join(out, "summary.md"), "utf8")).toContain(reason);
    expect(await readdir(out)).not.toContain("smoke");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
posixTest("keeps the numeric limit below the decimal remainder when adjacent numbers are dollars apart", async () => {
  const out = await tempDirectory("bench-large-cap-");
  try {
    const plan = JSON.parse(await readFile(join(cwd, "real-run/plans/smoke.json"), "utf8"));
    plan.plan_max_cost_usd = 1e16;
    plan.limits = { ...plan.limits, max_cost_usd: 1e16, max_invocations: 1 };
    plan.arms = ["first", "second"].map(name => ({ ...plan.arms[0], name }));
    await writeFile(join(out, "plan.json"), JSON.stringify(plan));
    const fixture = join(cwd, "src/__tests__/fixtures/claude-cli-result.json");
    await writeFile(join(out, "claude"), '#!/bin/sh\n/bin/cat >/dev/null\nexec /bin/cat "$FIXTURE"\n', { mode: 0o700 });
    const result = await localCli({ PATH: out, FIXTURE: fixture }, "--i-accept-model-cost",
      "--plan", join(out, "plan.json"), "--out", out);
    expect(result.status).toBe(1);
    const second = JSON.parse(await readFile(join(out, "second/record.json"), "utf8"));
    expect(second.effective_limits.max_cost_usd).toBe(9999999999999998);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
