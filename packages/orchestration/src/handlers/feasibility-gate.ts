import type { StepHandler } from "../runner.js";
import { CLARIFICATION_TURN_CHARS } from "../types/state/bounded-io.js";

/**
 * Feasibility gate (SKILL.md Rule 0).
 *
 * When the statement of the request names several features joined by
 * "and", "&", "plus", "also" or a list of single words, the operator is
 * asked which one this PRD covers. The answer is the operator's scope
 * decision: it is recorded beside the request (`scope_decision`), an
 * operator source of every later draft and review, and never replaces the
 * request. An empty answer keeps the request as it is.
 *
 * The signals are read in the statement of the request, its first sentence,
 * never in the whole text: a request written in full (a problem, the files
 * it touches, its constraints, the alternatives it rejected) joins its
 * explanation with "and" and lists, whatever it asks for. Read over the
 * whole text, the gate asked about the intent of the architect-os
 * rehearsal of 2026-12-18, and the answer, typed in at most 1000
 * characters, replaced an intent of 3068: its files, constraints and test
 * were lost.
 */

const QUESTION_ID = "feasibility_focus";
const HEADER = "This looks like an epic. Pick one focus.";
const DESCRIPTION =
  "Generating one PRD for multiple features at once produces shallow output. Which single piece should this PRD cover? " +
  `Answer in at most ${CLARIFICATION_TURN_CHARS} characters: your answer is recorded beside the request as your scope ` +
  "decision, and the request itself is kept whole. Answer with nothing to keep the request as it is.";
const EPIC_SIGNALS = [
  / and /i,
  / & /,
  /,\s*\w+\s*,/, // multiple comma-separated items
  /\bplus\b/i,
  /\balso\b/i,
];

/** The text without its HTML comments; an unclosed one runs to the end. Linear: each comment is searched for once. */
function withoutComments(text: string): string {
  let kept = "";
  let at = 0;
  for (let open = text.indexOf("<!--"); open >= 0; open = text.indexOf("<!--", at)) {
    kept += text.slice(at, open);
    const close = text.indexOf("-->", open + 4);
    at = close < 0 ? text.length : close + 3;
  }
  return kept + text.slice(at);
}

/**
 * The statement of a request: its first line that carries text, outside an
 * HTML comment and without the marks of a Markdown heading, cut after its
 * first sentence.
 */
export function featureStatement(text: string): string {
  const line = withoutComments(text).split("\n").map(each => each.trim()).find(each => each !== "") ?? "";
  const heading = line.replace(/^#+\s*/, "");
  const end = /[.!?](\s|$)/.exec(heading);
  return end ? heading.slice(0, end.index + 1) : heading;
}

export function looksEpic(text: string): boolean {
  const statement = featureStatement(text);
  return EPIC_SIGNALS.filter((re) => re.test(statement)).length >= 2;
}

function ask(description: string) {
  return { kind: "ask_user" as const, question_id: QUESTION_ID, header: HEADER, description, options: null, multi_select: false };
}

export const handleFeasibilityGate: StepHandler = ({ state, result }) => {
  if (result?.kind === "user_answer" && result.question_id === QUESTION_ID) {
    const answer = result.freeform?.trim() || result.selected[0]?.trim() || "";
    if (answer.length > CLARIFICATION_TURN_CHARS) {
      return {
        state,
        action: ask(`${DESCRIPTION}\n\nYour answer has ${answer.length} UTF-16 code units (maximum ${CLARIFICATION_TURN_CHARS}).`),
      };
    }
    if (answer === "") {
      return {
        state: { ...state, current_step: "clarification" },
        action: { kind: "emit_message", message: "Scope kept as requested." },
      };
    }
    return {
      state: { ...state, scope_decision: { question: `${HEADER}\n${DESCRIPTION}`, answer }, current_step: "clarification" },
      action: { kind: "emit_message", message: `Scope decision recorded beside the request: ${answer}` },
    };
  }

  if (looksEpic(state.feature_description)) {
    return { state, action: ask(DESCRIPTION) };
  }

  return {
    state: { ...state, current_step: "clarification" },
    action: {
      kind: "emit_message",
      message: "Scope acceptable. Proceeding to clarification.",
    },
  };
};
