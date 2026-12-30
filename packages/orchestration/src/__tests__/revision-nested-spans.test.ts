/**
 * What a review accepted is held verbatim in the revision only where the
 * revision can keep it: a text that holds a refused one, or stands in it,
 * changes with it. Each document goes through a whole hosted run, so the
 * accepted texts are the ones the review records, never a list a test wrote.
 *
 * source: the review of ai-architect-mcp-spec 6ca2848b of 2026-12-30: no
 * revision could satisfy a nested list, nor a table frozen whole.
 */
import { claimIdsInJudgePrompt } from "@prd-gen/verification";
import { describe, expect, it } from "vitest";
import { holdableSpans, revisionViolations } from "../define-revision.js";
import type { PipelineState } from "../index.js";
import { batches, DRAFT, drive, hostedState, pass } from "./hosted-define-fixture.js";

const SECURITY = "security_considerations";
const KEPT = "All requests need authentication by a signed cookie.";
const FROZEN = '[define_revision] these items of "frozen" must stay verbatim: ';
const REFUSED = '[define_revision] these items of "refused" must change or go: ';

/** A hosted Define whose first document is refused for its claim on `refused`; its drafter then writes `to` in place of `from`. */
function run(content: string, refused: string, from: string, to: string) {
  const text = `${KEPT}\n\n${content}`;
  const corrected = text.replace(from, to);
  let revising: PipelineState | undefined;
  const { state, action, actions } = drive(hostedState({}, "standard"), {
    draft: (section, at, prompt) => {
      if (section !== SECURITY) return undefined;
      if (!prompt.includes("<revision>")) return text;
      revising = at;
      return corrected;
    },
    judge: ({ prompt }, _round, at) => JSON.stringify(claimIdsInJudgePrompt(prompt).map((id) => ({
      ...pass(id), ...(id.endsWith(refused) && !at.define_revision && { verdict: "FAIL", rationale: "It does not say when." }),
    }))),
  });
  const section = revising!.sections.find(({ section_type }) => section_type === SECURITY)!;
  return {
    state, action, text, corrected,
    revisionDrafts: batches(actions, `${DRAFT}${SECURITY}`).length - 1,
    frozen: revising!.define_revision!.rounds[0]!.frozen.filter((span) => span.section === SECURITY).map(({ span }) => span),
    refuses: (draft: string) => revisionViolations(revising!, section, draft),
  };
}

const LIST = "- A token is asked of:\n  - the worker, whose session is kept.";
const TABLE = "### Actors\n\n| Actor | Token |\n|---|---|\n| Admin | A token is asked |\n| Worker | Session kept |";
const TITLED = "### Token handling\n\n| Actor | State |\n|---|---|\n| Admin | One is asked |\n| Worker | Session kept |";
const ROW = ["| Worker | Session kept |", "| Worker | Session closed at exit |"] as const;

describe("a revision keeps what the review accepted, where it can be kept", () => {
  it.each([
    // The accepted item holds the refused one: it cannot be kept while the refused one changes.
    ["an item refused in an accepted list item", LIST, "SESSION", "session is kept", "session is closed at exit", []],
    // The refused item holds the accepted one: its repair may rewrite both.
    ["a list item refused around an accepted one", LIST, "TOKEN", LIST, "- The worker gives a token once a day, and its session ends at exit.", []],
    ["a row of a table", TABLE, "SESSION", ...ROW, ["| Actor | Token |"]],
    ["a row of a table under an accepted heading", TITLED, "SESSION", ...ROW, ["### Token handling"]],
  ])("%s", (_name, content, refused, from, to, alsoFrozen) => {
    const { state, action, text, corrected, revisionDrafts, frozen, refuses } = run(content, refused, from, to);
    expect(frozen).toEqual([KEPT, ...alsoFrozen]);

    expect(refuses(corrected)).toEqual([]);
    expect(refuses(text)).toEqual([`${REFUSED}1`]);
    expect(refuses(corrected.replace("signed cookie", "cookie"))).toEqual([`${FROZEN}1`]);

    // The run takes the first corrected draft, and ends on it.
    expect(revisionDrafts).toBe(1);
    expect(state.sections.find(({ section_type }) => section_type === SECURITY)).toMatchObject({ status: "passed", content: corrected });
    expect(action).toMatchObject({ kind: "done", outcome: { status: "passed", reasons: [] } });
  });

  it("holds an accepted text to its own section: the same words refused in another one release nothing", () => {
    const accepted = [{ section: "risks" as const, span: "- Risk: a session is kept." }];
    expect(holdableSpans(accepted, [{ section: SECURITY, span: accepted[0]!.span }])).toEqual(accepted);
    expect(holdableSpans(accepted, [{ section: "risks", span: accepted[0]!.span }])).toEqual([]);
    expect(holdableSpans(accepted, [])).toEqual(accepted);
  });
});
