/**
 * structure-view.mjs — the two views of docs/diagrams/spec-structure.json:
 * the layers of Spec's packages and the exchange of a run. The file states the
 * words; the code states the facts. The packages drawn are exactly those under
 * packages/, each dependency shown is read from its package.json and must point
 * to a lower row, and each step names a file the repository holds.
 */

import { PAPER, fit, lockup, say, sheet, svgDocument, wrap } from "./svg-kit.mjs";

export const STRUCTURE_PATH = "docs/diagrams/spec-structure.json";

// The geometry of these two views, in SVG units. source: provisional layout. The
// width (1600), the margin, the content width (1464) and the line of the lead
// (184) are those of loop-view.mjs, itself laid out to the width of architect-os's
// overview. The column of words and the lanes were placed by eye and checked on a
// Chrome rendering; any text that no longer fits is refused by fit() and wrap().
const WIDTH = 1600;
const LEFT = 64;
const INNER = 1464;
const LEAD_Y = 184;
const LINE = 20;
const GAP = 24;
const RADII = [[12, 30, 10, 28], [28, 12, 34, 10], [10, 28, 12, 30]];
// The column of a step's words, then the two lanes of the run.
const WORDS = 820;
const LANE_X = [1040, 1360];
const LANE_W = 160;

/** The names of the packages the workspace holds, each with the workspace packages its package.json depends on. */
export function workspacePackages(repo) {
  const manifests = repo.list("packages").filter((path) => /^packages\/[^/]+\/package\.json$/.test(path));
  const found = manifests.map((path) => {
    const manifest = JSON.parse(repo.read(path));
    return { folder: path.split("/")[1], name: manifest.name, dependencies: Object.keys(manifest.dependencies ?? {}) };
  });
  const folders = new Map(found.map((each) => [each.name, each.folder]));
  return new Map(found.map((each) => [
    each.folder,
    each.dependencies.filter((name) => folders.has(name)).map((name) => folders.get(name)).sort(),
  ]));
}

/** The reasons the structure does not match the repository; none when it does. */
export function validateStructure(structure, repo) {
  const errors = [];
  const packages = workspacePackages(repo);
  const rows = new Map();
  structure.architecture.layers.forEach((layer, row) => {
    for (const box of layer) {
      if (rows.has(box.package)) errors.push({ code: "STRUCTURE_PACKAGE_TWICE", where: box.package });
      if (!packages.has(box.package)) errors.push({ code: "STRUCTURE_PACKAGE_UNKNOWN", where: box.package });
      rows.set(box.package, row);
    }
  });
  for (const [folder, dependencies] of packages) {
    if (!rows.has(folder)) {
      errors.push({ code: "STRUCTURE_PACKAGE_MISSING", where: folder });
      continue;
    }
    for (const dependency of dependencies) {
      if (rows.has(dependency) && rows.get(dependency) <= rows.get(folder)) {
        errors.push({ code: "STRUCTURE_DEPENDENCY_UPWARD", where: `${folder} uses ${dependency}` });
      }
    }
  }
  const lanes = structure.run.lanes;
  for (const step of structure.run.steps) {
    if (!lanes.includes(step.from) || (step.to !== undefined && (!lanes.includes(step.to) || step.to === step.from))) {
      errors.push({ code: "STRUCTURE_BAD_LANE", where: step.says });
    }
    if (repo.read(step.path) === undefined) errors.push({ code: "STRUCTURE_PATH_MISSING", where: step.path });
  }
  return errors;
}

const uses = (dependencies) => (dependencies.length > 0 ? `uses ${dependencies.join(", ")}` : "uses no workspace package");

export function architectureDescription(structure, repo) {
  const packages = workspacePackages(repo);
  const rows = structure.architecture.layers.map((layer, row) =>
    `row ${row + 1}: ${layer.map((box) => `${box.package}, ${uses(packages.get(box.package))}`).join("; ")}`);
  return `${structure.architecture.title}. ${structure.architecture.lead} From the top, ${rows.join(". ")}.`;
}

export function runDescription(structure) {
  const steps = structure.run.steps.map((step, index) =>
    `${index + 1}, ${step.from}${step.to === undefined ? "" : ` to ${step.to}`}: ${step.says}`);
  return `${structure.run.title}. ${structure.run.lead} ${steps.join(" ")}`;
}

function opening(view) {
  const body = lockup(LEFT, "AI-ARCHITECT-MCP-SPEC", view.title, INNER);
  const lead = wrap(view.lead, "brick-text", INNER, "lead");
  lead.forEach((line, i) => body.push(say(LEFT, LEAD_Y + i * LINE, "brick-text", line, { fill: PAPER.text })));
  return { body, top: LEAD_Y + lead.length * LINE + GAP };
}

export function renderArchitecture(structure, repo) {
  const packages = workspacePackages(repo);
  const view = structure.architecture;
  const { body, top: start } = opening(view);
  let top = start;
  view.layers.forEach((layer, row) => {
    const width = (INNER - GAP * (layer.length - 1)) / layer.length;
    const texts = layer.map((box) => ({
      says: wrap(box.says, "brick-text", width - 40, box.package),
      uses: wrap(uses(packages.get(box.package)), "label", width - 40, box.package),
    }));
    const height = 56 + Math.max(...texts.map((text) => text.says.length * LINE + text.uses.length * LINE)) + 16;
    layer.forEach((box, column) => {
      const x = LEFT + column * (width + GAP);
      body.push(...sheet(x, top, width, height, RADII[(row + column) % RADII.length]));
      body.push(say(x + 20, top + 32, "brick-name", fit(box.package, "brick-name", width - 40, box.package)));
      texts[column].says.forEach((line, i) => body.push(say(x + 20, top + 58 + i * LINE, "brick-text", line, { fill: PAPER.text })));
      const under = top + 58 + texts[column].says.length * LINE + 4;
      texts[column].uses.forEach((line, i) => body.push(say(x + 20, under + i * LINE, "label", line, { fill: PAPER.quiet })));
    });
    top += height + GAP;
  });
  return svgDocument({
    width: WIDTH, height: Math.ceil(top + 16), title: view.title,
    desc: architectureDescription(structure, repo), from: STRUCTURE_PATH, body,
  });
}

export function renderRun(structure) {
  const view = structure.run;
  const { body, top: start } = opening(view);
  const centre = new Map(view.lanes.map((lane, i) => [lane, LANE_X[i]]));
  const rows = view.steps.map((step) => wrap(step.says, "brick-text", WORDS, "step"));
  const heights = rows.map((lines) => lines.length * LINE + 44);
  const bottom = start + 56 + heights.reduce((sum, height) => sum + height, 0);
  view.lanes.forEach((lane, i) => {
    const x = LANE_X[i];
    body.push(...sheet(x - LANE_W / 2, start, LANE_W, 40, RADII[i]));
    body.push(say(x, start + 26, "brick-name", fit(lane, "brick-name", LANE_W - 20, "lane"), { anchor: "middle" }));
    body.push(`<line x1="${x}" y1="${start + 48}" x2="${x}" y2="${bottom}" stroke="${PAPER.hair}" stroke-width="1.5"/>`);
  });
  let top = start + 56;
  view.steps.forEach((step, index) => {
    body.push(say(LEFT, top + 18, "brick-name", String(index + 1)));
    rows[index].forEach((line, i) => body.push(say(LEFT + 48, top + 18 + i * LINE, "brick-text", line, { fill: PAPER.text })));
    body.push(say(LEFT + 48, top + 20 + rows[index].length * LINE, "label", fit(step.path, "label", WORDS, "path"), { fill: PAPER.quiet }));
    const y = top + 14;
    const from = centre.get(step.from);
    if (step.to === undefined) {
      body.push(...sheet(from - 24, y - 8, 48, 18, [6, 6, 6, 6]));
    } else {
      const to = centre.get(step.to);
      const end = to > from ? to - 8 : to + 8;
      body.push(`<circle cx="${from}" cy="${y}" r="4" fill="${PAPER.text}"/>`);
      body.push(`<line x1="${from}" y1="${y}" x2="${end}" y2="${y}" stroke="${PAPER.text}" stroke-width="1.5" marker-end="url(#a)"/>`);
    }
    top += heights[index];
  });
  return svgDocument({
    width: WIDTH, height: Math.ceil(bottom + 24), title: view.title,
    desc: runDescription(structure), from: STRUCTURE_PATH, body,
  });
}
