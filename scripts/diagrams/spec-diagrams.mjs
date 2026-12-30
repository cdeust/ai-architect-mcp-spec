#!/usr/bin/env node
/**
 * spec-diagrams.mjs — render the views of docs/diagrams/spec-hero.json,
 * spec-slice.json, spec-structure.json and spec-change.json.
 *
 *   node scripts/diagrams/spec-diagrams.mjs           # check: exit 1 when a view differs from the file
 *   node scripts/diagrams/spec-diagrams.mjs --write   # rewrite the views (`pnpm diagrams`)
 *
 * Exit 2 when a source or a shared file is refused, a source is not JSON, a
 * text does not fit its place or a reader would see marks run into each other
 * (figure-check.mjs; each reason printed), or the arguments are not
 * one of the two forms above. The views are
 * docs/diagrams/spec-hero.svg, docs/diagrams/spec-delivery-flow.svg,
 * docs/diagrams/spec-architecture.svg, docs/diagrams/spec-run.svg,
 * docs/diagrams/spec-change.svg and the generated blocks of README.md and of
 * the pages of docs/ (doc-block.mjs); none is edited by hand.
 * docs/diagrams/three-repositories.svg is architect-os's, copied with
 * its digest.
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { validateSlice } from "./slice-model.mjs";
import { renderFlow } from "./flow-view.mjs";
import { BANNER } from "./banner-kit.mjs";
import { HERO_PATH, renderHero, validateHero } from "./hero-view.mjs";
import { renderPages } from "./doc-block.mjs";
import { checkDigests } from "./shared-data.mjs";
import { STRUCTURE_PATH, validateStructure } from "./structure-model.mjs";
import { renderArchitecture } from "./architecture-view.mjs";
import { renderRun } from "./run-view.mjs";
import { figureDefects } from "./figure-check.mjs";
import { withFacts } from "./code-facts.mjs";
import { CHANGE_PATH, validateChange } from "./change-model.mjs";
import { renderChange } from "./change-view.mjs";

export const HERO_VIEW_PATH = "docs/diagrams/spec-hero.svg";
export const SLICE_PATH = "docs/diagrams/spec-slice.json";
export const FLOW_PATH = "docs/diagrams/spec-delivery-flow.svg";
export const ARCHITECTURE_PATH = "docs/diagrams/spec-architecture.svg";
export const RUN_PATH = "docs/diagrams/spec-run.svg";
export const CHANGE_VIEW_PATH = "docs/diagrams/spec-change.svg";

/** A reader of the repository at `root`: the text of a file (read once), or undefined; the files under a directory. */
export function fileRepo(root, readDirectory = readdirSync, inspectLink = statSync) {
  const texts = new Map();
  const lists = new Map();
  return {
    read(path) {
      if (!texts.has(path)) {
        const file = join(root, path);
        texts.set(path, existsSync(file) ? readFileSync(file, "utf8") : undefined);
      }
      return texts.get(path);
    },
    list(dir) {
      if (!lists.has(dir)) {
        const files = [];
        // Recursive readdir materializes pnpm's dependency trees, including
        // workspace junctions. Apply the same parent-path filter before
        // enumeration, and retain source directory aliases outside them.
        function visit(folder, linked = false) {
          if (folder.includes("node_modules")) return;
          if (linked) {
            // A dangling alias has no witnesses. Only classify the lookup:
            // permission failures and directory read errors must propagate.
            let target;
            try { target = inspectLink(folder); }
            catch (error) {
              if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
              throw error;
            }
            if (!target.isDirectory()) return;
          }
          for (const entry of readDirectory(folder, { withFileTypes: true })) {
            const path = join(folder, entry.name);
            if (entry.isFile()) files.push(relative(root, path).split(sep).join("/"));
            else if (entry.isDirectory()) visit(path);
            else if (entry.isSymbolicLink()) visit(path, true);
          }
        }
        const base = join(root, dir);
        if (existsSync(base)) visit(base);
        lists.set(dir, files.sort());
      }
      return lists.get(dir);
    },
  };
}

/** The views the slice and the shared picture give, or the reasons they are refused. */
export function generate(repo) {
  const shared = checkDigests(repo);
  if (shared.length > 0) return { errors: shared, views: new Map() };
  const sources = [HERO_PATH, SLICE_PATH, STRUCTURE_PATH, CHANGE_PATH].map((path) => parsed(repo, path));
  const refused = sources.flatMap((source) => source.errors);
  if (refused.length > 0) return { errors: refused, views: new Map() };
  const [hero, slice, structure, change] = sources.map((source) => source.value);
  const errors = [...validateHero(hero, repo), ...validateSlice(slice, repo), ...validateStructure(structure, repo), ...validateChange(change, repo)];
  if (errors.length > 0) return { errors, views: new Map() };
  const views = new Map([
    [HERO_VIEW_PATH, renderHero(hero)],
    [FLOW_PATH, renderFlow(slice)],
    [ARCHITECTURE_PATH, renderArchitecture(structure, repo)],
    [RUN_PATH, renderRun(structure)],
    [CHANGE_VIEW_PATH, renderChange(change)],
    ...renderPages({ hero, slice, structure, change }, repo),
  ]);
  const defects = [...views].filter(([path]) => path.endsWith(".svg"))
    .flatMap(([path, svg]) => (path === HERO_VIEW_PATH ? figureDefects(svg, BANNER) : figureDefects(svg)).map((defect) => ({ code: "FIGURE_DEFECT", where: `${path}: ${defect}` })));
  return defects.length > 0 ? { errors: defects, views: new Map() } : { errors, views };
}

/** A source read as JSON with the numbers of the code in place, and the reasons it cannot be. */
function parsed(repo, path) {
  const text = repo.read(path);
  if (text === undefined) return { errors: [{ code: "SOURCE_MISSING", where: path }] };
  try {
    const source = JSON.parse(text);
    if (source === null || typeof source !== "object" || Array.isArray(source)) return { errors: [{ code: "SOURCE_NOT_OBJECT", where: path }] };
    return withFacts(source, repo);
  }
  catch (error) {
    if (error instanceof SyntaxError) return { errors: [{ code: "SOURCE_NOT_JSON", where: path }] };
    throw error;
  }
}

/** The views whose committed bytes differ from what the slice gives. */
export function staleViews(repo, views) {
  return [...views].filter(([path, content]) => repo.read(path) !== content).map(([path]) => path);
}

/**
 * The command: check (exit 0 or 1) or `--write`; exit 2 when the slice is
 * refused. `write(path, content)` and `log(line)` are the only effects.
 */
export function main(argv, repo, write, log) {
  const writing = argv.length === 1 && argv[0] === "--write";
  if (argv.length > 0 && !writing) {
    log("USAGE: node scripts/diagrams/spec-diagrams.mjs [--write]");
    return 2;
  }
  let generated;
  try { generated = generate(repo); }
  catch (error) {
    // A text that does not fit its place, a page without its blocks, a shared picture that says nothing: named refusals, not crashes.
    const named = /^(LAYOUT_[A-Z_]+|PAGE_BLOCK_MISSING|SHARED_VIEW_WITHOUT_DESCRIPTION): /.exec(error?.message ?? "");
    if (named === null) throw error;
    log(error.message);
    return 2;
  }
  const { errors, views } = generated;
  if (errors.length > 0) {
    for (const error of errors) log(`${error.code} ${error.where}`);
    return 2;
  }
  if (writing) {
    for (const [path, content] of views) write(path, content);
    return 0;
  }
  const stale = staleViews(repo, views);
  for (const path of stale) log(`VIEW_STALE ${path}: run \`pnpm diagrams\``);
  return stale.length > 0 ? 1 : 0;
}

/** Whether the module runs as the command (`node spec-diagrams.mjs`), not imported. */
export function isEntry(argv1, moduleUrl) {
  if (typeof argv1 !== "string") return false;
  // Node canonicalizes the module URL, but keeps aliases in argv[1] (including
  // the macOS /var -> /private/var alias for temporary worktrees).
  try { return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl)); }
  catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
}

// Stryker disable next-line ConditionalExpression: equivalent: imported by its test, the command would only check views the test itself proves current, and set exit code 0
if (isEntry(process.argv[1], import.meta.url)) {
  const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const write = (path, content) => writeFileSync(join(root, path), content);
  process.exitCode = main(process.argv.slice(2), fileRepo(root), write, (line) => console.error(line));
}
