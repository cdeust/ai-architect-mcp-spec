/**
 * card-kit.mjs — the pieces of a view drawn for a phone, as in architect-os's
 * features/support/card-kit.ts: 720 units wide, an axis on the left and one
 * card per claim at its right.
 *
 * A piece is `{ height, draw(y) }`: the room it takes, and its marks from the
 * top it is given. Each text is wrapped to its room (svg-kit.mjs refuses a word
 * that does not fit), so a piece knows its height before it is placed, and
 * figure-check.mjs reads the figure that comes out.
 */

import { whatIsMissing } from "./slice-model.mjs";
import { LOOK, PAPER, badge, esc, fit, measure, round, say, svgDocument, wrap } from "./svg-kit.mjs";

const { width: WIDTH, lockup: LOCKUP } = LOOK.portrait;
const LEFT = LOCKUP.left;
/** The room of a text laid from side to side of the view. */
const ACROSS = WIDTH - 2 * LEFT;

// The geometry of a card, in SVG units. source: architect-os b39977ca,
// features/support/card-kit.ts (AXIS, CARD, CARD_W, IN, IN_W), so that the views
// of the three repositories line up.
const AXIS = 58;
const CARD = 122;
const CARD_W = 574;
const IN = CARD + 24;
const IN_W = CARD_W - 48;
const RIGHT = IN + IN_W;
/** The first line under the title of a card, and what is left under its last piece. */
const HEAD = 100;
const FOOT = 18;
/** From one card to the one after it. */
const BETWEEN = 30;
const LINE = 27;
const LEAD = 28;
const TITLE_LINE = 36;

/** A rectangle of the colour `fill` at its place; `stroke` is the colour of its edge, and there is none without it. */
const box = ({ x, y, w, h }, fill, { r = 10, stroke = "", strokeWidth = 1.5 } = {}) =>
  `<rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}" rx="${r}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="${strokeWidth}"` : ""}/>`;
const line = (d, stroke) =>
  `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;

/** An arrow to the right, from `x1` to `x2`. */
function arrow(x1, x2, y, ink) {
  return [line(`M${x1} ${y}H${x2 - 2}`, ink), line(`M${x2 - 11} ${y - 9}L${x2} ${y}L${x2 - 11} ${y + 9}`, ink)];
}

/** Pieces one under the other, as one piece. */
export function stack(pieces) {
  return {
    height: pieces.reduce((sum, piece) => sum + piece.height, 0),
    draw(y) {
      let at = y;
      return pieces.flatMap((piece) => {
        const marks = piece.draw(at);
        at += piece.height;
        return marks;
      });
    },
  };
}

export const space = (height) => ({ height, draw: () => [] });

/** A paragraph of a card. */
export function prose(content, where, { x = IN, room = IN_W, role = "brick-text", fill = PAPER.text } = {}) {
  const lines = wrap(content, role, room, where);
  return {
    height: lines.length * LINE,
    draw: (y) => lines.map((each, i) => say(x, y + 19 + i * LINE, role, each, { fill })),
  };
}

/** A white panel that holds pieces laid at IN + 16. */
export const PANEL = { x: IN + 16, room: IN_W - 32 };
export function panel(pieces) {
  const inside = stack([space(11), ...pieces, space(9)]);
  return { height: inside.height, draw: (y) => [box({ x: IN, y, w: IN_W, h: inside.height }, PAPER.white), ...inside.draw(y)] };
}

/** Names as the entries of a list the text is wrapped between, a comma after each but the last. */
export const listed = (names) => names.map((name, index) => (index < names.length - 1 ? `${name},` : name));

/** Rows of a word and what it means: the words in one column as wide as the widest, the meanings wrapped at its right. */
export function terms(rows, where, { role = "legend", x = IN, room = IN_W, fill = PAPER.title } = {}) {
  const column = Math.max(...rows.map(([word]) => measure(word, role) ?? 0)) + 16;
  return stack(rows.map(([word, says]) => {
    const meaning = prose(says, where, { x: x + column, room: room - column });
    return { height: meaning.height, draw: (y) => [say(x, y + 19, role, fit(word, role, room, where), { fill }), ...meaning.draw(y)] };
  }));
}

/** What one real request gives at this point: rows of who speaks, or of the id a text bears, and its words. */
export function example({ title = "For example", says }, where) {
  return panel([
    { height: LINE, draw: (y) => [say(PANEL.x, y + 19, "legend", fit(title, "legend", PANEL.room, where), { fill: PAPER.accentInk })] },
    terms(says, where, PANEL),
  ]);
}

const CAPABILITY_X = 104;
/** One row per open capability: the badge of its status, its title and what it still misses. */
export function capabilityRows(capabilities) {
  const place = { x: IN + CAPABILITY_X, room: IN_W - CAPABILITY_X };
  return stack(capabilities.map((cap) => {
    const says = stack([prose(cap.title, cap.id, { ...place, fill: PAPER.title }), prose(whatIsMissing(cap), cap.id, { ...place, fill: PAPER.quiet })]);
    return {
      height: says.height + 12,
      draw: (y) => [`<g id="cap-${esc(cap.id)}">`, badge(cap.status, IN + 1, y + 19), ...says.draw(y), "</g>"],
    };
  }));
}

/**
 * A card: its number on the axis (none: the card stands beside it), its tag,
 * its title and its pieces; `aside` stands at the right of the tag.
 */
export function card({ id, label, number, tag, aside, title, ink, sheet = PAPER.sheet, pieces }) {
  const titles = wrap(title, "section-title", IN_W, id);
  const inside = stack(pieces);
  const top = HEAD + TITLE_LINE * (titles.length - 1);
  const height = top + inside.height + FOOT;
  const mark = (y) => (number === undefined ? [] : [
    `<circle cx="${AXIS}" cy="${round(y + 44)}" r="25" fill="${PAPER.sheet}" stroke="${ink}" stroke-width="3.5"/>`,
    // A number of more digits is smaller: at the size of the others its corners touch the circle.
    say(AXIS, y + 52, number < 10 ? "brick-name" : "legend", String(number), { fill: ink, anchor: "middle" }),
    ...arrow(AXIS + 30, CARD - 5, y + 44, ink),
  ]);
  return {
    height,
    numbered: number !== undefined,
    draw: (y) => [
      `<g id="${esc(id)}" role="group" aria-label="${esc(label)}">`,
      `<title>${esc(label)}</title>`,
      box({ x: CARD + 3, y: y + 7, w: CARD_W, h: height }, PAPER.shadow, { r: 22 }),
      box({ x: CARD, y, w: CARD_W, h: height }, sheet, { r: 22, stroke: PAPER.hair }),
      ...mark(y),
      say(IN + 2, y + 42, "badge", fit(tag, "badge", IN_W, id), { fill: ink }),
      ...(aside === undefined ? [] : [say(RIGHT, y + 42, "label", aside, { fill: PAPER.quiet, anchor: "end" })]),
      ...titles.map((each, i) => say(IN + 2, y + 82 + i * TITLE_LINE, "section-title", each)),
      ...inside.draw(y + top),
      "</g>",
    ],
  };
}

/** A title over the cards that follow it. */
export function heading(content) {
  return { height: 54, draw: (y) => [say(CARD, y + 30, "brick-name", fit(content, "brick-name", CARD_W, "heading"))] };
}

/** The opening of a view: the kicker, the question it answers, the accent rule and what it says. */
function opening(kicker, title, lead) {
  const { kicker_y: kickerY, title_y: titleY, title_line: titleLine, rule_gap: ruleGap, rule_end: ruleEnd, rule_width: ruleWidth, dot_x: dotX, dot_r: dotR } = LOCKUP;
  const titles = wrap(title, "diagram-title", ACROSS, "title");
  const ruleY = titleY + titleLine * (titles.length - 1) + ruleGap;
  const lines = wrap(lead, "brick-text", ACROSS, "lead");
  return {
    height: ruleY + 56 + LEAD * lines.length,
    draw: () => [
      say(LEFT, kickerY, "label", fit(kicker, "label", ACROSS, "kicker"), { fill: PAPER.quiet }),
      ...titles.map((each, i) => say(LEFT, titleY + i * titleLine, "diagram-title", each)),
      `<path d="M${LEFT} ${ruleY}H${ruleEnd}" fill="none" stroke="${PAPER.accent}" stroke-width="${ruleWidth}"/>`,
      `<circle cx="${dotX}" cy="${ruleY}" r="${dotR}" fill="${PAPER.accent}"/>`,
      ...lines.map((each, i) => say(LEFT, ruleY + 42 + i * LEAD, "brick-text", each, { fill: PAPER.text })),
    ],
  };
}

/**
 * The document of a view: its opening, then its parts from top to bottom (cards,
 * headings), over the axis that joins the numbered cards.
 */
export function cardView({ kicker, title, lead, desc, from, parts }) {
  const head = opening(kicker, title, lead);
  const marks = [];
  const numbered = [];
  let y = head.height;
  for (const part of parts) {
    if (part.numbered) numbered.push(y + 44);
    marks.push(...part.draw(y));
    y += part.height + (part.numbered === undefined ? 0 : BETWEEN);
  }
  const [first, last] = [numbered[0] - 38, numbered.at(-1) + 38];
  const axis = box({ x: AXIS - 19, y: first, w: 38, h: last - first }, PAPER.groundDeep, { r: 19 });
  return svgDocument({ width: WIDTH, height: Math.ceil(y + 12), title, desc, from, body: [...head.draw(), axis, ...marks] });
}
