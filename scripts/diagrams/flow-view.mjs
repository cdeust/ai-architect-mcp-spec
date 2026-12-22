/**
 * flow-view.mjs — docs/diagrams/spec-delivery-flow.svg, from the slice alone.
 *
 * Spec's three stages, which run inside the first station of architect-os's
 * loop (Intent and Spec), then one row per capability of each stage with the
 * badge of its status, and the paired-loop items in their own band. The
 * stations after the first are architect-os's: the shared picture,
 * docs/diagrams/three-repositories.svg, draws them, and Spec's tests prove none of them, so no status of theirs
 * is drawn here.
 */

import { PAIRED_STAGE, statusCounts } from "./slice-model.mjs";
import { PAPER, badge, esc, fit, legendLine, lockup, say, sheet, svgDocument, wrap } from "./svg-kit.mjs";

const KICKER = "AI-ARCHITECT-MCP-SPEC · STATION 1, INTENT AND SPEC";
const TITLE = "From a request to a reviewed Plan";

// The geometry of this view, in SVG units. source: provisional layout, laid out
// to the width of architect-os's overview (1600) and checked on a Chrome
// rendering; any text that no longer fits its room is refused by fit() and wrap().
const WIDTH = 1600;
const LEFT = 64;
const PITCH = 496;
const PANEL_W = 472;
const INNER = 2 * PITCH + PANEL_W;
const STAGE_H = 124;
const ROW_PITCH = 30;
const BADGE_COLUMN = 76;
const LINE = 20;
const RADII = [[12, 30, 10, 28], [28, 12, 34, 10], [10, 28, 12, 30], [30, 10, 28, 12]];

function stageSheet(stage, index, top) {
  const x = LEFT + index * PITCH;
  const parts = [`<g id="stage-${esc(stage.id)}">`, ...sheet(x, top, PANEL_W, STAGE_H, RADII[index])];
  parts.push(say(x + 22, top + 32, "label", String(stage.number).padStart(2, "0"), { fill: PAPER.quiet }));
  parts.push(say(x + 22, top + 64, "brick-name", fit(stage.title, "brick-name", PANEL_W - 44, stage.id)));
  stage.text.forEach((line, i) => {
    parts.push(say(x + 22, top + 90 + i * LINE, "brick-text", fit(line, "brick-text", PANEL_W - 44, stage.id), { fill: PAPER.text }));
  });
  parts.push("</g>");
  if (index > 0) {
    const y = top + STAGE_H / 2;
    parts.push(`<line x1="${x - PITCH + PANEL_W + 4}" y1="${y}" x2="${x - 6}" y2="${y}" stroke="${PAPER.quiet}" stroke-width="1.5" marker-end="url(#a)"/>`);
  }
  return parts;
}

function capabilityRow(cap, x, y, room) {
  const tip = cap.practice ? `${cap.id} · ${cap.practice} p. ${cap.page}` : cap.id;
  return [
    `<g id="cap-${esc(cap.id)}"><title>${esc(tip)}</title>`,
    badge(cap.status, x, y),
    say(x + BADGE_COLUMN, y, "brick-text", fit(cap.title, "brick-text", room - BADGE_COLUMN, cap.id), { fill: PAPER.title }),
    "</g>",
  ];
}

function panels(slice, top) {
  const parts = [];
  const stages = slice.stages;
  const rows = Math.max(...stages.map((stage) => slice.capabilities.filter((cap) => cap.stage === stage.id).length));
  const height = 24 + rows * ROW_PITCH;
  stages.forEach((stage, index) => {
    const x = LEFT + index * PITCH;
    parts.push(...sheet(x, top, PANEL_W, height, RADII[index + 1]));
    slice.capabilities.filter((cap) => cap.stage === stage.id)
      .forEach((cap, row) => parts.push(...capabilityRow(cap, x + 22, top + 36 + row * ROW_PITCH, PANEL_W - 44)));
  });
  return { parts, bottom: top + height };
}

const PAIRED_COLUMNS = 3;

function pairedBand(slice, top) {
  const caps = slice.capabilities.filter((cap) => cap.stage === PAIRED_STAGE);
  const rows = Math.ceil(caps.length / PAIRED_COLUMNS);
  const height = 62 + rows * ROW_PITCH;
  const parts = [...sheet(LEFT, top, INNER, height, RADII[0], { fill: PAPER.chip })];
  parts.push(say(LEFT + 22, top + 34, "brick-name", "Paired loop with architect-os"));
  caps.forEach((cap, index) => {
    const col = index % PAIRED_COLUMNS;
    const row = Math.floor(index / PAIRED_COLUMNS);
    parts.push(...capabilityRow(cap, LEFT + 22 + col * PITCH, top + 66 + row * ROW_PITCH, PANEL_W - 44));
  });
  return { parts, bottom: top + height };
}

function notes(slice, top) {
  const titles = new Map(slice.capabilities.map((cap) => [cap.id, cap.title]));
  const lines = [slice.architect_os.note];
  for (const run of slice.live_runs) {
    const names = run.exercised.map((id) => titles.get(id)).join("; ");
    lines.push(`Run live with real models on ${run.id} (${run.date}, Spec ${run.spec_commit.slice(0, 8)}): ${names}. Record: ${run.record.repository} ${run.record.commit.slice(0, 8)}, ${run.record.path}. ${run.not_exercised}`);
  }
  const parts = [];
  let y = top + 20;
  for (const line of lines) {
    for (const piece of wrap(line, "legend", INNER, "note")) {
      parts.push(say(LEFT, y, "legend", piece, { fill: PAPER.quiet }));
      y += 17;
    }
    y += 8;
  }
  return { parts, bottom: y };
}

export function flowDescription(slice) {
  const counts = statusCounts(slice);
  return `Spec's three stages, inside the first station of architect-os's loop, Intent and Spec. Each row is one capability with the badge its record in docs/diagrams/spec-slice.json computes: ${counts.ready} built and tested, ${counts.gap} named gaps, ${counts.next} on the roadmap. The stations after it are architect-os's and carry no status here. Generated, not drawn by hand.`;
}

export function renderFlow(slice) {
  const body = [...lockup(LEFT, KICKER, TITLE, INNER)];
  const lead = "Spec drafts, checks and reviews the Define and the Plan as actions its host runs; in architect-os, the operator then approves the Plan.";
  wrap(lead, "brick-text", INNER, "lead").forEach((line, i) => body.push(say(LEFT, 184 + i * LINE, "brick-text", line, { fill: PAPER.text })));
  const legend = legendLine(LEFT, 228, [["ready", "built and tested here"], ["gap", "named, not built"], ["next", "on the roadmap"]]);
  body.push(...legend.parts);
  const stageTop = 262;
  slice.stages.forEach((stage, index) => body.push(...stageSheet(stage, index, stageTop)));
  const panel = panels(slice, stageTop + STAGE_H + 28);
  body.push(...panel.parts);
  const band = pairedBand(slice, panel.bottom + 28);
  body.push(...band.parts);
  const note = notes(slice, band.bottom + 18);
  body.push(...note.parts);
  return svgDocument({ width: WIDTH, height: Math.ceil(note.bottom + 16), title: TITLE, desc: flowDescription(slice), from: "docs/diagrams/spec-slice.json", body });
}
