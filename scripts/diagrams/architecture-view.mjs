/**
 * architecture-view.mjs — docs/diagrams/spec-architecture.svg, from
 * docs/diagrams/spec-structure.json and each package.json: one card per layer,
 * its packages and what each may use, with the number of the layer it is in,
 * and where one draft of a section passes on its way down; then the programs
 * whose decisions are proved.
 */

import { PANEL, card, cardView, listed, panel, prose, space, terms } from "./card-kit.mjs";
import { PAPER } from "./svg-kit.mjs";
import { STRUCTURE_PATH, packageLayers, workspacePackages } from "./structure-model.mjs";

/** The packages `name` uses, each with its layer, the nearest layer first. */
function uses(name, packages, layers) {
  const used = [...packages.get(name)].sort((a, b) => layers.get(a) - layers.get(b));
  return used.length === 0 ? ["no other package"] : used.map((each) => `${each} (${layers.get(each)})`);
}

function packagePanel(box, packages, layers) {
  return panel([
    prose(box.package, box.package, { ...PANEL, role: "brick-name", fill: PAPER.title }), space(2),
    prose(box.says, box.package, PANEL), space(4),
    terms([["May use", listed(uses(box.package, packages, layers))]], box.package, PANEL),
  ]);
}

function layerCard(layer, number, packages, layers) {
  return card({
    id: `layer-${number}`, label: `Layer ${number}, ${layer.title}: ${layer.packages.map((box) => box.package).join(", ")}`,
    number, tag: `LAYER ${number}`, title: layer.title, ink: PAPER.provider,
    pieces: [
      ...layer.packages.flatMap((box, index) => [...(index > 0 ? [space(12)] : []), packagePanel(box, packages, layers)]),
      ...(layer.draft ? [space(12), panel([terms([["A draft", layer.draft.says]], layer.title, { ...PANEL, fill: PAPER.accentInk })], PAPER.accentWash)] : []),
    ],
  });
}

/** The proved programs beside the layers, by who reads their tables. */
function proofsCard({ title, says, groups }) {
  return card({
    id: "proofs", label: `${title}: ${groups.flatMap(({ programs }) => programs.map(([name]) => name)).join(", ")}`,
    tag: "BESIDE THE LAYERS", title, ink: PAPER.quiet, sheet: PAPER.chip,
    pieces: [prose(says, title), ...groups.flatMap((group) => [space(14), panel([
      prose(group.title, title, { ...PANEL, role: "legend", fill: PAPER.title }), space(2),
      terms(group.programs, group.title, { ...PANEL, role: "label" }),
    ])])],
  });
}

export function architectureDescription({ architecture }, repo) {
  const packages = workspacePackages(repo);
  const layers = packageLayers(architecture);
  const said = architecture.layers.map((layer, index) => {
    const each = layer.packages.map((box) => `${box.package} may use ${uses(box.package, packages, layers).join(", ")}`);
    return `Layer ${index + 1}, ${layer.title}: ${each.join("; ")}.${layer.draft ? ` A draft: ${layer.draft.says}` : ""}`;
  });
  const { proofs } = architecture;
  const proved = proofs.groups.map((group) => `${group.title}: ${group.programs.map(([name, decides]) => `${name}, ${decides}`).join("; ")}.`);
  return `${architecture.title} ${architecture.lead} ${said.join(" ")} ${proofs.title}: ${proofs.says} ${proved.join(" ")}`;
}

export function renderArchitecture(structure, repo) {
  const { architecture } = structure;
  const packages = workspacePackages(repo);
  const layers = packageLayers(architecture);
  return cardView({
    kicker: "AI-ARCHITECT-MCP-SPEC · THE PACKAGES", title: architecture.title, lead: architecture.lead,
    desc: architectureDescription(structure, repo), from: STRUCTURE_PATH,
    parts: [...architecture.layers.map((layer, index) => layerCard(layer, index + 1, packages, layers)), proofsCard(architecture.proofs)],
  });
}
