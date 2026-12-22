/**
 * svg-kit.mjs — the marks of the generated views, in the paper look that the
 * diagrams of architect-os, ai-architect-mcp-spec and ai-architect-mcp-codebase
 * share: a cream desk, sheets of paper, a terracotta accent, serif titles, sans
 * text, monospace labels and badges, colour only from data.
 *
 * The look is data, not code: docs/diagrams/paper-look.json holds the colours,
 * the status looks, the families, the type scale (one family, size and weight
 * per role), the advance of each character in each family, the opening of a
 * view and the closed list of elements and attributes an image may hold. The
 * views of this repository are read on a phone, so they take the scale, the
 * opening and the square of its `portrait` part. docs/diagrams/shared-data.sha256
 * records its digest, and the generator refuses a file that differs from its
 * record (shared-data.mjs).
 * Nothing here fetches a font: each family is a stack a reader's system holds,
 * and each text is measured at the widest advance of the fonts of its stack.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LOOK_PATH = "docs/diagrams/paper-look.json";

export const LOOK = JSON.parse(readFileSync(fileURLToPath(new URL(`../../${LOOK_PATH}`, import.meta.url)), "utf8"));
export const PAPER = LOOK.colours;
/** The scale of a view read on a phone; the landscape scale of the file serves the views of the other repositories. */
export const TYPE = LOOK.portrait.type;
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

/**
 * The words of `content` in lines no wider than `room` in the role's font; a
 * list is wrapped between its entries only, so a name never leaves its number.
 * Refuses a word that alone does not fit.
 */
export function wrap(content, role, room, where = "wrap") {
  const lines = [];
  let line = "";
  const words = Array.isArray(content) ? content : String(content).split(/\s+/).filter((each) => each !== "");
  for (const word of words) {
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

const { square: SQUARE } = LOOK.portrait;
const BADGE_GAP = 10;

/** The square of a status: filled when ready or a gap, a dashed outline when next. */
function square(x, y, status) {
  const { stroke, dash } = LOOK.status[status];
  const fill = status === "next" ? PAPER.white : stroke;
  const dashed = dash ? ` stroke-dasharray="${dash}"` : "";
  return `<rect x="${round(x)}" y="${round(y)}" width="${SQUARE.width}" height="${SQUARE.height}" rx="${SQUARE.rx}" fill="${fill}" stroke="${stroke}" stroke-width="${SQUARE.outline}"${dashed}/>`;
}

export function badgeWidth(word) {
  return SQUARE.width + BADGE_GAP + measure(word, "badge");
}

/** The only mark that carries a status word (class "badge"): its square, then the word in its colour; `y` is the baseline. */
export function badge(word, x, y) {
  const status = BADGE_STATUS[word];
  return [
    `<g class="badge" data-status="${word}">`,
    square(x, y - 17, status),
    say(x + SQUARE.width + BADGE_GAP, y, "badge", word, { fill: LOOK.status[status].word }),
    "</g>",
  ].join("");
}

/** The typography comment a reader of the image (and its checks) reads first: the families and the scale. */
function typography() {
  const families = ["serif", "mono"].map((family) => `family ${family} = ${FAMILY[family]}`);
  const roles = Object.entries(TYPE).map(([role, t]) => `${role} = ${t.size}${t.family === "sans" ? "" : ` ${t.family}`}`);
  return ["<!--", "Typography (SVG units)", `family = ${FAMILY.sans}`, ...families, ...roles, "-->"].join("\n");
}

export function svgDocument({ width, height, title, desc, from, body }) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="t d" font-family="${FAMILY.sans}">`,
    typography(),
    `<!-- Generated by scripts/diagrams/spec-diagrams.mjs from ${from}, in the look of docs/diagrams/paper-look.json. Do not edit: run \`pnpm diagrams\`. -->`,
    `<title id="t">${esc(title)}</title>`,
    `<desc id="d">${esc(desc)}</desc>`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${PAPER.desk}"/>`,
    ...body,
    "</svg>",
    "",
  ].join("\n");
}
