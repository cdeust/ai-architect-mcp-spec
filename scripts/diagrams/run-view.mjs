/**
 * run-view.mjs — docs/diagrams/spec-run.svg, from docs/diagrams/spec-structure.json:
 * who does what in a run. One card per step, under the part of the run it
 * belongs to: who acts and, in a few words, what happens. What passes at each
 * step, what stops it and the files it is read from are under the picture, in
 * docs/how-it-works.md (doc-block.mjs).
 */

import { card, cardView, heading, prose } from "./card-kit.mjs";
import { PAPER } from "./svg-kit.mjs";
import { STRUCTURE_PATH, runSteps } from "./structure-model.mjs";

const INK = { Host: PAPER.host, Spec: PAPER.provider, You: PAPER.accentInk };
const TAG = { Host: "THE HOST", Spec: "SPEC", You: "YOU" };

function stepCard(step, number) {
  return card({
    id: `step-${number}`, label: `Step ${number}, ${step.by}: ${step.title}. ${step.short}`,
    number, tag: TAG[step.by], title: step.title, ink: INK[step.by], pieces: [prose(step.short, step.title)],
  });
}

export function runDescription(run) {
  const steps = runSteps(run).map((step, index) => `${index + 1}, ${step.by}: ${step.title}.`);
  return `${run.title} ${run.short} ${steps.join(" ")}`;
}

export function renderRun({ run }) {
  const numbers = new Map(runSteps(run).map((step, index) => [step, index + 1]));
  return cardView({
    kicker: "AI-ARCHITECT-MCP-SPEC · A RUN", title: run.title, lead: run.short,
    desc: runDescription(run), from: STRUCTURE_PATH,
    parts: run.parts.flatMap((part) => [heading(part.title), ...part.steps.map((step) => stepCard(step, numbers.get(step)))]),
  });
}
