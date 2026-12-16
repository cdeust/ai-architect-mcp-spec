import { readFile } from "node:fs/promises";
import { z } from "zod";
import { PRDContextSchema, RequestSizeSchema } from "@prd-gen/core";
import { PlanModelSchema, PlanStepNameSchema, SpawnSubagentsActionSchema, UserAnswerSchema } from "@prd-gen/orchestration";
import type { RunPlan } from "./types.js";

function planFileSchema() {
  const settings = z.strictObject({ model: z.string().min(1), effort: z.enum(["session", "low", "medium", "high"]) });
  const table = z.partialRecord(SpawnSubagentsActionSchema.shape.purpose, settings);
  const limitsSchema = z.strictObject({
    max_invocations: z.int().nonnegative(),
    max_cost_usd: z.number().nonnegative(),
    max_unmetered_calls: z.int().nonnegative(),
    max_steps: z.int().nonnegative(),
  });
  const planningSchema = z.strictObject({
    step: PlanStepNameSchema,
    drafter: PlanModelSchema,
    reviewer: PlanModelSchema,
    verdict_cap: z.int().positive(),
  }).refine(({ drafter, reviewer }) => drafter.model !== reviewer.model, {
    message: "planning drafter and reviewer must use different models",
  });
  const passCriteriaSchema = z.strictObject({
    expected_outcome: z.enum(["passed", "needs_attention"]).optional(),
    min_hard_output_score: z.number().min(0).max(1).optional(),
    require_non_empty_sections: z.boolean().optional(),
    require_no_duplicate_sections: z.boolean().optional(),
    require_define_review: z.boolean().optional(),
    require_reviewed_plan: z.boolean().optional(),
  });
  return z.strictObject({
    order: z.enum(["as-listed", "reversed"]).default("as-listed"),
    plan_max_cost_usd: z.number().nonnegative(),
    min_pass_rate: z.number().min(0).max(1).optional(),
    limits: limitsSchema,
    // source: Node timers accept delays up to a signed 32-bit integer in milliseconds.
    call_timeout_ms: z.int32().positive(),
    description: z.string().min(1),
    prd_context: PRDContextSchema,
    answers: z.record(z.string(), UserAnswerSchema.pick({ selected: true, freeform: true })),
    policies: z.record(z.string(), table),
    planning: planningSchema.optional(),
    pass_criteria: passCriteriaSchema.optional(),
    arms: z.array(z.strictObject({
      limits: limitsSchema.partial().optional(),
      name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
      request_size: RequestSizeSchema,
      policy: z.string(),
      mode: z.enum(["sequential", "parallel"]),
      planning: planningSchema.optional(),
      pass_criteria: passCriteriaSchema.optional(),
    })).nonempty(),
  });
}

type ParsedPlan = z.infer<ReturnType<typeof planFileSchema>>;
type ArmPlan = RunPlan & Pick<ParsedPlan, "plan_max_cost_usd" | "order" | "min_pass_rate">;

export async function loadArms(file: string): Promise<{ name: string; plan: ArmPlan }[]> {
  const json = await readFile(file, "utf8");
  return parsePlan(JSON.parse(json));
}

export function parsePlan(value: unknown) {
  const { policies, arms, limits, planning: sharedPlanning, pass_criteria: sharedCriteria, ...shared } = planFileSchema().parse(value);
  const names = new Set<string>();
  if (shared.order === "reversed") arms.reverse();
  return arms.map(({ name, request_size, mode, policy: key, limits: override, planning, pass_criteria }) => {
    if (names.has(name.toLowerCase())) throw new Error(`Duplicate arm: ${name}`);
    names.add(name.toLowerCase());
    if (key !== "as-emitted" && !Object.hasOwn(policies, key)) throw new Error(`Unknown policy: ${key}`);
    const policy = key === "as-emitted" ? key : policies[key];
    const resolvedPlanning = planning ?? sharedPlanning;
    const resolvedCriteria = pass_criteria ?? sharedCriteria;
    const plan: ArmPlan = {
      ...shared,
      request_size,
      mode,
      policy,
      limits: { ...limits, ...override },
      ...(resolvedPlanning && { planning: resolvedPlanning }),
      ...(resolvedCriteria && { pass_criteria: resolvedCriteria }),
    };
    return { name, plan };
  });
}
