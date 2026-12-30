/**
 * hero-view.mjs — docs/diagrams/spec-hero.svg, the banner of README.md, from
 * docs/diagrams/spec-hero.json: a specification whose requirements disagree,
 * and what the verifier says of it. What a step quotes stands in README.md,
 * word for word, and scripts/portable-distribution.test.mjs holds README.md to
 * what the packaged verifier answers. The frame is the one the banners of the
 * three repositories share (banner-kit.mjs).
 */

import { bannerView } from "./banner-kit.mjs";
import { PAPER } from "./svg-kit.mjs";

export const HERO_PATH = "docs/diagrams/spec-hero.json";
const README = "README.md";
/** Who acts at a step: the ink and the sheet of the card, and the role of the words it quotes. What Spec answers is in bold. */
const ACTOR = {
  You: { ink: PAPER.accentInk, sheet: PAPER.sheet, quoted: "brick-text" },
  Spec: { ink: PAPER.provider, sheet: PAPER.providerWash, quoted: "legend" },
};

const isText = (value) => typeof value === "string" && value.trim() !== "";

function validateStep(step, where, told, errors) {
  for (const key of ["tag", "title", ...(step?.says === undefined ? [] : ["says"])]) {
    if (!isText(step?.[key])) errors.push({ code: "HERO_MISSING_TEXT", where: `${where}.${key}` });
  }
  if (!Object.hasOwn(ACTOR, step?.by)) errors.push({ code: "HERO_BAD_ACTOR", where: `${where}: ${step?.by}` });
  // Only a field that is absent is left out: `null` is a value, and it holds no words.
  const { quotes = [] } = step ?? {};
  if (!Array.isArray(quotes) || !quotes.every(isText)) return errors.push({ code: "HERO_MISSING_TEXT", where: `${where}.quotes` });
  for (const quote of quotes) if (!told.includes(quote)) errors.push({ code: "EXAMPLE_NOT_HELD", where: `${where}.quotes: ${quote}` });
}

/**
 * The reasons the banner is refused: no title, no step, no README.md, a step
 * without its words or by nobody it knows, or a quote README.md does not hold
 * beside the pictures, whose descriptions repeat it.
 */
export function validateHero(hero, repo) {
  const errors = ["kicker", "title"].filter((key) => !isText(hero[key])).map((key) => ({ code: "HERO_MISSING_TEXT", where: key }));
  if (!Array.isArray(hero.steps) || hero.steps.length === 0) return [...errors, { code: "HERO_WITHOUT_STEPS", where: HERO_PATH }];
  const page = repo.read(README);
  if (page === undefined) return [...errors, { code: "EXAMPLE_FILE_MISSING", where: README }];
  const told = page.replace(/^!\[.*$/gm, "");
  hero.steps.forEach((step, index) => validateStep(step, `steps[${index}]`, told, errors));
  return errors;
}

/** The words of a sentence, a number kept with the word it counts: no line ends between "15" and "minutes". */
const wordsOf = (says) => says.split(/(?<!\d) /);

function stepCard({ by, tag, title, says, quotes = [] }, index) {
  const { ink, sheet, quoted } = ACTOR[by];
  return {
    id: `hero-${index + 1}`, label: `Step ${index + 1}: ${title}`, tag, title, ink, sheet,
    says: [...(says ? [{ role: "brick-text", words: says }] : []), ...quotes.map((quote) => ({ role: quoted, words: wordsOf(quote) }))],
  };
}

export const heroDescription = ({ title, steps }) => `${title} ${steps.map(({ title: step, says, quotes = [] }, index) =>
  `${index + 1}. ${step}: ${[...(says ? [says] : []), ...quotes].join(" ")}`).join(" ")}`;

export function renderHero(hero) {
  return bannerView({ kicker: hero.kicker, title: hero.title, desc: heroDescription(hero), from: HERO_PATH, cards: hero.steps.map(stepCard) });
}
