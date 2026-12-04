/**
 * Response bounding for `get_pipeline_state` format:"full" (Phase 1d).
 *
 * THE BUG THIS FIXES
 * ------------------
 * Phase 1c capped the unbounded *input* arrays individually, each derived as a
 * SHARE of the 100,000-char Claude Code MCP response budget:
 *   - codebase_grounding bundle fields  ≈ 90k  (PrdInputBundleSchema)
 *   - clarifications (50 turns × ~1k)    ≈ 50k
 *   - errors+error_kinds (50 × ~500)     ≈ 25k
 * The shares were computed independently and OVERLAP. A single state sitting at
 * all three caps serializes to 90k + 50k + 25k + (sections, prd_validation,
 * scalars) ≈ 165k+ — well over the 100,000-char ceiling — so the Claude Code
 * host REJECTS the whole response. The per-field caps bound each array in
 * isolation but never the AGGREGATE serialized state.
 *
 * THE FIX
 * -------
 * Bound at the response boundary, not by shrinking the input contracts (the
 * inputs are legitimately that large; the contracts are correct). Measure the
 * serialized payload and, if it exceeds the budget, DEGRADE GRACEFULLY in
 * priority order — shed the least caller-relevant detail first, iteratively,
 * until it fits. Every shed is OBSERVABLE in the payload (omitted/elided flags
 * with original sizes) and the full detail stays reachable via a narrower
 * format selector — dynamic loading, never silent data loss.
 *
 *   This mirrors ai-prd-builder ContextDecomposer's allocation (commit
 *   462de01): shed lowest-priority slots first until the assembled context
 *   fits its token budget.
 *
 * MEASUREMENT IS EXACT — NO SAFETY FACTOR
 * ---------------------------------------
 * The host estimates a tool result's token count as round(chars / 4), where
 * `chars` is the JavaScript string length. In JS, `String.length` IS the count
 * of UTF-16 code units — exactly the unit the host counts. So
 * `JSON.stringify(payload).length` measured here equals the host's `chars`
 * input bit-for-bit; the budget comparison is exact and needs NO safety margin.
 *
 *   This DIFFERS from the Python sibling (ai-prd-builder ContextManager.swift /
 *   the Cortex repo), where `len()` counts Unicode code POINTS, not UTF-16
 *   units — a string with astral-plane characters has fewer code points than
 *   UTF-16 units, so that side applies a 0.75 factor to guard the divergence.
 *   Here the units coincide, so guarding would only waste budget.
 *   source: ai-prd-builder ContextManager.swift commit 462de01.
 *
 * PRIORITY ORDER (least-relevant shed first)
 * ------------------------------------------
 * Derived from what callers actually need from format:"full". The documented
 * purpose (skill/commands/generate-prd.md Step 7, SKILL.md §"On failed") is
 * DIAGNOSIS: "The errors[] field ... contains the full diagnostic trail."
 * The lightweight envelope (format:"summary") already exposes section
 * statuses, clarification_rounds, and error COUNTS; format:"full" is the
 * detail-escalation path on top of that. Ranked by caller value:
 *
 *   keep   1. scalar state + flags + counts   — tiny, the diagnostic skeleton.
 *   keep   2. errors[] / error_kinds[]         — THE documented purpose; already
 *                                                FIFO-capped at 50 (~25k worst).
 *   keep      a failed jira_result               — small, and its cause is a
 *                                                diagnosis.
 *   shed-3b   planning.revisions, then         — the Plan review's replies:
 *             planning.revision_refused           the attempts sent back first,
 *               .proposal, then                   then the proposal of a refused
 *             plan_revision_context.question,     revision, the question and the
 *             plan_revision_context               proposal a clarification revises,
 *               .parent_proposal, then            the reviewed proposal and its
 *             planning.proposal, then             verdict, each field whole. All
 *             planning.verdict                    are served back, during the
 *                                                review and after, by
 *                                                format:"plan_review".
 *   shed-4    jira_result.tickets (passed),      — the run's structured planning
 *             passed_define                        data. The tickets are rendered
 *                                                in 07-jira-tickets.md and their
 *                                                estimates and links are in
 *                                                format:"define_handoff_v1",
 *                                                which also re-reads the kept
 *                                                Define. Generated prose has no
 *                                                input cap, so it is shed, after
 *                                                section content.
 *   shed-3 3. sections[] content               — work product; large only when
 *                                                many sections carry full
 *                                                markdown. Re-derivable from the
 *                                                exported PRD files.
 *   shed-2 4. clarifications[] (oldest first)  — historical Q&A; the NEWEST turn
 *                                                is the most relevant, so elide
 *                                                from the front.
 *   shed-1 5. codebase_grounding, prd_validation — opaque ai-architect-mcp-codebase
 *                                                passthrough blobs, the LARGEST
 *                                                (~90k+), LEAST needed for
 *                                                failure diagnosis, and
 *                                                independently re-fetchable from
 *                                                AP. Shed FIRST.
 *
 * The shed order is the REVERSE of caller value: grounding (5) before
 * clarifications (4) before section content (3) before the Plan review's
 * model text (shed-3b) before the ticket and Define data (shed-4). errors and scalars are never
 * shed — sacrificing the diagnostic trail to fit a diagnostic response would
 * defeat the tool's purpose.
 *
 * source: 100,000-char ceiling — Claude Code 2.1.170 binary, MAX_RESPONSE_CHARS
 *   in @prd-gen/orchestration (single shared constant, not re-declared here).
 * source: priority order — skill/commands/generate-prd.md Step 7 +
 *   packages/skill/SKILL.md "On failed" (errors[] is the documented payload).
 * source: iterative least-priority-first shedding — ai-prd-builder
 *   ContextDecomposer, commit 462de01.
 */

import { MAX_RESPONSE_CHARS, type PipelineState } from "@prd-gen/orchestration";
import { selfMeasuredChars } from "./fit-page.js";

/**
 * A shed marker left in place of an omitted blob field. Observable: the caller
 * sees the field WAS present, how big it was, and how to retrieve it.
 */
export interface OmittedStub {
  readonly omitted: true;
  /** Serialized char size of the value that was removed (compact JSON). */
  readonly chars: number;
  /** How to retrieve the full value — a narrower get_pipeline_state format. */
  readonly hint: string;
}

/** A record of one degradation applied, surfaced in the payload for observability. */
export interface Degradation {
  /** Dotted path of the field that was degraded. */
  readonly field: string;
  /** "omitted" (replaced by a stub) or "elided" (array truncated). */
  readonly kind: "omitted" | "elided";
  /** Serialized chars reclaimed by this degradation. */
  readonly reclaimed_chars: number;
  /** For elision: how many array elements were dropped. */
  readonly dropped?: number;
}

/**
 * The bounded full-state payload. `__bounded` is present and `applied`
 * non-empty ONLY when degradation occurred; an under-budget state returns the
 * raw state plus an empty-degradations marker so callers can rely on the field
 * always being present.
 */
export interface BoundedFullState {
  readonly state: Record<string, unknown>;
  readonly __bounded: {
    /** Measured serialized size of the state BEFORE degradation, without `__bounded`. */
    readonly original_chars: number;
    /**
     * Serialized size of this response, `__bounded` included. It is within
     * MAX_RESPONSE_CHARS unless the state, shed to its floor, is still over
     * it (postcondition of boundFullStateResponse).
     */
    readonly final_chars: number;
    /** The budget the payload was fitted to. */
    readonly budget_chars: number;
    /** Ordered list of degradations applied (empty when under budget). */
    readonly applied: ReadonlyArray<Degradation>;
  };
}

/** Compact-JSON serialized size of a value, in chars (= host's chars unit). */
function serializedChars(value: unknown): number {
  return JSON.stringify(value).length;
}

/**
 * Measure the payload the way the host will. The wire format is
 * `JSON.stringify(payload, null, 2)` (pretty-printed — see pipeline-tools.ts),
 * so we MUST measure with the SAME serialization, not compact JSON, or we would
 * under-count by the indentation whitespace and overshoot the real budget.
 *
 * Precondition: payload is JSON-serializable (no cycles, no BigInt).
 * Postcondition: returns String.length of the exact wire text (UTF-16 units).
 */
function wireChars(payload: unknown): number {
  return JSON.stringify(payload, null, 2).length;
}

/**
 * Bound a PipelineState for format:"full" so its pretty-printed serialization
 * never exceeds the Claude Code 100,000-char MCP response budget.
 *
 * Precondition: `state` is a valid PipelineState (already schema-parsed).
 * Postcondition:
 *   - wireChars(result.state + result.__bounded) <= MAX_RESPONSE_CHARS, OR
 *     every tier has been shed and the fields no tier sheds still exceed it:
 *     the diagnostic skeleton (errors ≤ ~25k under the Phase 1c caps) and the
 *     fields without an input cap or a tier, such as feature_description,
 *     the planning ledger, the criterion of a clarification and the
 *     operator's answer (plan_revision.clarification). That floor is returned with all
 *     sheds recorded (observable), never a silent pass, and final_chars says
 *     it is over the budget.
 *   - every field removed/truncated is recorded in __bounded.applied with the
 *     chars it reclaimed, and the full detail is reachable via the hint's
 *     narrower format (grounding, define_handoff_v1, and plan_review for the
 *     Plan review's model text at any point of the run) or the exported
 *     files (section content, 07-jira-tickets.md).
 *   - the irreducible diagnostic skeleton (scalars, flags, counts, errors[],
 *     error_kinds[]) is NEVER shed.
 *
 * Degradations are applied in fixed least-relevant-first order, each only if
 * the payload is still over budget after the previous one — exactly the
 * ContextDecomposer iterative shed loop.
 */
export function boundFullStateResponse(state: PipelineState): BoundedFullState {
  // Mutable shallow working copy of the serializable fields. We replace
  // whole top-level fields, never mutate nested objects, so a shallow copy
  // is sufficient and the input `state` is left untouched (no aliasing).
  const work: Record<string, unknown> = { ...state };
  const applied: Degradation[] = [];

  const budget = MAX_RESPONSE_CHARS;
  // The __bounded marker itself costs serialized chars; account for it by
  // measuring the full payload shape (state + marker) on every check. We build
  // a marker preview with the running `applied` list so the measurement
  // includes the observability overhead it will ship with.
  const originalChars = wireChars({ state: work });

  // The size of the response as it ships. final_chars is part of the payload
  // it measures: the payload is serialized once with a 0 placeholder and the
  // shipped size follows (fit-page.ts). Comparing the placeholder size with
  // the budget let a response through at up to 5 chars over it: 100,003 chars
  // at the file_export step of a run with 7,250-char sections (#125, measured
  // 2026-11-13).
  const shippedChars = (): number =>
    selfMeasuredChars(
      wireChars({
        state: work,
        __bounded: {
          original_chars: originalChars,
          final_chars: 0,
          budget_chars: budget,
          applied,
        },
      }),
    );
  const fits = (): boolean => shippedChars() <= budget;

  // Measured once on the common path: a state that fits is serialized for
  // original_chars and for this, not a third time (review of #236).
  const untouched = shippedChars();
  if (untouched <= budget) {
    return {
      state: work,
      __bounded: {
        original_chars: originalChars,
        final_chars: untouched,
        budget_chars: budget,
        applied,
      },
    };
  }

  // ── Shed 1 (lowest priority): opaque AP grounding/validation blobs ──────────
  // Replace each with a stub carrying its original size and a re-fetch hint.
  // These are the largest fields (~90k+) and the least needed for diagnosis.
  for (const field of ["codebase_grounding", "prd_validation"] as const) {
    if (!fits() && work[field] != null) {
      const reclaimed = serializedChars(work[field]);
      const stub: OmittedStub = {
        omitted: true,
        chars: reclaimed,
        hint: `re-fetch via get_pipeline_state(run_id, format:"grounding")`,
      };
      work[field] = stub;
      applied.push({ field, kind: "omitted", reclaimed_chars: reclaimed });
    }
  }

  // ── Shed 2: clarifications[] — elide OLDEST first, keep newest ──────────────
  // The most recent turn is the most relevant; drop from the front until fit.
  if (!fits() && Array.isArray(work.clarifications) && work.clarifications.length > 0) {
    const full = work.clarifications as unknown[];
    const before = serializedChars(full);
    let kept = full.slice();
    // Binary-free linear shrink: drop oldest one at a time until it fits or
    // only the newest turn remains. At most MAX_CLARIFICATION_TURNS (50)
    // iterations — bounded, terminates.
    while (kept.length > 1) {
      work.clarifications = kept;
      if (fits()) break;
      kept = kept.slice(1); // drop oldest
    }
    work.clarifications = kept;
    const dropped = full.length - kept.length;
    if (dropped > 0) {
      const reclaimed = before - serializedChars(kept);
      applied.push({
        field: "clarifications",
        kind: "elided",
        reclaimed_chars: reclaimed,
        dropped,
      });
    }
  }

  // ── Shed 3: sections[] content — strip markdown bodies, keep status rows ────
  // The work product is re-derivable from the exported PRD files; for a
  // diagnostic response the per-section STATUS (type/status/attempt/violations)
  // is what matters. Strip the heavy `content` field, leaving the status shell.
  // `revises` is the text an independent review refused, kept beside the
  // draft while a planning run drafts the section again: as heavy as the
  // draft, and written in the files of the document before. It goes first.
  // A state always holds its sections as an array (PipelineStateSchema).
  for (const field of ["revises", "content"] as const) {
    if (fits()) break;
    let reclaimed = 0;
    const stripped = (work.sections as Array<Record<string, unknown>>).map((s) => {
      const text = s[field];
      if (typeof text === "string" && text.length > 0) {
        reclaimed += serializedChars(text);
        return {
          ...s,
          [field]: {
            omitted: true,
            chars: serializedChars(text),
            hint: "section markdown is in the exported PRD file (written_files)",
          } satisfies OmittedStub,
        };
      }
      return s;
    });
    if (reclaimed > 0) {
      work.sections = stripped;
      applied.push({
        field: `sections[].${field}`,
        kind: "omitted",
        reclaimed_chars: reclaimed,
      });
    }
  }

  shedPlanning(work, fits, applied);
  shedTicketsAndDefine(work, fits, applied);

  return {
    state: work,
    __bounded: {
      original_chars: originalChars,
      final_chars: shippedChars(),
      budget_chars: budget,
      applied,
    },
  };
}

/**
 * Shed 3b: the model text of the independent Plan review, each field whole.
 * The attempts sent back (`planning.revisions`, up to MAX_PLAN_REVISIONS
 * proposals and verdicts, each up to MODEL_REPLY_MAX_CHARS) go first, then the
 * proposal of a refused revision, the parent run's question and proposal a
 * clarification answers (`plan_revision_context`), then the current proposal
 * and the current verdict. Every one is served back, at any point of the run,
 * by format:"plan_review" (plan-review-page.ts). The digest of the inputs,
 * `revision_refused`'s revision and error, `planning.error` and the
 * criterion of the clarification (Define text) stay: they are the diagnosis.
 */
function shedPlanning(work: Record<string, unknown>, fits: () => boolean, applied: Degradation[]): void {
  const hint = `the Plan review's replies, each whole, via get_pipeline_state(run_id, format:"plan_review")`;
  const shed = (parent: "planning" | "plan_revision_context", path: readonly string[]): void => {
    const container = work[parent] as Record<string, unknown> | undefined;
    if (fits() || container == null) return;
    const [head, leaf] = path.length === 1 ? [undefined, path[0]!] : [path[0]!, path[1]!];
    const holder = (head ? container[head] : container) as Record<string, unknown> | undefined;
    if (holder?.[leaf] == null) return;
    const reclaimed = serializedChars(holder[leaf]);
    const stubbed = { ...holder, [leaf]: { omitted: true, chars: reclaimed, hint } satisfies OmittedStub };
    work[parent] = head ? { ...container, [head]: stubbed } : stubbed;
    applied.push({ field: [parent, ...path].join("."), kind: "omitted", reclaimed_chars: reclaimed });
  };
  shed("planning", ["revisions"]);
  shed("planning", ["revision_refused", "proposal"]);
  shed("plan_revision_context", ["question"]);
  shed("plan_revision_context", ["parent_proposal"]);
  shed("planning", ["proposal"]);
  shed("planning", ["verdict"]);
}

/**
 * Shed 4: generated tickets, then the kept Define. A failed jira_result is
 * small and is a diagnosis: it is kept whole.
 */
function shedTicketsAndDefine(work: Record<string, unknown>, fits: () => boolean, applied: Degradation[]): void {
  const jira = work.jira_result as PipelineState["jira_result"] | null | undefined;
  if (!fits() && jira?.status === "passed") {
    const reclaimed = serializedChars(jira.tickets);
    const stub: OmittedStub = {
      omitted: true,
      chars: reclaimed,
      hint: `tickets are in the exported 07-jira-tickets.md; once the gate is reached, estimates and links via get_pipeline_state(run_id, format:"define_handoff_v1")`,
    };
    work.jira_result = { status: jira.status, tickets: stub };
    applied.push({ field: "jira_result.tickets", kind: "omitted", reclaimed_chars: reclaimed });
  }
  if (!fits() && work.passed_define != null) {
    const reclaimed = serializedChars(work.passed_define);
    work.passed_define = {
      omitted: true,
      chars: reclaimed,
      hint: `re-fetch via get_pipeline_state(run_id, format:"define_handoff_v1") while the checkpoint still projects it`,
    } satisfies OmittedStub;
    applied.push({ field: "passed_define", kind: "omitted", reclaimed_chars: reclaimed });
  }
}

/**
 * The bounded grounding-format payload (the narrow re-fetch path for the blobs
 * format:"full" sheds first).
 */
export interface BoundedGrounding {
  readonly run_id: string;
  readonly codebase_grounding: unknown;
  readonly prd_validation: unknown;
  readonly __bounded: {
    readonly budget_chars: number;
    readonly applied: ReadonlyArray<Degradation>;
  };
}

/**
 * Bound the format:"grounding" payload.
 *
 * WHY THIS IS BOUNDED TOO
 * -----------------------
 * codebase_grounding (input-capped ≈ 90k via PrdInputBundleSchema) and
 * prd_validation (input-capped ≈ 10k) each fit the 100,000-char budget ALONE,
 * but at their caps TOGETHER they reach ~100,257 wire chars — over budget. So
 * this narrow selector cannot blindly ship both. codebase_grounding is the
 * NAMED purpose of format:"grounding", so it is kept; prd_validation is shed to
 * a stub pointing at format:"validation" only when the pair overshoots.
 *   source: measured 2026-06-10 — both blobs at input caps serialize to 100,257
 *   wire chars > MAX_RESPONSE_CHARS (100,000).
 *
 * Precondition: `state` is a valid PipelineState.
 * Postcondition: wireChars(result) <= MAX_RESPONSE_CHARS (codebase_grounding
 *   alone is ≤ ~90k, so keeping it + shedding prd_validation always fits); any
 *   shed is recorded in __bounded.applied and the shed blob is re-fetchable via
 *   the stub hint (format:"validation").
 */
export function boundGroundingResponse(state: PipelineState): BoundedGrounding {
  const applied: Degradation[] = [];
  const base = {
    run_id: state.run_id,
    codebase_grounding: state.codebase_grounding,
    prd_validation: state.prd_validation as unknown,
    __bounded: { budget_chars: MAX_RESPONSE_CHARS, applied },
  };

  if (wireChars(base) <= MAX_RESPONSE_CHARS || state.prd_validation == null) {
    return base;
  }

  // Over budget with both blobs: shed prd_validation (codebase_grounding is the
  // named purpose of this selector and stays). Stub points at format:"validation".
  const reclaimed = serializedChars(state.prd_validation);
  applied.push({ field: "prd_validation", kind: "omitted", reclaimed_chars: reclaimed });
  return {
    ...base,
    prd_validation: {
      omitted: true,
      chars: reclaimed,
      hint: `re-fetch via get_pipeline_state(run_id, format:"validation")`,
    } satisfies OmittedStub,
    __bounded: { budget_chars: MAX_RESPONSE_CHARS, applied },
  };
}
