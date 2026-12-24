/**
 * structure-model.mjs — the reading of docs/diagrams/spec-structure.json: the
 * layers of Spec's packages and the steps of a run. The file states the words;
 * the code states the facts, and this module refuses a file the code
 * contradicts. The packages are exactly those under packages/, each dependency
 * is read from its package.json and points to a lower layer, each step names
 * the files it is read from with what they hold, the kinds of action are those
 * of NextActionSchema, the proved programs are those of the list the file names, and
 * an example quotes a file of the repository.
 */

import { checkExample } from "./slice-model.mjs";

export const STRUCTURE_PATH = "docs/diagrams/spec-structure.json";
export const ACTIONS_PATH = "packages/orchestration/src/types/actions.ts";
/** Who acts in a run, and the two sides something passes between. */
const ACTORS = ["Host", "Spec", "You"];
const SIDES = ["Host", "Spec"];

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

/** The layer of each package, counted from 1 at the top. */
export function packageLayers(architecture) {
  return new Map(architecture.layers.flatMap((layer, index) => layer.packages.map((box) => [box.package, index + 1])));
}

/** The steps of a run in one list: the parts only group them. */
export const runSteps = (run) => run.parts.flatMap((part) => part.steps);

/** The kinds a host receives: the literals of the schemas NextActionSchema unites. */
export function nextActionKinds(source) {
  const kinds = new Map([...source.matchAll(/export const (\w+ActionSchema) = z[\s\S]*?kind: z\.literal\("(\w+)"\)/g)].map(([, schema, kind]) => [schema, kind]));
  const union = /export const NextActionSchema = z\.discriminatedUnion\("kind", \[([^\]]*)\]/.exec(source)?.[1] ?? "";
  return [...union.matchAll(/\w+/g)].map(([schema]) => kinds.get(schema));
}

function checkLayers(architecture, repo, errors) {
  const packages = workspacePackages(repo);
  const layers = packageLayers(architecture);
  const drawn = architecture.layers.flatMap((layer) => layer.packages.map((box) => box.package));
  drawn.forEach((name, index) => {
    if (drawn.indexOf(name) !== index) errors.push({ code: "STRUCTURE_PACKAGE_TWICE", where: name });
    if (!packages.has(name)) errors.push({ code: "STRUCTURE_PACKAGE_UNKNOWN", where: name });
  });
  for (const [folder, dependencies] of packages) {
    if (!layers.has(folder)) errors.push({ code: "STRUCTURE_PACKAGE_MISSING", where: folder });
    for (const dependency of dependencies) {
      if (layers.get(dependency) <= layers.get(folder)) errors.push({ code: "STRUCTURE_DEPENDENCY_UPWARD", where: `${folder} uses ${dependency}` });
    }
  }
  for (const { draft } of architecture.layers) if (draft) checkCode(draft, repo, errors);
}

/** A file the repository holds, with the words it must hold for the picture to be true. */
export function checkCode({ path, symbol }, repo, errors) {
  const text = repo.read(path);
  if (text === undefined) errors.push({ code: "STRUCTURE_PATH_MISSING", where: path });
  else if (!symbol || !text.includes(symbol)) errors.push({ code: "STRUCTURE_SYMBOL_ABSENT", where: `${path}:${symbol}` });
}

/** A list the picture draws must hold the names the code holds, all of them, in any order. */
export function checkNames(drawn, held, { code, where }, errors) {
  const [said, read] = [drawn, held].map((list) => [...list].sort().join(", "));
  if (said !== read || held.length === 0) errors.push({ code, where: `${where}: ${said} is not ${read}` });
}

/** The proved programs drawn beside the layers are those of the list `path`: one row for each, its name before a tab. */
function checkProofs({ proofs }, repo, errors) {
  const held = (repo.read(proofs.path) ?? "").split("\n").filter(Boolean).map((row) => row.split("\t")[0]);
  checkNames(proofs.groups.flatMap(({ programs }) => programs.map(([name]) => name)), held, { code: "STRUCTURE_PROOFS_DIFFER", where: proofs.path }, errors);
}

function checkStep(step, repo, errors) {
  if (!ACTORS.includes(step.by)) errors.push({ code: "STRUCTURE_BAD_ACTOR", where: `${step.title}: ${step.by}` });
  for (const { from } of step.exchange ?? []) if (!SIDES.includes(from)) errors.push({ code: "STRUCTURE_BAD_ACTOR", where: `${step.title}: ${from}` });
  if (!step.code?.length) errors.push({ code: "STRUCTURE_STEP_WITHOUT_CODE", where: step.title });
  for (const entry of step.code ?? []) checkCode(entry, repo, errors);
  if (step.example) checkExample(step.example, `${step.title}.example`, repo, errors);
  if (step.actions) checkNames(step.actions.map(([kind]) => kind), nextActionKinds(repo.read(ACTIONS_PATH) ?? ""), { code: "STRUCTURE_ACTIONS_DIFFER", where: ACTIONS_PATH }, errors);
}

/** The reasons the structure does not match the repository; none when it does. */
export function validateStructure(structure, repo) {
  const errors = [];
  checkLayers(structure.architecture, repo, errors);
  checkProofs(structure.architecture, repo, errors);
  for (const step of runSteps(structure.run)) checkStep(step, repo, errors);
  return errors;
}
