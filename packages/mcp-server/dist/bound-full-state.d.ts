/**
 * Response bounding for `get_pipeline_state` format:"full" (Phase 1d).
 *
 * THE BUG THIS FIXES
 * ------------------
 * A state is as large as what the run was given and wrote: the code graph, the
 * answers of the operator, the sections, the reviews, the errors. Phase 1c
 * bounded some of its arrays each to a share of the 100,000-char Claude Code
 * MCP response budget; the shares overlapped, so the whole could still be
 * rejected by the host, and what was past a share was dropped or refused.
 *
 * THE FIX
 * -------
 * Bound at the response boundary, not by shrinking what a run holds. Measure the
 * serialized payload and, if it exceeds the budget, DEGRADE GRACEFULLY in
 * priority order — shed the least caller-relevant detail first, iteratively,
 * until it fits. Every shed is OBSERVABLE in the payload (omitted/elided flags
 * with original sizes) and the full detail stays reachable, via a narrower
 * format selector or the pages of the whole state (`text_offset: 0`) — dynamic
 * loading, never silent data loss. When what is never shed does not fit by
 * itself, the caller serves those pages (get-pipeline-state.ts readFullState).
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
 *   keep   2. errors[] / error_kinds[]         — THE documented purpose.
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
 *                                                Define. Shed after section
 *                                                content.
 *   shed-3 3. sections[] content               — work product; large only when
 *                                                many sections carry full
 *                                                markdown. Re-derivable from the
 *                                                exported PRD files, or read in
 *                                                the pages of the state.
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
import { type PipelineState } from "@prd-gen/orchestration";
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
    /** For elision: how to read the elements dropped. */
    readonly hint?: string;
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
/**
 * Fit a PipelineState for format:"full" to the Claude Code 100,000-char MCP
 * response budget, by its pretty-printed serialization.
 *
 * Precondition: `state` is a valid PipelineState (already schema-parsed).
 * Postcondition:
 *   - wireChars(result.state + result.__bounded) <= MAX_RESPONSE_CHARS, OR
 *     every tier has been shed and the fields no tier sheds still exceed it:
 *     the diagnostic skeleton (errors) and the fields without a tier, such as
 *     feature_description, the planning ledger, the criterion of a
 *     clarification and the operator's answer (plan_revision.clarification).
 *     final_chars then says so, and the caller serves the pages of the whole
 *     state instead of this floor.
 *   - every field removed/truncated is recorded in __bounded.applied with the
 *     chars it reclaimed, and the full detail is reachable via the hint: a
 *     narrower format (grounding, define_handoff_v1, and plan_review for the
 *     Plan review's model text), or the pages of the whole state.
 *   - the irreducible diagnostic skeleton (scalars, flags, counts, errors[],
 *     error_kinds[]) is NEVER shed.
 *
 * Degradations are applied in fixed least-relevant-first order, each only if
 * the payload is still over budget after the previous one — exactly the
 * ContextDecomposer iterative shed loop.
 */
export declare function boundFullStateResponse(state: PipelineState): BoundedFullState;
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
 * codebase_grounding and prd_validation can each fit the 100,000-char budget
 * and overshoot it together (100,257 wire chars, measured 2026-06-10). So
 * this narrow selector cannot blindly ship both. codebase_grounding is the
 * NAMED purpose of format:"grounding", so it is kept; prd_validation is shed to
 * a stub pointing at format:"validation" only when the pair overshoots.
 *
 * Precondition: `state` is a valid PipelineState.
 * Postcondition: wireChars(result) <= MAX_RESPONSE_CHARS unless
 *   codebase_grounding is over it by itself, in which case the caller pages
 *   the text of the reply (text-page.ts); any shed is recorded in
 *   __bounded.applied and the shed blob is re-fetchable via the stub hint
 *   (format:"validation").
 */
export declare function boundGroundingResponse(state: PipelineState): BoundedGrounding;
//# sourceMappingURL=bound-full-state.d.ts.map