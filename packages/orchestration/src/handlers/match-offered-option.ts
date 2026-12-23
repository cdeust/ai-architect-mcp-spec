import { afterReply } from "../decisions/asked-again.js";
import type { StepHandler } from "../runner.js";
import type { AskUserAction } from "../types/actions.js";
import type { PipelineState } from "../types/state.js";

type Option<Label extends string> = { label: Label };
type Answer = { selected: readonly string[]; freeform?: string };

function normalize(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Return the original accepted label, including choices the host can only expose as text. */
export function matchOfferedOption<Label extends string>(
  options: readonly Option<Label>[],
  answer: Answer,
): Label | undefined {
  if (answer.freeform !== undefined && typeof answer.freeform !== "string") return undefined;
  if (!Array.isArray(answer.selected)) return undefined;
  if (answer.selected.some(value => typeof value !== "string")) return undefined;
  const selections = answer.selected.map(normalize).filter(Boolean);
  // These questions set multi_select: false. Even repeated labels exceed the single allowed selection.
  if (selections.length > 1) return undefined;
  const [selected] = selections;
  const typed = normalize(answer.freeform ?? "");
  if (selected && typed && selected !== typed) return undefined;
  const chosen = selected || typed;
  if (!chosen) return undefined;
  return options.find(({ label }) => normalize(label) === chosen)?.label;
}

/** An answer as one text: two that say the same, whatever their case and spacing, are one. */
const answerText = ({ selected, freeform }: Answer): string =>
  JSON.stringify([selected, freeform ?? ""], (_, value) => typeof value === "string" ? normalize(value) : value);

/**
 * Route the label the answer names, or ask the question again with its
 * options. An answer that names none is asked again as long as it says
 * something new: the same one given twice resolves the question under its
 * documented fallback policy, since asking a third time would bring nothing.
 */
export function answerOptionQuestion<Label extends string>(
  state: PipelineState,
  question: AskUserAction,
  accepted: readonly Option<Label>[],
  answer: Answer & { question_id: string },
  route: (state: PipelineState, label: Label) => ReturnType<StepHandler>,
  fallback?: NoInfer<Label>,
): ReturnType<StepHandler> {
  const id = question.question_id;
  function clearedState(): PipelineState {
    const { [id]: _cleared, ...remaining } = state.unmatched_replies;
    return { ...state, unmatched_replies: remaining };
  }
  const label = answer.question_id === id ? matchOfferedOption(accepted, answer) : undefined;
  if (label !== undefined) {
    return route(clearedState(), label);
  }

  const given = state.unmatched_replies[id] ?? [];
  const text = answerText(answer);
  if (afterReply({ usable: false, heardBefore: given.includes(text) }) === "again") {
    const labels = accepted.map((option) => option.label).join(", ");
    const description = `${question.description}\n\nYour answer was not one of the options. Choose one of: ${labels}.`;
    return {
      state: { ...state, unmatched_replies: { ...state.unmatched_replies, [id]: [...given, text] } },
      action: { ...question, description },
    };
  }

  const reason = `${id}: the same unmatched answer was given twice.`;
  if (fallback === undefined) {
    return { state, action: { kind: "failed", step: state.current_step, reason } };
  }
  return { ...route(clearedState(), fallback), warning: `${reason} Using "${fallback}".` };
}
