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
import { LOOK, PAPER, badge, badgeWidth, esc, fit, measure, round, say, svgDocument, wrap } from "./svg-kit.mjs";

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
const line = (d, stroke, width = 3) =>
  `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;

/** An arrow across, from `x1` to `x2`. */
function arrow(x1, x2, y, ink) {
  const d = x2 > x1 ? 1 : -1;
  const [tip, barb] = [round(x2), round(x2 - 11 * d)];
  return [line(`M${round(x1)} ${y}H${round(x2 - 2 * d)}`, ink), line(`M${barb} ${y - 9}L${tip} ${y}L${barb} ${y + 9}`, ink)];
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
export function panel(pieces, fill = PAPER.white) {
  const inside = stack([space(11), ...pieces, space(9)]);
  return { height: inside.height, draw: (y) => [box({ x: IN, y, w: IN_W, h: inside.height }, fill), ...inside.draw(y)] };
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

/** Sentences that stand one beside the other: a dot before each. */
export function bullets(says, where) {
  const place = { x: PANEL.x + 20, room: PANEL.room - 20 };
  return stack(says.map((each) => {
    const words = prose(each, where, place);
    return { height: words.height, draw: (y) => [`<circle cx="${PANEL.x + 6}" cy="${round(y + 13)}" r="4" fill="${PAPER.quiet}"/>`, ...words.draw(y)] };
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
/**
 * One row per capability, with the badge of its status, and under an open one
 * what it still misses; `tip` is what the row says of itself to a reader who
 * points at it.
 */
export function capabilityRows(capabilities, tip) {
  const place = { x: IN + CAPABILITY_X, room: IN_W - CAPABILITY_X };
  return stack(capabilities.map((cap) => {
    const missing = whatIsMissing(cap);
    const says = stack([
      prose(cap.title, cap.id, { ...place, fill: PAPER.title }),
      ...(missing ? [prose(missing, cap.id, { ...place, fill: PAPER.quiet }), space(6)] : []),
    ]);
    return {
      height: says.height + 6,
      draw: (y) => [`<g id="cap-${esc(cap.id)}"><title>${esc(tip(cap))}</title>`, badge(cap.status, IN + 1, y + 19), ...says.draw(y), "</g>"],
    };
  }));
}

const END_W = 112;
/** What passes between two sides: each side in its box, an arrow per message under the name of what it carries. */
export function exchange([left, right], messages, where) {
  const height = messages.length * 42 + 22;
  const [x1, x2] = [IN + END_W + 8, RIGHT - END_W - 8];
  const side = (x, y, { name, ink }) => [
    box({ x, y, w: END_W, h: height }, PAPER.white, { stroke: ink, strokeWidth: 2 }),
    say(x + END_W / 2, y + height / 2 + 8, "brick-name", fit(name, "brick-name", END_W - 16, where), { fill: ink, anchor: "middle" }),
  ];
  return {
    height,
    draw: (y) => [
      ...side(IN, y, left),
      ...side(RIGHT - END_W, y, right),
      ...messages.flatMap(({ from, carries }, i) => {
        const at = y + 42 + i * 42;
        const [start, end, ink] = from === left.name ? [x1, x2, left.ink] : [x2, x1, right.ink];
        return [
          say((x1 + x2) / 2, at - 13, "label", fit(carries, "label", x2 - x1, where), { fill: PAPER.title, anchor: "middle" }),
          ...arrow(start, end, at, ink),
        ];
      }),
    ],
  };
}

const LINK = 30;
/** Boxes in a row, each leading to the one after it, and what sends the work back from the last but one to the first. */
export function chain(names, back, where) {
  const w = (IN_W - LINK * (names.length - 1)) / names.length;
  const texts = names.map((name) => wrap(name, "legend", w - 20, where));
  const tall = Math.max(...texts.map((lines) => lines.length)) * LINE + 22;
  const centre = (i) => IN + i * (w + LINK) + w / 2;
  const [from, to] = [centre(names.length - 2), centre(0)];
  const words = prose(back, where, { x: to + 18, room: RIGHT - to - 18 });
  return {
    height: tall + 26 + words.height,
    draw(y) {
      const foot = y + tall;
      return [
        ...names.flatMap((_, i) => {
          const x = centre(i) - w / 2;
          const first = y + tall / 2 - (texts[i].length * LINE) / 2 + 20;
          return [
            box({ x, y, w, h: tall }, PAPER.white, { stroke: PAPER.rule }),
            ...texts[i].map((each, k) => say(centre(i), first + k * LINE, "legend", each, { fill: PAPER.title, anchor: "middle" })),
            ...(i > 0 ? arrow(x - LINK + 4, x - 4, y + tall / 2, PAPER.quiet) : []),
          ];
        }),
        line(`M${round(from)} ${round(foot + 4)}V${round(foot + 18)}H${round(to)}V${round(foot + 6)}`, PAPER.gap),
        line(`M${round(to - 8)} ${round(foot + 13)}L${round(to)} ${round(foot + 4)}L${round(to + 8)} ${round(foot + 13)}`, PAPER.gap),
        ...words.draw(foot + 24),
      ];
    },
  };
}

/** The strip at the foot of a card: what stops it. */
export function stops(what, where) {
  const word = "Stops if";
  const x = IN + 56 + measure(word, "legend");
  const says = prose(what, where, { x, room: RIGHT - 14 - x });
  const height = says.height + 18;
  return {
    height,
    draw(y) {
      const [cx, cy] = [IN + 24, y + 22];
      return [
        box({ x: IN, y, w: IN_W, h: height }, PAPER.gapWash),
        `<path d="M${cx - 5} ${cy - 12}H${cx + 5}L${cx + 12} ${cy - 5}V${cy + 5}L${cx + 5} ${cy + 12}H${cx - 5}L${cx - 12} ${cy + 5}V${cy - 5}Z" fill="${PAPER.gap}"/>`,
        line(`M${cx - 5} ${cy}H${cx + 5}`, PAPER.white),
        say(IN + 48, y + 29, "legend", word, { fill: PAPER.gap }),
        ...says.draw(y + 10),
      ];
    },
  };
}

/**
 * A card: its number on the axis (none: the card stands beside it), its tag,
 * its title and its pieces. `tag` is a text, or the badge word of a coverage
 * with `status`; `aside` stands at the right of the tag.
 */
export function card({ id, label, number, tag, status, aside, title, ink, sheet = PAPER.sheet, pieces }) {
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
  const tagged = (y) => (status === undefined
    ? say(IN + 2, y + 42, "badge", fit(tag, "badge", IN_W, id), { fill: ink })
    : badge(status, IN + 2, y + 42));
  return {
    height,
    numbered: number !== undefined,
    draw: (y) => [
      `<g id="${esc(id)}"${status === undefined ? "" : ` data-status="${status}"`} role="group" aria-label="${esc(label)}">`,
      `<title>${esc(label)}</title>`,
      box({ x: CARD + 3, y: y + 7, w: CARD_W, h: height }, PAPER.shadow, { r: 22 }),
      box({ x: CARD, y, w: CARD_W, h: height }, sheet, { r: 22, stroke: PAPER.hair }),
      ...mark(y),
      tagged(y),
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

/** Text laid across the foot of the view: a title, then its pieces. */
export function closing(title, pieces) {
  return stack([
    { height: 50, draw: (y) => [say(LEFT, y + 30, "brick-name", fit(title, "brick-name", ACROSS, "closing"))] },
    ...pieces,
  ]);
}
export const FLUSH = { x: LEFT, room: ACROSS };

/** The opening of a view: the kicker, the question it answers, the accent rule, what it says, and its legend. */
function opening(kicker, title, lead, legend) {
  const { kicker_y: kickerY, title_y: titleY, title_line: titleLine, rule_gap: ruleGap, rule_end: ruleEnd, rule_width: ruleWidth, dot_x: dotX, dot_r: dotR } = LOCKUP;
  const titles = wrap(title, "diagram-title", ACROSS, "title");
  const ruleY = titleY + titleLine * (titles.length - 1) + ruleGap;
  const lines = wrap(lead, "brick-text", ACROSS, "lead");
  const under = ruleY + 42 + LEAD * lines.length;
  const column = LEFT + 1 + Math.max(0, ...legend.map(([word]) => badgeWidth(word))) + 14;
  return {
    height: under + legend.length * 32 + 14,
    draw: () => [
      say(LEFT, kickerY, "label", fit(kicker, "label", ACROSS, "kicker"), { fill: PAPER.quiet }),
      ...titles.map((each, i) => say(LEFT, titleY + i * titleLine, "diagram-title", each)),
      `<path d="M${LEFT} ${ruleY}H${ruleEnd}" fill="none" stroke="${PAPER.accent}" stroke-width="${ruleWidth}"/>`,
      `<circle cx="${dotX}" cy="${ruleY}" r="${dotR}" fill="${PAPER.accent}"/>`,
      ...lines.map((each, i) => say(LEFT, ruleY + 42 + i * LEAD, "brick-text", each, { fill: PAPER.text })),
      ...legend.flatMap(([word, means], i) => [
        badge(word, LEFT + 1, under + 12 + i * 32),
        say(column, under + 12 + i * 32, "brick-text", fit(means, "brick-text", WIDTH - LEFT - column, "legend"), { fill: PAPER.text }),
      ]),
    ],
  };
}

/**
 * The document of a view: its opening, then its parts from top to bottom (cards,
 * headings, a closing), over the axis that joins the numbered cards.
 */
export function cardView({ kicker, title, lead, legend = [], desc, from, parts }) {
  const head = opening(kicker, title, lead, legend);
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
