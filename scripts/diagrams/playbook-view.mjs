/**
 * playbook-view.mjs — docs/diagrams/spec-playbook.svg: one card per practice
 * of the playbook's figure 3 (p. 9) that Spec touches, in the order of the
 * file. A card says in words what the figure draws as arrows: what its practice
 * needs, and what only helps it, each with the number of its card or "outside
 * Spec". Its coverage is computed from its capabilities (practiceCoverage).
 *
 * The practices outside Spec stand in one short list; README.md gives the
 * reason and the links of each, so no arrow of the figure is dropped.
 */

import { entryPractices, practiceCoverage } from "./slice-model.mjs";
import { FLUSH, capabilityRows, card, cardView, closing, listed, prose, space, terms } from "./card-kit.mjs";
import { BADGE_STATUS, LOOK } from "./svg-kit.mjs";

const TITLE = "Which practices does Spec cover?";
const lead = (slice) => `Anthropic's AI-native SDLC playbook names ${slice.practices.length} practices and what each one needs first. These are the ones Spec serves, and through what.`;
const NOTHING = "nothing: an entry point";
const LINK_WORDS = { requires: "Needs", helps: "Helped by" };

export const pageRange = ([first, last]) => `p. ${first}–${last}`;

/** The number of the card of each practice Spec touches, by its id. */
const cardNumbers = (slice) => new Map([...practiceCoverage(slice).keys()].map((id, index) => [id, index + 1]));

/** What the figure draws into a practice, in words: "Needs" and "Helped by", each with its names and their card or "outside Spec". */
export function practiceLinks(slice, id) {
  const numbers = cardNumbers(slice);
  const titles = new Map(slice.practices.map((practice) => [practice.id, practice.title]));
  const place = (from) => (numbers.has(from) ? `card ${numbers.get(from)}` : "outside Spec");
  const rows = Object.entries(LINK_WORDS).map(([kind, word]) => [
    word, slice.edges.filter((edge) => edge.kind === kind && edge.to === id).map((edge) => `${titles.get(edge.from)} (${place(edge.from)})`),
  ]);
  if (entryPractices(slice).has(id)) rows[0][1] = [NOTHING];
  return rows.filter(([, names]) => names.length > 0);
}

function practiceCard(slice, practice, { state, ready, total }, number) {
  const capabilities = slice.capabilities.filter((cap) => cap.practice === practice.id);
  const look = LOOK.status[BADGE_STATUS[state]];
  const links = practiceLinks(slice, practice.id);
  const built = `${ready} of ${total} built`;
  return card({
    id: `practice-${practice.id}`,
    label: `${practice.title}, ${pageRange(practice.pages)}, ${state}, ${built}. ${links.map(([word, names]) => `${word} ${names.join(", ")}`).join(". ")}`,
    number, status: state, aside: `${pageRange(practice.pages)} · ${built}`, title: practice.title, ink: look.word, sheet: look.wash,
    pieces: [
      terms([["Phase", practice.column], ...links.map(([word, names]) => [word, listed(names)])], practice.id), space(14),
      capabilityRows(capabilities, (cap) => `${cap.id} · p. ${cap.page}`),
    ],
  });
}

function outsideList(slice) {
  const outside = slice.practices.filter((practice) => practice.outside !== undefined);
  return closing("Outside Spec", [
    prose("Spec does not carry these practices. README.md says why for each.", "outside", FLUSH),
    space(10),
    terms(outside.map((practice) => [practice.title, pageRange(practice.pages)]), "outside", FLUSH),
    space(20),
  ]);
}

export function playbookDescription(slice) {
  const coverage = practiceCoverage(slice);
  const count = (state) => [...coverage.values()].filter((each) => each.state === state).length;
  const touched = slice.practices.filter((practice) => coverage.has(practice.id)).map((practice) => {
    const { state, ready, total } = coverage.get(practice.id);
    return `${practice.title}, ${state}, ${ready} of ${total} built`;
  });
  return `${TITLE} Spec touches ${coverage.size} of the ${slice.practices.length} practices of the playbook's figure 3, one card each, with what it needs and what helps it: ${touched.join("; ")}. The coverage of each is computed from docs/diagrams/spec-slice.json: ${count("covered")} covered, ${count("planned")} planned, ${count("partial")} partial. The practices outside Spec stand in a list. Generated, not drawn by hand.`;
}

export function renderPlaybook(slice) {
  const coverage = practiceCoverage(slice);
  const numbers = cardNumbers(slice);
  const touched = slice.practices.filter((practice) => coverage.has(practice.id));
  return cardView({
    kicker: "AI-ARCHITECT-MCP-SPEC · THE PLAYBOOK, FIGURE 3", title: TITLE, lead: lead(slice),
    legend: [["covered", "every capability is built"], ["planned", "none is missing, one is on the roadmap"], ["partial", "a capability is missing"]],
    desc: playbookDescription(slice), from: "docs/diagrams/spec-slice.json",
    parts: [
      ...touched.map((practice) => practiceCard(slice, practice, coverage.get(practice.id), numbers.get(practice.id))),
      outsideList(slice),
    ],
  });
}
