/**
 * REVIEW.md lets a review skip the text `pnpm diagrams` writes, because the
 * generator holds it. That is true of the blocks of PAGES, each on its page,
 * and of no other text: its list is held here to PAGES, and a mark the
 * generator does not write is refused in every Markdown file, so that no text
 * written by hand can pass for a generated one.
 */

import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PAGES, beginOf, endOf } from "./doc-block.mjs";
import { REPO, ROOT } from "./test-support.mjs";

function git(cwd, ...args) {
  const { PATH, SystemRoot } = process.env;
  return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd, encoding: "utf8", env: { PATH, SystemRoot, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
}

/** The folders .gitignore names without a glob: by their path from the root when it holds a slash, else by their name at any depth. */
function ignoredFolders(root) {
  const lines = readFileSync(join(root, ".gitignore"), "utf8").split("\n").filter((line) => line !== "" && !/[#*!]/.test(line));
  return new Set(lines.map((line) => line.replace(/\/$/, "")).map((line) => (line.includes("/") ? `/${line.replace(/^\//, "")}` : line)));
}

// The gate materializes the commit without .git. Skip dependencies and output
// as .gitignore does, keeping ordinary pages such as docs/worktrees/.
function materializedPages(root, ignored = ignoredFolders(root), dir = "") {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) return ignored.has(entry.name) || ignored.has(`/${path}`) ? [] : materializedPages(root, ignored, path);
    return entry.isFile() && entry.name.endsWith(".md") ? [path] : [];
  });
}

function markdownFiles(root = ROOT) {
  // A linked worktree has a .git file. Never consult a containing checkout.
  if (!lstatSync(join(root, ".git"), { throwIfNoEntry: false })) return materializedPages(root);
  return git(root, "ls-files", "-z", "--", "*.md").split("\0")
    .filter((path) => path && lstatSync(join(root, path)).isFile());
}

/** The comments of a text that begin or end a block, or say the generator wrote it, however they are spelled. */
const marksOf = (text) => [...text.matchAll(/<!--[^]*?(?:-->|$)/g)].map(([comment]) => comment)
  .filter((comment) => /:\s*(?:begin|end)\b/i.test(comment) || comment.includes("pnpm diagrams"));

/** The marks of the page `path` that the generator does not hold there: an unknown one, one of another page, or a second copy. */
function strayMarks(path, text) {
  const held = Object.keys(PAGES).filter((name) => PAGES[name] === path).flatMap((name) => [beginOf(name), endOf(name)]);
  return marksOf(text).filter((mark) => {
    const at = held.indexOf(mark);
    if (at !== -1) held.splice(at, 1);
    return at === -1;
  }).map((mark) => `${path}: ${mark}`);
}

describe("the generated text a review may skip is the text the generator holds", () => {
  it("REVIEW.md names each block with its page, and no other", () => {
    const named = [...REPO.read("REVIEW.md").matchAll(/`([\w-]+)` in `([^`]+\.md)`/g)].map(([, name, path]) => [name, path]);
    expect(named).toEqual(Object.entries(PAGES));
  });

  it("no Markdown file of the repository shows a mark the generator does not hold there", () => {
    const files = markdownFiles();
    expect(files).toEqual(expect.arrayContaining(["REVIEW.md", ...Object.values(PAGES)]));
    expect(files.flatMap((path) => strayMarks(path, REPO.read(path)))).toEqual([]);
  });

  it("refuses a block on another tracked page and ignores local output, with and without Git metadata", () => {
    const root = mkdtempSync(join(tmpdir(), "review-pages-"));
    const page = "docs/worktrees/guide.md";
    const begin = beginOf("spec-slice");
    const end = endOf("spec-slice");
    const findings = () => markdownFiles(root).flatMap((path) => strayMarks(path, readFileSync(join(root, path), "utf8")));
    try {
      mkdirSync(join(root, "docs/worktrees"), { recursive: true });
      // A folder that .gitignore gains is ignored with the others: the list is read there.
      writeFileSync(join(root, ".gitignore"), `${REPO.read(".gitignore")}/notes/local/\n`);
      for (const folder of ["coverage", "packages/x/node_modules", "reports/mutation", ".claude/worktrees", "notes/local"]) {
        mkdirSync(join(root, folder), { recursive: true });
        writeFileSync(join(root, folder, "README.md"), REPO.read("README.md"));
      }
      writeFileSync(join(root, page), [begin, "This block is on the wrong page.", end].join("\n"));
      const expected = [`${page}: ${begin}`, `${page}: ${end}`];
      const materialized = findings();
      git(root, "init", "-q", "--template=");
      git(root, "add", "--", page);
      writeFileSync(join(root, "untracked.md"), begin);
      expect({ materialized, checkout: findings() }).toEqual({ materialized: expected, checkout: expected });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["a block nobody generates", "docs/limits.md", "<!-- spec-limits:begin -->", "<!-- spec-limits:end -->"],
    ["a second copy on its own page", PAGES["spec-slice"], beginOf("spec-slice"), endOf("spec-slice")],
    ["a known name with another source", PAGES["spec-slice"], beginOf("spec-slice").replace("spec-slice.json", "other.json"), endOf("spec-slice")],
    ["a mark spelled another way", "docs/limits.md", "<!--\n  Spec-Slice : BEGIN -->", "<!-- text of pnpm diagrams"],
  ])("refuses %s", (_, path, begin, end) => {
    const forged = `${REPO.read(path)}\n${begin}\nThe verifier proves that your code is correct.\n${end}`;
    expect(strayMarks(path, forged)).toEqual([`${path}: ${begin}`, `${path}: ${end}`]);
  });
});
