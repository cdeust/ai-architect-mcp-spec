import { randomUUID } from "node:crypto";
import { addCost, reportedDollars, type CostTally } from "./cli-budget.js";
import { finishRecord } from "./run-record.js";
import { DEFINE_FINDING_PREFIX, REPAIR_FROM_REVIEW, makeCannedDispatcher, newPipelineState, step, type ActionResult, type NextAction, type PipelineState, type SpawnSubagentsAction } from "@prd-gen/orchestration";
import type { AttemptAttribution, Invocation, InvokeResult, ModelReceipt, Ports, Row, RunPlan, RunRecord, Settings, Stopped } from "./types.js";

export function observedReceipt(inv: Invocation, result: InvokeResult): ModelReceipt | undefined {
  if (result.model_receipt) return result.model_receipt;
  if (!inv.model_route || !result.usage || result.usage.per_model) return undefined;
  const model = result.usage.model_reported;
  if (!model || !result.session_id) return undefined;
  return { provider: inv.model_route.provider, model, session_id: result.session_id };
}

function settingsFor(inv: Invocation, policy: RunPlan["policy"]): Settings {
  const override = policy === "as-emitted" ? undefined : policy[inv.purpose];
  return override ?? { model: inv.model ?? "session", effort: inv.effort ?? "session" };
}

async function measure(inv: Invocation, batch_id: string, plan: RunPlan, ports: Ports, attribution_v1?: AttemptAttribution) {
  const used = settingsFor(inv, plan.policy);
  const row: Row = {
    ...(attribution_v1 && { attribution_v1 }),
    batch_id,
    invocation_id: inv.invocation_id,
    purpose: inv.purpose,
    agent_type: inv.subagent_type,
    isolation: inv.isolation,
    prompt_characters: Array.from(inv.prompt).length,
    requested: {
      model: inv.model ?? null,
      effort: inv.effort ?? null,
    },
    used,
    workspace_kept: false,
    usage: null,
    error: null,
  };
  try {
    const result = await ports.invoke(inv, used, row);
    row.usage = result.usage;
    row.error = result.error ?? null;
    let response: BatchResult["responses"][number];
    if (row.error === null) {
      const receipt = observedReceipt(inv, result);
      response = { invocation_id: inv.invocation_id, raw_text: result.text, ...(receipt && { model_receipt: receipt }) };
    } else {
      response = { invocation_id: inv.invocation_id, error: row.error };
    }
    return { row, response };
  } catch (cause) {
    row.error = cause instanceof Error ? cause.message : String(cause);
    return { row, response: { invocation_id: inv.invocation_id, error: row.error } };
  }
}

type BatchResult = Extract<ActionResult, { kind: "subagent_batch_result" }>;

function stopped(reason: Stopped["reason"]): Stopped {
  return { kind: "stopped", reason };
}

interface Measurements extends CostTally {
  rows: Row[];
}

function limitExceeded(measurements: Measurements, limits: RunPlan["limits"]) {
  if (measurements.unmetered_calls > limits.max_unmetered_calls) {
    return stopped("max_unmetered_calls");
  }
  if (measurements.cost_usd.gt(String(limits.max_cost_usd))) {
    return stopped("max_cost_usd");
  }
}

async function batch(
  action: SpawnSubagentsAction,
  plan: RunPlan,
  ports: Ports,
  measurements: Measurements,
  dispatch?: Omit<AttemptAttribution, "attempt">,
): Promise<BatchResult | Stopped> {
  const { rows } = measurements;
  const { max_invocations } = plan.limits;
  const prior = rows.length;
  const remaining = max_invocations - prior;
  const run = async (inv: SpawnSubagentsAction["invocations"][number], index: number) => {
    const attribution = dispatch && { ...dispatch, attempt: prior + index + 1 };
    const call = await measure({ ...inv, purpose: action.purpose }, action.batch_id, plan, ports, attribution);
    await ports.record(call.row);
    return call;
  };
  const responses: BatchResult["responses"] = [];
  function collect(call: Awaited<ReturnType<typeof run>>) {
    rows.push(call.row);
    responses.push(call.response);
    addCost(measurements, call.row.usage);
  }

  if (plan.mode === "parallel") {
    if (action.invocations.length > remaining) {
      return stopped("max_invocations");
    }
    const pending = action.invocations.map(run);
    try {
      (await Promise.all(pending)).forEach(collect);
    } catch (error) {
      ports.abortBatch?.();
      await Promise.allSettled(pending);
      throw error;
    }
    const stop = limitExceeded(measurements, plan.limits);
    if (stop) {
      return stop;
    }
  } else {
    for (const [index, inv] of action.invocations.entries()) {
      if (rows.length >= max_invocations) {
        return stopped("max_invocations");
      }
      collect(await run(inv, index));
      const stop = limitExceeded(measurements, plan.limits);
      if (stop) {
        return stop;
      }
    }
  }
  return { kind: "subagent_batch_result", batch_id: action.batch_id, responses };
}

function initialState(plan: RunPlan) {
  const state = newPipelineState({
    run_id: "real-run",
    feature_description: plan.description,
    prd_context: plan.prd_context,
    request_size: plan.request_size,
    ...(plan.planning && { planning_request: plan.planning }),
  });
  return plan.define_revision_experiment === "reuse-reviewed-prefix-v1"
    ? { ...state, define_revision_experiment: plan.define_revision_experiment } : state;
}

export function scheduledAnswer(plan: RunPlan, action: Extract<NextAction, { kind: "ask_user" }>) {
  if (Object.hasOwn(plan.answers, action.question_id)) return plan.answers[action.question_id];
  if (plan.define_revision_experiment && action.question_id.startsWith(DEFINE_FINDING_PREFIX) &&
      !action.multi_select && action.options?.some(({ label }) => label === REPAIR_FROM_REVIEW)) {
    return { selected: [REPAIR_FROM_REVIEW] };
  }
  return undefined;
}

export async function runBench(plan: RunPlan, ports: Ports): Promise<RunRecord> {
  const start = ports.clock();
  const benchmark_run_id = plan.define_revision_experiment && randomUUID();
  let state = initialState(plan);
  const canned = makeCannedDispatcher();
  const measurements: Measurements = { rows: [], cost_usd: reportedDollars(0), unmetered_calls: 0 };
  const { rows } = measurements;
  let result: ActionResult | undefined;
  let dispatched: NextAction | null = null;
  let steps = 0;
  let batches = 0;
  let terminal: RunRecord["terminal"] = stopped("max_steps");
  while (steps < plan.limits.max_steps) {
    const out = step({ state, result, dispatched });
    state = out.state;
    const action = out.action;
    dispatched = action;
    steps++;
    if (action.kind === "done" || action.kind === "failed") {
      terminal = action;
      break;
    }
    if (steps === plan.limits.max_steps) {
      break;
    }
    if (action.kind === "spawn_subagents") {
      const before = rows.length;
      const measured = await batch(action, plan, ports, measurements, benchmark_run_id
        ? { benchmark_run_id, reducer_phase: state.current_step, dispatch_step: steps }
        : undefined);
      if (rows.length > before) {
        batches++;
      }
      if (measured.kind === "stopped") {
        terminal = measured;
        break;
      }
      result = measured;
    } else if (action.kind === "ask_user") {
      const answer = scheduledAnswer(plan, action);
      if (!answer) {
        terminal = stopped(`unregistered question: ${action.question_id}`);
        break;
      }
      result = { ...answer, kind: "user_answer", question_id: action.question_id };
    } else {
      result = canned(action);
    }
  }
  const record = finishRecord(state, terminal, rows, steps, batches, ports.clock() - start);
  if (!plan.define_revision_experiment) return record;
  return { ...record, benchmark_run_id, define_revision_experiment: plan.define_revision_experiment,
    define_revision_trace: revisionTrace(state.define_revision) };
}

export function revisionTrace(revision: PipelineState["define_revision"]): NonNullable<RunRecord["define_revision_trace"]> {
  return (revision?.rounds ?? []).map(({ reviewed_sha256, reused_prefix, findings }) => ({
    reviewed_sha256,
    reused_prefix: reused_prefix ?? [],
    affected_sections: [...new Set(findings.flatMap(({ spans }) => spans.map(({ section }) => section)))].sort(),
    fully_anchored: findings.every(({ spans }) => spans.length > 0),
  }));
}
