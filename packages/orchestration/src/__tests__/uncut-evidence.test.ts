/**
 * The evidence of a claim is all that its document says of it, whatever its
 * length: no figure cuts a statement or a paragraph (claim-extractor.ts).
 * What bounds it is the action that carries it, and a section whose claims
 * no longer fit one is refused by name at its draft (section-share.ts).
 */
import { SectionStatusSchema, step } from "../index.js";
import { extractClaims } from "@prd-gen/verification";
import { describe, expect, it } from "vitest";
import { planJudges } from "../handlers/self-check-dispatch.js";
import { sectionOverrun, shareViolation } from "../section-share.js";
import { largestActionChars, MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import { mostThat, planning } from "./planning-share-fixture.js";

describe("evidence that nothing cuts", () => {
  it.each([
    ["data_model", "DDL-01-T", (n: number) => `CREATE TABLE t (${"a".repeat(n)});`],
    ["security_considerations", "SEC-01-TOKEN", (n: number) => `Every token is rotated ${"a".repeat(n)}.`],
  ] as const)("holds a %s draft to what its whole claim costs its judge, and refuses the first that does not fit", (section_type, claim_id, text) => {
    const seed = planning();
    const state = { ...seed, sections: [SectionStatusSchema.parse({ section_type, status: "generating", attempt: 1, violation_count: 0 })] };
    const most = mostThat((n) => sectionOverrun(state, section_type, text(n)) === 0);
    const draft = text(most);
    expect(extractClaims(section_type, draft)).toEqual([expect.objectContaining({ claim_id, evidence: draft })]);

    // The judge reads the claim beside the document that holds it: both whole, in one action.
    const written = { ...state, sections: [{ ...state.sections[0]!, status: "passed" as const, content: draft }] };
    expect(planJudges(written).judge_requests.every(({ claim }) => claim.evidence === draft)).toBe(true);
    const { action } = step({ state: { ...written, semantic_review_requested: undefined, current_step: "self_check" } });
    expect(action.kind).toBe("spawn_subagents");
    expect(JSON.stringify(action).split(draft)).toHaveLength(3);
    expect(largestActionChars(action)).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);

    expect(shareViolation(state, section_type, draft)).toEqual([]);
    expect(shareViolation(state, section_type, text(most + 1))).toEqual([expect.stringMatching(/^\[review_share\] .* 1 more than it may/)]);
  });
});
