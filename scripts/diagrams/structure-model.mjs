/**
 * structure-model.mjs — the reading of docs/diagrams/spec-structure.json: the
 * layers of Spec's packages and the steps of a run. The file states the words;
 * the code states the facts, and this module refuses a file the code
 * contradicts. The packages are exactly those under packages/, each dependency
 * is read from its package.json and points to a lower layer, each step names
 * the lines it is read from, the kinds of action are those of
 * NextActionSchema, the stages of a run follow each other as in the code, the
 * proved programs are those of the list the file names, each way to start the
 * server is one its manifests take, what the server runs reaches nothing
 * outside but what the file names, and an example quotes a file of the
 * repository.
 */

import { posix } from "node:path";
import { checkExample } from "./slice-model.mjs";
import { checkCode, checkNames, codeOf } from "./code-line.mjs";
import { RUNNER_PATH, checkOrder } from "./run-order.mjs";

export const STRUCTURE_PATH = "docs/diagrams/spec-structure.json";
export const ACTIONS_PATH = "packages/orchestration/src/types/actions.ts";
/** Who acts in a run, and the two sides something passes between. */
const ACTORS = ["Host", "Spec", "You"];
const SIDES = ["Host", "Spec"];
/** The file a host starts: it, and every file it imports, is what the server runs. */
const SERVER = "packages/mcp-server/src/index.ts";
/** What code writes to reach a service or start a program: a call of the network, or the import of a module that makes one. */
const REACHES = /\b(?:fetch|WebSocket|EventSource)\s*\(|\b(?:from|import|require)\b[\s(]*["'](?:(?:node:)?(?:https?|http2|net|tls|dgram|child_process)["']|@modelcontextprotocol\/sdk\/client\/)/;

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

/** A draft passes a layer at a line of its code, or passes beside it: the code that takes the draft in names no package of that layer. */
function checkDraft({ draft: { passes, ...entry }, packages }, repo, errors) {
  if (passes !== false) return checkCode(entry, repo, errors);
  const code = codeOf(entry.path, repo.read(entry.path) ?? "");
  for (const { package: name } of packages) if (code === "" || code.includes(`/${name}"`)) errors.push({ code: "STRUCTURE_DRAFT_PASSES", where: `${entry.path}: ${name}` });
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
  for (const layer of architecture.layers) if (layer.draft) checkDraft(layer, repo, errors);
}

/** The proved programs drawn beside the layers are those of the list `path`: one row for each, its name before a tab. */
function checkProofs({ proofs }, repo, errors) {
  const held = (repo.read(proofs.path) ?? "").split("\n").filter(Boolean).map((row) => row.split("\t")[0]);
  checkNames(proofs.groups.flatMap(({ programs }) => programs.map(([name]) => name)), held, { code: "STRUCTURE_PROOFS_DIFFER", where: proofs.path }, errors);
}

/** The names a list of the code holds: `export const NAME = ["a", "b"] as const;`. */
const namesOf = (code, list) => [...(new RegExp(`^export const ${list} = \\[([^\\]]*)\\]`, "m").exec(code)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(([, name]) => name);
/** The set of tools a manifest asks the server for: the word after --profile, or none. */
const profileOf = (manifest) => /"--profile",\s*"([^"]+)"/.exec(manifest)?.[1];

/**
 * The ways to start the server are its profiles, each host gets the one its
 * manifest names (the first one drawn when it names none, as the server does),
 * and the tools listed of one are those the code gives it.
 */
function checkStarts({ starts: { path, code, profiles } }, repo, errors) {
  for (const entry of code) checkCode({ path, ...entry }, repo, errors);
  const held = codeOf(path, repo.read(path) ?? "");
  checkNames(profiles.map(({ profile }) => profile), namesOf(held, "PROFILES"), { code: "STRUCTURE_STARTS_DIFFER", where: path }, errors);
  for (const { profile, hosts = [], tools, list } of profiles) {
    if (tools) checkNames(tools, namesOf(held, list), { code: "STRUCTURE_TOOLS_DIFFER", where: `${path}, ${list}` }, errors);
    for (const [, manifest] of hosts) {
      const text = repo.read(manifest);
      const asked = text === undefined ? "nothing" : (profileOf(text) ?? profiles[0].profile);
      if (asked !== profile) errors.push({ code: "STRUCTURE_START_DIFFERS", where: `${manifest}: ${profile} is not ${asked}` });
    }
  }
}

/** The files of this repository a file imports: a neighbour by its path, a package by its name. */
function importsOf(path, code) {
  const names = [...code.matchAll(/\b(?:from|import)\b[\s(]*"((?:\.|@prd-gen\/)[^"]+)"/g)].map(([, name]) => name);
  return names.map((name) => {
    if (name.startsWith(".")) return posix.join(posix.dirname(path), name.replace(/\.js$/, ".ts"));
    // A part of a package has its folder beside the sources: `@prd-gen/benchmark/calibration`.
    const [, folder, part = "src"] = name.split("/");
    return `packages/${folder}/${part}/index.ts`;
  });
}

/** Every file the server runs, with its code; undefined for one the repository does not hold. */
export function servedFiles(repo) {
  const served = new Map();
  const reach = (path) => {
    const text = repo.read(path);
    if (!served.has(path)) served.set(path, text === undefined ? undefined : codeOf(path, text));
  };
  reach(SERVER);
  // A file that is reached is added to the map while it is read, so what it imports is reached too.
  for (const [path, code = ""] of served) importsOf(path, code).forEach(reach);
  return served;
}

/** The files of the server that reach a service or start a program are those the run names, none more and none less. */
function checkReach({ reaches }, repo, errors) {
  for (const entry of reaches) checkCode(entry, repo, errors);
  const served = [...servedFiles(repo)];
  for (const [path, code] of served) if (code === undefined) errors.push({ code: "STRUCTURE_PATH_MISSING", where: path });
  const reaching = served.filter(([, code]) => REACHES.test(code)).map(([path]) => path);
  checkNames(reaches.map(({ path }) => path), reaching, { code: "STRUCTURE_REACH_DIFFERS", where: SERVER }, errors);
}

function checkStep(step, repo, errors) {
  if (!step.short) errors.push({ code: "STRUCTURE_STEP_WITHOUT_SHORT", where: step.title });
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
  checkStarts(structure.architecture, repo, errors);
  for (const step of runSteps(structure.run)) checkStep(step, repo, errors);
  checkOrder(runSteps(structure.run).flatMap((step) => step.runs ?? []), repo, { code: "STRUCTURE_ORDER_DIFFERS", where: RUNNER_PATH }, errors);
  checkReach(structure.run, repo, errors);
  return errors;
}
