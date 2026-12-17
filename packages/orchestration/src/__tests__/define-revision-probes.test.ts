/**
 * Regression suite converted from the six D5 review probes:
 *   1. freeze.mjs   — id-free source-span freezing across security, architecture,
 *                     data model, testing, performance, risks, tables, multi-line
 *                     criteria, and duplicated IDs.
 *   2. handoff.mjs  — multi-line criterion continuation lines are frozen so what
 *                     projectDefineDocument hands off cannot silently invert.
 *   3. label.mjs    — end-to-end planning run whose testing section repairs a
 *                     refused test function without dead-ending on its label.
 *   4. cycle.mjs &  — A -> B -> A revision cycle is blocked by cross-round refused
 *      cycle2.mjs     spans and reviewed-digest check, never repeating a batch.
 *   5. late.mjs     — a duplicate reply already in the ledger while ask_user is
 *                     pending is set aside without state change; other invalid
 *                     routes still fail the run.
 *   6. reentry.mjs  — re-entry at implementation_gate while 10-verification-report.md
 *                     is pending preserves rounds and emits byte-identical report.
 *
 * Plus explicit coverage of `define_revision.stopped`.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SectionType } from "@prd-gen/core";
import { projectDefineDocument } from "@prd-gen/validation";
import { extractClaimSpans } from "@prd-gen/verification";
import {
  claimIdsInJudgePrompt, makeCannedDispatcher, newPipelineState, step,
  type ActionResult, type NextAction, type PipelineState,
} from "../index.js";
import { reusableDefinePrefix } from "../define-reuse.js";
import { containsSpan, revisionViolations } from "../define-revision.js";
import { DEFINE_FINDING_PREFIX, openFinding, stopRevision, withReviewRound } from "../handlers/define-findings.js";
import { buildVerificationReportFile } from "../handlers/verification-report.js";
import { isRecordedReply } from "../plan-routing.js";
import { semanticReviewDigest } from "../semantic-review.js";

const drafter = { provider: "anthropic", model: "claude-sonnet-5-5" } as const;
const reviewer = { provider: "anthropic", model: "claude-opus-5-5" } as const;
const planning_request = { step: "delivery", drafter, reviewer, verdict_cap: 20 };

const FIRST: Readonly<Record<string, string>> = {
  requirements: "- FR-001: Keep the validated commit.\n- FR-002: Stop before publication when asked.",
  acceptance_criteria: [
    "- AC-001: Verify the saved commit (FR-001).",
    "- AC-002: Stop with `--until ci` before any publication (FR-002).",
    "- AC-003: Report the stop on standard output (FR-002).",
  ].join("\n"),
  testing: "Replay AC-001, AC-002 and AC-003 against the same commit.",
};

interface ProbeScript {
  readonly first?: Readonly<Record<string, string>>;
  readonly draft?: (section: string, prompt: string) => string | undefined;
  readonly judge?: (claim: string, prompt: string) => { verdict: string; rationale: string } | undefined;
  readonly operator?: (action: Extract<NextAction, { kind: "ask_user" }>) => { selected?: string[]; freeform?: string } | undefined;
}

type Batch = Extract<NextAction, { kind: "spawn_subagents" }>;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
let sessions = 0;

function planData(prompt: string) {
  return JSON.parse(prompt.slice(prompt.indexOf("\n\n") + 2)) as {
    define: { acceptance: Array<{ id: string }> };
    plan?: { plan_sha256: string };
  };
}

function modelText(script: ProbeScript, action: Batch, invocation: Batch["invocations"][number], canned: string | undefined): string {
  const { prompt } = invocation;
  if (action.batch_id.startsWith("section_generate_")) {
    const section = action.batch_id.slice("section_generate_".length);
    return script.draft?.(section, prompt) ?? (script.first ?? FIRST)[section] ?? canned!;
  }
  if (action.batch_id.startsWith("self_check_scope_coverage_")) {
    const clear = { status: "clear", citations: [] };
    return JSON.stringify({ scope_creep: clear, missing_edge_case: clear });
  }
  if (action.batch_id.startsWith("self_check_verify")) {
    return JSON.stringify(claimIdsInJudgePrompt(prompt).map((claim_id) => ({
      claim_id, verdict: "PASS", rationale: "Canned synthetic verdict.", caveats: [], confidence: 0.9,
      ...script.judge?.(claim_id, prompt),
    })));
  }
  if (action.batch_id.startsWith("spec_plan_draft_")) {
    return JSON.stringify({
      step: "delivery", objective: "Deliver.", verification: "Replay each criterion.",
      acceptance_ids: planData(prompt).define.acceptance.map(({ id }) => id),
    });
  }
  if (action.batch_id.startsWith("spec_plan_review_")) {
    return JSON.stringify({ plan_sha256: planData(prompt).plan!.plan_sha256, status: "clear", findings: [] });
  }
  return canned!;
}

function respond(script: ProbeScript, action: NextAction): ActionResult | undefined {
  const canned = makeCannedDispatcher({ freeform_answer: "ok" })(action);
  if (action.kind === "ask_user" && action.question_id.startsWith(DEFINE_FINDING_PREFIX)) {
    const answer = script.operator?.(action);
    return answer && { kind: "user_answer", question_id: action.question_id, selected: [], ...answer };
  }
  if (action.kind !== "spawn_subagents") return canned;
  const texts = new Map((canned?.kind === "subagent_batch_result" ? canned.responses : [])
    .map(({ invocation_id, raw_text }) => [invocation_id, raw_text]));
  return {
    kind: "subagent_batch_result",
    batch_id: action.batch_id,
    responses: action.invocations.map((invocation) => ({
      invocation_id: invocation.invocation_id,
      raw_text: modelText(script, action, invocation, texts.get(invocation.invocation_id)),
      model_receipt: { ...invocation.model_route!, session_id: `probe-session-${sessions++}` },
    })),
  };
}

function begin(targeted = false) {
  return step({
    state: { ...newPipelineState({
      run_id: "run_probe_cycle",
      feature_description: "Add OAuth login to the web app",
      skip_preflight: true,
      request_size: "tiny",
      planning_request,
    }), ...(targeted ? { define_revision_experiment: "reuse-reviewed-prefix-v1" as const } : {}) },
  });
}

function proceed(
  script: ProbeScript,
  out: ReturnType<typeof step>,
  stop: (action: NextAction) => boolean = () => false,
  max = 600,
) {
  const trace = { state: out.state, action: out.action, actions: [out.action], messages: [...out.messages] };
  for (let turn = 0; turn < max; turn++) {
    const { action } = trace;
    if (action.kind === "done" || action.kind === "failed" || stop(action)) return trace;
    const result = respond(script, action);
    if (result === undefined) return trace;
    const next = step({ state: trace.state, result, dispatched: action });
    trace.state = next.state;
    trace.action = next.action;
    trace.actions.push(next.action);
    trace.messages.push(...next.messages);
  }
  throw new Error("The run did not reach its end");
}

// ─── Probe 1: freeze.mjs ─────────────────────────────────────────────────────

describe("Probe 1 (freeze): id-free source-span freezing across every claim kind", () => {
  function checkDraft(type: SectionType, old: string, refusedIds: readonly string[], draft: string): string[] {
    const allSpans = extractClaimSpans(type, old);
    const refusedSet = new Set(refusedIds);
    const findings = refusedIds.map((claim) => ({
      subject: claim,
      text: "",
      verdicts: [{ reviewer: "genius:x", verdict: "FAIL", reason: "r" }],
      claims: [claim],
      spans: allSpans.filter(({ claim_id }) => claim_id === claim).map(({ section_type, span }) => ({ section: section_type, span })),
      resolution: { by: "drafter" as const },
    }));
    const frozen = allSpans
      .filter(({ claim_id }) => !refusedSet.has(claim_id))
      .map(({ section_type, span }) => ({ section: section_type, span }));
    const state: PipelineState = {
      ...newPipelineState({ run_id: "run_probe", feature_description: "f" }),
      define_revision: { rounds: [{ reviewed_sha256: "a".repeat(64), findings, frozen }] },
    };
    const section = {
      section_type: type, status: "generating" as const, attempt: 1,
      violation_count: 0, last_violations: [], attempt_log: [], revises: old,
    };
    return revisionViolations(state, section, draft);
  }

  it("security: allows repairing, dropping, or adding OAuth without positional-ID false failures", () => {
    const sec = "All requests need authentication by a signed cookie.\n\nEvery token is rotated daily.";
    expect(checkDraft("security_considerations", sec, ["SEC-01-AUTHENTICATION"],
      "All requests need authentication by a signed, HttpOnly, SameSite=Strict cookie checked on every request.\n\nEvery token is rotated daily.")).toEqual([]);
    expect(checkDraft("security_considerations", sec, ["SEC-01-AUTHENTICATION"],
      "All requests carry a signed cookie that is checked.\n\nEvery token is rotated daily.")).toEqual([]);
    expect(checkDraft("security_considerations", sec, ["SEC-01-AUTHENTICATION"],
      "All requests need authentication by OAuth 2.1 with PKCE.\n\nEvery token is rotated daily.")).toEqual([]);
    expect(checkDraft("security_considerations", sec, ["SEC-01-AUTHENTICATION"], sec)).toHaveLength(1);
  });

  it("architecture: allows repairing with port names or dropping the pattern", () => {
    const arch = "The module follows ports and adapters.\n\nState changes are event-driven.";
    expect(checkDraft("technical_specification", arch, ["ARCH-PORTS-AND-ADAPTERS"],
      "The module follows ports and adapters: the port `ReceiptStore`, the adapters `FileReceiptStore` and `MemoryReceiptStore`.\n\nState changes are event-driven.")).toEqual([]);
    expect(checkDraft("technical_specification", arch, ["ARCH-PORTS-AND-ADAPTERS"],
      "The module depends on an interface `ReceiptStore`.\n\nState changes are event-driven.")).toEqual([]);
  });

  it("data_model: allows adding a primary key or dropping the refused table", () => {
    const ddl = "CREATE TABLE receipts (id uuid);\n\nCREATE TABLE entries (id uuid);";
    expect(checkDraft("data_model", ddl, ["DDL-01-RECEIPTS"],
      "CREATE TABLE receipts (id uuid PRIMARY KEY, kept_at timestamptz NOT NULL);\n\nCREATE TABLE entries (id uuid);")).toEqual([]);
    expect(checkDraft("data_model", ddl, ["DDL-01-RECEIPTS"],
      "CREATE TABLE entries (id uuid);")).toEqual([]);
  });

  it("testing: allows strengthening assertion, dropping, or renaming the refused test", () => {
    const tests = "def test_keeps_receipt():\n    assert kept\n\ndef test_reports_stop():\n    assert reported";
    expect(checkDraft("testing", tests, ["TEST-001-test_keeps_receipt"],
      "def test_keeps_receipt():\n    assert kept == expected_receipt\n\ndef test_reports_stop():\n    assert reported")).toEqual([]);
    expect(checkDraft("testing", tests, ["TEST-001-test_keeps_receipt"],
      "def test_reports_stop():\n    assert reported")).toEqual([]);
    expect(checkDraft("testing", tests, ["TEST-001-test_keeps_receipt"],
      "def test_keeps_exact_receipt():\n    assert kept == expected_receipt\n\ndef test_reports_stop():\n    assert reported")).toEqual([]);
  });

  it("performance_requirements: allows stating measurement method or dropping the refused target", () => {
    const perf = "Lookup: p95 < 200ms on the reference host.\n\nExport: p95 < 900ms.";
    expect(checkDraft("performance_requirements", perf, ["NFR-LATENCY-01"],
      "Lookup: p95 < 200ms on the reference host, measured over 1000 calls by `bench lookup`.\n\nExport: p95 < 900ms.")).toEqual([]);
    expect(checkDraft("performance_requirements", perf, ["NFR-LATENCY-01"],
      "Lookup is not bounded.\n\nExport: p95 < 900ms.")).toEqual([]);
  });

  it("risks: allows dropping or rewording the refused risk without shifting frozen risk IDs", () => {
    const risks = "- Risk of a lost receipt on crash.\n- Risk of a failure when the disk is full.";
    expect(checkDraft("risks", risks, ["RISK-01"],
      "- Risk of a failure when the disk is full.")).toEqual([]);
    expect(checkDraft("risks", risks, ["RISK-01"],
      "- Risk of a lost receipt when the process is killed between write and rename.\n- Risk of a failure when the disk is full.")).toEqual([]);
  });

  it("freezes full table rows, multi-line criteria sub-lines, and every occurrence of a duplicated ID", () => {
    const table = "| ID | Requirement | Priority |\n|---|---|---|\n| FR-001 | Keep the validated commit | Must |\n| FR-002 | Stop before publication | Must |";
    expect(checkDraft("requirements", table, ["FR-002"],
      "| ID | Requirement | Priority |\n|---|---|---|\n| FR-001 | Keep the validated commit | Won't |\n| FR-002 | Stop before any publication | Must |"))
      .toEqual(["[define_revision] accepted text must stay verbatim: | FR-001 | Keep the validated commit | Must |"]);

    const multi = "- AC-001: Receipt kept\n  - Given a validated commit\n  - Then the receipt names it (FR-001)\n- AC-002: Stop reported (FR-002)";
    expect(checkDraft("acceptance_criteria", multi, ["AC-002"],
      "- AC-001: Receipt kept\n  - Given a validated commit\n  - Then the receipt names no commit (FR-001)\n- AC-002: Stop reported on standard output (FR-002)"))
      .toEqual(["[define_revision] accepted text must stay verbatim: - AC-001: Receipt kept\n  - Given a validated commit\n  - Then the receipt names it (FR-001)"]);

    const dup = "- AC-001: Verify the saved commit (FR-001).\n- AC-001: Verify nothing (FR-001).\n- AC-002: Stop (FR-002).";
    expect(checkDraft("acceptance_criteria", dup, ["AC-002"],
      "- AC-001: Verify the saved commit (FR-001).\n- AC-001: Verify everything twice (FR-001).\n- AC-002: Stop now (FR-002)."))
      .toEqual(["[define_revision] accepted text must stay verbatim: - AC-001: Verify nothing (FR-001)."]);
  });

  it("acceptance_criteria: rejects a rewritten criterion that drops its trailing (FR-xxx)/(NFR-xxx) reference", () => {
    const old = [
      "- AC-001: Verify the saved commit (FR-001).",
      "- AC-026: Stop with `--until ci` before publication (FR-013).",
      "- AC-038: Respond within 200ms p95 (NFR-001).",
    ].join("\n");
    const dropped = [
      "- AC-001: Verify the saved commit (FR-001).",
      "- AC-026: Stop with `--until ci` before any publication and exit 0.",
      "- AC-038: Respond within 200ms p95 measured by k6.",
    ].join("\n");
    expect(checkDraft("acceptance_criteria", old, ["AC-026", "AC-038"], dropped)).toEqual([
      "[define_revision] acceptance criterion AC-026 must end with a requirement reference, e.g. (FR-001) or (NFR-001)",
      "[define_revision] acceptance criterion AC-038 must end with a requirement reference, e.g. (FR-001) or (NFR-001)",
    ]);

    const preserved = [
      "- AC-001: Verify the saved commit (FR-001).",
      "- AC-026: Stop with `--until ci` before any publication and exit 0 (FR-013).",
      "- AC-038: Respond within 200ms p95 measured by k6 (NFR-001).",
    ].join("\n");
    expect(checkDraft("acceptance_criteria", old, ["AC-026", "AC-038"], preserved)).toEqual([]);

    // Non-acceptance_criteria sections mentioning AC-XXX bullets are not subject to AC trailing-reference checks.
    const story = "As a user, I want fast stops.\n- AC-026: Stop before publication.";
    expect(checkDraft("user_stories", story, [], story)).toEqual([]);
  });

  it("containsSpan matches complete lines only", () => {
    expect(containsSpan("    assert kept == expected", "    assert kept")).toBe(false);
    expect(containsSpan("def test_a():\n    assert kept\n", "def test_a():\n    assert kept")).toBe(true);
    expect(containsSpan("a\r\nb\r\nc", "a\nb")).toBe(true);
  });
});

// ─── Probe 2: handoff.mjs ────────────────────────────────────────────────────

describe("Probe 2 (handoff): multi-line criterion continuation is frozen against silent inversion", () => {
  it("rejects modifying the continuation line that projectDefineDocument hands off", () => {
    const req = "- FR-001: Keep the validated commit.\n- FR-002: Stop before publication.";
    const old = "- AC-001: The receipt names the commit\n  that the gate validated (FR-001).\n- AC-002: Stop reported (FR-002).";
    const draft = "- AC-001: The receipt names the commit\n  that the operator typed, validated or not (FR-001).\n- AC-002: Stop reported on standard output (FR-002).";
    expect(projectDefineDocument([{ type: "requirements", content: req }, { type: "acceptance_criteria", content: old }]).acceptance[0]!.text)
      .toContain("that the gate validated");
    expect(projectDefineDocument([{ type: "requirements", content: req }, { type: "acceptance_criteria", content: draft }]).acceptance[0]!.text)
      .toContain("that the operator typed");

    const spans = extractClaimSpans("acceptance_criteria", old);
    const ac1 = spans.find(({ claim_id }) => claim_id === "AC-001")!;
    const ac2 = spans.find(({ claim_id }) => claim_id === "AC-002")!;
    const state: PipelineState = {
      ...newPipelineState({ run_id: "run_probe", feature_description: "f" }),
      define_revision: {
        rounds: [{
          reviewed_sha256: "a".repeat(64),
          frozen: [{ section: ac1.section_type, span: ac1.span }],
          findings: [{
            subject: "AC-002", text: "", verdicts: [{ reviewer: "r", verdict: "FAIL", reason: "r" }],
            claims: ["AC-002"], spans: [{ section: ac2.section_type, span: ac2.span }],
            resolution: { by: "drafter" },
          }],
        }],
      },
    };
    const section = {
      section_type: "acceptance_criteria" as const, status: "generating" as const, attempt: 1,
      violation_count: 0, last_violations: [], attempt_log: [], revises: old,
    };
    expect(revisionViolations(state, section, draft)).toEqual([
      `[define_revision] accepted text must stay verbatim: ${ac1.span}`,
    ]);
  });
});

// ─── Probe 3: label.mjs ──────────────────────────────────────────────────────

describe("Probe 3 (label): end-to-end planning run repairs a refused test function", () => {
  it("accepts the repaired test function on attempt 1 and completes with passed outcome", () => {
    const TESTS = "Replay AC-001, AC-002 and AC-003 against the same commit.\n\n```python\ndef test_keeps_receipt():\n    assert kept\n\ndef test_reports_stop():\n    assert reported\n```";
    const REPAIRED = TESTS.replace("assert kept", "assert kept == expected_receipt");
    let draftsOfTesting = 0;
    const script: ProbeScript = {
      first: { ...FIRST, testing: TESTS },
      judge: (claim, prompt) => claim.startsWith("TEST-001") && !prompt.includes("expected_receipt")
        ? { verdict: "FAIL", rationale: "The assertion does not compare the receipt with the expected one." } : undefined,
      draft: (section, prompt) => section === "testing" && prompt.includes("<revision>") ? (draftsOfTesting++, REPAIRED) : undefined,
      operator: () => ({ selected: ["Repair from the review"] }),
    };
    const end = proceed(script, begin());
    const testing = end.state.sections.find((s) => s.section_type === "testing")!;
    expect(testing.status).toBe("passed");
    expect(testing.attempt).toBe(1);
    expect(draftsOfTesting).toBe(1);
    expect(testing.last_violations).toEqual([]);
    expect(end.action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
  });
});

describe("benchmark-only targeted Define revision", () => {
  const testing = "Replay AC-001, AC-002 and AC-003 against the same commit.\n\n```python\ndef test_keeps_receipt():\n    assert kept\n\ndef test_reports_stop():\n    assert reported\n```";
  const repaired = testing.replace("assert kept", "assert kept == expected_receipt");
  const script: ProbeScript = {
    first: { ...FIRST, testing },
    judge: (claim, prompt) => claim.startsWith("TEST-001") && !prompt.includes("expected_receipt")
      ? { verdict: "FAIL", rationale: "Compare the recorded receipt." } : undefined,
    draft: (section, prompt) => section === "testing" && prompt.includes("<revision>") ? repaired : undefined,
    operator: () => ({ selected: ["Repair from the review"] }),
  };
  const draftIds = (out: ReturnType<typeof proceed>) => out.actions.flatMap((action) =>
    action.kind === "spawn_subagents" && action.batch_id.startsWith("section_generate_") ? [action.batch_id] : []);
  it("reuses exact reviewed bytes, redrafts the affected suffix, and reviews the assembled result", () => {
    const full = proceed(script, begin());
    const targeted = proceed(script, begin(true));
    expect(draftIds(full)).toHaveLength(8);
    expect(draftIds(targeted)).toEqual([
      "section_generate_overview", "section_generate_requirements", "section_generate_acceptance_criteria",
      "section_generate_testing", "section_generate_testing",
    ]);
    expect(targeted.state.sections.map(({ content }) => content)).toEqual(full.state.sections.map(({ content }) => content));
    expect(targeted.state.define_revision?.rounds[0]?.reused_prefix?.map(({ section }) => section))
      .toEqual(["overview", "requirements", "acceptance_criteria"]);
    expect(targeted.actions.filter((action) =>
      action.kind === "spawn_subagents" && action.batch_id.startsWith("self_check_scope_coverage_"))).toHaveLength(2);
    expect(targeted.action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
  });


  it("only keeps sections with complete exact evidence", () => {
    const stop = (action: NextAction) => action.kind === "ask_user" && action.question_id.startsWith(DEFINE_FINDING_PREFIX);
    const original = proceed(script, begin(true), stop).state;
    const round = original.define_revision!.rounds[0]!;
    const finding = { ...round.findings[0]!, resolution: { by: "drafter" as const } };
    const input = {
      ...original, define_revision: { rounds: [{ ...round, findings: [finding] }] },
    };
    const proof = input.sections.slice(0, 3).map(({ section_type, content }) => ({
      section: section_type,
      content_sha256: createHash("sha256").update(content!).digest("hex"),
    }));
    expect(reusableDefinePrefix(input)).toEqual(proof);
    const setRound = (change: Partial<typeof round>) => ({
      ...input, define_revision: { rounds: [{ ...round, findings: [finding], ...change }] },
    });
    const setSections = (sections: PipelineState["sections"]) => {
      const altered = { ...input, sections };
      return { ...altered, define_revision: { rounds: [{
        ...round, findings: [finding], reviewed_sha256: semanticReviewDigest(altered),
      }] } };
    };
    const [, ...rest] = input.sections;
    const first = input.sections[0]!;
    const overview = { section: first.section_type, span: first.content! };
    const requirements = { section: input.sections[1]!.section_type, span: input.sections[1]!.content! };
    const resolve = (spans: typeof finding.spans) => setRound({ findings: [{ ...finding, spans }] });
    const cases: PipelineState[] = [
      { ...input, planning_request: undefined },
      { ...input, define_revision_experiment: undefined },
      { ...input, define_revision: undefined },
      { ...input, define_revision: { rounds: [] } },
      setRound({ findings: [] }),
      setRound({ reviewed_sha256: "0".repeat(64) }),
      setRound({ findings: [{ ...finding, resolution: undefined }] }),
      setRound({ findings: [{ ...finding, resolution: { by: "operator", clarification: 0 } }] }),
      resolve([]),
      resolve([{ ...overview, span: "not in the reviewed section" }]),
      resolve([...finding.spans, { ...overview, span: "not in the reviewed section" }]),
      resolve([...finding.spans, { ...finding.spans[0]!, span: "absent from the affected section" }]),
      resolve([{ section: "risks", span: "absent section" }]),
      setRound({ findings: [finding, { ...finding, spans: [] }] }),
      resolve([overview, ...finding.spans]),
      setSections([first, ...input.sections]),
      setSections([{ ...first, status: "skipped" }, ...rest]),
      setSections([{ ...first, content: undefined }, ...rest]),
      setSections([{ ...first, content: "   " }, ...rest]),
      setRound({ frozen: [{ ...overview, span: "missing frozen text" }] }),
    ];
    for (const candidate of cases) expect(reusableDefinePrefix(candidate)).toEqual([]);
    expect(reusableDefinePrefix(resolve([requirements, ...finding.spans]))).toEqual(proof.slice(0, 1));
  });

  it("keeps historical rounds distinct and explains the offered repair for each strategy", () => {
    const stop = (action: NextAction) => action.kind === "ask_user" && action.question_id.startsWith(DEFINE_FINDING_PREFIX);
    const full = proceed(script, begin(), stop);
    const targeted = proceed(script, begin(true), stop);
    expect(full.action).toMatchObject({ description: expect.stringContaining("each section is drafted again") });
    expect(targeted.action).toMatchObject({ description: expect.stringContaining("the revision may retain a checked prefix") });
    const round = targeted.state.define_revision!.rounds[0]!;
    const history = { ...round, reviewed_sha256: "a".repeat(64), findings: [] };
    const seeded = { ...targeted, state: { ...targeted.state, define_revision: { rounds: [history, round] } } };
    const revision = proceed(script, seeded, (action) => action.kind === "spawn_subagents" &&
      action.batch_id === "section_generate_testing");
    expect(revision.state.define_revision?.rounds[0]).toEqual(history);
    expect(revision.state.define_revision?.rounds[1]?.reused_prefix).toHaveLength(3);
    const priorDraft = { ...targeted.state.sections[0]!, revises: targeted.state.sections[0]!.content };
    expect(revisionViolations({ ...targeted.state, define_revision: undefined }, priorDraft, "changed")).toEqual([]);
    const unchanged = targeted.state.sections.find(({ section_type }) => section_type === "testing")!;
    expect(unchanged.revises).toBeUndefined();
    expect(revisionViolations(targeted.state, unchanged, unchanged.content!)).toEqual([]);
    // The byte-identical result is rejected only when actually drafting a revision.
    expect(revisionViolations(targeted.state, { ...unchanged, revises: unchanged.content }, unchanged.content!))
      .toContainEqual(expect.stringContaining("already"));

  });

  it("falls back to a full redraft on new operator instructions", () => {
    const targeted = proceed({ ...script, operator: () => ({ freeform: "Compare the saved receipt." }) }, begin(true));
    expect(draftIds(targeted)).toHaveLength(8);
    expect(targeted.state.define_revision?.rounds[0]?.reused_prefix).toBeUndefined();
  });

  it("redrafts the dependent suffix when the finding is in Acceptance Criteria", () => {
    const targeted = proceed({
      ...script,
      judge: (claim) => claim === "AC-002" ? { verdict: "FAIL", rationale: "Describe the expected stop." } : undefined,
    }, begin(true), (action) => action.kind === "spawn_subagents" &&
      action.batch_id === "section_generate_acceptance_criteria" && action.invocations[0]!.prompt.includes("<revision>"));
    expect(targeted.action).toMatchObject({ kind: "spawn_subagents", batch_id: "section_generate_acceptance_criteria" });
    expect(targeted.state.define_revision?.rounds[0]?.reused_prefix?.map(({ section }) => section))
      .toEqual(["overview", "requirements"]);
  });
});

// ─── Probe 4: cycle.mjs & cycle2.mjs ─────────────────────────────────────────

describe("Probe 4 (cycle / cycle2): A -> B -> A revision never repeats a batch", () => {
  const A = "- AC-002: Stop with `--until ci` before any publication (FR-002).";
  const B = "- AC-002: Stop with `--until ci` before any publication and print `stopped before publication` (FR-002).";

  it("rejects reverting B back to A as a violation and emits zero repeated batches", () => {
    const script: ProbeScript = {
      judge: (claim, prompt) => claim !== "AC-002" ? undefined
        : prompt.includes(B) ? { verdict: "FAIL", rationale: "No source states this output string: remove it." }
        : prompt.includes(A) ? { verdict: "FAIL", rationale: "It does not say what the command prints." } : undefined,
      draft: (section, prompt) => {
        if (section !== "acceptance_criteria" || !prompt.includes("<revision>")) return undefined;
        const block = prompt.slice(prompt.indexOf("<revision>\n"), prompt.indexOf("\n</revision>"));
        const { previous } = JSON.parse(block.split("\n").at(-1)!) as { previous: string };
        return previous.includes(B) ? previous.replace(B, A) : previous.replace(A, B);
      },
      operator: () => ({ selected: ["Repair from the review"] }),
    };
    const seen = new Set<string>();
    const repeats: string[] = [];
    const trace = proceed(script, begin(), (action) => {
      if (action.kind === "spawn_subagents") {
        const sha = digest(action);
        if (seen.has(sha)) repeats.push(action.batch_id);
        seen.add(sha);
      }
      return false;
    });
    expect(repeats).toEqual([]);
    const ac = trace.state.sections.find((s) => s.section_type === "acceptance_criteria")!;
    expect(ac.status).toBe("failed");
    expect(ac.last_violations).toEqual([`[define_revision] refused text must change or go: ${A}`]);
    expect(trace.action).toMatchObject({ kind: "done", outcome: { status: "needs_attention" } });
  });

  it("flags a redraft equal to any earlier reviewed digest as a violation", () => {
    const base = newPipelineState({
      run_id: "run_digest_check",
      feature_description: "Feature",
      planning_request,
    });
    const sections = [
      { section_type: "requirements" as const, status: "failed" as const, attempt: 3, violation_count: 1, last_violations: ["x"], attempt_log: [], content: FIRST.requirements!, revises: FIRST.requirements! },
      { section_type: "acceptance_criteria" as const, status: "generating" as const, attempt: 1, violation_count: 0, last_violations: [], attempt_log: [], content: FIRST.acceptance_criteria!, revises: FIRST.acceptance_criteria! },
    ];
    const earlierDigest = semanticReviewDigest({
      ...base,
      sections: [sections[0]!, { ...sections[1]!, status: "passed" as const }],
    });
    const state: PipelineState = {
      ...base,
      sections,
      define_revision: {
        rounds: [
          {
            reviewed_sha256: earlierDigest,
            findings: [{
              subject: "AC-002", text: "", verdicts: [{ reviewer: "r", verdict: "FAIL", reason: "r" }],
              claims: ["AC-002"], spans: [], resolution: { by: "drafter" },
            }],
            frozen: [],
          },
          {
            reviewed_sha256: "b".repeat(64),
            findings: [{
              subject: "AC-002", text: "", verdicts: [{ reviewer: "r", verdict: "FAIL", reason: "r" }],
              claims: ["AC-002"], spans: [], resolution: { by: "drafter" },
            }],
            frozen: [{ section: "acceptance_criteria", span: "- AC-001: Verify the saved commit (FR-001)." }],
          },
        ],
      },
    };
    expect(revisionViolations(state, sections[1]!, FIRST.acceptance_criteria!)).toEqual([
      "[define_revision] this draft reproduces a document already refused by an earlier review; it must differ",
    ]);
    // Also triggers when the other settled section has status "passed" (not just "failed").
    const passedOther = { ...state, sections: [{ ...sections[0]!, status: "passed" as const }, sections[1]!] };
    const passedDigest = semanticReviewDigest({ ...passedOther, sections: [passedOther.sections[0]!, { ...sections[1]!, status: "passed" as const }] });
    const passedState = { ...passedOther, define_revision: { rounds: [{ ...state.define_revision!.rounds[0]!, reviewed_sha256: passedDigest }] } };
    expect(revisionViolations(passedState, sections[1]!, FIRST.acceptance_criteria!)).toEqual([
      "[define_revision] this draft reproduces a document already refused by an earlier review; it must differ",
    ]);
    // Without revises, revisionViolations returns [] even when frozen spans exist.
    expect(revisionViolations(state, { ...sections[1]!, revises: undefined }, "completely different")).toEqual([]);
    expect(revisionViolations(state, sections[1]!, FIRST.acceptance_criteria! + "\n- AC-004: Extra (FR-001).")).toEqual([]);
  });
});

// ─── Probe 5: late.mjs ───────────────────────────────────────────────────────

describe("Probe 5 (late): duplicate ledger reply while ask_user is pending is set aside", () => {
  const A = "- AC-002: Stop with `--until ci` before any publication (FR-002).";
  const script: ProbeScript = {
    judge: (claim, prompt) => claim === "AC-002" && prompt.includes(A)
      ? { verdict: "FAIL", rationale: "It does not say what the command prints." } : undefined,
  };

  it("sets aside a duplicate reply already in the ledger without state change", () => {
    const at = proceed(script, begin());
    expect(at.action.kind).toBe("ask_user");
    const judging = at.actions.find((a): a is Batch => a.kind === "spawn_subagents" && a.batch_id.startsWith("self_check_verify_"))!;
    const out = step({ state: at.state, result: respond(script, judging), dispatched: at.action });
    expect(out.action).toEqual(at.action);
    expect(out.state.current_step).toBe("implementation_gate");
    expect({ ...out.state, updated_at: "" }).toEqual({ ...at.state, updated_at: "" });
    expect(out.messages).toEqual([{
      level: "warn",
      text: `Set aside a reply to ${judging.batch_id}: the pending action is ask_user.`,
    }]);
  });

  it("still fails on invalid routes, errors, missing receipts, malformed ledgers, or empty replies", () => {
    const at = proceed(script, begin());
    const judging = at.actions.find((a): a is Batch => a.kind === "spawn_subagents" && a.batch_id.startsWith("self_check_verify_"))!;
    const validDup = respond(script, judging) as Extract<ActionResult, { kind: "subagent_batch_result" }>;

    // Wrong model on an already-recorded invocation -> fails dispatch_mismatch
    const wrongModel: Extract<ActionResult, { kind: "subagent_batch_result" }> = {
      ...validDup,
      responses: validDup.responses.map((r) => ({ ...r, model_receipt: { ...drafter, session_id: "s-wrong" } })),
    };
    expect(step({ state: at.state, result: wrongModel, dispatched: at.action }).action)
      .toMatchObject({ kind: "failed", reason: expect.stringContaining("dispatch_mismatch") });

    // Missing receipt -> fails dispatch_mismatch
    const noReceipt: Extract<ActionResult, { kind: "subagent_batch_result" }> = {
      ...validDup,
      responses: validDup.responses.map(({ model_receipt: _m, ...r }) => r),
    };
    expect(isRecordedReply(at.state, noReceipt)).toBe(false);
    expect(step({ state: at.state, result: noReceipt, dispatched: at.action }).action)
      .toMatchObject({ kind: "failed", reason: expect.stringContaining("dispatch_mismatch") });

    // Error reply -> fails dispatch_mismatch
    const errorReply: Extract<ActionResult, { kind: "subagent_batch_result" }> = {
      ...validDup,
      responses: validDup.responses.map((r) => ({ ...r, error: "boom" })),
    };
    expect(isRecordedReply(at.state, errorReply)).toBe(false);

    // Malformed receipt -> false
    const badReceipt: Extract<ActionResult, { kind: "subagent_batch_result" }> = {
      ...validDup,
      responses: validDup.responses.map((r) => ({ ...r, model_receipt: { provider: "unknown", model: "", session_id: "" } })),
    };
    expect(isRecordedReply(at.state, badReceipt)).toBe(false);

    // Empty responses -> false
    expect(isRecordedReply(at.state, { kind: "subagent_batch_result", batch_id: judging.batch_id, responses: [] })).toBe(false);

    // Partial match (one recorded response + one unrecorded response) -> false
    const partial: Extract<ActionResult, { kind: "subagent_batch_result" }> = {
      ...validDup,
      responses: [validDup.responses[0]!, { invocation_id: "unrecorded_inv", raw_text: "x", model_receipt: { ...reviewer, session_id: "s-unrecorded" } }],
    };
    expect(isRecordedReply(at.state, partial)).toBe(false);

    // Malformed ledger -> false, fails ledger_malformed
    const badLedger = { ...at.state, model_receipts: [{ bogus: true }] as unknown as PipelineState["model_receipts"] };
    expect(isRecordedReply(badLedger, validDup)).toBe(false);
    expect(step({ state: badLedger, result: validDup, dispatched: at.action }).action)
      .toMatchObject({ kind: "failed", reason: expect.stringContaining("ledger_malformed") });
  });
});

// ─── Probe 6: reentry.mjs ────────────────────────────────────────────────────

describe("Probe 6 (reentry): re-entry while verification report write is pending", () => {
  const A = "- AC-002: Stop with `--until ci` before any publication (FR-002).";
  const script: ProbeScript = {
    judge: (claim, prompt) => claim === "AC-002" && prompt.includes(A)
      ? { verdict: "FAIL", rationale: "It does not say what the command prints." } : undefined,
  };

  it("preserves rounds and re-emits byte-identical report bytes on foreign answers or other file writes", () => {
    const isReport = (a: NextAction) => a.kind === "write_file" && a.path.endsWith("10-verification-report.md");
    const at = proceed(script, begin(), isReport);
    expect(at.action.kind).toBe("write_file");
    if (at.action.kind !== "write_file") return;
    expect(at.state.define_revision?.rounds).toHaveLength(1);

    for (const result of [
      { kind: "user_answer" as const, question_id: "define_finding_" + "0".repeat(64), selected: [], freeform: "x" },
      { kind: "file_written" as const, path: "prd-output/run_prob/01-prd.md", bytes: 1 },
    ]) {
      const out = step({ state: at.state, result, dispatched: at.action });
      expect(out.state.define_revision?.rounds).toHaveLength(1);
      expect(out.action).toEqual(at.action);
    }
  });
});

// ─── Finding 5: define_revision.stopped ──────────────────────────────────────

describe("define_revision.stopped handling", () => {
  const A = "- AC-002: Stop with `--until ci` before any publication (FR-002).";
  const script: ProbeScript = {
    judge: (claim, prompt) => claim === "AC-002" && prompt.includes(A)
      ? { verdict: "FAIL", rationale: "It does not say what the command prints." } : undefined,
  };

  it("clears openFinding, blocks new rounds, renders stopped in report, and finishes on gate re-entry", () => {
    const at = proceed(script, begin());
    expect(at.action.kind).toBe("ask_user");
    const stopped = stopRevision(at.state);

    expect(openFinding(stopped)).toBeUndefined();
    expect(withReviewRound(stopped)).toEqual({ state: stopped });

    const report = buildVerificationReportFile(stopped);
    expect(report).not.toBeNull();
    expect(report!.content()).toContain("stopped by the operator");
    expect(report!.content()).not.toContain("the operator is asked next");

    const out = step({ state: stopped });
    expect(out.action).toMatchObject({ kind: "done", outcome: { status: "needs_attention" } });
    expect(out.state.current_step).toBe("complete");
  });

  it("deduplicates identical source spans and never freezes a span shared with a refused claim", () => {
    const at = proceed(script, begin());
    const secText = "All requests need authentication with a token.\n\nEncrypt secrets with AES.";
    // Direct check: build a report with a finding that has 2 spans where only 1 was previously accepted (exercises spans.some vs spans.every).
    const reportState: PipelineState = {
      ...at.state,
      define_revision: {
        rounds: [
          {
            reviewed_sha256: "a".repeat(64),
            findings: [{ subject: "AC-002", text: "", verdicts: [{ reviewer: "r", verdict: "FAIL", reason: "r" }], claims: ["AC-002"], spans: [{ section: "acceptance_criteria", span: A }], resolution: { by: "drafter" } }],
            frozen: [{ section: "acceptance_criteria", span: "- AC-001: Verify the saved commit (FR-001)." }],
          },
          {
            reviewed_sha256: "b".repeat(64),
            findings: [{
              subject: "AC-001", text: "", verdicts: [{ reviewer: "r", verdict: "FAIL", reason: "r" }], claims: ["AC-001"],
              spans: [
                { section: "acceptance_criteria", span: "- AC-001: Verify the saved commit (FR-001)." },
                { section: "acceptance_criteria", span: "- AC-001: Additional line (FR-001)." },
              ],
            }],
            frozen: [],
          },
        ],
      },
    };
    expect(buildVerificationReportFile(reportState)!.content()).toContain("Accepted by the review before, refused by this one: AC-001.");

    // In security_considerations:
    // - Paragraph 1 has both SEC-01-AUTHENTICATION (FAIL) and SEC-04-TOKEN (PASS) -> shared span MUST NOT be frozen.
    // - Paragraph 2 has both SEC-02-SECRETS (PASS) and SEC-03-AES (PASS) -> identical span deduplicated to 1 frozen entry.
    const withSec: PipelineState = {
      ...at.state,
      define_revision: undefined,
      sections: [
        ...at.state.sections,
        { section_type: "security_considerations", status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [], content: secText },
      ],
      pending_completion: {
        ...at.state.pending_completion!,
        outcome: { status: "passed", reasons: [] },
        verification: {
          ...at.state.pending_completion!.verification!,
          claims_evaluated: at.state.pending_completion!.verification!.claims_evaluated + 4,
          judge_verdicts: [
            ...at.state.pending_completion!.verification!.judge_verdicts!,
            { claim_id: "SEC-01-AUTHENTICATION", verdict: "FAIL", judge: { kind: "genius", name: "borges" }, confidence: 0.9, rationale: "r", caveats: [], model: reviewer.model },
            { claim_id: "SEC-02-SECRETS", verdict: "PASS", judge: { kind: "genius", name: "borges" }, confidence: 0.9, rationale: "r", caveats: [], model: reviewer.model },
            { claim_id: "SEC-03-AES", verdict: "PASS", judge: { kind: "genius", name: "borges" }, confidence: 0.9, rationale: "r", caveats: [], model: reviewer.model },
            { claim_id: "SEC-04-TOKEN", verdict: "PASS", judge: { kind: "genius", name: "borges" }, confidence: 0.9, rationale: "r", caveats: [], model: reviewer.model },
          ],
        },
      },
    };
    const secDigest = semanticReviewDigest(withSec);
    const secReady: PipelineState = {
      ...withSec,
      model_receipts: [
        ...withSec.model_receipts!,
        { invocation_id: "section_generate_security_considerations", ...drafter, session_id: "s-sec-draft" },
        { invocation_id: `self_check_scope_coverage_${secDigest}`, ...reviewer, session_id: "s-sec-scope" },
      ],
      semantic_review: { digest: secDigest, axes: { scope_creep: { status: "clear", citations: [] }, missing_edge_case: { status: "clear", citations: [] } } },
    };
    const secRound = withReviewRound(secReady).state.define_revision!.rounds[0]!;
    expect(secRound.frozen.filter((s) => s.section === "security_considerations")).toEqual([
      { section: "security_considerations", span: "Encrypt secrets with AES." },
    ]);
  });
});
