/**
 * What the review dossier does at the longest text the runtime can hold
 * (buffer.constants.MAX_STRING_LENGTH, 536,870,888 on Node 26): a diff or an
 * authority past it is refused by name, and nothing below it is. The constant
 * is replaced by a small one here, so that a file can stand on each side.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { DefineHandoffV1Schema } from "@prd-gen/core";
import { buildVerifiedPlan } from "@prd-gen/orchestration";
import { prepareImplementationReview } from "../implementation-review.js";
import { makeReviewAuthority, makeReviewRepo } from "./fixtures/review-dossier.js";

const LONGEST = 100_000;
vi.mock("node:buffer", async importOriginal => {
  const buffer = await importOriginal<typeof import("node:buffer")>();
  return { ...buffer, constants: { ...buffer.constants, MAX_STRING_LENGTH: 100_000 } };
});

const define = DefineHandoffV1Schema.parse({
  version: 1, run_id: "run_review_limit",
  requirements: [{ id: "FR-001", text: "Keep a receipt." }],
  acceptance: [{ id: "AC-001", text: "Find the receipt.", requirement_ids: ["FR-001"] }],
});
const plan = buildVerifiedPlan(define, "Keep receipts", "delivery").verified_plan!;
let root: string;
let candidate: ReturnType<typeof makeReviewRepo>;
let authorityFile: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "prd-review-limit-"));
  candidate = makeReviewRepo(root);
  authorityFile = join(root, "approval.json");
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

function review(reviewed: string, authorityChars: number) {
  const authority = { ...makeReviewAuthority(plan, candidate), reviewed_revision: reviewed };
  writeFileSync(authorityFile, JSON.stringify(authority).padStart(authorityChars, " "));
  return prepareImplementationReview({
    authority: authorityFile, repository: candidate.repo, repositoryId: authority.repository_id, git: candidate.gitExecutable,
  }, authority.review_id, plan, define);
}

it("reads an authority of the longest length, and refuses one byte more by name", async () => {
  expect(await review(candidate.head, LONGEST)).toMatchObject({ implementation_review: { status: "ready_for_review" } });
  expect(await review(candidate.head, LONGEST + 1)).toMatchObject({ error: { code: "review_authority_invalid" } });
});

it("refuses by name a diff the runtime cannot hold as one text", async () => {
  expect(await review(candidate.moderate, 0)).toMatchObject({ implementation_review: { reviewed_revision: candidate.moderate } });
  expect(await review(candidate.large, 0)).toEqual({
    error: { code: "review_response_too_large", message: "The implementation review dossier could not be prepared." },
  });
});
