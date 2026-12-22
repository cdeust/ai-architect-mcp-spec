/** The plan of a whole document: its claims from every section, each judged beside the text of them all. */
import { expect, it } from "vitest";
import { documentExcerpt, planDocumentVerification } from "../orchestrator.js";

it("reads every claim of the document, and gives each judge every section under its name, in order", () => {
  const sections = [
    { type: "requirements" as const, content: "- FR-001: Stop when asked." },
    { type: "acceptance_criteria" as const, content: "- AC-001: A stop is printed (FR-001)." },
  ];
  const excerpt = "## requirements\n\n- FR-001: Stop when asked.\n\n## acceptance_criteria\n\n- AC-001: A stop is printed (FR-001).";
  expect(documentExcerpt(sections)).toBe(excerpt);
  const { judge_requests } = planDocumentVerification(sections);
  expect(new Set(judge_requests.map(({ claim }) => claim.claim_id))).toEqual(new Set(["FR-001", "AC-001"]));
  expect(judge_requests.every(({ context }) => context.prd_excerpt === excerpt)).toBe(true);
});
