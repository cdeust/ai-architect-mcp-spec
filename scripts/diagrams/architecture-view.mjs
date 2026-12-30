/**
 * architecture-view.mjs — docs/diagrams/spec-architecture.svg, from
 * docs/diagrams/spec-structure.json and each package.json: one card per layer,
 * its packages and what each may use, with the number of the layer it is in.
 * What each package holds, the ways to start the server and the programs whose
 * decisions are proved are under the picture, in docs/how-it-works.md
 * (doc-block.mjs).
 */

import { card, cardView, listed, prose, space } from "./card-kit.mjs";
import { PAPER } from "./svg-kit.mjs";
import { STRUCTURE_PATH, packageLayers, workspacePackages } from "./structure-model.mjs";

/** The packages `name` uses, each with its layer, the nearest layer first. */
export function uses(name, packages, layers) {
  const used = [...packages.get(name)].sort((a, b) => layers.get(a) - layers.get(b));
  return used.length === 0 ? ["no other package"] : used.map((each) => `${each} (${layers.get(each)})`);
}

function layerCard(layer, number, packages, layers) {
  return card({
    id: `layer-${number}`, label: `Layer ${number}, ${layer.title}: ${layer.packages.map((box) => box.package).join(", ")}`,
    number, tag: `LAYER ${number}`, title: layer.title, ink: PAPER.provider,
    pieces: layer.packages.flatMap(({ package: name }, index) => [
      ...(index > 0 ? [space(12)] : []), prose(name, name, { role: "legend", fill: PAPER.title }), prose(listed(uses(name, packages, layers)), name),
    ]),
  });
}

export function architectureDescription(architecture, repo) {
  const [packages, layers] = [workspacePackages(repo), packageLayers(architecture)];
  const said = architecture.layers.map((layer, index) =>
    `Layer ${index + 1}, ${layer.title}: ${layer.packages.map((box) => `${box.package} uses ${uses(box.package, packages, layers).join(", ")}`).join("; ")}.`);
  return `${architecture.title} ${architecture.short} ${said.join(" ")}`;
}

export function renderArchitecture({ architecture }, repo) {
  const [packages, layers] = [workspacePackages(repo), packageLayers(architecture)];
  return cardView({
    kicker: "AI-ARCHITECT-MCP-SPEC · THE PACKAGES", title: architecture.title, lead: architecture.short,
    desc: architectureDescription(architecture, repo), from: STRUCTURE_PATH,
    parts: architecture.layers.map((layer, index) => layerCard(layer, index + 1, packages, layers)),
  });
}
