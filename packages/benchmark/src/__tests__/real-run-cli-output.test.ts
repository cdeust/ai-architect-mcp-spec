import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bignumber } from "mathjs";
import { expect, it, vi } from "vitest";
import { effectiveDollars } from "../real-run/cli-budget.js";
import { parsePlan } from "../real-run/plan-file.js";
import { cannedInvoke } from "../real-run/canned-ports.js";
import type { Ports } from "../real-run/types.js";
import { harness } from "./real-run-cli-harness.js";

const smoke = readFileSync(new URL("../../real-run/plans/smoke.json", import.meta.url), "utf8");

const qualityWarning = "smoke: the exported sections include empty or repeated content.";

function cli(invoke: Ports["invoke"], cap = 2) {
  const plan = JSON.parse(smoke);
  plan.limits.max_cost_usd = cap;
  plan.plan_max_cost_usd = cap;
  const write = vi.fn(async (_path: unknown, _data: unknown, _opts?: unknown) => {});
  const host = harness({}, {
    loadArms: async () => parsePlan(plan),
    mkdir: vi.fn(), stat: vi.fn(), append: vi.fn(), writeFile: write,
    invoker: () => invoke,
  });
  const run = () => host.run("--i-accept-model-cost", "--plan", "smoke", "--out", "out");
  function footer() {
    const text = String(write.mock.calls.find(([path]) => path === join("out", "summary.md"))?.[1]);
    return text.slice(text.lastIndexOf("|") + 1);
  }
  return { run, write, footer };
}

it("creates an empty exclusive journal and an exclusive summary for the canned arm", async () => {
  const host = cli(cannedInvoke);
  expect((await host.run()).status).toBe(0);
  expect(host.write).toHaveBeenCalledWith(join("out", "smoke", "rows.jsonl"), "", { flag: "wx" });
  expect(host.write).toHaveBeenCalledWith(join("out", "summary.md"), expect.any(String), { flag: "wx" });
  expect(host.footer()).toBe("\n\nArm execution order: smoke\n");
});

it("lists only retained paths and writes the exact workspace footer", async () => {
  let index = 0;
  const host = cli(async (inv, _used, row) => {
    index++;
    row.workspace_kept = index <= 2;
    if (index !== 2) row.workspace_path = `/call/${index}`;
    return cannedInvoke(inv);
  });
  expect((await host.run()).status).toBe(0);
  expect(host.footer()).toBe("\n\nKept workspaces\n\n- /call/1\n\nArm execution order: smoke\n");
});

it("writes the summary after a call without usage", async () => {
  const host = cli(async () => ({ text: "", usage: null, error: "provider unavailable" }));
  const result = await host.run();
  expect(result.status).toBe(1);
  expect(result.stderr).toBe("");
  expect(host.footer()).toBe("\n\nArm execution order: smoke\n");
});

it("detects overspend by the smallest charge against a large plan cap", async () => {
  let calls = 0;
  const cap = 1e308;
  const host = cli(async inv => {
    const result = await cannedInvoke(inv);
    const cost = [Number.MIN_VALUE, cap][calls++] ?? 0;
    return { ...result, usage: { ...result.usage, cost_usd: cost } };
  }, cap);
  const result = await host.run();
  expect(result.status).toBe(1);
  expect(result.stderr).toBe("Plan stopped at 1." + "0".repeat(631) + "5e+308 reported USD (plan_max_cost_usd 1e+308).");
});

it("clamps a negative balance to zero available dollars", () => {
  expect(effectiveDollars(bignumber("-0.5"))).toBe(0);
});

it.each([
  ["ok", true], ["missing section", true], ["short distinct", false], ["long identical", true], ["normal", false],
] as const)("reports section measurements and the appropriate warning for %s output", async (kind, warns) => {
  let draft = 0;
  const host = cli(async inv => {
    const result = await cannedInvoke(inv);
    if (kind === "ok") return { ...result, text: "ok" };
    if (inv.purpose !== "draft") return result;
    if (kind === "missing section" && inv.invocation_id.includes("overview")) return { ...result, text: "" };
    const index = draft++;
    const length = kind === "short distinct" ? 199 : 200 + index % 2;
    const text = kind === "long identical" ? "a".repeat(200) : String.fromCodePoint(0x1f600 + index).repeat(length);
    return { ...result, text };
  });
  expect((await host.run()).status).toBe(0);
  const record = JSON.parse(String(host.write.mock.calls.find(([path]) => path === join("out", "smoke", "record.json"))?.[1]));
  const lengths = record.sections.map((s: { content: string | null }) => [...(s.content ?? "")].length);
  const count = lengths.length;
  expect(count).toBeGreaterThan(1);
  const minimum = Math.min(...lengths);
  const total = lengths.reduce((a: number, b: number) => a + b, 0);
  expect(record.section_content).toMatchObject({ count, total_characters: total, min_characters: minimum });
  if (kind === "missing section") {
    expect(record.section_content).toMatchObject({ min_characters: 0, has_duplicates: false });
  }
  if (kind === "normal") expect(minimum).toBe(200);
  if (kind === "ok") {
    expect(record.quality).toMatchObject({ outcome: { status: "needs_attention" }, hard_output_score: 0.7 });
    expect(minimum).toBe(2);
  }
  const summary = String(host.write.mock.calls.find(([path]) => path === join("out", "summary.md"))?.[1]);
  expect(summary.split("\n").find(line => line.startsWith("| smoke |"))).toContain(`| ${count} | ${total} | ${minimum} |`);
  const warningBlock = warns ? `\n\n${qualityWarning}` : "";
  expect(host.footer()).toBe(`${warningBlock}\n\nArm execution order: smoke\n`);
});

it("reports skipped planning arms in live-mode summaries but does not measure dry runs", async () => {
  const fixture = readFileSync(new URL("../../real-run/plans/prompt-evals.json", import.meta.url), "utf8");
  const plan = JSON.parse(fixture);
  plan.plan_max_cost_usd = 0;
  const write = vi.fn(async (_path: unknown, _data: unknown, _opts?: unknown) => {});
  const invoker = vi.fn();
  const host = harness({}, {
    loadArms: async () => parsePlan(plan),
    mkdir: vi.fn(), stat: vi.fn(), append: vi.fn(), writeFile: write, invoker,
  });
  const result = () => String(write.mock.calls.find(([path]) => path === join("out", "summary.md"))?.[1]);
  expect((await host.run("--i-accept-model-cost", "--plan", "eval", "--out", "out")).status).toBe(1);
  expect(result()).toContain("\n\n## Cost per accepted Plan (pooled planning arms)\n\nAccepted: 0/1; skipped: 1; calls without cost: 0.");
  expect(result()).toContain("API-equivalent USD per accepted Plan: unavailable.");
  write.mockClear();
  await host.run("--dry-run", "--plan", "eval", "--out", "out");
  expect(result()).not.toContain("Cost per accepted Plan");
  expect(invoker).not.toHaveBeenCalled();
});

it("includes metered planning calls but excludes the nonplanning arm from the cost section", async () => {
  const fixture = readFileSync(new URL("../../real-run/plans/prompt-evals.json", import.meta.url), "utf8");
  const plan = JSON.parse(fixture);
  const write = vi.fn(async (_path: unknown, _data: unknown, _opts?: unknown) => {});
  const host = harness({}, {
    loadArms: async () => parsePlan(plan),
    mkdir: vi.fn(), stat: vi.fn(), append: vi.fn(), writeFile: write,
    invoker: () => async (inv, settings, row) => {
      const result = await cannedInvoke(inv, settings, row);
      return { ...result, usage: { ...result.usage, cost_usd: inv.model_route ? 0.01 : 0.1 } };
    },
  });
  await host.run("--i-accept-model-cost", "--plan", "eval", "--out", "out");
  const output = (path: string) => String(write.mock.calls.find(([p]) => p === path)?.[1]);
  const planning = JSON.parse(output(join("out", "planning-define-and-plan", "record.json")));
  const expected = bignumber(0).plus(planning.rows.reduce((n: number) => n + 1, 0)).times("0.01");
  expect(expected.gt(0)).toBe(true);
  expect(output(join("out", "summary.md"))).toContain(
    `\n\n## Cost per accepted Plan (pooled planning arms)\n\nAccepted: 1/1; skipped: 0; calls without cost: 0.\nReported API-equivalent USD across attempted planning arms: ${expected}.\nAPI-equivalent USD per accepted Plan: ${expected}.\n`,
  );
});

it("groups multiple planning attempts by their declared revision strategy", async () => {
  const plan = JSON.parse(readFileSync(new URL("../../real-run/plans/prompt-evals.json", import.meta.url), "utf8"));
  const arm = plan.arms.find((candidate: { planning?: unknown }) => candidate.planning)!;
  plan.arms = ["full-redraft-v1", "full-redraft-v1", "reuse-reviewed-prefix-v1"].map((strategy, i) => ({
    ...arm, name: "strategy-" + i, define_revision_experiment: strategy,
  }));
  const write = vi.fn(async (_path: unknown, _data: unknown, _opts?: unknown) => {});
  const append = vi.fn((_path: unknown, _value: unknown, _opts?: unknown) => {});
  const host = harness({}, {
    loadArms: async () => parsePlan(plan),
    mkdir: vi.fn(), stat: vi.fn(), append, writeFile: write, invoker: () => cannedInvoke,
  });
  const result = await host.run("--i-accept-model-cost", "--plan", "eval", "--out", "out");
  expect(result.status).toBe(0);
  const ids = plan.arms.map(({ name }: { name: string }) => {
    const value = write.mock.calls.find(([p]) => p === join("out", name, "record.json"))?.[1];
    const record = JSON.parse(String(value)) as import("../real-run/types.js").RunRecord;
    expect(record.benchmark_run_id).toMatch(/^[a-f0-9-]{36}$/);
    const journal = append.mock.calls
      .filter(([path]) => path === join("out", name, "rows.jsonl"))
      .map(([, row]) => JSON.parse(String(row)) as import("../real-run/types.js").Row);
    expect(journal).toEqual(record.rows);
    expect(journal.map((row, i) => row.attribution_v1?.attempt === i + 1 &&
      row.attribution_v1.benchmark_run_id === record.benchmark_run_id)).not.toContain(false);
    return record.benchmark_run_id;
  });
  expect(new Set(ids).size).toBe(3);
  const summary = String(write.mock.calls.find(([p]) => p === join("out", "summary.md"))?.[1]);
  expect(summary).toContain("## Cost per accepted Plan (full-redraft-v1)\n\nAccepted: 2/2");
  expect(summary).toContain("## Cost per accepted Plan (reuse-reviewed-prefix-v1)\n\nAccepted: 1/1");
  expect(summary).not.toContain("Cost per accepted Plan (pooled planning arms)");
});

it.each([
  { mode: "--dry-run", cohort: "local-revision", status: 0, message: "Matched configuration only; dry-run observations cannot be used for cost or quality comparisons." },
  { mode: "--i-accept-model-cost", cohort: "clean-first-pass", status: 0, message: "Both arms match the declared cohort. This does not establish equivalent quality or justify adoption." },
  { mode: "--i-accept-model-cost", cohort: "local-revision", status: 1, message: "Paired comparison unavailable:" },
])("reports $cohort at the CLI boundary in $mode mode", async ({ mode, cohort, status, message }) => {
  const plan = JSON.parse(readFileSync(new URL("../../real-run/plans/prompt-evals.json", import.meta.url), "utf8"));
  const arm = plan.arms.find((candidate: { planning?: unknown }) => candidate.planning)!;
  plan.define_pair_case = cohort;
  plan.arms = ["full-redraft-v1", "reuse-reviewed-prefix-v1"].map((strategy, i) => ({
    ...arm, name: "pair-" + i, define_revision_experiment: strategy,
  }));
  const write = vi.fn(async (_path: unknown, _data: unknown, _opts?: unknown) => {});
  const invoker = vi.fn(() => cannedInvoke);
  const host = harness({}, {
    loadArms: async () => parsePlan(plan),
    mkdir: vi.fn(), stat: vi.fn(), append: vi.fn(), writeFile: write, invoker,
  });

  expect((await host.run(mode, "--plan", "eval", "--out", "out")).status).toBe(status);
  const summary = String(write.mock.calls.find(([p]) => p === join("out", "summary.md"))?.[1]);
  expect(summary).toContain("\n\n## Define revision pair: " + cohort + "\n\n" + message);
  expect(summary).toContain(message);
  if (mode === "--dry-run") {
    expect(invoker).not.toHaveBeenCalled();
    expect(summary).not.toContain("Cost per accepted Plan");
  } else {
    expect(invoker).toHaveBeenCalledTimes(2);
    expect(summary).toContain("Cost per accepted Plan (full-redraft-v1)");
    expect(summary).toContain("Cost per accepted Plan (reuse-reviewed-prefix-v1)");
  }
});

it.each([[2.25, "configured arm budget"], [4.25, "was not attempted"]])(
  "does not report a matched pair when first-arm spend %s clips or skips the second arm", async (cost, obstruction) => {
    const plan = JSON.parse(readFileSync(new URL("../../real-run/plans/prompt-evals.json", import.meta.url), "utf8"));
    const arm = plan.arms.find((candidate: { planning?: unknown }) => candidate.planning)!;
    plan.define_pair_case = "clean-first-pass";
    plan.arms = ["full-redraft-v1", "reuse-reviewed-prefix-v1"].map((strategy, i) => ({
      ...arm, name: "pair-" + i, define_revision_experiment: strategy,
    }));
    const write = vi.fn(async (_path: unknown, _data: unknown, _opts?: unknown) => {});
    let first = true;
    const invoke: Ports["invoke"] = async (...args) => {
      const value = await cannedInvoke(...args);
      if (!first) return value;
      first = false;
      return { ...value, usage: { ...value.usage!, cost_usd: cost } };
    };
    const host = harness({}, {
      loadArms: async () => parsePlan(plan),
      mkdir: vi.fn(), stat: vi.fn(), append: vi.fn(), writeFile: write, invoker: () => invoke,
    });
    expect((await host.run("--i-accept-model-cost", "--plan", "eval", "--out", "out")).status).toBe(1);
    const summary = String(write.mock.calls.find(([p]) => p === join("out", "summary.md"))?.[1]);
    expect(summary).toContain(obstruction);
    expect(summary).toContain("Paired comparison unavailable:");
  },
);
