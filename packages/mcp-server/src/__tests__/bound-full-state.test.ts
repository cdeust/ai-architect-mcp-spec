/**
 * Aggregate-overshoot bounding tests for get_pipeline_state format:"full"
 * (Phase 1d).
 *
 * A state is as large as what its run was given and wrote, and a host rejects
 * a response over 100,000 characters.
 * boundFullStateResponse measures the pretty-printed payload and, when over
 * budget, sheds least-relevant detail first (grounding → clarifications →
 * section content) until it fits, recording every shed observably.
 *
 *   - A large state serializes ≤ 100,000 chars.
 *   - Degradations are OBSERVABLE (__bounded.applied + omitted/elided flags).
 *   - The diagnostic skeleton (scalars + errors[]) is never shed.
 *   - Shed grounding stays reachable (omitted stub carries the re-fetch hint).
 *   - An under-budget state is returned untouched (empty applied list).
 */
import { describe, expect, it } from "vitest";
import {
  PipelineStateSchema,
  newPipelineState,
  appendError,
  MAX_RESPONSE_CHARS,
  PLAN_REVIEW_REFUSED,
  SectionTypeSchema,
  type PipelineState,
} from "@prd-gen/orchestration";
import {
  boundFullStateResponse,
  boundGroundingResponse,
} from "../bound-full-state.js";

/** Build a string of exactly `n` chars. */
function bigString(n: number): string {
  return "x".repeat(n);
}

/** How many turns and how many errors the large state holds. */
const TURNS = 60;
const ERRORS = 60;

/**
 * A large state in every part at once:
 *   - codebase_grounding ≈ 90k
 *   - prd_validation     ≈ 10k
 *   - clarifications      = TURNS turns of ~1k
 *   - errors/error_kinds  = ERRORS entries of ~500
 *   - sections            = several with full markdown content
 * Serializes far past 100,000 chars before bounding.
 */
function worstCaseState(): PipelineState {
  let state = newPipelineState({
    run_id: "run_worst",
    feature_description: "worst case",
    skip_preflight: true,
  });

  const grounding: Record<string, unknown> = {
    matched_symbols: bigString(30_000),
    impacted_communities: bigString(20_000),
    impacted_processes: bigString(20_000),
    graph_stats: bigString(10_000),
    finding: bigString(10_000),
    mode: "feature",
  };
  const prdValidation: Record<string, unknown> = {
    findings: bigString(10_000),
  };

  const clarifications = Array.from(
    { length: TURNS },
    (_, i) => ({
      round: i + 1,
      question: bigString(450),
      answer: bigString(450),
      asked_at: "2026-06-10T00:00:00.000Z",
      answered_at: "2026-06-10T00:01:00.000Z",
    }),
  );

  // Sections with full markdown bodies.
  // DISTINCT section types — a real worst-case state never repeats one, and
  // sections are keyed by section_type downstream, so six "overview" entries
  // would collapse to one and understate the payload this test must bound.
  const sections = Array.from({ length: 6 }, (_, i) => ({
    section_type: SectionTypeSchema.options[i]!,
    status: "passed" as const,
    attempt: 1,
    violation_count: 0,
    last_violations: [],
    content: bigString(5_000),
    attempt_log: [],
  }));

  state = PipelineStateSchema.parse({
    ...state,
    codebase_grounding: grounding,
    prd_validation: prdValidation,
    clarifications,
    sections,
  });

  for (let i = 0; i < ERRORS; i++) {
    state = appendError(state, bigString(450), "section_failure");
  }
  return state;
}

/** Wire-format size, matching pipeline-tools.ts JSON.stringify(payload,null,2). */
function wireChars(payload: unknown): number {
  return JSON.stringify(payload, null, 2).length;
}

describe("boundFullStateResponse — aggregate overshoot fix", () => {
  it("a worst-case all-caps-full state exceeds the budget BEFORE bounding", () => {
    const state = worstCaseState();
    // Sanity: the bug is real — the raw state overshoots the host ceiling.
    expect(wireChars(state)).toBeGreaterThan(MAX_RESPONSE_CHARS);
  });

  it("bounds the worst-case state to ≤ 100,000 wire chars", () => {
    const bounded = boundFullStateResponse(worstCaseState());
    expect(wireChars(bounded)).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
    expect(bounded.__bounded.final_chars).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
  });

  it("records every degradation observably with reclaimed chars", () => {
    const bounded = boundFullStateResponse(worstCaseState());
    expect(bounded.__bounded.applied.length).toBeGreaterThan(0);
    for (const d of bounded.__bounded.applied) {
      expect(d.reclaimed_chars).toBeGreaterThan(0);
      expect(["omitted", "elided"]).toContain(d.kind);
    }
    // original > final, and original is recorded for the caller.
    expect(bounded.__bounded.original_chars).toBeGreaterThan(
      bounded.__bounded.final_chars,
    );
  });

  it("sheds grounding FIRST (lowest priority) with a re-fetch hint", () => {
    const bounded = boundFullStateResponse(worstCaseState());
    const grounding = bounded.state.codebase_grounding as Record<string, unknown>;
    expect(grounding.omitted).toBe(true);
    expect(grounding.chars).toBeGreaterThan(0);
    expect(String(grounding.hint)).toContain('format:"grounding"');
    // grounding shed must appear in applied.
    expect(
      bounded.__bounded.applied.some((d) => d.field === "codebase_grounding"),
    ).toBe(true);
  });

  it("NEVER sheds the diagnostic skeleton: errors[] and scalars survive intact", () => {
    const original = worstCaseState();
    const bounded = boundFullStateResponse(original);
    expect(bounded.state.errors).toEqual(original.errors);
    expect(bounded.state.error_kinds).toEqual(original.error_kinds);
    expect(bounded.state.run_id).toBe(original.run_id);
    expect(bounded.state.current_step).toBe(original.current_step);
    // No degradation may target errors.
    expect(
      bounded.__bounded.applied.some((d) => d.field.startsWith("errors")),
    ).toBe(false);
  });

  it("keeps the NEWEST clarification turns when eliding (oldest dropped first)", () => {
    const bounded = boundFullStateResponse(worstCaseState());
    const elision = bounded.__bounded.applied.find(
      (d) => d.field === "clarifications",
    );
    if (elision) {
      // If clarifications were elided, the surviving array must keep the newest
      // round (highest round number), proving front-drop not back-drop.
      const kept = bounded.state.clarifications as Array<{ round: number }>;
      const rounds = kept.map((t) => t.round);
      expect(Math.max(...rounds)).toBe(TURNS);
      expect(elision.dropped).toBeGreaterThan(0);
    }
  });

  describe("clarifications that overshoot alone", () => {
    const clarified = (turns: number, chars: number) => ({
      ...newPipelineState({ run_id: "run_turns", feature_description: "tiny", skip_preflight: true }),
      clarifications: Array.from({ length: turns }, (_, n) => ({ round: n + 1, asked_at: "now", question: "Detail?", answer: bigString(chars) })),
    });

    it("keep the newest turns the response holds, and say how many went, their size and where they are read", () => {
      const state = clarified(300, 1_000);
      const bounded = boundFullStateResponse(state);
      const kept = bounded.state.clarifications as unknown[];
      expect(kept).toEqual(state.clarifications.slice(-kept.length));
      const size = (value: unknown) => JSON.stringify(value).length;
      expect(bounded.__bounded.applied).toEqual([{
        field: "clarifications", kind: "elided", dropped: 300 - kept.length, reclaimed_chars: expect.any(Number),
        hint: `the pages of the whole state, via get_pipeline_state(run_id, format:"full", text_offset: 0)`,
      }]);
      // Both sizes are taken alike, whatever the indentation: what went is what the whole held beyond what stayed.
      const [{ reclaimed_chars }] = bounded.__bounded.applied;
      expect(reclaimed_chars).toBeGreaterThanOrEqual(size(state.clarifications) - size(kept));
      expect(reclaimed_chars).toBeLessThan(1.2 * (size(state.clarifications) - size(kept)));
      // One turn more, as deep as it stands in the response, would not have fitted.
      expect(wireChars(bounded)).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
      expect(wireChars(bounded) + wireChars([[[kept[0]]]])).toBeGreaterThan(MAX_RESPONSE_CHARS);
    });

    it("keep the only turn there is, whatever its size", () => {
      const bounded = boundFullStateResponse(clarified(1, 2 * MAX_RESPONSE_CHARS));
      expect(bounded.state.clarifications).toHaveLength(1);
      expect(bounded.__bounded.applied.map(({ field }) => field)).not.toContain("clarifications");
      expect(bounded.__bounded.final_chars).toBe(wireChars(bounded));
    });

    it("keep the newest turn when even it does not fit", () => {
      const state = clarified(3, 2 * MAX_RESPONSE_CHARS);
      const bounded = boundFullStateResponse(state);
      expect(bounded.state.clarifications).toEqual([state.clarifications[2]]);
      expect(bounded.__bounded.applied).toContainEqual(expect.objectContaining({ field: "clarifications", dropped: 2 }));
    });
  });

  it("leaves an under-budget state untouched with an empty applied list", () => {
    const small = newPipelineState({
      run_id: "run_small",
      feature_description: "tiny",
      skip_preflight: true,
    });
    const bounded = boundFullStateResponse(small);
    expect(bounded.__bounded.applied).toEqual([]);
    expect(bounded.state.codebase_grounding).toBe(null);
    expect(bounded.__bounded.original_chars).toBe(wireChars({ state: small }));
    // final_chars is the size of the response as shipped, __bounded included.
    expect(bounded.__bounded.final_chars).toBe(wireChars(bounded));
    expect(wireChars(bounded)).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
  });

  it("reports the shipped size once degraded", () => {
    const bounded = boundFullStateResponse(worstCaseState());
    expect(bounded.__bounded.final_chars).toBe(wireChars(bounded));
  });

  it("a state just under the budget does not ship over it once final_chars is written (#125)", () => {
    // One section whose content brings the response to the budget, one char
    // at a time. Before #125 the size was compared with final_chars at 0 and
    // shipped with final_chars written: up to 5 chars more, 100,003 measured
    // at the file_export step of a run with 7,250-char sections.
    const stateWith = (contentChars: number): PipelineState => {
      const base = newPipelineState({
        run_id: "run_boundary",
        feature_description: "boundary",
        skip_preflight: true,
      });
      return PipelineStateSchema.parse({
        ...base,
        sections: [
          {
            section_type: SectionTypeSchema.options[0]!,
            status: "passed" as const,
            attempt: 1,
            violation_count: 0,
            last_violations: [],
            content: bigString(contentChars),
            attempt_log: [],
          },
        ],
      });
    };
    const empty = wireChars(boundFullStateResponse(stateWith(0)));
    const edge = MAX_RESPONSE_CHARS - empty;
    let whole = 0;
    let degraded = 0;
    for (let contentChars = edge - 30; contentChars <= edge + 30; contentChars++) {
      const bounded = boundFullStateResponse(stateWith(contentChars));
      expect(wireChars(bounded), `content of ${contentChars}`).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
      expect(bounded.__bounded.final_chars, `content of ${contentChars}`).toBe(wireChars(bounded));
      if (bounded.__bounded.applied.length === 0) whole++;
      else degraded++;
    }
    // The sweep crosses the boundary: states that fit whole, then states degraded.
    expect(whole).toBeGreaterThan(0);
    expect(degraded).toBeGreaterThan(0);
  });

  it("bounds format:'grounding' when grounding+validation overshoot together", () => {
    const state = worstCaseState();
    const bounded = boundGroundingResponse(state);
    // grounding alone ≈ 90k fits; the pair ≈ 100,257 does not, so validation
    // must be shed to a re-fetch stub.
    expect(wireChars(bounded)).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
    const validation = bounded.prd_validation as Record<string, unknown>;
    expect(validation.omitted).toBe(true);
    expect(String(validation.hint)).toContain('format:"validation"');
    // codebase_grounding (the named purpose of this selector) is kept intact.
    expect(bounded.codebase_grounding).toBe(state.codebase_grounding);
    expect(
      bounded.__bounded.applied.some((d) => d.field === "prd_validation"),
    ).toBe(true);
  });

  it("format:'grounding' keeps both blobs when they fit together", () => {
    const state = newPipelineState({
      run_id: "run_g",
      feature_description: "x",
      skip_preflight: true,
    });
    const withSmallBlobs = PipelineStateSchema.parse({
      ...state,
      codebase_grounding: { matched_symbols: "abc", mode: "feature" },
      prd_validation: { findings: "none" },
    });
    const bounded = boundGroundingResponse(withSmallBlobs);
    expect(bounded.__bounded.applied).toEqual([]);
    expect(bounded.prd_validation).toEqual({ findings: "none" });
    expect(wireChars(bounded)).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
  });

  it("sheds generated ticket prose and the Define snapshot last, with where to read them", () => {
    const base = newPipelineState({ run_id: "run_tickets", feature_description: "tickets", skip_preflight: true });
    const ticket = (index: number) => ({
      id: `TICKET-${String(index + 1).padStart(3, "0")}`, story_points: 3, depends_on: [], acceptance_ids: ["AC-001"],
      title: "t", description: bigString(4_000), source: "FR-001", phase: 1, epic: "e",
    });
    const handoff = {
      version: 1 as const, run_id: "run_tickets",
      requirements: [{ id: "FR-001", text: bigString(100_000) }],
      acceptance: [{ id: "AC-001", text: "Read it (FR-001).", requirement_ids: ["FR-001"] }],
    };
    const state = PipelineStateSchema.parse({
      ...base,
      jira_result: { status: "passed", tickets: Array.from({ length: 20 }, (_, index) => ticket(index)) },
      passed_define: { handoff, intent: "tickets" },
    });
    const out = boundFullStateResponse(state);
    expect(out.__bounded.final_chars).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
    expect(out.__bounded.applied).toEqual([
      { field: "jira_result.tickets", kind: "omitted", reclaimed_chars: JSON.stringify(state.jira_result?.status === "passed" && state.jira_result.tickets).length },
      { field: "passed_define", kind: "omitted", reclaimed_chars: JSON.stringify(state.passed_define).length },
    ]);
    expect(out.state.jira_result).toEqual({ status: "passed", tickets: {
      omitted: true, chars: out.__bounded.applied[0]!.reclaimed_chars, hint: expect.stringContaining("07-jira-tickets.md"),
    } });
    expect(out.state.passed_define).toMatchObject({ omitted: true, hint: expect.stringContaining("define_handoff_v1") });
    const small = PipelineStateSchema.parse({ ...base, jira_result: { status: "passed", tickets: [ticket(0)] } });
    expect(boundFullStateResponse(small).state.jira_result).toEqual(small.jira_result);
  });

  it("sheds the Define snapshot only when the ticket stub is not enough", () => {
    const base = newPipelineState({ run_id: "run_tickets", feature_description: "tickets", skip_preflight: true });
    const state = PipelineStateSchema.parse({ ...base, jira_result: { status: "passed", tickets: Array.from({ length: 30 }, (_, index) => ({
      id: `TICKET-${String(index + 1).padStart(3, "0")}`, story_points: 3, depends_on: [], acceptance_ids: ["AC-001"],
      title: "t", description: bigString(4_000), source: "FR-001", phase: 1, epic: "e",
    })) }, passed_define: { intent: "tickets", handoff: {
      version: 1, run_id: "run_tickets",
      requirements: [{ id: "FR-001", text: "Keep it." }],
      acceptance: [{ id: "AC-001", text: "Read it (FR-001).", requirement_ids: ["FR-001"] }],
    } } });
    const out = boundFullStateResponse(state);
    expect(out.__bounded.applied.map(({ field }) => field)).toEqual(["jira_result.tickets"]);
    expect(out.state.passed_define).toEqual(state.passed_define);
  });

  it("keeps a failed ticket result whole and sheds only what is present", () => {
    const base = newPipelineState({ run_id: "run_tickets", feature_description: "tickets", skip_preflight: true });
    const handoff = {
      version: 1 as const, run_id: "run_tickets",
      requirements: [{ id: "FR-001", text: bigString(100_000) }],
      acceptance: [{ id: "AC-001", text: "Read it (FR-001).", requirement_ids: ["FR-001"] }],
    };
    const failed = { status: "failed" as const, cause: "invalid" as const, detail: "TICKET_POINTS_INVALID" };
    const state = PipelineStateSchema.parse({ ...base, jira_result: failed, passed_define: { handoff, intent: "tickets" } });
    const out = boundFullStateResponse(state);
    expect(out.state.jira_result).toEqual(failed);
    expect(out.__bounded.applied.map(({ field }) => field)).toEqual(["passed_define"]);
    const absent = boundFullStateResponse(PipelineStateSchema.parse({ ...base, passed_define: { handoff, intent: "tickets" } }));
    expect(absent.__bounded.applied.map(({ field }) => field)).toEqual(["passed_define"]);
    expect(absent.state.jira_result).toBeUndefined();
  });

  it("never writes a stub for a Define snapshot the state does not hold", () => {
    const base = newPipelineState({ run_id: "run_tickets", feature_description: bigString(120_000), skip_preflight: true });
    const out = boundFullStateResponse(PipelineStateSchema.parse(base));
    expect(out.state.passed_define).toBeUndefined();
    expect(out.__bounded.applied).toEqual([]);
  });

  it("sheds section content before the ticket result", () => {
    const base = newPipelineState({ run_id: "run_tickets", feature_description: "tickets", skip_preflight: true });
    const state = PipelineStateSchema.parse({
      ...base,
      sections: [{ section_type: "overview", status: "passed", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [], content: bigString(100_000) }],
      jira_result: { status: "passed", tickets: [{ id: "TICKET-001", story_points: 3, depends_on: [], acceptance_ids: ["AC-001"],
        title: "t", description: bigString(1_000), source: "FR-001", phase: 1, epic: "e" }] },
    });
    const out = boundFullStateResponse(state);
    expect(out.__bounded.applied.map(({ field }) => field)).toEqual(["sections[].content"]);
    expect(out.state.jira_result).toEqual(state.jira_result);
  });

  describe("a section under revision, which also holds the text an independent review refused", () => {
    const base = newPipelineState({ run_id: "run_revision", feature_description: "revision", skip_preflight: true });
    const section = (content: string, revises?: string) => ({
      section_type: "overview", status: "generating", attempt: 1, violation_count: 0, last_violations: [], attempt_log: [],
      content, ...(revises === undefined ? {} : { revises }),
    });
    const stub = (text: string) => ({
      omitted: true, chars: JSON.stringify(text).length, hint: "section markdown is in the exported PRD file (written_files), or in the pages of the whole state, " +
        'via get_pipeline_state(run_id, format:"full", text_offset: 0)',
    });
    const sectionsOf = (out: ReturnType<typeof boundFullStateResponse>) => out.state.sections as Array<Record<string, unknown>>;

    it("sheds the refused text first, and keeps the draft when that is enough", () => {
      const refused = bigString(100_000);
      const state = PipelineStateSchema.parse({ ...base, sections: [section("The draft.", refused), section("Another draft.")] });
      const out = boundFullStateResponse(state);
      expect(out.__bounded.applied).toEqual([
        { field: "sections[].revises", kind: "omitted", reclaimed_chars: JSON.stringify(refused).length },
      ]);
      expect(sectionsOf(out)).toEqual([
        { ...state.sections[0], revises: stub(refused) }, state.sections[1],
      ]);
      expect(out.__bounded.final_chars).toBeLessThanOrEqual(100_000);
    });

    it("sheds the draft after it when the refused text was not enough", () => {
      const refused = bigString(60_000);
      const draft = bigString(110_000);
      const state = PipelineStateSchema.parse({ ...base, sections: [section(draft, refused), section("", "")] });
      const out = boundFullStateResponse(state);
      expect(out.__bounded.applied).toEqual([
        { field: "sections[].revises", kind: "omitted", reclaimed_chars: JSON.stringify(refused).length },
        { field: "sections[].content", kind: "omitted", reclaimed_chars: JSON.stringify(draft).length },
      ]);
      // An empty text is not a blob: it is left as it is.
      expect(sectionsOf(out)).toEqual([
        { ...state.sections[0], revises: stub(refused), content: stub(draft) }, state.sections[1],
      ]);
    });

    it("sheds nothing of a state within the budget", () => {
      const state = PipelineStateSchema.parse({ ...base, sections: [section("The draft.", "The refused text.")] });
      const out = boundFullStateResponse(state);
      expect(out.__bounded.applied).toEqual([]);
      expect(sectionsOf(out)).toEqual(state.sections);
    });
  });

  describe("a Plan review that sent its attempts back to the drafter", () => {
    const base = newPipelineState({ run_id: "run_plan", feature_description: "plan", skip_preflight: true });
    const digest = "a".repeat(64);
    const proposalOf = (size: number) => ({ step: "delivery", objective: bigString(size), verification: "v", acceptance_ids: ["AC-1"] });
    const attentionOf = (size: number) => ({ plan_sha256: digest, status: "needs_attention", findings: [{ acceptance_id: "AC-1", detail: bigString(size) }] });
    const planningOf = (size: number) => ({
      input_sha256: digest,
      revisions: [{ proposal: proposalOf(size), verdict: attentionOf(size) }, { proposal: proposalOf(size), verdict: attentionOf(size) }],
      proposal: proposalOf(size), verdict: attentionOf(size),
    });
    const tickets = (size: number) => ({ status: "passed", tickets: [{ id: "TICKET-001", story_points: 3, depends_on: [], acceptance_ids: ["AC-001"],
      title: "t", description: bigString(size), source: "FR-001", phase: 1, epic: "e" }] });
    const stub = (value: unknown) => ({ omitted: true, chars: JSON.stringify(value).length, hint: expect.stringContaining('format:"plan_review"') });

    it("sheds the attempts sent back first, and keeps the tickets", () => {
      const planning = planningOf(20_000);
      const state = PipelineStateSchema.parse({ ...base, planning, jira_result: tickets(1_000) });
      expect(JSON.stringify(state).length).toBeGreaterThan(MAX_RESPONSE_CHARS);
      const out = boundFullStateResponse(state);
      expect(out.__bounded.applied).toEqual([
        { field: "planning.revisions", kind: "omitted", reclaimed_chars: JSON.stringify(planning.revisions).length },
      ]);
      expect(out.state.planning).toEqual({ ...planning, revisions: stub(planning.revisions) });
      expect(out.state.jira_result).toEqual(state.jira_result);
      expect(out.__bounded.final_chars).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
    });

    it("sheds section content before the Plan review's replies", () => {
      const planning = planningOf(20_000);
      const content = bigString(30_000);
      const state = PipelineStateSchema.parse({ ...base, planning, sections: [{ section_type: "overview", status: "passed", attempt: 1,
        violation_count: 0, last_violations: [], attempt_log: [], content }] });
      const out = boundFullStateResponse(state);
      expect(out.__bounded.applied.map(({ field }) => field)).toEqual(["sections[].content", "planning.revisions"]);
      expect(out.state.planning).toEqual({ ...planning, revisions: stub(planning.revisions) });
      expect(out.__bounded.final_chars).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
    });

    it("then sheds the current proposal and verdict whole, keeping the digest and why a revision was refused", () => {
      const planning = { ...planningOf(30_000), revision_refused: { revision: 2, error: PLAN_REVIEW_REFUSED } };
      planning.revisions = planning.revisions.slice(0, 1);
      const state = PipelineStateSchema.parse({ ...base, planning, jira_result: tickets(75_000) });
      const out = boundFullStateResponse(state);
      expect(out.__bounded.applied.map(({ field }) => field)).toEqual(["planning.revisions", "planning.proposal", "planning.verdict"]);
      expect(out.state.planning).toEqual({
        input_sha256: digest, revision_refused: planning.revision_refused,
        revisions: stub(planning.revisions), proposal: stub(planning.proposal), verdict: stub(planning.verdict),
      });
      expect(out.state.jira_result).toEqual(state.jira_result);
      expect(out.__bounded.final_chars).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
    });

    // Fourth independent review of 2026-12-04 (A5): the floor no tier sheds holds fields without an input
    // cap (feature_description, the receipt ledger, the criterion text of a clarification). Over the budget,
    // that floor ships whole, every tier shed and recorded, and final_chars says how far over it is.
    it("ships the floor over the budget, observably, when fields no tier sheds exceed it", () => {
      const planning = planningOf(20_000);
      const state = PipelineStateSchema.parse({
        ...base, feature_description: bigString(60_000), planning,
        model_receipts: Array.from({ length: 200 }, (_, i) =>
          ({ invocation_id: `spec_plan_${i}`, provider: "anthropic", model: "claude-opus-5-5", session_id: "s".repeat(100) })),
      });
      const out = boundFullStateResponse(state);
      expect(out.__bounded.applied.map(({ field }) => field)).toEqual(
        ["planning.revisions", "planning.proposal", "planning.verdict"]);
      expect(out.state.feature_description).toBe(state.feature_description);
      expect(out.state.model_receipts).toEqual(state.model_receipts);
      expect(out.__bounded.final_chars).toBeGreaterThan(MAX_RESPONSE_CHARS);
      expect(out.__bounded.final_chars).toBe(wireChars(out));
    });

    it("sheds no planning field of a state within the budget, nor one the state does not hold", () => {
      const small = PipelineStateSchema.parse({ ...base, planning: planningOf(10) });
      expect(boundFullStateResponse(small).state.planning).toEqual(small.planning);
      const noHistory = PipelineStateSchema.parse({ ...base, planning: { input_sha256: digest, proposal: proposalOf(49_000) },
        jira_result: tickets(55_000) });
      const out = boundFullStateResponse(noHistory);
      expect(out.__bounded.applied.map(({ field }) => field)).toEqual(["planning.proposal"]);
      expect(out.state.planning).not.toHaveProperty("revisions");
      expect(out.state.planning).not.toHaveProperty("verdict");
    });
  });

  it("does not mutate the input state (no aliasing)", () => {
    const original = worstCaseState();
    const groundingRef = original.codebase_grounding;
    boundFullStateResponse(original);
    // The input's grounding object is the same reference, unmodified.
    expect(original.codebase_grounding).toBe(groundingRef);
    expect((original.codebase_grounding as Record<string, unknown>).omitted).toBe(
      undefined,
    );
  });
});
