/**
 * banner-kit.mjs — the frame of the banner of README.md, the one view read on
 * a computer: a claim, then its steps from left to right, one card each.
 *
 * architect-os, ai-architect-mcp-spec and ai-architect-mcp-codebase open on a
 * banner of this same frame, so that the three pages read as one family. No
 * repository reads another: each states the frame in its own source, and its
 * tests hold the numbers. The two others are architect-os
 * features/support/banner-kit.ts and ai-architect-mcp-codebase
 * scripts/diagram_frame.py; a change here is made in the three.
 *
 * Why these numbers, measured in Chrome on the three pages on 30 December 2026:
 * - 838 wide: the column of a README in windows of 1280, 1440 and 1920 px, so
 *   one unit is one pixel. GitHub shrinks a wider picture and never enlarges a
 *   narrower one.
 * - 340 high: in a window of 720 px, a reader who has scrolled to the title
 *   still has it, the banner and two lines of text after it. The bar of the
 *   README takes 49 px, and the banner that starts lowest, 259 px under the top
 *   of the title, is architect-os's: 49 + 259 + 340 + 16 + 2 × 24 = 712.
 * - 16 for the smallest text: the size of the text of the README around it.
 */

import { PAPER, esc, fit, round, say, svgDocument, wrap } from "./svg-kit.mjs";

/** The frame, and how it is read back (figure-check.mjs): the pixels it is shown on and the smallest text it may hold there. */
export const BANNER = {
  width: 838, height: 340, screen: 838, floor: 16, on: "in the column of a README",
  type: {
    "diagram-title": { family: "serif", size: 38, bold: true },
    "section-title": { family: "serif", size: 20, bold: true },
    "brick-name": { family: "serif", size: 16, bold: true },
    "brick-text": { family: "sans", size: 16, bold: false },
    badge: { family: "mono", size: 16, bold: true },
    legend: { family: "sans", size: 16, bold: true },
    label: { family: "mono", size: 16, bold: false },
  },
};
const LEFT = 21;
const RULE = 94;
/** The cards: where they start, their height, what stands between two of them, and the room around what they hold. */
const TOP = 112;
const CARD = 206;
const BETWEEN = 20;
const PAD = 14;
/** From one line to the next, and what is left under a title or a paragraph. */
const TITLE_LINE = 24;
const LINE = 22;
const AFTER = 4;

const write = (x, y, role, content, options) => say(x, y, role, content, { ...options, type: BANNER.type });
const box = (x, y, width, paint) => `<rect x="${round(x)}" y="${y}" width="${round(width)}" height="${CARD}" rx="14" ${paint}/>`;

/** What a card says from its first title to its last line; refused, by its name, when it runs past the card. */
function inside({ id, title, says }, x, room) {
  const marks = [];
  let y = TOP + 70;
  for (const [role, words, step, fill] of [["section-title", title, TITLE_LINE, PAPER.title], ...says.map(({ role, words }) => [role, words, LINE, role === "legend" ? PAPER.title : PAPER.text])]) {
    for (const line of wrap(words, role, room, id, BANNER.type)) {
      marks.push(write(x, y, role, line, { fill }));
      y += step;
    }
    y += AFTER;
  }
  const [end, foot] = [y - AFTER - LINE, TOP + CARD - PAD];
  if (end > foot) throw new Error(`LAYOUT_CARD_OVERFLOW: ${id}: its last line stands at ${end}, ${foot} at most`);
  return marks;
}

/** The arrow from the card on the left of `x` to the one that starts there. */
const arrow = (x) => {
  const [tail, tip, middle] = [round(x - 13), round(x - 6), TOP + CARD / 2];
  return `<path d="M${tail} ${middle - 7}L${tip} ${middle}L${tail} ${middle + 7}" fill="none" stroke="${PAPER.quiet}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
};

function card(given, index, width) {
  const { id, label, tag, ink, sheet } = given;
  const x = LEFT + index * (width + BETWEEN);
  return [
    ...(index > 0 ? [arrow(x)] : []),
    `<g id="${esc(id)}" role="group" aria-label="${esc(label)}">`,
    `<title>${esc(label)}</title>`,
    `<rect x="${round(x + 2)}" y="${TOP + 5}" width="${round(width)}" height="${CARD}" rx="14" fill="${PAPER.shadow}"/>`,
    box(x, TOP, width, `fill="${sheet}" stroke="${PAPER.hair}" stroke-width="1.5"`),
    `<circle cx="${round(x + PAD + 17)}" cy="${TOP + 28}" r="17" fill="${PAPER.sheet}" stroke="${ink}" stroke-width="2.5"/>`,
    write(x + PAD + 17, TOP + 33, "brick-name", String(index + 1), { fill: ink, anchor: "middle" }),
    write(x + PAD + 44, TOP + 34, "badge", fit(tag, "badge", width - 2 * PAD - 44, id, BANNER.type), { fill: ink }),
    ...inside(given, x + PAD, width - 2 * PAD),
    "</g>",
  ];
}

/** The document of the banner: its claim on one line, then its cards side by side, all as wide. */
export function bannerView({ kicker, title, desc, from, cards }) {
  const across = BANNER.width - 2 * LEFT;
  const width = (across - BETWEEN * (cards.length - 1)) / cards.length;
  return svgDocument({
    width: BANNER.width, height: BANNER.height, title, desc, from, type: BANNER.type,
    body: [
      write(LEFT, 34, "label", fit(kicker, "label", across, "kicker", BANNER.type), { fill: PAPER.quiet }),
      write(LEFT, 76, "diagram-title", fit(title, "diagram-title", across, "title", BANNER.type)),
      `<path d="M${LEFT} ${RULE}H139" fill="none" stroke="${PAPER.accent}" stroke-width="3"/>`,
      `<circle cx="146" cy="${RULE}" r="4" fill="${PAPER.accent}"/>`,
      ...cards.flatMap((each, index) => card(each, index, width)),
    ],
  });
}
