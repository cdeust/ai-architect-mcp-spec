/**
 * A Define as long as a real one, refused on one requirement whose false
 * statement the Overview makes too, then drafted again: every section fits as
 * it was drafted, and no section keeps what the review refused.
 *
 * source: architect-os run_mxhk, a Define accepted in a real run, whose
 * FR-010 names the link its Overview names, and which does not exist. The
 * texts here are written for the test, with about the length, the lines and
 * the claims of the real section (review of 1ec911ec, 2026-12-22).
 */
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { describe, expect, it } from "vitest";
import { plannedSections } from "../section-plan.js";
import { MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import { batches, DRAFT, drive, hostedState, pass } from "./hosted-define-fixture.js";
import { grounding, head, id, largest, POLICY_TEXT, policySkills, revisionOf, sent } from "./full-share-fixture.js";

const FALSE_LINK = "SECURITY.md#authority";
const TRUE_LINK = "../SECURITY.md#authority";
const REASON = `FR-010 names the relative link ${FALSE_LINK}, which does not exist from docs/. The Overview names the right place and the same false link.`;
const POLICY = "ub-mode";

const lines = (count: number, size: number, line: (n: number) => string) =>
  Array.from({ length: count }, (_, at) => line(at + 1).padEnd(size, "x"));

/** Each section at least as long as the real one: 1,889, 3,409, 3,260 and 6,392 characters. */
const REAL: Readonly<Record<string, string>> = {
  overview: [`The guide links to the section by \`${FALSE_LINK}\`.`, ...lines(4, 459, (n) => `Paragraph ${n} says what the change is for. `)].join("\n\n"),
  requirements: ["| ID | Requirement | Source |", "|---|---|---|",
    ...lines(12, 206, (n) => `| ${id("FR", n)} | The guide MUST ${n === 10 ? `link to \`${FALSE_LINK}\`` : `state fact number ${n}`} | request | `),
    ...lines(6, 147, (n) => `Note ${n} on the table. `)].join("\n"),
  acceptance_criteria: lines(15, 207, (n) => `- ${id("AC", n)}: ${n === 1 ? `[policy:${POLICY}] ` : ""}the guide ${n === 10 ? `links to \`${FALSE_LINK}\`` : `states fact number ${n}`} `)
    .map((line, at) => `${line} (${id("FR", at < 12 ? at + 1 : 1)}).`).join("\n"),
  testing: [`Replay ${Array.from({ length: 15 }, (_, n) => id("AC", n + 1)).join(", ")}.`, ...lines(82, 76, (n) => `| "${n}" | a check of the guide, by hand | `)].join("\n"),
};

/** What a drafter changes: the false link, when a finding it reads says it is false or a section before it names the true one. */
function revised(text: string, prompt: string): string {
  const told = revisionOf(prompt).findings.some(({ verdicts }) => verdicts.some(({ reason }) => reason === REASON));
  return told || prompt.slice(0, prompt.indexOf("<revision>")).includes(TRUE_LINK) ? text.replaceAll(`\`${FALSE_LINK}`, `\`${TRUE_LINK}`) : text;
}

function run(size: "tiny" | "standard") {
  const reads: Array<[string, string[]]> = [];
  const { state, action, actions } = drive(hostedState({
    policy_skills: policySkills([{ name: POLICY, text: POLICY_TEXT }]), define_grounding_v1: grounding(32),
  }, size), {
    draft: (section, { define_revision }, prompt) => {
      const text = REAL[section] ?? head(section, [POLICY]);
      if (!define_revision?.rounds.length) return text;
      reads.push([section, revisionOf(prompt).findings.map(({ subject }) => subject)]);
      return revised(text, prompt);
    },
    judge: ({ prompt }, _batch, { define_revision }) => JSON.stringify(claimIdsInJudgePrompt(prompt)
      .map((claim) => claim === "FR-010" && !define_revision ? { ...pass(claim), verdict: "FAIL", rationale: REASON } : pass(claim))),
  });
  return { state, action, actions, reads };
}

describe.each(["tiny", "standard"] as const)("a real Define of a %s run, refused on FR-010 for what its Overview says too", (size) => {
  const { state, action, actions, reads } = run(size);
  const sections = plannedSections("feature", size);

  it("fits as it was drafted, first and again: no section is asked to be shorter", () => {
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed" } });
    expect(batches(actions, DRAFT)).toHaveLength(2 * sections.length);
    expect(Math.max(...sent(actions).map(largest))).toBeLessThanOrEqual(MODEL_ACTION_MAX_CHARS);
  });

  it("gives the finding to the requirements and to each section drafted before them, and leaves the refused link nowhere", () => {
    const upTo = sections.indexOf("requirements");
    expect(reads).toEqual(sections.map((section, at) => [section, at <= upTo ? ["FR-010"] : []]));
    expect(state.sections.filter(({ content }) => content?.includes(`\`${FALSE_LINK}`)).map(({ section_type }) => section_type)).toEqual([]);
    expect(state.sections.filter(({ content }) => content?.includes(TRUE_LINK)).map(({ section_type }) => section_type))
      .toEqual(["overview", "requirements", "acceptance_criteria"]);
  });
});
