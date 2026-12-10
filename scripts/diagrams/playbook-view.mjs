/**
 * playbook-view.mjs — docs/diagrams/spec-playbook.svg: the structure of the
 * playbook's figure 3 (p. 9), its twelve practices in its six columns and its
 * arrows, with Spec's coverage of each practice it touches computed from the
 * capabilities (practiceCoverage). A practice outside Spec's slice is drawn
 * muted, without a badge, so no arrow of the figure is dropped.
 *
 * Arrows run on straight segments. Each is routed by trying a closed list of
 * shapes in order; a shape that crosses a practice, or runs along an arrow
 * already drawn, is refused, and an arrow no shape can draw is refused by name.
 */

import { COLUMNS, entryPractices, practiceCoverage } from "./slice-model.mjs";
import { CARD, CARD_STROKE, INK, MUTED, RULE, badge, badgeWidth, esc, fit, rect, svgDocument, text, wrap } from "./svg-kit.mjs";

const WIDTH = 1048;
const LEFT = 28;
const PITCH = 168;
const NODE_W = 150;
const NODE_H = 46;
const ROW0 = 162;
const ROW_PITCH = 72;
const LANE = 116;
const OFFSETS = [0, -10, 10, -18, 18];

export function layout(slice) {
  const nodes = new Map();
  for (const practice of slice.practices) {
    const x = LEFT + COLUMNS.indexOf(practice.column) * PITCH;
    const cy = ROW0 + practice.row * ROW_PITCH;
    nodes.set(practice.id, { x, y: cy - NODE_H / 2, w: NODE_W, h: NODE_H, cx: x + NODE_W / 2, cy });
  }
  return nodes;
}

const horizontal = ([a, b]) => a.y === b.y;

function crossesBox([a, b], box) {
  const [x1, x2] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
  const [y1, y2] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
  return x2 > box.x - 2 && x1 < box.x + box.w + 2 && y2 > box.y - 2 && y1 < box.y + box.h + 2;
}

function overlaps(seg, other) {
  if (horizontal(seg) !== horizontal(other)) return false;
  const axis = horizontal(seg) ? "y" : "x";
  const along = horizontal(seg) ? "x" : "y";
  if (Math.abs(seg[0][axis] - other[0][axis]) >= 4) return false;
  const [s1, s2] = [Math.min(seg[0][along], seg[1][along]), Math.max(seg[0][along], seg[1][along])];
  const [o1, o2] = [Math.min(other[0][along], other[1][along]), Math.max(other[0][along], other[1][along])];
  return s2 > o1 && o2 > s1;
}

/** The segments of a path of points; a zero-length segment is dropped. */
function segments(points) {
  const out = [];
  for (let i = 1; i < points.length; i += 1) {
    const [a, b] = [points[i - 1], points[i]];
    if (a.x !== b.x || a.y !== b.y) out.push([a, b]);
  }
  return out;
}

/** Why a path cannot be drawn, or null: it must cross no practice and run along no arrow. */
export function pathConflict(points, ends, nodes, drawn) {
  const segs = segments(points);
  if (segs.some(([a, b]) => a.x !== b.x && a.y !== b.y)) return "PLAYBOOK_EDGE_NOT_STRAIGHT";
  for (const [id, box] of nodes) {
    if (ends.includes(id)) continue;
    if (segs.some((seg) => crossesBox(seg, box))) return `PLAYBOOK_EDGE_CROSSES_NODE ${id}`;
  }
  if (segs.some((seg) => drawn.some((other) => overlaps(seg, other)))) return "PLAYBOOK_EDGES_OVERLAP";
  return null;
}

function side(from, to) {
  return to.cx > from.cx ? { out: from.x + from.w, in: to.x } : { out: from.x, in: to.x + to.w };
}

function vertical(from, to) {
  return to.cy > from.cy ? { out: from.y + from.h, in: to.y } : { out: from.y, in: to.y + to.h };
}

function gutters(from, to) {
  const toward = to.cx >= from.cx ? 1 : -1;
  const near = toward > 0 ? from.x + from.w + 12 : from.x - 12;
  const far = toward > 0 ? to.x - 12 : to.x + to.w + 12;
  return from.cx === to.cx ? [from.x - 12, from.x + from.w + 12] : [near, far];
}

/** The shapes tried for one arrow, in order, each for one offset. */
function shapes(a, b, off) {
  const out = [];
  if (a.cy === b.cy) out.push([{ x: side(a, b).out, y: a.cy + off }, { x: side(a, b).in, y: a.cy + off }]);
  if (a.cx === b.cx) out.push([{ x: a.cx + off, y: vertical(a, b).out }, { x: a.cx + off, y: vertical(a, b).in }]);
  if (a.cx !== b.cx && a.cy !== b.cy) {
    out.push([{ x: side(a, b).out, y: a.cy + off }, { x: b.cx + off, y: a.cy + off }, { x: b.cx + off, y: vertical(a, b).in }]);
    out.push([{ x: a.cx + off, y: vertical(a, b).out }, { x: a.cx + off, y: b.cy + off }, { x: side(a, b).in, y: b.cy + off }]);
  }
  for (const gx of a.cy === b.cy ? [] : gutters(a, b)) {
    const leave = gx > a.cx ? a.x + a.w : a.x;
    const enter = gx > b.cx ? b.x + b.w : b.x;
    out.push([{ x: leave, y: a.cy + off }, { x: gx + off / 2, y: a.cy + off }, { x: gx + off / 2, y: b.cy + off }, { x: enter, y: b.cy + off }]);
  }
  out.push([{ x: a.cx + off, y: a.y }, { x: a.cx + off, y: LANE }, { x: b.cx + off, y: LANE }, { x: b.cx + off, y: b.y }]);
  return out;
}

/** One path per edge, in the order of the file; refuses an edge no shape can draw. */
export function routeEdges(slice, nodes) {
  const drawn = [];
  return slice.edges.map((edge) => {
    const [a, b] = [nodes.get(edge.from), nodes.get(edge.to)];
    for (const off of OFFSETS) {
      for (const points of shapes(a, b, off)) {
        if (pathConflict(points, [edge.from, edge.to], nodes, drawn) === null) {
          drawn.push(...segments(points));
          return { edge, points };
        }
      }
    }
    throw new Error(`LAYOUT_NO_ROUTE: ${edge.from} -> ${edge.to}`);
  });
}

function nodeMarks(practice, box, coverage, entry) {
  const cov = coverage.get(practice.id);
  const tip = cov ? `${practice.title}: ${cov.ready} of ${cov.total} built${cov.gaps.length ? `; open: ${cov.gaps.join(", ")}` : ""}` : `${practice.title}: ${practice.outside}`;
  const parts = [`<g id="practice-${esc(practice.id)}" data-coverage="${cov ? cov.state : "outside"}"><title>${esc(tip)}</title>`];
  parts.push(rect(box.x, box.y, box.w, box.h, cov ? { fill: CARD, stroke: CARD_STROKE } : { fill: "#ffffff", stroke: RULE }));
  if (entry) parts.push(`<rect x="${box.x}" y="${box.y + 6}" width="4" height="${box.h - 12}" fill="${cov ? MUTED : RULE}"/>`);
  parts.push(text(box.x + 10, box.y + 18, fit(practice.title, 11, box.w - 16, practice.id), { size: 11, fill: cov ? INK : CARD_STROKE, weight: 600 }));
  const pages = `p. ${practice.pages[0]}–${practice.pages[1]}`;
  if (cov) {
    parts.push(text(box.x + 10, box.y + 36, `${pages} · ${cov.ready} of ${cov.total} built`, { size: 10.5 }));
    parts.push(badge(cov.state, box.x + box.w - badgeWidth(cov.state) + 6, box.y - 9));
  } else {
    parts.push(text(box.x + 10, box.y + 36, `${pages} · outside Spec`, { size: 10.5, fill: CARD_STROKE }));
  }
  parts.push("</g>");
  return parts;
}

function edgeMark({ edge, points }, inSlice) {
  const touched = inSlice.has(edge.from) && inSlice.has(edge.to);
  const dash = edge.kind === "helps" ? ` stroke-dasharray="2 3"` : "";
  const color = touched ? MUTED : RULE;
  const pts = points.map((p) => `${p.x},${p.y}`).join(" ");
  return `<polyline data-edge="${esc(edge.from)}>${esc(edge.to)}" points="${pts}" fill="none" stroke="${color}" stroke-width="1.4"${dash} marker-end="url(#${touched ? "a" : "m"})"/>`;
}

function columnHeads() {
  return COLUMNS.map((column, i) => text(LEFT + i * PITCH + NODE_W / 2, 100, column.toUpperCase(), { size: 10.5, fill: MUTED, weight: 600, anchor: "middle" }));
}

function legend(slice, coverage, top) {
  const titles = new Map(slice.practices.map((p) => [p.id, p.title]));
  const parts = [`<line x1="24" y1="${top}" x2="${WIDTH - 24}" y2="${top}" stroke="${RULE}"/>`];
  const open = slice.capabilities.filter((cap) => cap.status === "gap" && coverage.has(cap.practice));
  const lines = [
    "Solid arrow: do A before B. Dotted arrow: helps, not required. Bar on the left: entry point, needs nothing first. Grey: a practice outside Spec's slice; hover for the reason.",
    `Open in Spec's slice: ${open.map((cap) => `${cap.title} (${titles.get(cap.practice)}, p. ${cap.page})`).join("; ")}.`,
    `${slice.playbook.title}, ${slice.playbook.figure}; PDF SHA-256 ${slice.playbook.sha256.slice(0, 16)}… ${slice.playbook.outside_figure}`,
  ];
  let y = top + 20;
  for (const line of lines) {
    for (const piece of wrap(line, 11, WIDTH - 48)) {
      parts.push(text(24, y, piece, { size: 11 }));
      y += 15;
    }
    y += 3;
  }
  return { parts, bottom: y };
}

export function playbookDescription(slice) {
  const coverage = practiceCoverage(slice);
  const covered = [...coverage.values()].filter((c) => c.state === "covered").length;
  return `The playbook's figure 3: its ${slice.practices.length} practices in its six columns and its ${slice.edges.length} dependency arrows. Spec's slice touches ${coverage.size} of them; the coverage of each is computed from docs/diagrams/spec-slice.json: ${covered} covered, ${coverage.size - covered} partial. The other practices are drawn grey, with the reason they are outside the slice. Generated, not drawn by hand.`;
}

export function renderPlaybook(slice) {
  const nodes = layout(slice);
  const coverage = practiceCoverage(slice);
  const entries = entryPractices(slice);
  const body = [text(24, 38, "Spec's slice of the AI-native SDLC playbook", { size: 20, fill: INK, weight: 600 })];
  body.push(badge("covered", 24, 52), text(24 + badgeWidth("covered") + 8, 64, "every capability of the practice is built or planned", { size: 12 }));
  body.push(badge("partial", 420, 52), text(420 + badgeWidth("partial") + 8, 64, "a capability of the practice is named as missing", { size: 12 }));
  body.push(`<line x1="24" y1="78" x2="${WIDTH - 24}" y2="78" stroke="${RULE}"/>`, ...columnHeads());
  const routes = routeEdges(slice, nodes);
  const inSlice = new Set(coverage.keys());
  body.push(...routes.map((route) => edgeMark(route, inSlice)));
  for (const practice of slice.practices) body.push(...nodeMarks(practice, nodes.get(practice.id), coverage, entries.has(practice.id)));
  const bottomRow = Math.max(...[...nodes.values()].map((box) => box.y + box.h));
  const notes = legend(slice, coverage, bottomRow + 24);
  body.push(...notes.parts);
  return svgDocument({ width: WIDTH, height: notes.bottom + 8, title: "Spec's slice of the AI-native SDLC playbook", desc: playbookDescription(slice), body });
}
