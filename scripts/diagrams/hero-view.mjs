/**
 * hero-view.mjs — docs/diagrams/spec-hero.svg, the one picture of README.md,
 * from docs/diagrams/spec-hero.json: a specification whose requirements
 * disagree, and what the verifier says of it. The file quotes the example and
 * the finding from README.md, word for word (checkExample), and
 * scripts/portable-distribution.test.mjs holds README.md to what the packaged
 * verifier answers.
 */

import { PANEL, card, cardView, panel, prose, terms } from "./card-kit.mjs";
import { checkExample } from "./slice-model.mjs";
import { PAPER } from "./svg-kit.mjs";

export const HERO_PATH = "docs/diagrams/spec-hero.json";
const INK = { You: PAPER.accentInk, Spec: PAPER.provider };

/** The reasons the picture is refused: a step by nobody it knows, or words README.md does not hold beside the pictures, whose descriptions repeat them. */
export function validateHero(hero, repo) {
  const errors = [];
  const told = { read: (path) => repo.read(path)?.replace(/^!\[.*$/gm, "") };
  hero.steps.forEach(({ by, example }, index) => {
    if (!Object.hasOwn(INK, by)) errors.push({ code: "HERO_BAD_ACTOR", where: `steps[${index}]: ${by}` });
    if (example) checkExample(example, `steps[${index}].example`, told, errors);
  });
  return errors;
}

/** The words of a sentence, a number kept with the word it counts: no line ends between "15" and "minutes". */
const wordsOf = (says) => says.split(/(?<!\d) /);
/** The words an example quotes, each beside the id it bears. */
const quoted = ({ says }, where) => panel([terms(says.map(([id, words]) => [id, wordsOf(words)]), where, PANEL)]);

function stepCard({ by, tag, title, says, example }, number) {
  return card({
    id: `hero-${number}`, label: `Step ${number}: ${title}`, number, tag, title, ink: INK[by],
    pieces: [...(says ? [prose(says, title)] : []), ...(example ? [quoted(example, title)] : [])],
  });
}

export const heroDescription = ({ title, steps }) => `${title} ${steps.map(({ title: step, says, example }) =>
  `${step}: ${[...(says ? [says] : []), ...(example ? example.says.map((row) => row.join(" ")) : [])].join(" ")}`).join(" ")}`;

export function renderHero(hero) {
  return cardView({
    kicker: "AI-ARCHITECT-MCP-SPEC · AN EXAMPLE", title: hero.title, lead: hero.lead,
    desc: heroDescription(hero), from: HERO_PATH, parts: hero.steps.map((step, index) => stepCard(step, index + 1)),
  });
}
