import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { PRDContextSchema, RequestSizeSchema } from "@prd-gen/core";
import { SpawnSubagentsActionSchema, UserAnswerSchema } from "@prd-gen/orchestration";
import { effectiveDollars, reportedDollars } from "./cli-budget.js";
import { passCriteriaSchema, planningEvalSchema, type RunPlan } from "./types.js";

function planFileSchema() {
  const settings = z.strictObject({ model: z.string().min(1), effort: z.enum(["session", "low", "medium", "high"]) });
  const table = z.partialRecord(SpawnSubagentsActionSchema.shape.purpose, settings);
  const limitsSchema = z.strictObject({
    max_invocations: z.int().nonnegative(),
    max_cost_usd: z.number().nonnegative(),
    max_unmetered_calls: z.int().nonnegative(),
    max_steps: z.int().nonnegative(),
  });
  const planningSchema = planningEvalSchema();
  const criteriaSchema = passCriteriaSchema();
  return z.strictObject({
    order: z.enum(["as-listed", "reversed"]).default("as-listed"),
    plan_max_cost_usd: z.number().nonnegative(),
    define_pair_case: z.enum(["clean-first-pass", "local-revision", "cross-section-revision"]).optional(),
    min_pass_rate: z.number().min(0).max(1).optional(),
    limits: limitsSchema,
    // source: Node timers accept delays up to a signed 32-bit integer in milliseconds.
    call_timeout_ms: z.int32().positive(),
    description: z.string().min(1),
    prd_context: PRDContextSchema,
    answers: z.record(z.string(), UserAnswerSchema.pick({ selected: true, freeform: true })),
    policies: z.record(z.string(), table),
    planning: planningSchema.optional(),
    pass_criteria: criteriaSchema.optional(),
    arms: z.array(z.strictObject({
      limits: limitsSchema.partial().optional(),
      name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
      request_size: RequestSizeSchema,
      policy: z.string(),
      mode: z.enum(["sequential", "parallel"]),
      planning: planningSchema.optional(),
      define_revision_experiment: z.enum(["full-redraft-v1", "reuse-reviewed-prefix-v1"]).optional(),
      pass_criteria: criteriaSchema.optional(),
    })).nonempty(),
  });
}

type ParsedPlan = z.infer<ReturnType<typeof planFileSchema>>;
export type DefinePairCase = NonNullable<ParsedPlan["define_pair_case"]>;
type ArmPlan = RunPlan & Pick<ParsedPlan, "plan_max_cost_usd" | "order" | "min_pass_rate" | "define_pair_case">;

export async function loadArms(file: string): Promise<{ name: string; plan: ArmPlan }[]> {
  const json = await readFile(file, "utf8");
  return parsePlan(JSON.parse(json));
}

export function parsePlan(value: unknown) {
  const { policies, arms, limits, planning: sharedPlanning, pass_criteria: sharedCriteria, ...shared } = planFileSchema().parse(value);
  const names = new Set<string>();
  if (shared.order === "reversed") arms.reverse();
  const resolved = arms.map(({ name, request_size, mode, policy: key, limits: override, planning, pass_criteria, define_revision_experiment }) => {
    if (names.has(name.toLowerCase())) throw new Error(`Duplicate arm: ${name}`);
    names.add(name.toLowerCase());
    if (key !== "as-emitted" && !Object.hasOwn(policies, key)) throw new Error(`Unknown policy: ${key}`);
    const policy = key === "as-emitted" ? key : policies[key];
    const resolvedPlanning = planning ?? sharedPlanning;
    if (resolvedPlanning && key !== "as-emitted") {
      throw new Error(`Planning arm ${name} requires policy "as-emitted"`);
    }
    if (define_revision_experiment && !resolvedPlanning) throw new Error(`Define revision experiment requires planning: ${name}`);
    const resolvedCriteria = pass_criteria ?? sharedCriteria;
    const plan: ArmPlan = {
      ...shared,
      request_size,
      mode,
      policy,
      limits: { ...limits, ...override },
      ...(resolvedPlanning && { planning: resolvedPlanning }),
      ...(define_revision_experiment && { define_revision_experiment }),
      ...(resolvedCriteria && { pass_criteria: resolvedCriteria }),
    };
    return { name, plan };
  });
  if (shared.define_pair_case) validateDefinePair(resolved.map(({ plan }) => plan));
  return resolved;
}

function validateDefinePair(plans: readonly ArmPlan[]): void {
  const full = plans.find(plan => plan.define_revision_experiment === "full-redraft-v1");
  const targeted = plans.find(plan => plan.define_revision_experiment === "reuse-reviewed-prefix-v1");
  if (plans.length !== 2 || !full || !targeted) {
    throw new Error("Define pair requires exactly one full-redraft and one reviewed-prefix arm");
  }
  if (!full.pass_criteria?.require_define_review || !full.pass_criteria.require_reviewed_plan) {
    throw new Error("Define pair requires explicit Define and independent Plan review criteria");
  }
  for (const key of ["request_size", "mode", "planning", "pass_criteria", "limits"] as const) {
    if (!isDeepStrictEqual(full[key], targeted[key])) {
      throw new Error("Define pair differs in " + key);
    }
  }
  const cap = reportedDollars(full.limits.max_cost_usd);
  if (effectiveDollars(cap) === 0 || reportedDollars(full.plan_max_cost_usd).lt(cap.plus(cap))) {
    throw new Error("Define pair budget must fund both equal, positive arm limits");
  }
}
