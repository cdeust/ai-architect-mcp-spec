import { describe, expect, it } from "vitest";
import { assessDefinePair, type ObservedPairArm } from "../real-run/paired-observation.js";
import type { RunRecord } from "../real-run/types.js";

type Trace = NonNullable<RunRecord["define_revision_trace"]>;
type Sections = Trace[number]["affected_sections"];
const round = (...affected_sections: Sections): Trace[number] => ({
  reviewed_sha256: "1".repeat(64), affected_sections, fully_anchored: true, reused_prefix: [],
});

function arm(id: string, trace: Trace = []): ObservedPairArm {
  return {
    fullBudget: true,
    record: {
      benchmark_run_id: id,
      define_revision_trace: trace,
      planning_eval: { define_review_invoked: true, define_review_clear: true },
      rows: [{ batch_id: "section_generate_test", purpose: "draft", agent_type: "drafter", error: null, attribution_v1: { benchmark_run_id: id, attempt: 1 }, usage: { cost_usd: 0, model_reported: "sonnet" } }],
    } as RunRecord,
  };
}

describe("observed matched Define pair", () => {
  it("requires both arms and their original configured budgets", () => {
    const clean = arm("left");
    const right = arm("right");
    expect(assessDefinePair("clean-first-pass", [clean])).toContain("not attempted");
    expect(assessDefinePair("clean-first-pass", [{ ...clean, record: null }, right])).toContain("not attempted");
    expect(assessDefinePair("clean-first-pass", [clean, { ...right, record: null }])).toContain("not attempted");
    expect(assessDefinePair("clean-first-pass", [{ ...clean, fullBudget: false }, right])).toContain("configured");
    expect(assessDefinePair("clean-first-pass", [clean, { ...right, fullBudget: false }])).toContain("configured");
  });

  it.each(["wrong-run", "duplicate-run", "missing-run", "empty-run", "wrong-ordinal", "unmetered", "empty"])(
    "will not compare absent or inconsistent per-attempt data (%s)", defect => {
      const clean = arm("left");
      const right = arm(defect === "duplicate-run" ? "left" : "right");
      const rec = right.record!;
      if (defect === "missing-run") delete rec.benchmark_run_id;
      if (defect === "empty-run") rec.benchmark_run_id = rec.rows[0].attribution_v1!.benchmark_run_id = "";
      if (defect === "wrong-run") rec.rows[0].attribution_v1!.benchmark_run_id = "other";
      if (defect === "wrong-ordinal") rec.rows[0].attribution_v1!.attempt = 2;
      if (defect === "unmetered") rec.rows[0].usage!.cost_usd = null;
      if (defect === "empty") rec.rows = [];
      expect(assessDefinePair("clean-first-pass", [clean, right])).toContain("per-attempt");
    },
  );

  it.each(["no-receipt", "no-usage", "bad-later-receipt"])(
    "requires every receipt, including after a metered first attempt: %s", defect => {
      const left = arm("left");
      const right = arm("right");
      const first = right.record!.rows[0];
      right.record!.rows.push({ ...first, attribution_v1: { ...first.attribution_v1!, attempt: 2 } });
      if (defect === "no-receipt") delete right.record!.rows[1].attribution_v1;
      if (defect === "no-usage") right.record!.rows[1].usage = null;
      if (defect === "bad-later-receipt") right.record!.rows[1].attribution_v1!.attempt = 3;
      expect(assessDefinePair("clean-first-pass", [left, right])).toContain("per-attempt");
    },
  );

  it("rejects observed model substitution by role, even with identical nominal model sets", () => {
    const left = arm("left");
    const right = arm("right");
    function addCall(item: ObservedPairArm) {
      const row = item.record!.rows[0];
      item.record!.rows.push({
        ...row, purpose: "review", agent_type: "reviewer",
        attribution_v1: { ...row.attribution_v1!, attempt: 2 },
        usage: { ...row.usage!, model_reported: "opus" },
      });
    }
    addCall(left);
    addCall(right);
    expect(assessDefinePair("clean-first-pass", [left, right])).toBeNull();
    right.record!.rows[0].usage!.model_reported = "opus";
    right.record!.rows[1].usage!.model_reported = "sonnet";
    expect(assessDefinePair("clean-first-pass", [left, right])).toContain("differ by role");
  });

  it("requires reported models on both arms and tolerates additional calls to the same model", () => {
    const left = arm("left");
    const right = arm("right");
    const row = right.record!.rows[0];
    right.record!.rows.push({ ...row, attribution_v1: { ...row.attribution_v1!, attempt: 2 } });
    expect(assessDefinePair("clean-first-pass", [left, right])).toBeNull();
    left.record!.rows[0].usage!.model_reported = "";
    expect(assessDefinePair("clean-first-pass", [left, right])).toContain("models differ");
    left.record!.rows[0].usage!.model_reported = "sonnet";
    row.usage!.model_reported = "";
    expect(assessDefinePair("clean-first-pass", [left, right])).toContain("models differ");
  });

  it("rejects equally missing model evidence rather than accepting two null witnesses", () => {
    const left = arm("left");
    const right = arm("right");
    for (const { record } of [left, right]) record.rows[0].usage!.model_reported = "";
    expect(assessDefinePair("clean-first-pass", [left, right])).toContain("models differ");
  });

  it("compares all reported models as a set per role", () => {
    const left = arm("left");
    const right = arm("right");
    left.record.rows[0].usage!.model_reported = "sonnet, opus";
    right.record.rows[0].usage!.model_reported = "opus, sonnet, ";
    expect(assessDefinePair("clean-first-pass", [left, right])).toBeNull();
    right.record.rows[0].usage!.model_reported = "opus";
    right.record.rows.push({
      ...right.record.rows[0],
      attribution_v1: { ...right.record.rows[0].attribution_v1!, attempt: 2 },
      usage: { ...right.record.rows[0].usage!, model_reported: "sonnet" },
    });
    expect(assessDefinePair("clean-first-pass", [left, right])).toBeNull();
    right.record.rows.pop();
    expect(assessDefinePair("clean-first-pass", [left, right])).toContain("models differ");
  });

  function oneSidedPlan() {
    const trace = [round("testing")];
    const accepted = arm("accepted", trace);
    const refused = arm("refused", trace);
    const defineRow = accepted.record.rows[0];
    accepted.record.rows.push({
      ...defineRow, batch_id: "spec_plan_draft_test",
      attribution_v1: { ...defineRow.attribution_v1!, attempt: 2 },
      usage: { ...defineRow.usage!, model_reported: "opus" },
    });
    accepted.record.planning_eval = { ...accepted.record.planning_eval!,
      plan_draft_invoked: true, plan_review_invoked: false,
    };
    refused.record.planning_eval = { ...refused.record.planning_eval!,
      define_review_clear: false, plan_draft_invoked: false, plan_review_invoked: false,
    };
    refused.record.quality = { outcome: { status: "needs_attention", reasons: ["Define review refused"] },
      hard_output_score: null, distribution: null };
    return { accepted, refused };
  }

  it("keeps a completed one-sided Define refusal in the matched revision cohort", () => {
    const { accepted, refused } = oneSidedPlan();
    expect(assessDefinePair("local-revision", [accepted, refused])).toBeNull();
    expect(assessDefinePair("local-revision", [refused, accepted])).toBeNull();
    expect(assessDefinePair("clean-first-pass", [accepted, refused])).toContain("without a revision");
    expect(assessDefinePair("cross-section-revision", [accepted, refused])).toContain("declared case");
    const plan = accepted.record.rows[1];
    accepted.record.rows.push({
      ...plan, batch_id: "spec_plan_review_test", purpose: "judge", agent_type: "reviewer",
      attribution_v1: { ...plan.attribution_v1!, attempt: 3 },
    });
    expect(assessDefinePair("local-revision", [accepted, refused])).toBeNull();
  });

  it.each(["no-outcome", "passed", "missing-refusal-eval", "missing-plan-eval", "define-clear", "reported-plan",
    "reported-review", "invocation-error", "model-swap", "plan-model-missing", "not-admitted", "draft-not-invoked",
    "define-extra-role", "both-entered", "unrecognised-plan-batch"])(
    "does not waive missing or different models for an unproven refusal (%s)", defect => {
      const { accepted, refused } = oneSidedPlan();
      const evaluated = refused.record.planning_eval!;
      if (defect === "no-outcome") refused.record.quality.outcome = null;
      if (defect === "passed") refused.record.quality.outcome = { status: "passed", reasons: [] };
      if (defect === "missing-refusal-eval") delete refused.record.planning_eval;
      if (defect === "missing-plan-eval") delete accepted.record.planning_eval;
      if (defect === "define-clear") refused.record.planning_eval = { ...evaluated, define_review_clear: true };
      if (defect === "reported-plan") refused.record.planning_eval = { ...evaluated, plan_draft_invoked: true };
      if (defect === "reported-review") refused.record.planning_eval = { ...evaluated, plan_review_invoked: true };
      if (defect === "invocation-error") {
        const row = refused.record.rows[0];
        refused.record.rows.push({
          ...row, error: "runner unavailable",
          attribution_v1: { ...row.attribution_v1!, attempt: 2 },
        });
      }
      if (defect === "model-swap") refused.record.rows[0].usage!.model_reported = "different";
      if (defect === "plan-model-missing") accepted.record.rows[1].usage!.model_reported = "";
      if (defect === "not-admitted") accepted.record.planning_eval = {
        ...accepted.record.planning_eval!, define_review_clear: false,
      };
      if (defect === "draft-not-invoked") accepted.record.planning_eval = {
        ...accepted.record.planning_eval!, plan_draft_invoked: false,
      };
      if (defect === "unrecognised-plan-batch") accepted.record.rows[1].batch_id = "unrelated_batch";
      if (defect === "define-extra-role" || defect === "both-entered") {
        const row = refused.record.rows[0];
        refused.record.rows.push({
          ...row, batch_id: defect === "both-entered" ? "spec_plan_review_test" : "another_define_role",
          purpose: "judge", agent_type: "reviewer",
          attribution_v1: { ...row.attribution_v1!, attempt: 2 },
        });
      }
      expect(assessDefinePair("local-revision", [accepted, refused])).toContain("models differ");
      expect(assessDefinePair("local-revision", [refused, accepted])).toContain("models differ");
    },
  );

  it("does not mistake an empty trace for a clean first pass without a clear review", () => {
    const left = arm("left");
    const right = arm("right");
    expect(assessDefinePair("clean-first-pass", [left, right])).toBeNull();
    expect(assessDefinePair("clean-first-pass", [arm("left", [round("testing")]), right])).toContain("without a revision");
    expect(assessDefinePair("clean-first-pass", [left, arm("right", [round("testing")])])).toContain("without a revision");
    for (const record of [left.record!, right.record!]) {
      const saved = record.planning_eval!;
      delete record.planning_eval;
      expect(assessDefinePair("clean-first-pass", [left, right])).toContain("evidence is missing");
      record.planning_eval = { ...saved, define_review_clear: false };
      expect(assessDefinePair("clean-first-pass", [left, right])).toContain("without a revision");
      record.planning_eval = { ...saved, define_review_invoked: false };
      expect(assessDefinePair("clean-first-pass", [left, right])).toContain("evidence is missing");
      record.planning_eval = saved;
      delete record.define_revision_trace;
      expect(assessDefinePair("clean-first-pass", [left, right])).toContain("evidence is missing");
      record.define_revision_trace = [];
    }
  });

  it("matches the first fully anchored affected sections; later retries are not discarded", () => {
    const local = [round("testing")];
    const cross = [round("requirements", "testing")];
    expect(assessDefinePair("local-revision", [arm("left", local), arm("right", local)])).toBeNull();
    expect(assessDefinePair("cross-section-revision", [arm("left", cross), arm("right", [...cross, ...local])])).toBeNull();
    expect(assessDefinePair("local-revision", [arm("left", cross), arm("right", cross)])).toContain("declared case");
    expect(assessDefinePair("cross-section-revision", [arm("left", local), arm("right", local)])).toContain("declared case");
    expect(assessDefinePair("cross-section-revision", [arm("left", [round()]), arm("right", [round()])])).toContain("declared case");
    expect(assessDefinePair("local-revision", [arm("left", local), arm("right", [round("requirements")])])).toContain("different sections");
    const unanchored = [{ ...round("testing"), fully_anchored: false }];
    expect(assessDefinePair("local-revision", [arm("left", local), arm("right", unanchored)])).toContain("identify affected sections");
    expect(assessDefinePair("local-revision", [arm("left", unanchored), arm("right", local)])).toContain("identify affected sections");
    expect(assessDefinePair("local-revision", [arm("left"), arm("right", local)])).toContain("identify affected sections");
    expect(assessDefinePair("local-revision", [arm("left", local), arm("right")])).toContain("identify affected sections");
  });
});
