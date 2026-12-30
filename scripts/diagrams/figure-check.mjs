/**
 * figure-check.mjs — what a reader sees go wrong in a view, read from the
 * geometry the SVG holds and the measure of its fonts, with no browser: two
 * texts that touch, an edge that runs on a text, a shape drawn over a text, a
 * text that leaves the image, and a text too small where it is read: on a
 * phone, or in the column of a README for its banner. It follows
 * architect-os's features/support/figure-check.ts (journal 409).
 *
 * It reads the elements and attributes READ names, their numbers written
 * plainly, and paths in absolute M, L, H, V and Z: what card-kit.mjs draws.
 * Anything else is refused by name, never skipped. A text is as wide as the
 * widest font of its stack and as tall as its capital and its descender; a
 * round corner is read as a square one.
 */

import { LOOK, TYPE, measure } from "./svg-kit.mjs";

/** How a view is read unless it says otherwise: its scale, the pixels it is shown on, and the smallest text it may hold there. */
const PHONE = { type: TYPE, screen: LOOK.portrait.phone, floor: LOOK.portrait.floor, on: "on a phone" };
// source: architect-os features/support/figure-check.ts, the capital and the
// descender of the fonts of the three stacks, and the least distance between
// two marks a reader tells apart.
const ASCENT = 0.74;
const DESCENT = 0.22;
const GAP = 3;

const PAINT = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray"];
const READ = {
  svg: ["xmlns", "viewBox", "width", "height", "role", "aria-labelledby", "font-family"],
  title: ["id"],
  desc: ["id"],
  g: ["id", "class", "role", "aria-label", "data-status"],
  text: ["x", "y", "fill", "text-anchor", "data-type-role", "font-family", "font-size", "font-weight"],
  rect: ["x", "y", "width", "height", "rx", ...PAINT],
  circle: ["cx", "cy", "r", ...PAINT],
  path: ["d", ...PAINT],
};
const PLACE = { rect: ["x", "y", "width", "height"], circle: ["cx", "cy", "r"], path: [] };
// A comment, or a tag and the text after it, each read where the one before it ends.
const TOKEN = /<!--[\s\S]*?-->\s*|<(\/?)([\w:-]+)((?:\s+[\w:-]+="[^"]*")*)\s*\/?>([^<]*)/gy;
const NUMBER = /^-?\d+(\.\d+)?$/;
const SHARE = { start: 0, middle: 0.5, end: 1 };
const NAMED = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&amp;": "&" };

const touch = (a, b, gap) => a.x1 < b.x2 + gap && b.x1 < a.x2 + gap && a.y1 < b.y2 + gap && b.y1 < a.y2 + gap;

function boxOf(points) {
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
}

/** Whether the segment from `a` to `b` enters `box` (Liang-Barsky). */
function enters(a, b, box) {
  let [from, to] = [0, 1];
  const sides = [[a[0] - b[0], a[0] - box.x1], [b[0] - a[0], box.x2 - a[0]], [a[1] - b[1], a[1] - box.y1], [b[1] - a[1], box.y2 - a[1]]];
  for (const [step, room] of sides) {
    if (step === 0 && room < 0) return false;
    if (step < 0) from = Math.max(from, room / step);
    if (step > 0) to = Math.min(to, room / step);
  }
  return from <= to;
}

/** The points a path goes through; undefined when it holds a command this file does not read. */
function pathPoints(d) {
  if (!/^M[-\d.]+ [-\d.]+(L[-\d.]+ [-\d.]+|[HV][-\d.]+)*Z?$/.test(d)) return undefined;
  const points = [];
  for (const [, command, written] of d.matchAll(/([MLHV])([^MLHVZ]*)/g)) {
    const [first, second] = written.split(" ").map(Number);
    const last = points.at(-1);
    points.push(command === "H" ? [first, last[1]] : command === "V" ? [last[0], first] : [first, second]);
  }
  return d.endsWith("Z") ? [...points, points[0]] : points;
}

function outline(tag, read) {
  if (tag === "path") return pathPoints(read.d ?? "");
  const [a, b, c, d] = PLACE[tag].map((key) => Number(read[key]));
  if (tag === "circle") return Array.from({ length: 33 }, (_, i) => (i * Math.PI) / 16).map((t) => [a + c * Math.cos(t), b + c * Math.sin(t)]);
  return [[a, b], [a + c, b], [a + c, b + d], [a, b + d], [a, b]];
}

const notNumber = (read, keys) => keys.find((key) => !NUMBER.test(read[key] ?? ""));

/** A text as the box it fills, or why it cannot be read. */
function readText(read, said, at, type) {
  const role = read["data-type-role"];
  const width = role in type ? measure(said, role, type) : undefined;
  if (width === undefined) return `"${said}" cannot be measured`;
  const missing = notNumber(read, ["x", "y"]);
  if (missing) return `"${said}" has no plain number for "${missing}"`;
  const { size } = type[role];
  if (read["font-size"] !== String(size)) return `"${said}" is not in the size of its role`;
  const share = SHARE[read["text-anchor"] ?? "start"];
  if (share === undefined) return `"${said}" is anchored in a way this check does not read`;
  const [x1, y] = [Number(read.x) - share * width, Number(read.y)];
  return { said, at, size, x1, y1: y - ASCENT * size, x2: x1 + width, y2: y + DESCENT * size };
}

/** A shape as its edge and its box, or why it cannot be read. */
function readShape(tag, read, at) {
  const drawn = (read.stroke ?? "none") !== "none";
  const missing = notNumber(read, [...PLACE[tag], ...(drawn ? ["stroke-width"] : [])]);
  if (missing) return `a ${tag} has no plain number for "${missing}"`;
  const points = outline(tag, read);
  if (points === undefined) return `a ${tag} is drawn in a way this check does not read`;
  return { at, name: tag, points, box: boxOf(points), filled: read.fill !== "none", half: drawn ? Number(read["stroke-width"]) / 2 : 0 };
}

/** The texts and shapes of a figure, in the order they are drawn, and what could not be read. */
function readFigure(svg, type) {
  const found = { texts: [], shapes: [], defects: [] };
  let end = 0;
  for (const match of svg.matchAll(TOKEN)) {
    const [whole, closes, tag, written, content] = match;
    end += whole.length;
    if (tag === undefined || closes) continue;
    const read = Object.fromEntries([...written.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
    const unread = Object.keys(read).find((key) => !READ[tag]?.includes(key));
    if (!(tag in READ)) found.defects.push(`the figure holds "${tag}", which this check does not read`);
    else if (unread) found.defects.push(`a ${tag} holds "${unread}", which this check does not read`);
    else if (tag === "text" || tag in PLACE) {
      const said = content.replace(/&(?:lt|gt|quot|#39|amp);/g, (entity) => NAMED[entity]);
      const mark = tag === "text" ? readText(read, said, match.index, type) : readShape(tag, read, match.index);
      if (typeof mark === "string") found.defects.push(mark);
      else (tag === "text" ? found.texts : found.shapes).push(mark);
    }
  }
  if (end !== svg.length) found.defects.push(`this check does not read "${svg.slice(end, end + 40)}"`);
  return found;
}

function textDefects(text, others, shapes, image, { screen, floor, on }) {
  const where = `"${text.said}"`;
  const out = others.filter((other) => touch(text, other, GAP)).map((other) => `${where} touches "${other.said}"`);
  if (text.x1 < GAP || text.y1 < GAP || text.x2 > image.width - GAP || text.y2 > image.height - GAP) out.push(`${where} leaves the image`);
  const seen = (text.size * screen) / image.width;
  if (seen < floor) out.push(`${where} is ${seen.toFixed(1)} px tall ${on}, ${floor} px at least`);
  for (const shape of shapes) {
    const room = shape.half + GAP;
    const near = { x1: text.x1 - room, y1: text.y1 - room, x2: text.x2 + room, y2: text.y2 + room };
    if (shape.points.some((point, i) => i > 0 && enters(shape.points[i - 1], point, near))) out.push(`an edge of a ${shape.name} runs on ${where}`);
    else if (shape.filled && shape.at > text.at && touch(text, shape.box, 0)) out.push(`a ${shape.name} is drawn over ${where}`);
  }
  return out;
}

/** Every defect of the figure `svg`, read as `reading` says; an empty list when a reader sees none of them. */
export function figureDefects(svg, reading = PHONE) {
  const view = /^<svg [^>]*viewBox="0 0 (\d+) (\d+)"/.exec(svg);
  if (view === null) return ["the figure has no viewBox from 0 0"];
  const image = { width: Number(view[1]), height: Number(view[2]) };
  const { texts, shapes, defects } = readFigure(svg, reading.type);
  return [...defects, ...texts.flatMap((text, i) => textDefects(text, texts.slice(i + 1), shapes, image, reading))];
}
