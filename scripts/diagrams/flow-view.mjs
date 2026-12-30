/**
 * flow-view.mjs — docs/diagrams/spec-delivery-flow.svg, from the slice alone:
 * how a request becomes a Plan. One card per stage of Spec, with a part of one
 * recorded request, the count of its capabilities that are built and a row for
 * each that is not, then the items of the paired loop in a card of their own.
 *
 * The stages run inside the station of Spec in the picture the three repositories
 * share (docs/diagrams/three-repositories.svg). The other stations belong to
 * architect-os and Codebase: Spec's tests prove none of them, so no status of
 * theirs is drawn here. Every capability, with its evidence, and what ran live
 * are under the picture, in docs/capabilities.md (doc-block.mjs).
 */

import { PAIRED_STAGE, statusCounts, whatIsMissing } from "./slice-model.mjs";
import { capabilityRows, card, cardView, example, prose, space } from "./card-kit.mjs";
import { LOOK, PAPER } from "./svg-kit.mjs";

const TITLE = "How does a request become a Plan?";
const lead = (slice) => `${slice.stages.length} stages, one request. In architect-os, a person then approves the Plan.`;
const PAIRED = "Paired loop with architect-os";

const isOpen = (cap) => whatIsMissing(cap) !== undefined;
const built = (capabilities) => `${capabilities.filter((cap) => !isOpen(cap)).length} of ${capabilities.length} built`;

function stageCard(stage, capabilities) {
  const open = capabilities.filter(isOpen);
  return card({
    id: `stage-${stage.id}`, label: `Stage ${stage.number}, ${stage.title}: ${built(capabilities)}`,
    number: stage.number, tag: `STAGE ${stage.number}`, aside: built(capabilities), title: stage.title, ink: PAPER.provider,
    pieces: [prose(stage.short, stage.id), space(14), example(stage.example, stage.id), ...(open.length > 0 ? [space(18), capabilityRows(open)] : [])],
  });
}

function pairedCard(capabilities) {
  return card({
    id: "paired", label: `${PAIRED}: ${built(capabilities)}`, tag: "BESIDE THE STAGES", aside: built(capabilities),
    title: PAIRED, ink: LOOK.status.next.word, sheet: PAPER.chip, pieces: [capabilityRows(capabilities)],
  });
}

export function flowDescription(slice) {
  const counts = statusCounts(slice);
  const stages = slice.stages.map((stage) => `${stage.number}, ${stage.title}: ${stage.short}`);
  const open = slice.capabilities.filter(isOpen).map((cap) => cap.title);
  return `${TITLE} ${stages.join(" ")} ${counts.ready} capabilities are built and tested, ${counts.gap} are named gaps, ${counts.next} are on the roadmap${open.length > 0 ? `: ${open.join("; ")}` : ""}.`;
}

export function renderFlow(slice) {
  const at = (id) => slice.capabilities.filter((cap) => cap.stage === id);
  const paired = at(PAIRED_STAGE);
  return cardView({
    kicker: "AI-ARCHITECT-MCP-SPEC · THE PIPELINE", title: TITLE, lead: lead(slice),
    desc: flowDescription(slice), from: "docs/diagrams/spec-slice.json",
    parts: [...slice.stages.map((stage) => stageCard(stage, at(stage.id))), ...(paired.length > 0 ? [pairedCard(paired)] : [])],
  });
}
