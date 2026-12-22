#!/usr/bin/env node
/**
 * spec-diagrams.mjs — render the views of docs/diagrams/spec-slice.json.
 *
 *   node scripts/diagrams/spec-diagrams.mjs           # check: exit 1 when a view differs from the file
 *   node scripts/diagrams/spec-diagrams.mjs --write   # rewrite the views (`pnpm diagrams`)
 *
 * Exit 2 when the slice, the loop or the shared files are refused, a source is
 * not JSON or a text does not fit its place (each reason printed), or the
 * arguments are not one of the two forms above. The views are
 * docs/diagrams/spec-in-the-loop.svg, docs/diagrams/spec-delivery-flow.svg,
 * docs/diagrams/spec-playbook.svg, docs/diagrams/spec-architecture.svg,
 * docs/diagrams/spec-run.svg and the spec-loop, spec-structure and spec-slice
 * blocks of README.md; none is edited by hand.
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { validateSlice } from "./slice-model.mjs";
import { renderFlow } from "./flow-view.mjs";
import { renderPlaybook } from "./playbook-view.mjs";
import { layoutDigest, renderLoop } from "./loop-view.mjs";
import { withReadmeBlocks, withStructureBlock } from "./readme-block.mjs";
import { LOOP_PATH, LOOP_VIEW_DIGEST_PATH, checkDigests, validateLoop } from "./shared-data.mjs";
import { STRUCTURE_PATH, renderArchitecture, renderRun, validateStructure } from "./structure-view.mjs";
import { PAPER } from "./svg-kit.mjs";

export const SLICE_PATH = "docs/diagrams/spec-slice.json";
export const LOOP_VIEW_PATH = "docs/diagrams/spec-in-the-loop.svg";
export const FLOW_PATH = "docs/diagrams/spec-delivery-flow.svg";
export const PLAYBOOK_PATH = "docs/diagrams/spec-playbook.svg";
export const ARCHITECTURE_PATH = "docs/diagrams/spec-architecture.svg";
export const RUN_PATH = "docs/diagrams/spec-run.svg";
export const README_PATH = "README.md";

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

/** The views the slice and the loop give, or the reasons they are refused. */
export function generate(repo) {
  const shared = checkDigests(repo);
  if (shared.length > 0) return { errors: shared, views: new Map() };
  const sources = [SLICE_PATH, LOOP_PATH, STRUCTURE_PATH].map((path) => parsed(repo, path));
  const unreadable = sources.filter((source) => source.error).map((source) => source.error);
  if (unreadable.length > 0) return { errors: unreadable, views: new Map() };
  const [slice, loop, structure] = sources.map((source) => source.value);
  const errors = [...validateLoop(loop, PAPER), ...validateSlice(slice, repo), ...validateStructure(structure, repo)];
  if (errors.length > 0) return { errors, views: new Map() };
  // The digest Codebase's drawing gives too: a drawing that drifts from it is refused, with the digest it gives.
  const pinned = `${layoutDigest(loop)}  loop-view\n`;
  if (repo.read(LOOP_VIEW_DIGEST_PATH) !== pinned) {
    return { errors: [{ code: "LOOP_VIEW_DRIFT", where: `${LOOP_VIEW_DIGEST_PATH}: the layout gives ${pinned.trim()}` }], views: new Map() };
  }
  const views = new Map([
    [LOOP_VIEW_PATH, renderLoop(loop)],
    [FLOW_PATH, renderFlow(slice)],
    [PLAYBOOK_PATH, renderPlaybook(slice)],
    [ARCHITECTURE_PATH, renderArchitecture(structure, repo)],
    [RUN_PATH, renderRun(structure)],
    [README_PATH, withStructureBlock(withReadmeBlocks(repo.read(README_PATH), slice, loop), structure, repo)],
  ]);
  return { errors, views };
}

/** A source read as JSON, or the reason it cannot be. */
function parsed(repo, path) {
  const text = repo.read(path);
  if (text === undefined) return { error: { code: "SOURCE_MISSING", where: path } };
  try { return { value: JSON.parse(text) }; }
  catch (error) {
    if (error instanceof SyntaxError) return { error: { code: "SOURCE_NOT_JSON", where: path } };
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
    // A text that does not fit its place, or a README without its blocks: named refusals, not crashes.
    const named = /^(LAYOUT_[A-Z_]+|README_BLOCK_MISSING): /.exec(error?.message ?? "");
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
