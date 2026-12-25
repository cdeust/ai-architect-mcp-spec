/**
 * flow-view.mjs — docs/diagrams/spec-delivery-flow.svg, from the slice alone:
 * how a request becomes a Plan. One card per stage of Spec, each with a part of
 * one recorded request and a row per capability with the badge of its status,
 * then the items of the paired loop in a card of their own.
 *
 * The stages run inside the station of Spec in the picture the three repositories
 * share (docs/diagrams/three-repositories.svg). The other stations belong to
 * architect-os and Codebase: Spec's tests prove none of them, so no status of
 * theirs is drawn here. What ran live is said in README.md, not in the image.
 */

import { PAIRED_STAGE, statusCounts, whatIsMissing } from "./slice-model.mjs";
import { capabilityRows, card, cardView, example, prose, space } from "./card-kit.mjs";
import { LOOK, PAPER } from "./svg-kit.mjs";

const TITLE = "How does a request become a Plan?";
const lead = (slice) => `${slice.stages.length} stages, one request. Spec decides each action and its host, the program that runs Claude, carries it out. In architect-os, a person then approves the Plan.`;
const PAIRED = "Paired loop with architect-os";

const tip = (cap) => (cap.practice ? `${cap.id} · ${cap.practice} p. ${cap.page}` : cap.id);

const built = (capabilities) => `${capabilities.filter((cap) => cap.status === "ready").length} of ${capabilities.length} built`;

function stageCard(stage, capabilities) {
  return card({
    id: `stage-${stage.id}`, label: `Stage ${stage.number}, ${stage.title}: ${built(capabilities)}`,
    number: stage.number, tag: `STAGE ${stage.number}`, aside: built(capabilities), title: stage.title, ink: PAPER.provider,
    pieces: [prose(stage.text, stage.id), space(14), example(stage.example, stage.id), space(18), capabilityRows(capabilities, tip)],
  });
}

function pairedCard(capabilities) {
  return card({
    id: "paired", label: `${PAIRED}: ${built(capabilities)}`, tag: "BESIDE THE STAGES", aside: built(capabilities),
    title: PAIRED, ink: LOOK.status.next.word, sheet: PAPER.chip, pieces: [capabilityRows(capabilities, tip)],
  });
}

export function flowDescription(slice) {
  const counts = statusCounts(slice);
  const stages = slice.stages.map((stage) => `${stage.number}, ${stage.title}: ${stage.text}`);
  const open = slice.capabilities.filter(whatIsMissing).map((cap) => `${cap.title}: ${whatIsMissing(cap)}`);
  return `${TITLE} In ${slice.stages.length} stages of Spec, inside the station of Spec in the loop of architect-os. ${stages.join(" ")} Each row is one capability with the badge its record in docs/diagrams/spec-slice.json computes: ${counts.ready} built and tested, ${counts.gap} named gaps, ${counts.next} on the roadmap. ${open.length > 0 ? `Still open: ${open.join(" ")} ` : ""}Generated, not drawn by hand.`;
}

export function renderFlow(slice) {
  const at = (id) => slice.capabilities.filter((cap) => cap.stage === id);
  const paired = at(PAIRED_STAGE);
  return cardView({
    kicker: "AI-ARCHITECT-MCP-SPEC · THE PIPELINE", title: TITLE, lead: lead(slice),
    legend: [["ready", "built and tested here"], ["gap", "named, not built"], ["next", "on the roadmap"]],
    desc: flowDescription(slice), from: "docs/diagrams/spec-slice.json",
    parts: [...slice.stages.map((stage) => stageCard(stage, at(stage.id))), ...(paired.length > 0 ? [pairedCard(paired)] : [])],
  });
}
