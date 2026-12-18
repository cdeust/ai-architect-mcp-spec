/**
 * Tests for handleFeasibilityGate.
 *
 * The architect-os rehearsal of 2026-12-18 (fixtures/rehearsal-2026-12-18-scope.json)
 * showed two defects: the gate asked about a single-feature intent, because it
 * read "and" and lists over the whole text, and the answer, typed in at most
 * 1000 characters, replaced the intent of 3068, its files, constraints and
 * test with it. The answer is now a scope decision recorded beside the
 * request, and the signals are read in the statement of the request.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contentSha256, newPipelineState, step } from "../index.js";
import type { ActionResult, PipelineState } from "../index.js";
import { featureStatement, looksEpic } from "../handlers/feasibility-gate.js";
import { PipelineStateSchema } from "../types/state.js";

const rehearsal = JSON.parse(readFileSync(new URL("./fixtures/rehearsal-2026-12-18-scope.json", import.meta.url), "utf8")) as {
  codebase_intent: string;
  clsx_request: string;
  asked: { header: string };
  answers: Record<"run1" | "run3", { selected: string[]; freeform: string }>;
};

const HEADER = "This looks like an epic. Pick one focus.";
const DESCRIPTION =
  "Generating one PRD for multiple features at once produces shallow output. Which single piece should this PRD cover? " +
  "Answer in at most 1000 characters: your answer is recorded beside the request as your scope decision, and the " +
  "request itself is kept whole. Answer with nothing to keep the request as it is.";

function stateAt(feature_description: string, partial?: Partial<PipelineState>): PipelineState {
  const seed = newPipelineState({ run_id: "feasibility_test", feature_description });
  return { ...seed, current_step: "feasibility_gate", prd_context: "feature", ...partial };
}

function answer(freeform: string | undefined, selected: string[] = []): ActionResult {
  return { kind: "user_answer", question_id: "feasibility_focus", selected, ...(freeform !== undefined && { freeform }) };
}

const EPIC = "build OAuth login and password reset, plus also add MFA support";

describe("the statement of a request", () => {
  it.each([
    ["", ""],
    ["Build X.", "Build X."],
    ["One thing. Two and three, plus four.", "One thing."],
    ["Is it one? Two and three, plus four.", "Is it one?"],
    ["Ship it! Two and three, plus four.", "Ship it!"],
    ["Read index.ts and also lib.ts", "Read index.ts and also lib.ts"],
    ["\n\n   Build X  \nand also Y, Z, W", "Build X"],
    ["## Intent: one change\n\nA, B, and also C.", "Intent: one change\nA, B, and also C."],
    ["# Intent: logging\n\n## Problem\n\nAdd SSO and audit logs. Then more.", "Intent: logging\nAdd SSO and audit logs."],
    ["# Title only", "Title only"],
    ["Add per-language counts, e.g. Rust, Python and also Go, plus TS.", "Add per-language counts, e.g. Rust, Python and also Go, plus TS."],
    ["Count symbols (i.e. nodes) per language. Then more.", "Count symbols (i.e. nodes) per language."],
    ["Compare A vs. B, cf. the docs. Then more.", "Compare A vs. B, cf. the docs."],
    ["1. Build X and Y. Then more.", "1. Build X and Y."],
    ["Support HTTP 2. Then more.", "Support HTTP 2."],
    ["---\ntitle: x and y, z, w\n...\n# Intent: SSO\n\nOne thing.", "Intent: SSO\nOne thing."],
    ["---\ntitle: x\n---\nBuild Y.", "Build Y."],
    ["---\n\nBuild Y.", "Build Y."],
    ["***\n\nBuild Y.", "Build Y."],
    ["##Title and more", "##Title and more"],
    ["# Fix the login. It breaks for A and B, plus C.", "Fix the login."],
    ["# Intent: parser\n\nThe parser in src/parse.ts. It drops tabs.", "Intent: parser\nThe parser in src/parse.ts."],
    ["Move hosting to the E.U. The move touches DNS.", "Move hosting to the E.U."],
    ["Serve the U.S. east region. Then more.", "Serve the U.S. east region."],
    ["Use the e.g. Rust style. Then more.", "Use the e.g. Rust style."],
    ["```ts\nconst a = b && c, d, e;\n```\nBuild Y. Then more.", "Build Y."],
    ["~~~~\nopen and also, a, b\n~~~~\nBuild Y.", "Build Y."],
    ["```\nnever closed and also, a, b", ""],
    ["---\nThe prose and more, plus X.\n---\nBuild Y.", "The prose and more, plus X."],
    ["---\n- a list item\n---\nBuild Y.", "- a list item"],
    ["Port the C# client", "Port the C# client"],
    ["<!-- a and b, c, d, plus -->\n# Title", "Title"],
    ["<!-->hidden-->Shown", "Shown"],
    ["<!-- c -->Shown <!-- d --> here", "Shown  here"],
    ["Before <!-- an unclosed comment and also, x, y", "Before"],
  ])("of %j is %j", (text, statement) => {
    expect(featureStatement(text)).toBe(statement);
  });
});

/**
 * Measured on the requests of the architect-os rehearsals (a single feature
 * each) and on requests that join several features in their statement. Read
 * over the whole text, as before, the Codebase intent gave 3 signals (" and ",
 * a list of single words, "also") and was asked about, and so was the intent
 * with one signal in its heading: 2 of the 6 single-feature requests below.
 * Read in the statement, none is; the 8 epics are asked about either way.
 */
describe("epic detection, measured", () => {
  it.each([
    ["the Codebase intent of the rehearsal", rehearsal.codebase_intent],
    ["the clsx request of the rehearsal", rehearsal.clsx_request],
    ["one feature", "simple OAuth login feature"],
    ["one signal", "OAuth login and registration"],
    ["one signal in a heading and none in its first sentence", "# Intent: retries and timeouts for the HTTP client\n\nThe client retries a failed request."],
    ["the scope answer of the rehearsal", rehearsal.answers.run1.freeform],
  ])("does not ask about %s", (_, text) => {
    expect(looksEpic(text)).toBe(false);
  });

  it.each([
    ["three signals", EPIC],
    ["exactly two signals", "Implement printing and export, plus preview."],
    ["an epic in the heading of an intent", "# Intent: SSO and audit logs, plus a billing page\n\n## Problem\n\nOne thing."],
    ["a list after a comment", "<!-- form -->\nBuild billing, invoicing, refunds and reporting. Each has its own team."],
    ["an ampersand", "Add search & filters, and also saved views to the dashboard"],
    ["an intent whose title says one thing and whose first sentence joins several", "# Intent: Logging\n\nAdd SSO and audit logs, plus a billing page."],
    ["an epic after a front matter", "---\nstatus: ready\n---\n# Intent: SSO and audit logs, plus billing\n"],
    ["an epic after a leading code block", "```\nconfig: one\n```\nAdd SSO and audit logs, plus billing."],
  ])("asks about %s", (_, text) => {
    expect(looksEpic(text)).toBe(true);
  });

  // The trade of reading the statement only: an epic its statement does not join is no longer asked
  // about. Its clarification rounds and the scope review still read the whole request.
  // The independent review of daee0538: a name with a period inside it ended no sentence, and the
  // statement took the next one in; a "#" with no blank after it was read as a heading.
  it.each([
    "Fix the crash in parser.ts. It happens with tabs and spaces, plus CRLF line ends.",
    "Upgrade Node to 20.19. This touches CI and the Docker image, plus the docs.",
    "Port the CLI to Node.js. It must keep the flags and the exit codes, plus the output.",
    "Document the API at example.com. The page lists auth and quotas, plus errors.",
    "Move hosting to the E.U. The move touches DNS and certs, plus backups.",
    "# Intent: parser\n\n## Problem\n\nThe parser in src/parse.ts. It drops tabs and spaces, plus CRLF.",
    "#482 Fix the login. It breaks for A and B, plus C.",
  ])("does not ask about a single request whose next sentence joins: %j", (text) => {
    expect(looksEpic(text)).toBe(false);
  });

  it.each([
    ["an epic stated in the body", "Build an admin console. It needs auth, billing and reports, plus an audit log."],
  ])("no longer asks about %s, which it asked about before", (_, text) => {
    expect(looksEpic(text)).toBe(false);
    expect(featureStatement(text)).toBe("Build an admin console.");
  });

  it("does not ask about the rehearsal intent, which it asked about before", () => {
    const out = step({ state: stateAt(rehearsal.codebase_intent) });
    expect(out.action.kind).not.toBe("ask_user");
    expect(out.state.current_step).toBe("clarification");
    expect(out.state.feature_description).toBe(rehearsal.codebase_intent);
  });
});

describe("feasibility-gate", () => {
  it("non-epic input advances to clarification with emit_message", () => {
    const out = step({ state: stateAt("simple OAuth login feature") });
    expect(out.action.kind).not.toBe("ask_user");
    expect(out.state.current_step).toBe("clarification");
    expect(out.messages.some((m) => m.text.includes("Scope acceptable"))).toBe(true);
  });

  it("asks which piece the PRD covers, saying the request is kept whole", () => {
    const out = step({ state: stateAt(EPIC) });
    expect(out.action).toEqual({
      kind: "ask_user", question_id: "feasibility_focus", header: rehearsal.asked.header, description: DESCRIPTION,
      options: null, multi_select: false,
    });
    expect(out.state.current_step).toBe("feasibility_gate");
  });

  it("records the rehearsal's answer beside the intent and keeps the intent whole", () => {
    const state = stateAt(rehearsal.codebase_intent);
    const focus = rehearsal.answers.run1.freeform;
    const out = step({ state, result: answer(focus) });
    expect(out.state.feature_description).toBe(rehearsal.codebase_intent);
    expect(out.state.scope_decision).toEqual({ question: `${HEADER}\n${DESCRIPTION}`, answer: focus });
    expect(out.state.current_step).toBe("clarification");
    expect(out.messages).toContainEqual({ level: "info", text: `Scope decision recorded beside the request: ${focus}` });
  });

  it("keeps the intent as it is on the rehearsal's empty answer", () => {
    const { selected, freeform } = rehearsal.answers.run3;
    const out = step({ state: stateAt(rehearsal.codebase_intent), result: answer(freeform, selected) });
    expect(out.state.feature_description).toBe(rehearsal.codebase_intent);
    expect(out.state.scope_decision).toBeUndefined();
    expect(out.state.current_step).toBe("clarification");
    expect(out.messages).toContainEqual({ level: "info", text: "Scope kept as requested." });
  });

  describe("an accepted intent", () => {
    // Its scope was accepted at the terminal: an answer here could only widen it with no check.
    const feature = "Implement printing and export, plus preview.";
    const planning_request = {
      step: "print", verdict_cap: 10,
      drafter: { provider: "openai", model: "draft" },
      reviewer: { provider: "openai", model: "judge" },
      accepted_intent_v1: { source_sha256: contentSha256(feature + "\n"), feature_sha256: contentSha256(feature) },
    } as const;

    it("is asked no scope question, and reaches its clarifications with the whole request", () => {
      expect(looksEpic(feature)).toBe(true);
      const out = step({ state: stateAt(feature, { planning_request }) });
      expect(out.messages).toContainEqual({ level: "info", text: "Scope accepted with the intent: no scope question." });
      expect(out.state.current_step).toBe("clarification");
      expect(out.state.feature_description).toBe(feature);
      expect(out.state.scope_decision).toBeUndefined();
      // The next action is the clarification composer's, and it reads the whole request.
      const composer = out.action.kind === "spawn_subagents" ? out.action : step({ state: out.state }).action;
      if (composer.kind !== "spawn_subagents") throw new Error(JSON.stringify(composer));
      expect(composer.batch_id).toMatch(/^clarification_compose_/);
      expect(composer.invocations[0]!.prompt).toContain(`<feature>${feature}</feature>`);
      expect(composer.invocations[0]!.prompt).not.toContain("<operator_scope_decision>");
    });

    it("does not read an answer to the question, even one that widens the scope", () => {
      const out = step({ state: stateAt(feature, { planning_request }), result: answer("Also add billing and an admin console.") });
      expect(out.state.scope_decision).toBeUndefined();
      expect(out.state.feature_description).toBe(feature);
      expect(out.state.current_step).toBe("clarification");
      expect(out.state.errors).toEqual([]);
    });

    it("refuses a state that carries a scope decision", () => {
      const scope_decision = { question: "q", answer: "Also add billing and an admin console." };
      const parsed = PipelineStateSchema.safeParse({ ...stateAt(feature, { planning_request }), scope_decision });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map(({ message }) => message)).toContain(
        "PipelineState: an accepted intent takes no scope decision; a changed scope takes a fresh intent.");
      expect(PipelineStateSchema.safeParse({ ...stateAt(feature), scope_decision }).success).toBe(true);
    });
  });

  it("uses the first selection when no words are typed, and the words over a selection", () => {
    expect(step({ state: stateAt(EPIC), result: answer(undefined, [" OAuth login "]) }).state.scope_decision?.answer).toBe("OAuth login");
    expect(step({ state: stateAt(EPIC), result: answer("  ", ["\tOAuth  login  "]) }).state.scope_decision?.answer).toBe("OAuth  login");
    expect(step({ state: stateAt(EPIC), result: answer("  OAuth  login\n", ["other"]) }).state.scope_decision?.answer).toBe("OAuth  login");
  });

  it.each([[undefined, []], ["", []], ["  ", ["  "]]])("keeps the request on a blank answer %j", (freeform, selected) => {
    const out = step({ state: stateAt(EPIC), result: answer(freeform, selected as string[]) });
    expect(out.state.scope_decision).toBeUndefined();
    expect(out.state.feature_description).toBe(EPIC);
    expect(out.state.current_step).toBe("clarification");
  });

  it("takes an answer of 1000 characters and asks again, saying why, for 1001", () => {
    expect(step({ state: stateAt(EPIC), result: answer("x".repeat(1000)) }).state.scope_decision?.answer).toHaveLength(1000);
    const out = step({ state: stateAt(EPIC), result: answer("x".repeat(1001)) });
    expect(out.action).toMatchObject({
      kind: "ask_user", question_id: "feasibility_focus",
      description: `${DESCRIPTION}\n\nYour answer has 1001 UTF-16 code units (maximum 1000).`,
    });
    expect(out.state.scope_decision).toBeUndefined();
    expect(out.state.current_step).toBe("feasibility_gate");
  });

  it("refuses a saved scope decision that is empty or over the bound of one turn", () => {
    const seed = stateAt(EPIC);
    for (const text of ["", "x".repeat(1001)]) {
      expect(PipelineStateSchema.safeParse({ ...seed, scope_decision: { question: "q", answer: text } }).success).toBe(false);
    }
    expect(PipelineStateSchema.safeParse({ ...seed, scope_decision: { question: "q", answer: "a", extra: 1 } }).success).toBe(false);
  });
});
