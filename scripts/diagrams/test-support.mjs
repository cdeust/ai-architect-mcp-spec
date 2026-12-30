/**
 * test-support.mjs — what the tests of the generated views share: the
 * repository as the command reads it, its sources, copies of them to break, and
 * the group of an SVG by its id. It holds no test and carries no marker.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SLICE_PATH, fileRepo } from "./spec-diagrams.mjs";
import { validateSlice } from "./slice-model.mjs";
import { withFacts } from "./code-facts.mjs";
import { CHANGE_PATH, GATE_CHECKS_PATH, HOLDS_PATH, REQUIRED_PATH, WORKFLOWS, stepWorkflows } from "./change-model.mjs";
import { ACTIONS_PATH, STRUCTURE_PATH, runSteps, servedFiles } from "./structure-model.mjs";
import { DIGEST_PATH, SHARED_FILES } from "./shared-data.mjs";
import { HERO_PATH } from "./hero-view.mjs";
import { PAGES, beginOf, endOf } from "./doc-block.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const REPO = fileRepo(ROOT);
/** A source as it is written, its sentences still holding the names of their numbers: what a test breaks to give the generator a file. */
export const source = (path) => JSON.parse(REPO.read(path));
/** The sources as the views draw them, the numbers of the code in place. */
export const SLICE = withFacts(source(SLICE_PATH), REPO).value;
export const STRUCTURE = withFacts(source(STRUCTURE_PATH), REPO).value;
export const CHANGE = withFacts(source(CHANGE_PATH), REPO).value;
export const HERO = withFacts(source(HERO_PATH), REPO).value;
/** The committed pages the generator writes blocks into, each once. */
export const PAGE_PATHS = [...new Set(Object.values(PAGES))];
/** The files the numbers of a source are read in. */
const factFiles = (path) => Object.values(source(path).facts).flatMap((fact) => (fact.path ? [fact.path] : []));

/** What the structure views read: their file, each package manifest, every file the server runs, what starts it, and the files that ground a step, a draft or an example. */
const STRUCTURE_SOURCES = [
  STRUCTURE_PATH, ACTIONS_PATH, STRUCTURE.architecture.proofs.path, ...factFiles(STRUCTURE_PATH),
  ...REPO.list("packages").filter((path) => /^packages\/[^/]+\/package\.json$/.test(path)), ...servedFiles(REPO).keys(),
  STRUCTURE.architecture.starts.path, ...STRUCTURE.architecture.starts.profiles.flatMap(({ hosts = [] }) => hosts.map(([, manifest]) => manifest)),
  ...STRUCTURE.architecture.layers.flatMap((layer) => (layer.draft ? [layer.draft.path] : [])),
  ...runSteps(STRUCTURE.run).flatMap((step) => [...step.code.map((entry) => entry.path), ...(step.example ? [step.example.path] : [])]),
];
/** What the view of a change reads: its file, every workflow, the checks of the gate, what a merge requires, what holds it and the files that ground a step. */
const CHANGE_SOURCES = [
  CHANGE_PATH, GATE_CHECKS_PATH, REQUIRED_PATH, HOLDS_PATH, ...REPO.list(WORKFLOWS), ...factFiles(CHANGE_PATH),
  ...CHANGE.steps.flatMap((step) => [...stepWorkflows(step), ...step.code.map((entry) => entry.path)]),
  ...CHANGE.beside.code.map((entry) => entry.path),
];
/** Every file the generator needs beside the slice and its evidence. */
export const SOURCES = [
  HERO_PATH, ...PAGE_PATHS,
  DIGEST_PATH, ...SHARED_FILES.map((name) => `docs/diagrams/${name}`), ...STRUCTURE_SOURCES, ...CHANGE_SOURCES, ...factFiles(SLICE_PATH),
  ...SLICE.stages.map((stage) => stage.example.path),
];

export const copy = () => structuredClone(SLICE);
export const cap = (slice, id) => slice.capabilities.find((each) => each.id === id);
/** Where the slice holds the capability `id`, as an error names it. */
export const at = (id) => `capabilities[${SLICE.capabilities.findIndex((each) => each.id === id)}]`;
/** The repository with some files replaced (a string) or removed (undefined). */
export const overlay = (files) => ({ read: (path) => (path in files ? files[path] : REPO.read(path)), list: (dir) => REPO.list(dir) });
/** The repository with one replacement in one file, which must hold the text exactly once. */
export function replaced(path, from, to) {
  const parts = REPO.read(path).split(from);
  if (parts.length !== 2) throw new Error(`${path} holds ${parts.length - 1} times: ${from}`);
  return overlay({ [path]: parts.join(to) });
}
export const vitestImports = 'import { describe, it, test } from "vitest";\n';
/** The marker a test carries for the capability `id`, built so no file of these tests carries one itself. */
export const mark = (id) => ["spec-slice", id].join(": ");
export const codes = (slice, repo = REPO) => validateSlice(slice, repo).map((error) => error.code);

/** A generated block of a committed page, whole. */
export function blockOf(name) {
  const page = REPO.read(PAGES[name]);
  return page.slice(page.indexOf(beginOf(name)), page.indexOf(endOf(name)) + endOf(name).length);
}
/** What a numbered entry of a block says, its Markdown escapes undone: from its number and title to the next one, or to a heading. */
export function entryOf(block, number, title) {
  const plain = block.replace(/\\(.)/g, "$1");
  const start = plain.indexOf(`\n${number}. **${title}`);
  if (start === -1) return "";
  const rest = plain.slice(start + 1);
  return rest.split(/\n(?=\d+\. \*\*|#|<!--)/)[0];
}

/** The group `id` of an SVG, whole, with the groups it holds; empty when there is none. */
export function groupOf(svg, id) {
  const start = svg.indexOf(`<g id="${id}"`);
  if (start === -1) return "";
  let depth = 0;
  for (const tag of svg.slice(start).matchAll(/<(\/?)g\b[^>]*>/g)) {
    depth += tag[1] ? -1 : 1;
    if (depth === 0) return svg.slice(start, start + tag.index + tag[0].length);
  }
  return svg.slice(start);
}
/** The texts of a figure or of a part of it, entities undone. */
export const textsOf = (svg) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(([, said]) =>
  said.replace(/&(?:lt|gt|quot|#39|amp);/g, (entity) => ({ "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&amp;": "&" })[entity]));
