/**
 * test-support.mjs — what the tests of the generated views share: the
 * repository as the command reads it, its sources, copies of them to break, and
 * the group of an SVG by its id. It holds no test and carries no marker.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SLICE_PATH, fileRepo } from "./spec-diagrams.mjs";
import { validateSlice } from "./slice-model.mjs";
import { ACTIONS_PATH, STRUCTURE_PATH, runSteps } from "./structure-model.mjs";
import { DIGEST_PATH, SHARED_FILES } from "./shared-data.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const REPO = fileRepo(ROOT);
export const SLICE = JSON.parse(REPO.read(SLICE_PATH));
export const STRUCTURE = JSON.parse(REPO.read(STRUCTURE_PATH));

/** What the structure views read: their file, each package manifest, and the files that ground a step, a draft or an example. */
const STRUCTURE_SOURCES = [
  STRUCTURE_PATH, ACTIONS_PATH,
  ...REPO.list("packages").filter((path) => /^packages\/[^/]+\/package\.json$/.test(path)),
  ...STRUCTURE.architecture.layers.flatMap((layer) => (layer.draft ? [layer.draft.path] : [])),
  ...runSteps(STRUCTURE.run).flatMap((step) => [...step.code.map((entry) => entry.path), ...(step.example ? [step.example.path] : [])]),
];
/** Every file the generator needs beside the slice, its evidence and the README. */
export const SOURCES = [
  DIGEST_PATH, ...SHARED_FILES.map((name) => `docs/diagrams/${name}`), ...STRUCTURE_SOURCES,
  ...SLICE.stages.map((stage) => stage.example.path),
];

export const copy = () => structuredClone(SLICE);
export const cap = (slice, id) => slice.capabilities.find((each) => each.id === id);
/** The repository with some files replaced (a string) or removed (undefined). */
export const overlay = (files) => ({ read: (path) => (path in files ? files[path] : REPO.read(path)), list: (dir) => REPO.list(dir) });
export const vitestImports = 'import { describe, it, test } from "vitest";\n';
/** The marker a test carries for the capability `id`, built so no file of these tests carries one itself. */
export const mark = (id) => ["spec-slice", id].join(": ");
export const codes = (slice, repo = REPO) => validateSlice(slice, repo).map((error) => error.code);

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
