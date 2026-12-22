/**
 * run-view.mjs — docs/diagrams/spec-run.svg, from docs/diagrams/spec-structure.json:
 * who does what in a run. One card per step, under the part of the run it
 * belongs to: who acts, what passes between the host and Spec, and what stops
 * the step. The files a step is read from are in README.md, not in the image.
 */

import { chain, card, cardView, example, exchange, heading, panel, PANEL, prose, space, stops, terms } from "./card-kit.mjs";
import { PAPER } from "./svg-kit.mjs";
import { STRUCTURE_PATH, runSteps } from "./structure-model.mjs";

const INK = { Host: PAPER.host, Spec: PAPER.provider, You: PAPER.accentInk };
const TAG = { Host: "THE HOST", Spec: "SPEC", You: "YOU" };
const SIDES = [{ name: "Host", ink: INK.Host }, { name: "Spec", ink: INK.Spec }];

function stepCard(step, number) {
  const shown = [
    step.exchange && exchange(SIDES, step.exchange, step.title),
    step.chain && chain(step.chain, step.back, step.title),
    step.actions && panel([terms(step.actions, step.title, { ...PANEL, role: "label" })]),
    step.example && example(step.example, step.title),
    step.stop && stops(step.stop, step.title),
  ].filter(Boolean);
  return card({
    id: `step-${number}`, label: `Step ${number}, ${TAG[step.by].toLowerCase()}: ${step.title}. ${step.says}`,
    number, tag: TAG[step.by], title: step.title, ink: INK[step.by],
    pieces: [prose(step.says, step.title), ...shown.flatMap((piece) => [space(14), piece])],
  });
}

/** What a step shows, in words. */
function shownInWords(step) {
  return [
    ...(step.exchange ?? []).map(({ from, carries }) => `${from} sends ${carries}.`),
    ...(step.chain ? [`${step.chain.join(", then ")}. ${step.back}`] : []),
    ...(step.actions ? [`${step.actions.map(([kind, means]) => `${kind}, ${means}`).join("; ")}.`] : []),
    ...(step.stop ? [`Stops if ${step.stop}.`] : []),
  ].join(" ");
}

export function runDescription({ run }) {
  const steps = runSteps(run).map((step, index) => `${index + 1}, ${TAG[step.by].toLowerCase()}, ${step.title}: ${step.says} ${shownInWords(step)}`);
  return `${run.title} ${run.lead} ${steps.join(" ").trimEnd()}`;
}

export function renderRun(structure) {
  const { run } = structure;
  const numbers = new Map(runSteps(run).map((step, index) => [step, index + 1]));
  return cardView({
    kicker: "AI-ARCHITECT-MCP-SPEC · A RUN", title: run.title, lead: run.lead,
    desc: runDescription(structure), from: STRUCTURE_PATH,
    parts: run.parts.flatMap((part) => [heading(part.title), ...part.steps.map((step) => stepCard(step, numbers.get(step)))]),
  });
}
