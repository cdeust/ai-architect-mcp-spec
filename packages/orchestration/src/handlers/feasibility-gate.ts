import { requestLead } from "@prd-gen/validation";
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
 * were lost. The statement is read by CommonMark (requestLead,
 * @prd-gen/validation); only its cut into sentences is written here.
 *
 * A run with an accepted intent (planning_request.accepted_intent_v1) is not
 * asked: the operator accepted its scope at the terminal, and an answer here
 * could only widen it with no check ("Also add billing"), so a narrower or
 * wider scope takes a fresh intent. An answer to the question on such a run
 * is not read, and its state refuses a scope decision (core-state.ts).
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

/** Words a period follows inside a sentence, in any case; any other word a period ends with a blank after ends it. */
const ABBREVIATIONS = new Set(["a.k.a", "a.m", "cf", "e.g", "eg", "i.e", "ie", "incl", "p.m", "viz", "vs"]);
/** An abbreviation of capitals, each with its period: "U.S", "E.U", "U.S.A". */
const CAPITAL_ABBREVIATION = /^(\p{Lu}\.)+\p{Lu}$/u;
/** The word a period ends, read backward from the period (lastIndex): only a standalone abbreviation can continue it. */
const WORD_BEFORE = /(?<=(?:^|[\s\p{Ps}\p{Pi}\p{Pd}"'])([\p{L}.]+))/uy;
/** A blank then a capital, read from where it starts (lastIndex). */
const CAPITAL_AFTER = /\s+\p{Lu}/uy;

/**
 * Whether the period at `end` of `line` ends its sentence. It does not after
 * one of ABBREVIATIONS ("vs.", "e.g.", "a.m."), nor after an abbreviation
 * of capitals unless the next word opens with a capital: "Move hosting to
 * the E.U. The move…" ends after "E.U.", "the U.S. east region" does not.
 * Any other word ends its sentence, a name with a period inside it too:
 * "parser.ts.", "x.c.", "20.19.", "Node.js.", "example.com.".
 *
 * Each read starts at the period and goes no further than the word before
 * it or the blank after it: a period a sentence end is looked for at has a
 * blank after it, so the words and blanks read for two periods never
 * overlap, and the cut of a line is linear in its length.
 */
function endsSentence(line: string, end: number): boolean {
  WORD_BEFORE.lastIndex = end;
  // A suffix of a path, address or URL is not a word, even if it spells "i.e." or "U.S.".
  const word = WORD_BEFORE.exec(line)?.[1];
  if (word === undefined) return true;
  if (ABBREVIATIONS.has(word.toLowerCase())) return false;
  if (!CAPITAL_ABBREVIATION.test(word)) return true;
  CAPITAL_AFTER.lastIndex = end + 1;
  return CAPITAL_AFTER.test(line);
}

/**
 * The line up to the end of its first sentence: a "!" or "?", or a period
 * that ends it, then a blank. A line with no such end is one sentence; its
 * last mark is no boundary to look for, since cutting there keeps the line.
 */
function firstSentence(line: string): string {
  for (const { index } of line.matchAll(/[.!?](?=\s)/g)) {
    if (line[index] !== "." || endsSentence(line, index)) return line.slice(0, index + 1);
  }
  return line;
}

/**
 * The statement of a request: the first sentence of its first paragraph,
 * outside its front matter, headings, code and HTML (requestLead, read by
 * CommonMark). A request whose title comes before that paragraph is stated
 * by the first sentence of the title and of the paragraph: a title alone
 * ("# Intent: logging") does not say what the request joins.
 */
export function featureStatement(text: string): string {
  const { title, paragraph } = requestLead(text);
  return [title, paragraph].filter(each => each !== undefined).map(firstSentence).join("\n");
}

export function looksEpic(text: string): boolean {
  const statement = featureStatement(text);
  return EPIC_SIGNALS.filter((re) => re.test(statement)).length >= 2;
}

function ask(description: string) {
  return { kind: "ask_user" as const, question_id: QUESTION_ID, header: HEADER, description, options: null, multi_select: false };
}

export const handleFeasibilityGate: StepHandler = ({ state, result }) => {
  if (state.planning_request?.accepted_intent_v1) {
    return {
      state: { ...state, current_step: "clarification" },
      action: { kind: "emit_message", message: "Scope accepted with the intent: no scope question." },
    };
  }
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
