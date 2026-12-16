/**
 * flow-view.mjs — docs/diagrams/spec-delivery-flow.svg, from the slice alone.
 *
 * The six stages of the delivery, then one row per capability of Spec's three
 * stages, each with the badge of its status; architect-os's three stages carry
 * no status (Spec's tests cannot prove them), and the paired-loop items sit in
 * their own band.
 */

import { PAIRED_STAGE, statusCounts } from "./slice-model.mjs";
import {
  CARD, CARD_STROKE, INK, MUTED, RULE, badge, badgeWidth, esc, fit, rect, svgDocument, text, wrap,
} from "./svg-kit.mjs";

// The geometry of this view, in SVG units. source: provisional heuristic, laid
// out by hand and checked on the rsvg-convert rendering (docs/audits/DIAGRAM_PLAYBOOK_REVIEW_2026-12-10.md);
// any text that no longer fits is refused by fit().
const WIDTH = 1048;
const LEFT = 24;
const INNER = WIDTH - 2 * LEFT;
const STAGE_W = 160;
const STAGE_PITCH = 168;
const STAGE_TOP = 96;
const STAGE_H = 74;
const PANEL_PITCH = 336;
const PANEL_W = 328;
const ROW_PITCH = 22;
const ROW_FONT = 11;
const BADGE_COLUMN = 56;
const NOTE_FONT = 11;

function legend() {
  const items = [["ready", "built and tested here"], ["gap", "named, not built"], ["next", "on the roadmap"]];
  const parts = [];
  let x = LEFT;
  for (const [word, caption] of items) {
    parts.push(badge(word, x, 52), text(x + badgeWidth(word) + 8, 64, caption, { size: 12 }));
    x += badgeWidth(word) + 8 + Math.ceil(caption.length * 12 * 0.6) + 24;
  }
  parts.push(rect(x, 52, 30, 17, { fill: "#ffffff", stroke: CARD_STROKE, rx: 4 }));
  parts.push(text(x + 38, 64, "architect-os: no status drawn here", { size: 12 }));
  return parts;
}

function stageBox(stage, index) {
  const x = LEFT + index * STAGE_PITCH;
  const spec = stage.owner === "spec";
  const parts = [rect(x, STAGE_TOP, STAGE_W, STAGE_H, { fill: spec ? CARD : "#ffffff", stroke: CARD_STROKE })];
  parts.push(text(x + 11, STAGE_TOP + 22, fit(`${stage.number} · ${stage.title}`, 12.5, STAGE_W - 22, stage.id), { size: 12.5, fill: INK, weight: 600 }));
  stage.text.forEach((line, i) => {
    parts.push(text(x + 11, STAGE_TOP + 41 + i * 15.5, fit(line, 11.5, STAGE_W - 22, stage.id)));
  });
  if (index > 0) {
    const y = STAGE_TOP + STAGE_H / 2;
    parts.push(`<polyline points="${x - STAGE_PITCH + STAGE_W},${y} ${x - 1},${y}" fill="none" stroke="${MUTED}" stroke-width="1.5" marker-end="url(#a)"/>`);
  }
  return parts;
}

function owners(slice) {
  const y = STAGE_TOP + STAGE_H + 22;
  const specCount = slice.stages.filter((stage) => stage.owner === "spec").length;
  const split = LEFT + specCount * STAGE_PITCH;
  return [
    `<line x1="${LEFT}" y1="${y - 14}" x2="${split - 8}" y2="${y - 14}" stroke="${RULE}"/>`,
    `<line x1="${split}" y1="${y - 14}" x2="${WIDTH - LEFT}" y2="${y - 14}" stroke="${RULE}"/>`,
    text(LEFT, y + 2, "ai-architect-mcp-spec", { size: 12.5, fill: INK, weight: 600 }),
    text(split, y + 2, "architect-os", { size: 12.5, fill: INK, weight: 600 }),
  ];
}

function capabilityRow(cap, x, y) {
  const tip = cap.practice ? `${cap.id} · ${cap.practice} p. ${cap.page}` : cap.id;
  return [
    `<g id="cap-${esc(cap.id)}"><title>${esc(tip)}</title>`,
    badge(cap.status, x, y - 12.5),
    text(x + BADGE_COLUMN, y, fit(cap.title, ROW_FONT, PANEL_W - BADGE_COLUMN - 8, cap.id), { size: ROW_FONT, fill: INK }),
    "</g>",
  ];
}

function panels(slice, top) {
  const parts = [];
  let bottom = top;
  slice.stages.filter((stage) => stage.owner === "spec").forEach((stage, index) => {
    const x = LEFT + index * PANEL_PITCH;
    const caps = slice.capabilities.filter((cap) => cap.stage === stage.id);
    parts.push(text(x, top + 14, `${stage.number} · ${stage.title}`, { size: 12, fill: INK, weight: 600 }));
    caps.forEach((cap, row) => parts.push(...capabilityRow(cap, x, top + 40 + row * ROW_PITCH)));
    bottom = Math.max(bottom, top + 40 + caps.length * ROW_PITCH);
  });
  return { parts, bottom };
}

const PAIRED_COLUMNS = 3;

function pairedBand(slice, top) {
  const caps = slice.capabilities.filter((cap) => cap.stage === PAIRED_STAGE);
  const parts = [`<line x1="${LEFT}" y1="${top}" x2="${WIDTH - LEFT}" y2="${top}" stroke="${RULE}"/>`];
  parts.push(text(LEFT, top + 22, "Paired loop with architect-os", { size: 12, fill: INK, weight: 600 }));
  caps.forEach((cap, index) => {
    const col = index % PAIRED_COLUMNS;
    const row = Math.floor(index / PAIRED_COLUMNS);
    parts.push(...capabilityRow(cap, LEFT + col * PANEL_PITCH, top + 48 + row * ROW_PITCH));
  });
  const rows = Math.ceil(caps.length / PAIRED_COLUMNS);
  return { parts, bottom: top + 48 + rows * ROW_PITCH };
}

function notes(slice, top) {
  const titles = new Map(slice.capabilities.map((cap) => [cap.id, cap.title]));
  const lines = [slice.architect_os.note];
  for (const run of slice.live_runs) {
    const names = run.exercised.map((id) => titles.get(id)).join("; ");
    lines.push(`Run live with real models on ${run.id} (${run.date}, Spec ${run.spec_commit.slice(0, 8)}): ${names}. Record: ${run.record.repository} ${run.record.commit.slice(0, 8)}, ${run.record.path}. ${run.not_exercised}`);
  }
  const parts = [`<line x1="${LEFT}" y1="${top}" x2="${WIDTH - LEFT}" y2="${top}" stroke="${RULE}"/>`];
  let y = top + 20;
  for (const line of lines) {
    for (const piece of wrap(line, NOTE_FONT, INNER)) {
      parts.push(text(LEFT, y, piece, { size: NOTE_FONT }));
      y += 15;
    }
    y += 4;
  }
  return { parts, bottom: y };
}

export function flowDescription(slice) {
  const counts = statusCounts(slice);
  return `Six stages from a request to a delivered change. Stages 1 to 3 are Spec's; each row is one capability with the badge its record in docs/diagrams/spec-slice.json computes: ${counts.ready} built and tested, ${counts.gap} named gaps, ${counts.next} on the roadmap. Stages 4 to 6 are architect-os's and carry no status here. Generated, not drawn by hand.`;
}

export function renderFlow(slice) {
  const body = [text(LEFT, 38, "From specification to delivery", { size: 20, fill: INK, weight: 600 }), ...legend()];
  body.push(`<line x1="${LEFT}" y1="78" x2="${WIDTH - LEFT}" y2="78" stroke="${RULE}"/>`);
  slice.stages.forEach((stage, index) => body.push(...stageBox(stage, index)));
  body.push(...owners(slice));
  const panel = panels(slice, STAGE_TOP + STAGE_H + 40);
  body.push(...panel.parts);
  const band = pairedBand(slice, panel.bottom + 4);
  body.push(...band.parts);
  const note = notes(slice, band.bottom + 6);
  body.push(...note.parts);
  const height = note.bottom + 10;
  return svgDocument({ width: WIDTH, height, title: "From specification to delivery", desc: flowDescription(slice), body });
}
