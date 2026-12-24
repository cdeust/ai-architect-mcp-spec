/**
 * change-view.mjs — docs/diagrams/spec-change.svg, from
 * docs/diagrams/spec-change.json and the files of .github/workflows: how a
 * change of this repository gets into main. One card per step, with the jobs
 * GitHub shows for it, then the workflows that run beside the steps.
 */

import { PANEL, card, cardView, panel, prose, space, stops, terms } from "./card-kit.mjs";
import { PAPER } from "./svg-kit.mjs";
import { CHANGE_ACTORS, CHANGE_PATH, besideRows, shownName } from "./change-model.mjs";

const INK = { You: PAPER.accentInk, GitHub: PAPER.host, Claude: PAPER.provider, Robot: PAPER.host };

const rowsPanel = (rows, where) => panel([terms(rows, where, { ...PANEL, role: "label" })]);

/** The jobs of a workflow, under the name GitHub gives the workflow. */
function jobsPanel({ workflow, rows }, repo) {
  return panel([
    prose(`Workflow ${shownName(repo, workflow)}`, workflow, { ...PANEL, role: "legend", fill: PAPER.title }), space(2),
    terms(rows, workflow, { ...PANEL, role: "label" }),
  ]);
}

function stepCard(step, number, repo) {
  const { by, title, says, checks, wakes, also, requires, stop, hand, jobs = [] } = step;
  const shown = [
    checks && rowsPanel(checks, title),
    wakes && rowsPanel(wakes, title),
    also && prose(also, title),
    requires && rowsPanel(requires, title),
    stop && stops(stop, title),
    hand && panel([prose(hand, title, PANEL)], PAPER.accentWash),
    ...jobs.map((each) => jobsPanel(each, repo)),
  ].filter(Boolean);
  return card({
    id: `change-${number}`, label: `Step ${number}, ${CHANGE_ACTORS[by].toLowerCase()}: ${title}. ${says}`,
    number, tag: CHANGE_ACTORS[by], title, ink: INK[by],
    pieces: [prose(says, title), ...shown.flatMap((piece) => [space(14), piece])],
  });
}

function besideCard(change, repo) {
  return card({
    id: "beside", label: `${change.beside.title}: ${besideRows(change, repo).map(([name]) => name).join(", ")}`,
    tag: "BESIDE THE STEPS", title: change.beside.title, ink: PAPER.quiet, sheet: PAPER.chip,
    pieces: besideRows(change, repo).flatMap(([name, says], index) => [
      ...(index > 0 ? [space(8)] : []), prose(name, "beside", { role: "legend", fill: PAPER.title }), prose(says, "beside"),
    ]),
  });
}

const inWords = (rows) => rows.map(([name, says]) => `${name}, ${says}`).join("; ");

/** What a step shows, in words. */
function stepInWords({ checks, wakes, also, requires, stop, hand, jobs = [] }) {
  return [
    checks && `${inWords(checks)}.`, wakes && `${inWords(wakes)}.`, also, requires && `${inWords(requires)}.`,
    stop && `Stops if ${stop}.`, hand, ...jobs.map(({ rows }) => `Jobs: ${inWords(rows)}.`),
  ].filter(Boolean).join(" ");
}

export function changeDescription(change, repo) {
  const steps = change.steps.map((step, index) => `${index + 1}, ${CHANGE_ACTORS[step.by].toLowerCase()}, ${step.title}: ${step.says} ${stepInWords(step)}`.trimEnd());
  return `${change.title} ${change.lead} ${steps.join(" ")} ${change.beside.title}: ${inWords(besideRows(change, repo))}.`;
}

export function renderChange(change, repo) {
  return cardView({
    kicker: "AI-ARCHITECT-MCP-SPEC · A CHANGE", title: change.title, lead: change.lead,
    desc: changeDescription(change, repo), from: CHANGE_PATH,
    parts: [...change.steps.map((step, index) => stepCard(step, index + 1, repo)), besideCard(change, repo)],
  });
}
