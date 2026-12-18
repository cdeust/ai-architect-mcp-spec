/**
 * svg-kit.mjs — the marks of the generated views, in the paper look that the
 * diagrams of architect-os, ai-architect-mcp-spec and ai-architect-mcp-codebase
 * share: a cream desk, sheets of paper, a terracotta accent, serif titles, sans
 * text, monospace labels and badges, colour only from data.
 *
 * The look is data, not code: docs/diagrams/paper-look.json holds the colours,
 * the status looks, the families, the type scale (one family, size and weight
 * per role), the advance of each character in each family, the lockup and the
 * closed list of elements and attributes an image may hold. Its bytes are the
 * same in the three repositories; docs/diagrams/shared-data.sha256 records their
 * digest, and the generator refuses a copy that differs (shared-data.mjs).
 * Nothing here fetches a font: each family is a stack a reader's system holds,
 * and each text is measured at the widest advance of the fonts of its stack.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LOOK_PATH = "docs/diagrams/paper-look.json";

export const LOOK = JSON.parse(readFileSync(fileURLToPath(new URL(`../../${LOOK_PATH}`, import.meta.url)), "utf8"));
export const PAPER = LOOK.colours;
export const TYPE = LOOK.type;
export const FAMILY = LOOK.families;

/** The status look each badge word takes: a practice's coverage reads as the status it summarises. */
export const BADGE_STATUS = { ready: "ready", covered: "ready", next: "next", planned: "next", gap: "gap", partial: "gap" };

// What a value written into SVG may be: character data or an attribute value,
// never markup. The five XML-reserved characters become entities, & first so
// that no entity is escaped twice.
export function esc(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The width of `content` drawn in the role's family, size and weight; undefined when it holds a character the measure lacks. */
export function measure(content, role) {
  const { family, size, bold } = TYPE[role];
  const { extra, mono, mono_only: monoOnly } = LOOK.advances;
  let total = 0;
  for (const ch of String(content)) {
    const code = ch.codePointAt(0);
    const plain = code >= 32 && code <= 126;
    if (family === "mono") {
      if (!plain && !(ch in extra) && !monoOnly.includes(ch)) return undefined;
      total += mono;
    } else if (plain) total += LOOK.advances[family][bold ? 1 : 0][code - 32];
    else if (ch in extra) total += extra[ch][family][bold ? 1 : 0];
    else return undefined;
  }
  return (total * size) / 1000;
}

/** Refuses, by name, a text its measure cannot hold or wider than its room; gives the text back. */
export function fit(content, role, room, where) {
  const width = measure(content, role);
  if (width === undefined) throw new Error(`LAYOUT_TEXT_UNMEASURED: ${where}: "${content}" holds a character the ${role} font has no advance for`);
  if (width > room) throw new Error(`LAYOUT_TEXT_OVERFLOW: ${where}: "${content}" needs ${width.toFixed(1)} of ${room}`);
  return content;
}

/** Words of `content` in lines no wider than `room` in the role's font; refuses a word that alone does not fit. */
export function wrap(content, role, room, where = "wrap") {
  const lines = [];
  let line = "";
  for (const word of String(content).split(/\s+/).filter((each) => each !== "")) {
    fit(word, role, room, where);
    const candidate = line === "" ? word : `${line} ${word}`;
    if (measure(candidate, role) <= room) line = candidate;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

/** A number as the image writes it: at most one decimal, no trailing zero. */
export function round(n) {
  return String(Math.round(n * 10) / 10);
}

/** A text in its role: the family is written only where it is not the root's (sans). */
export function say(x, y, role, content, { fill = PAPER.title, anchor = null } = {}) {
  const { family, size, bold } = TYPE[role];
  const attributes = [
    `x="${round(x)}"`,
    `y="${round(y)}"`,
    `data-type-role="${role}"`,
    family === "sans" ? "" : `font-family="${FAMILY[family]}"`,
    `font-size="${size}"`,
    bold ? 'font-weight="600"' : "",
    anchor ? `text-anchor="${anchor}"` : "",
    `fill="${fill}"`,
  ].filter((attribute) => attribute !== "");
  return `<text ${attributes.join(" ")}>${esc(content)}</text>`;
}

/** The lockup that opens each view: the kicker in quiet labels, the title, then the accent rule and its dot. */
export function lockup(left, kicker, title, room) {
  const { kicker_y: kickerY, title_y: titleY, rule_y: ruleY, rule, dot, dot_r: dotR, rule_width: ruleWidth } = LOOK.lockup;
  const end = left + rule;
  return [
    say(left, kickerY, "label", fit(kicker, "label", room, "kicker"), { fill: PAPER.quiet }),
    say(left, titleY, "diagram-title", fit(title, "diagram-title", room, "title")),
    `<path d="M${left} ${ruleY}H${end}" fill="none" stroke="${PAPER.accent}" stroke-width="${ruleWidth}"/>`,
    `<circle cx="${end + dot}" cy="${ruleY}" r="${dotR}" fill="${PAPER.accent}"/>`,
  ];
}

/** A path for a rectangle whose four corners each have their own radius (top left, top right, bottom right, bottom left). */
export function sheetPath(x, y, w, h, [tl, tr, br, bl]) {
  const n = round;
  return (
    `M${n(x + tl)} ${n(y)}H${n(x + w - tr)}Q${n(x + w)} ${n(y)} ${n(x + w)} ${n(y + tr)}V${n(y + h - br)}` +
    `Q${n(x + w)} ${n(y + h)} ${n(x + w - br)} ${n(y + h)}H${n(x + bl)}Q${n(x)} ${n(y + h)} ${n(x)} ${n(y + h - bl)}` +
    `V${n(y + tl)}Q${n(x)} ${n(y)} ${n(x + tl)} ${n(y)}Z`
  );
}

/** A sheet of paper: its shadow, offset under it, then the sheet in its colour with a hairline. */
export function sheet(x, y, w, h, radii, { fill = PAPER.sheet, stroke = PAPER.hair } = {}) {
  const { shadow_dx: dx, shadow_dy: dy } = LOOK.sheet;
  return [
    `<path d="${sheetPath(x + dx, y + dy, w, h, radii)}" fill="${PAPER.shadow}"/>`,
    `<path d="${sheetPath(x, y, w, h, radii)}" fill="${fill}" stroke="${stroke}"/>`,
  ];
}

/** The square of a status: filled when ready or a gap, a dashed outline when next. */
export function square(x, y, status) {
  const look = LOOK.status[status];
  const { width, height, rx } = LOOK.square;
  const fill = status === "next" ? "none" : look.stroke;
  const dash = look.dash ? ` stroke-dasharray="${look.dash}"` : "";
  return `<rect x="${round(x)}" y="${round(y)}" width="${width}" height="${height}" rx="${rx}" fill="${fill}" stroke="${look.stroke}"${dash}/>`;
}

const BADGE_GAP = 6;

export function badgeWidth(word) {
  return LOOK.square.width + BADGE_GAP + measure(word, "badge");
}

/** The only mark that carries a status word (class "badge"): its square, then the word in its colour; `y` is the baseline. */
export function badge(word, x, y) {
  const status = BADGE_STATUS[word];
  return [
    `<g class="badge" data-status="${word}">`,
    square(x, y - 11, status),
    say(x + LOOK.square.width + BADGE_GAP, y, "badge", word, { fill: LOOK.status[status].word }),
    "</g>",
  ].join("");
}

/** Badges and their captions on one line from `x`; returns the marks and the width they take. */
export function legendLine(x, y, items) {
  const parts = [];
  let at = x;
  for (const [word, caption] of items) {
    parts.push(badge(word, at, y), say(at + badgeWidth(word) + 8, y, "legend", caption, { fill: PAPER.quiet }));
    at += badgeWidth(word) + 8 + measure(caption, "legend") + 28;
  }
  return { parts, width: at - x };
}

/** The arrowheads of the paper look, open and round: in the text ink (`a`) and in the ink of what is outside (`m`). */
export function markers() {
  const marker = (id, ink) =>
    `<marker id="${id}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M1 1L9 5L1 9" fill="none" stroke="${ink}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></marker>`;
  return ["<defs>", marker("a", PAPER.text), marker("m", LOOK.status["n/a"].stroke), "</defs>"].join("\n");
}

/** The typography comment a reader of the image (and its checks) reads first: the families and the scale. */
function typography() {
  const families = ["serif", "mono"].map((family) => `family ${family} = ${FAMILY[family]}`);
  const roles = Object.entries(TYPE).map(([role, t]) => `${role} = ${t.size}${t.family === "sans" ? "" : ` ${t.family}`}`);
  return ["<!--", "Typography (SVG units)", `family = ${FAMILY.sans}`, ...families, ...roles, "-->"].join("\n");
}

export function svgDocument({ width, height, title, desc, body }) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="t d" font-family="${FAMILY.sans}">`,
    typography(),
    "<!-- Generated by scripts/diagrams/spec-diagrams.mjs from docs/diagrams/spec-slice.json and docs/diagrams/architect-os-loop.json, in the look of docs/diagrams/paper-look.json. Do not edit: run `pnpm diagrams`. -->",
    `<title id="t">${esc(title)}</title>`,
    `<desc id="d">${esc(desc)}</desc>`,
    markers(),
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${PAPER.desk}"/>`,
    ...body,
    "</svg>",
    "",
  ].join("\n");
}
