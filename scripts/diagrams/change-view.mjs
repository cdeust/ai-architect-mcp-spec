/**
 * change-view.mjs — docs/diagrams/spec-change.svg, from
 * docs/diagrams/spec-change.json: how a change of this repository gets into
 * main. One card per step: who acts and, in a few words, what happens. The
 * jobs GitHub shows for a step, what holds a merge and the workflows beside the
 * steps are under the picture, in docs/how-a-change-gets-in.md (doc-block.mjs).
 */

import { card, cardView, prose } from "./card-kit.mjs";
import { PAPER } from "./svg-kit.mjs";
import { CHANGE_ACTORS, CHANGE_PATH } from "./change-model.mjs";

const INK = { You: PAPER.accentInk, GitHub: PAPER.host, Claude: PAPER.provider, Robot: PAPER.host };

function stepCard({ by, title, short }, number) {
  return card({
    id: `change-${number}`, label: `Step ${number}, ${by}: ${title}. ${short}`,
    number, tag: CHANGE_ACTORS[by], title, ink: INK[by], pieces: [prose(short, title)],
  });
}

export const changeDescription = ({ title, steps }) =>
  `${title} ${steps.map((step, index) => `${index + 1}, ${step.by}, ${step.title}: ${step.short}`).join(" ")}`;

export function renderChange(change) {
  return cardView({
    kicker: "AI-ARCHITECT-MCP-SPEC · A CHANGE", title: change.title, lead: change.short,
    desc: changeDescription(change), from: CHANGE_PATH, parts: change.steps.map((step, index) => stepCard(step, index + 1)),
  });
}
