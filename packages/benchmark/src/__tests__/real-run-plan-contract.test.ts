import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parsePlan } from "../real-run/plan-file.js";

function plan() {
  return JSON.parse(readFileSync(new URL("../../real-run/plans/smoke.json", import.meta.url), "utf8"));
}

it.each(["as-listed", "reversed", undefined])("orders independent arms for %s", order => {
  const data = plan();
  data.order = order;
  data.arms.push({ ...data.arms[0], name: "Beta_9-x", policy: "as-emitted", limits: { max_steps: 3 } });
  const arms = parsePlan(data);
  expect(arms.map(arm => arm.name)).toEqual(order === "reversed" ? ["Beta_9-x", "smoke"] : ["smoke", "Beta_9-x"]);
  for (const { name, plan: arm } of arms) {
    expect(arm.order).toBe(order ?? "as-listed");
    expect(arm.limits).toEqual(name === "smoke" ? data.limits : { ...data.limits, max_steps: 3 });
    expect(arm.policy).toEqual(name === "smoke" ? data.policies.smoke : "as-emitted");
  }
});

it("rejects case-insensitive collisions and inherited policy names", () => {
  const data = plan();
  data.arms.push({ ...data.arms[0], name: "SmOkE" });
  expect(() => parsePlan(data)).toThrow(/^Duplicate arm: SmOkE$/);
  data.arms[1].name = "second";
  data.arms[1].policy = "constructor";
  expect(() => parsePlan(data)).toThrow(/^Unknown policy: constructor$/);
});

it.each(["-abc", "abc/", "a.b", ""])("rejects the entire unsafe output name %j", name => {
  const data = plan();
  data.arms[0].name = name;
  expect(() => parsePlan(data)).toThrow(/"name"/);
});

it.each(["session", "low", "medium", "high"])("accepts %s effort", effort => {
  const data = plan();
  data.policies.smoke.probe.effort = effort;
  expect(parsePlan(data)[0].plan.policy).toMatchObject({ probe: { model: "haiku", effort } });
});

it.each([
  ["order", ""], ["plan_max_cost_usd", -1], ["call_timeout_ms", 0], ["description", ""],
  ["policies.smoke.probe.model", ""], ["policies.smoke.probe.effort", "unknown"],
  ["limits.max_steps", -1], ["limits.max_unmetered_calls", -1], ["limits.max_invocations", 0.5],
  ["limits.max_cost_usd", -1], ["arms.0.mode", ""], ["arms", []],
])("reports the invalid plan field %s", (path, value) => {
  const data = plan();
  const keys = String(path).split(".");
  const field = keys.pop()!;
  keys.reduce((obj, key) => obj[key], data)[field] = value;
  expect(() => parsePlan(data)).toThrow('"' + field + '"');
});

it("keeps revision treatment explicit and refuses to use it outside planning", () => {
  const data = plan();
  data.arms[0].define_revision_experiment = "reuse-reviewed-prefix-v1";
  expect(() => parsePlan(data)).toThrow("Define revision experiment requires planning");
  data.arms[0].policy = "as-emitted";
  data.planning = {
    step: "delivery", drafter: { provider: "anthropic", model: "draft-model" },
    reviewer: { provider: "anthropic", model: "review-model" }, verdict_cap: 20,
  };
  data.arms.push({ ...data.arms[0], name: "baseline", define_revision_experiment: "full-redraft-v1" });
  expect(parsePlan(data).map(({ plan: arm }) => arm.define_revision_experiment))
    .toEqual(["reuse-reviewed-prefix-v1", "full-redraft-v1"]);
});

function pairedPlan() {
  const data = plan();
  data.define_pair_case = "local-revision";
  data.plan_max_cost_usd = 2;
  data.limits.max_cost_usd = 1;
  data.planning = {
    step: "delivery", drafter: { provider: "anthropic", model: "draft-model" },
    reviewer: { provider: "anthropic", model: "review-model" }, verdict_cap: 20,
  };
  data.pass_criteria = { require_define_review: true, require_reviewed_plan: true };
  data.arms = ["full-redraft-v1", "reuse-reviewed-prefix-v1"].map((strategy, i) => ({
    ...data.arms[0], name: "arm-" + i, policy: "as-emitted", define_revision_experiment: strategy,
  }));
  return data;
}

it.each(["clean-first-pass", "local-revision", "cross-section-revision"])(
  "accepts a matched Define pair and counterbalances the order for %s", cohort => {
    const data = pairedPlan();
    data.define_pair_case = cohort;
    data.order = "reversed";
    expect(parsePlan(data).map(({ name, plan: arm }) => [name, arm.define_pair_case]))
      .toEqual([["arm-1", cohort], ["arm-0", cohort]]);
  },
);

it("does not mistake two plans with identical revision strategy for a pair", () => {
  const data = pairedPlan();
  data.arms[1].define_revision_experiment = "full-redraft-v1";
  expect(() => parsePlan(data)).toThrow("exactly one full-redraft and one reviewed-prefix");
});

it.each([1, 3])("rejects a paired plan with %s arms", count => {
  const data = pairedPlan();
  if (count === 1) data.arms.pop();
  else data.arms.push({ ...data.arms[0], name: "unmatched" });
  expect(() => parsePlan(data)).toThrow("exactly one full-redraft and one reviewed-prefix");
});

it.each([
  ["require_define_review", false], ["require_reviewed_plan", undefined],
])("rejects a declared pair without explicit %s", (key, value) => {
  const data = pairedPlan();
  data.pass_criteria[String(key)] = value;
  expect(() => parsePlan(data)).toThrow("explicit Define and independent Plan review criteria");
});

it.each([
  ["request_size", (_data: any) => "standard"],
  ["mode", (_data: any) => "parallel"],
  ["planning", (data: any) => ({ ...data.planning, reviewer: { provider: "anthropic", model: "other-model" } })],
  ["pass_criteria", (data: any) => ({ ...data.pass_criteria, require_non_empty_sections: true })],
  ["limits", (_data: any) => ({ max_cost_usd: 0.9 })],
])("rejects a change in resolved %s between arms", (key, change) => {
  const data = pairedPlan();
  data.order = "reversed";
  data.arms[1][key] = change(data);
  expect(() => parsePlan(data)).toThrow("Define pair differs in " + key);
});

it.each([[0, 2], [0.0000001, 2], [1, 1.99]])("rejects an unusable arm/plan budget %s/%s", (arm, planCap) => {
  const data = pairedPlan();
  data.limits.max_cost_usd = arm;
  data.plan_max_cost_usd = planCap;
  expect(() => parsePlan(data)).toThrow("both equal, positive arm limits");
});


it("rejects a pair without any configured criteria with the contract error", () => {
  const data = pairedPlan();
  delete data.pass_criteria;
  expect(() => parsePlan(data)).toThrow("explicit Define and independent Plan review criteria");
});
