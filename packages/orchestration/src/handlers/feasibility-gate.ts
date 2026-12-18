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

/** Whether a line carries text: a letter or a digit, not only marks (a thematic break). */
const CARRIES_TEXT = /[\p{L}\p{N}]/u;
/** A Markdown heading: one or more "#", then a blank ("#482 Fix" is no heading). */
const HEADING = /^#+\s+/;
/** A front matter line: a YAML key, a colon, then a blank or the end. */
const FRONT_MATTER_ENTRY = /^[\w-]+:(\s|$)/;
/** A fence of a code block: three backticks or tildes or more. */
const FENCE = /^(`{3,}|~{3,})/;
/** Words a period follows inside a sentence; any other word a period ends with a blank after ends it. */
const ABBREVIATIONS = new Set(["cf", "eg", "ie", "incl", "viz", "vs"]);
/** An abbreviation of single letters, each with its period: "e.g", "i.e", "U.S", "E.U". */
const LETTER_ABBREVIATION = /^(\p{L}\.)+\p{L}$/u;

/**
 * The end of the front matter that opens `lines` at `first`: the index of
 * its closing "---" or "...", when every line between is a YAML entry
 * (FRONT_MATTER_ENTRY) and there is one at least; -1 for no front matter
 * (a "---" that opens prose between two rules is a thematic break).
 */
function frontMatterEnd(lines: readonly string[], first: number): number {
  if (lines[first] !== "---") return -1;
  const close = lines.findIndex((each, index) => index > first && (each === "---" || each === "..."));
  const entries = lines.slice(first + 1, close).filter(each => each !== "");
  return close > first + 1 && entries.length > 0 && entries.every(each => FRONT_MATTER_ENTRY.test(each)) ? close : -1;
}

/** The lines outside the fenced code blocks; an unclosed block runs to the end. */
function outsideCode(lines: readonly string[]): string[] {
  const kept: string[] = [];
  let fence: string | undefined;
  for (const line of lines) {
    const mark = FENCE.exec(line)?.[1];
    if (fence === undefined && mark !== undefined) fence = mark[0]!.repeat(3);
    else if (fence !== undefined && line.startsWith(fence)) fence = undefined;
    else if (fence === undefined) kept.push(line);
  }
  return kept;
}

/**
 * The lines of the text that carry text, trimmed, outside its HTML comments,
 * its front matter and its fenced code blocks: what a person reads as the
 * request, never its metadata or its code.
 */
function textLines(text: string): string[] {
  const lines = withoutComments(text).split("\n").map(each => each.trim());
  const end = frontMatterEnd(lines, lines.findIndex(each => each !== ""));
  return outsideCode(lines.slice(end + 1)).filter(each => CARRIES_TEXT.test(each));
}

/**
 * Whether the period at `end` of `line` ends its sentence. It does not after
 * a list marker (a number that opens the line, "1."), after one of
 * ABBREVIATIONS ("vs.", "cf."), or after an abbreviation of single letters
 * ("e.g.", "i.e."), unless that one is in capitals and the next word opens
 * with a capital: "Move hosting to the E.U. The move…" ends after "E.U.".
 * A name with a period inside it that is no such abbreviation ends its
 * sentence as any word does: "parser.ts.", "20.19.", "Node.js.",
 * "example.com.".
 */
function endsSentence(line: string, end: number): boolean {
  let start = end;
  while (start > 0 && !/\s/.test(line[start - 1]!)) start--;
  const word = line.slice(start, end).replace(/^[("'[]+/, "");
  if ((start === 0 && /^\d+$/.test(word)) || ABBREVIATIONS.has(word.toLowerCase())) return false;
  if (!LETTER_ABBREVIATION.test(word)) return true;
  return word === word.toUpperCase() && /^\s+\p{Lu}/u.test(line.slice(end + 1));
}

/** The line up to the end of its first sentence: a "!" or "?", or a period that ends it, then a blank or the end. */
function firstSentence(line: string): string {
  for (const { index } of line.matchAll(/[.!?](?=\s|$)/g)) {
    if (line[index] !== "." || endsSentence(line, index)) return line.slice(0, index + 1);
  }
  return line;
}

/**
 * The statement of a request: the first sentence of its first line of text,
 * outside its HTML comments, its front matter and its code blocks. A request
 * that opens with a Markdown heading (its title) is stated by the first
 * sentence of the title and the first sentence of its first line of text
 * that is no heading: a title alone ("# Intent: logging") does not say what
 * the request joins.
 */
export function featureStatement(text: string): string {
  const lines = textLines(text);
  const first = lines[0] ?? "";
  if (!HEADING.test(first)) return firstSentence(first);
  const body = lines.find(each => !HEADING.test(each));
  return [firstSentence(first.replace(HEADING, "")), ...(body === undefined ? [] : [firstSentence(body)])].join("\n");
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
