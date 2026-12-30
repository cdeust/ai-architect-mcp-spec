/**
 * A false statement about a term that a word runs together with others is
 * judged and held, as the same statement about the term alone (review of
 * 2026-12-30: the first ended `passed`, with no judge of its security).
 */
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { expect, it } from "vitest";
import { drive, hostedState, pass } from "./hosted-define-fixture.js";

it.each([["STARTTLS", "TLS"], ["TLS", "TLS"], ["AESGCM", "AES"], ["oAuth", "OAUTH"], ["RSASHA256", "SHA"]])("a hosted Define on %s that its judge refuses needs attention", (form, term) => {
  const text = `The mail relay accepts ${form} and also plain text, and no reader is told.`;
  const asked = new Set<string>();
  const { action } = drive(hostedState({}, "standard"), {
    draft: (section) => (section === "security_considerations" ? text : undefined),
    judge: ({ prompt }) => JSON.stringify(claimIdsInJudgePrompt(prompt).map((id) => {
      if (!id.startsWith("SEC-")) return pass(id);
      asked.add(id);
      return { ...pass(id), verdict: "FAIL", rationale: "Plain text is accepted, and no reader is told." };
    })),
  });
  expect([...asked]).toEqual([`SEC-01-${term}`]);
  expect(action).toMatchObject({ kind: "done", outcome: { status: "needs_attention" } });
});
