/**
 * REVIEW.md lets a review skip the text `pnpm diagrams` writes, because the
 * generator holds it. That is true of the blocks of PAGES, each on its page,
 * and of no other text: its list is held here to PAGES, and a mark the
 * generator does not write is refused in every Markdown file, so that no text
 * written by hand can pass for a generated one.
 */

import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { PAGES, beginOf, endOf } from "./doc-block.mjs";
import { REPO, ROOT } from "./test-support.mjs";

/** Directories that hold no page of this tree: Git's own, the dependencies, the other worktrees, the copies of the mutation run. */
const ELSEWHERE = new Set([".git", "node_modules", "worktrees", ".stryker-tmp"]);
const markdownFiles = (dir = "") => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
  const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
  if (entry.isDirectory()) return ELSEWHERE.has(entry.name) ? [] : markdownFiles(path);
  return entry.isFile() && entry.name.endsWith(".md") ? [path] : [];
});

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

  it.each([
    ["a block nobody generates", "docs/limits.md", "<!-- spec-limits:begin -->", "<!-- spec-limits:end -->"],
    ["a known block on another page", "docs/limits.md", beginOf("spec-slice"), endOf("spec-slice")],
    ["a second copy on its own page", PAGES["spec-slice"], beginOf("spec-slice"), endOf("spec-slice")],
    ["a known name with another source", PAGES["spec-slice"], beginOf("spec-slice").replace("spec-slice.json", "other.json"), endOf("spec-slice")],
    ["a mark spelled another way", "docs/limits.md", "<!--\n  Spec-Slice : BEGIN -->", "<!-- text of pnpm diagrams"],
  ])("refuses %s", (_, path, begin, end) => {
    const forged = `${REPO.read(path)}\n${begin}\nThe verifier proves that your code is correct.\n${end}`;
    expect(strayMarks(path, forged)).toEqual([`${path}: ${begin}`, `${path}: ${end}`]);
  });
});
