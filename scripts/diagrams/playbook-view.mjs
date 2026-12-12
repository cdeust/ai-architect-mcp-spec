/**
 * playbook-view.mjs — docs/diagrams/spec-playbook.svg: the structure of the
 * playbook's figure 3 (p. 9), its twelve practices in its six columns and its
 * arrows, with Spec's coverage of each practice it touches computed from the
 * capabilities (practiceCoverage). A practice outside Spec's slice is drawn
 * muted, without a badge, so no arrow of the figure is dropped.
 *
 * Arrows run on straight segments. Each edge of the file names its shape and
 * offset (ROUTES); a path that crosses a practice, runs along an arrow already
 * drawn or is not straight is refused by name, so no arrow is placed by a search.
 */

import { COLUMNS, entryPractices, practiceCoverage } from "./slice-model.mjs";
import { INK, MUTED, RULE, badge, badgeWidth, esc, fit, rect, svgDocument, text, wrap } from "./svg-kit.mjs";

// The geometry of this view, in SVG units. source: provisional heuristic, laid
// out by hand and checked on the rsvg-convert rendering (docs/audits/DIAGRAM_PLAYBOOK_REVIEW_2026-12-10.md);
// any text or arrow that no longer fits is refused by fit() and pathConflict().
const WIDTH = 1048;
const LEFT = 28;
const PITCH = 168;
const NODE_W = 150;
const NODE_H = 46;
const ROW0 = 162;
const ROW_PITCH = 72;
const LANE = 116;
const GUTTER = 9;
// Informative lines are darker than decorative dividers. Keep outside
// practices visually secondary without making their label or arrows faint.
// source: WCAG 2.2 §1.4.11 (graphics) and §1.4.3 (text) on white; see spec-diagrams.test.mjs.
const OUTSIDE_EDGE = "#7d8790";
const OUTSIDE_TEXT = "#68727c";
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

/** The segments of a path of points, each between two consecutive points. */
function segments(points) {
  return points.slice(1).map((point, i) => [points[i], point]);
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
  // Stryker disable next-line EqualityOperator: equivalent: a side shape always joins two columns, whose centres differ
  return to.cx > from.cx ? { out: from.x + from.w, in: to.x } : { out: from.x, in: to.x + to.w };
}

function vertical(from, to) {
  // Stryker disable next-line EqualityOperator: equivalent: a vertical leg always joins two rows, whose centres differ
  return to.cy > from.cy ? { out: from.y + from.h, in: to.y } : { out: from.y, in: to.y + to.h };
}

/** Out of `a` by the side `leave`, to the middle of the gutter at `x`, along it, then into `b` from that side. */
function viaGutter(a, b, leave, x, off) {
  // Stryker disable next-line EqualityOperator: equivalent: a gutter lies between columns, never at a practice's centre
  const enter = x > b.cx ? b.x + b.w : b.x;
  return [{ x: leave, y: a.cy + off }, { x, y: a.cy + off }, { x, y: b.cy + off }, { x: enter, y: b.cy + off }];
}

/** Whether a point lies on the outline of a box: where an arrow may leave or enter it. */
export function onBoundary(point, box) {
  const within = point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h;
  const onLine = point.x === box.x || point.x === box.x + box.w || point.y === box.y || point.y === box.y + box.h;
  return within && onLine;
}

/** The points of each shape a file may name for an arrow (ROUTES of slice-model.mjs). */
const SHAPES = {
  line: (a, b, off) => (a.cy === b.cy
    ? [{ x: side(a, b).out, y: a.cy + off }, { x: side(a, b).in, y: a.cy + off }]
    : [{ x: a.cx + off, y: vertical(a, b).out }, { x: a.cx + off, y: vertical(a, b).in }]),
  "elbow-hv": (a, b, off) => [{ x: side(a, b).out, y: a.cy + off }, { x: b.cx + off, y: a.cy + off }, { x: b.cx + off, y: vertical(a, b).in }],
  "elbow-vh": (a, b, off) => [{ x: a.cx + off, y: vertical(a, b).out }, { x: a.cx + off, y: b.cy + off }, { x: side(a, b).in, y: b.cy + off }],
  "gutter-left": (a, b, off) => viaGutter(a, b, a.x, a.x - GUTTER, off),
  "gutter-right": (a, b, off) => viaGutter(a, b, a.x + a.w, a.x + a.w + GUTTER, off),
  lane: (a, b, off) => [{ x: a.cx + off, y: a.y }, { x: a.cx + off, y: LANE }, { x: b.cx + off, y: LANE }, { x: b.cx + off, y: b.y }],
};

/** One path per edge, in the order of the file, each the shape it names; refuses one that collides. */
export function routeEdges(slice, nodes) {
  // Stryker disable next-line ArrayDeclaration: equivalent: a non-segment in the list compares as NaN and overlaps nothing
  const drawn = [];
  return slice.edges.map((edge) => {
    const [a, b] = [nodes.get(edge.from), nodes.get(edge.to)];
    const points = SHAPES[edge.route](a, b, edge.offset);
    const ends = onBoundary(points[0], a) && onBoundary(points[points.length - 1], b);
    const conflict = ends ? pathConflict(points, [edge.from, edge.to], nodes, drawn) : "PLAYBOOK_EDGE_OFF_NODE";
    if (conflict !== null) throw new Error(`${conflict}: ${edge.from} -> ${edge.to}`);
    drawn.push(...segments(points));
    return { edge, points };
  });
}

function nodeMarks(practice, box, coverage, entry) {
  const cov = coverage.get(practice.id);
  const tip = cov ? `${practice.title}: ${cov.ready} of ${cov.total} built${cov.gaps.length ? `; open: ${cov.gaps.join(", ")}` : ""}` : `${practice.title}: ${practice.outside}`;
  const parts = [`<g id="practice-${esc(practice.id)}" data-coverage="${cov ? cov.state : "outside"}"><title>${esc(tip)}</title>`];
  parts.push(cov ? rect(box.x, box.y, box.w, box.h) : rect(box.x, box.y, box.w, box.h, { fill: "#ffffff", stroke: RULE }));
  if (entry) parts.push(`<rect x="${box.x}" y="${box.y + 6}" width="4" height="${box.h - 12}" fill="${cov ? MUTED : OUTSIDE_EDGE}"/>`);
  parts.push(text(box.x + 10, box.y + 18, fit(practice.title, 11, box.w - 16, practice.id), { size: 11, fill: cov ? INK : OUTSIDE_TEXT, weight: 600 }));
  const pages = `p. ${practice.pages[0]}–${practice.pages[1]}`;
  if (cov) {
    parts.push(text(box.x + 10, box.y + 36, `${pages} · ${cov.ready} of ${cov.total} built`, { size: 10.5 }));
    parts.push(badge(cov.state, box.x + box.w - badgeWidth(cov.state) + 6, box.y - 9));
  } else {
    parts.push(text(box.x + 10, box.y + 36, `${pages} · outside Spec`, { size: 10.5, fill: OUTSIDE_TEXT }));
  }
  parts.push("</g>");
  return parts;
}

function edgeMark({ edge, points }, inSlice) {
  const touched = inSlice.has(edge.from) && inSlice.has(edge.to);
  const dash = edge.kind === "helps" ? ` stroke-dasharray="2 3"` : "";
  const color = touched ? MUTED : OUTSIDE_EDGE;
  const pts = points.map((p) => `${p.x},${p.y}`).join(" ");
  return `<polyline data-edge="${esc(`${edge.from}>${edge.to}`)}" points="${pts}" fill="none" stroke="${color}" stroke-width="1.4"${dash} marker-end="url(#${touched ? "a" : "m"})"/>`;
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
  const count = (state) => [...coverage.values()].filter((c) => c.state === state).length;
  return `The playbook's figure 3: its ${slice.practices.length} practices in its six columns and its ${slice.edges.length} dependency arrows. Spec's slice touches ${coverage.size} of them; the coverage of each is computed from docs/diagrams/spec-slice.json: ${count("covered")} covered, ${count("planned")} planned, ${count("partial")} partial. The other practices are drawn grey, with the reason they are outside the slice. Generated, not drawn by hand.`;
}

export function renderPlaybook(slice) {
  const nodes = layout(slice);
  const coverage = practiceCoverage(slice);
  const entries = entryPractices(slice);
  const body = [text(24, 38, "Spec's slice of the AI-native SDLC playbook", { size: 20, fill: INK, weight: 600 })];
  body.push(badge("covered", 24, 52), text(24 + badgeWidth("covered") + 8, 64, "every capability is built", { size: 12 }));
  body.push(badge("planned", 250, 52), text(250 + badgeWidth("planned") + 8, 64, "none missing, one on the roadmap", { size: 12 }));
  body.push(badge("partial", 540, 52), text(540 + badgeWidth("partial") + 8, 64, "a capability is named as missing", { size: 12 }));
  body.push(`<line x1="24" y1="78" x2="${WIDTH - 24}" y2="78" stroke="${RULE}"/>`, ...columnHeads());
  const routes = routeEdges(slice, nodes);
  const inSlice = new Set(coverage.keys());
  body.push(...routes.map((route) => edgeMark(route, inSlice)));
  for (const practice of slice.practices) body.push(...nodeMarks(practice, nodes.get(practice.id), coverage, entries.has(practice.id)));
  const bottomRow = Math.max(...[...nodes.values()].map((box) => box.y + box.h));
  const notes = legend(slice, coverage, bottomRow + 24);
  body.push(...notes.parts);
  return svgDocument({ width: WIDTH, height: notes.bottom + 8, title: "Spec's slice of the AI-native SDLC playbook", desc: playbookDescription(slice), body, mutedArrow: OUTSIDE_EDGE });
}
