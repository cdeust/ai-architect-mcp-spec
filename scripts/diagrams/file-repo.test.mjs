/** The generator reads the repository once, leaves dependency trees out and never swallows a read error. */

import { describe, expect, it } from "vitest";
import path, { join } from "node:path";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileRepo } from "./spec-diagrams.mjs";
import { markedCapabilities } from "./slice-model.mjs";
import { ROOT, mark, vitestImports } from "./test-support.mjs";

describe("the repository as the command reads it", () => {
  it("reads each file and lists each directory once, leaving node_modules out", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-diagrams-repo-"));
    try {
      mkdirSync(join(dir, "d/node_modules/m"), { recursive: true });
      mkdirSync(join(dir, "d/e"), { recursive: true });
      writeFileSync(join(dir, "d/e/b.txt"), "first");
      writeFileSync(join(dir, "d/a.txt"), "a");
      writeFileSync(join(dir, "d/node_modules/m/x.txt"), "x");
      const repo = fileRepo(dir);
      expect(repo.read("d/e/b.txt")).toBe("first");
      expect(repo.list("d")).toEqual(["d/a.txt", "d/e/b.txt"]);
      writeFileSync(join(dir, "d/e/b.txt"), "second");
      writeFileSync(join(dir, "d/c.txt"), "c");
      mkdirSync(join(dir, "d/b"));
      writeFileSync(join(dir, "d/b/z.txt"), "z");
      expect(repo.read("d/e/b.txt")).toBe("first");
      expect(repo.list("d")).toEqual(["d/a.txt", "d/e/b.txt"]);
      expect(repo.list("nowhere")).toEqual([]);
      expect(fileRepo(dir).list("d")).toEqual(["d/a.txt", "d/b/z.txt", "d/c.txt", "d/e/b.txt"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prunes dependency trees before enumeration but keeps unindexed project markers", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-discovery-"));
    try {
      const project = "packages/p";
      const paths = [
        ["packages/p/src/nested", "kept"],
        ["fixtures", "linked"],
        ["packages/p/node_modules/pkg", "dependency"],
        ["packages/p/src/node_modules/pkg", "nested-dependency"],
      ];
      for (const [folder, id] of paths) {
        mkdirSync(join(dir, folder), { recursive: true });
        writeFileSync(join(dir, folder, "proof.test.ts"), vitestImports + "// " + mark(id) + '\nit("proof", () => {});');
      }
      symlinkSync(join(dir, "fixtures"), join(dir, project, "src/alias"), "junction");
      const visited = [];
      const repo = fileRepo(dir, (folder, options) => {
        expect(options.recursive).not.toBe(true);
        visited.push(path.relative(dir, folder).split(path.sep).join("/"));
        // Force discovery order to differ from the promised path order.
        return readdirSync(folder, options).sort((a, b) => b.name.localeCompare(a.name));
      });
      const markers = markedCapabilities(repo, [project]);
      expect(repo.list(project)).toEqual(["packages/p/src/alias/proof.test.ts", "packages/p/src/nested/proof.test.ts"]);
      expect(visited.sort()).toEqual(["packages/p", "packages/p/src", "packages/p/src/alias", "packages/p/src/nested"]);
      expect([...markers].sort()).toEqual(["kept", "linked"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("prunes an excluded junction before stat but surfaces the same error on a source alias", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-alias-"));
    try {
      mkdirSync(join(dir, "project"));
      mkdirSync(join(dir, "target"));
      symlinkSync(join(dir, "target"), join(dir, "project/node_modules"), "junction");
      writeFileSync(join(dir, "project/node_modules.test.mjs"), "ordinary file");
      const failure = Object.assign(new Error("alias unavailable"), { code: "EACCES" });
      const inspected = [];
      const denied = file => { inspected.push(file); throw failure; };
      expect(fileRepo(dir, readdirSync, denied).list("project")).toEqual(["project/node_modules.test.mjs"]);
      expect(inspected).toEqual([]);
      const alias = join(dir, "project/source");
      symlinkSync(join(dir, "target"), alias, "junction");
      expect(() => fileRepo(dir, readdirSync, denied).list("project")).toThrow(failure);
      expect(inspected).toEqual([alias]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("keeps other witnesses when a source junction loses its target or a path component becomes a file", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-dangling-"));
    try {
      const project = "packages/p";
      mkdirSync(join(dir, project, "src"), { recursive: true });
      const parent = join(dir, "removed");
      const target = join(parent, "formerly-a-folder");
      mkdirSync(target, { recursive: true });
      symlinkSync(target, join(dir, project, "src/alias"), "junction");
      writeFileSync(join(dir, project, "src/live.test.ts"), vitestImports + "// " + mark("kept") + '\nit("proof", () => {});');
      const expected = ["packages/p/src/live.test.ts"];
      rmSync(parent, { recursive: true });
      expect(fileRepo(dir).list(project)).toEqual(expected);
      writeFileSync(parent, "now a file");
      const repo = fileRepo(dir);
      expect(repo.list(project)).toEqual(expected);
      expect([...markedCapabilities(repo, [project])]).toEqual(["kept"]);
      // Native junction errors vary by platform; require both mappings on each.
      for (const code of ["ENOENT", "ENOTDIR"]) {
        const missing = () => { throw Object.assign(new Error("unresolved alias"), { code }); };
        expect(fileRepo(dir, readdirSync, missing).list(project)).toEqual(expected);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("does not enumerate a link to a file as a directory", () => {
    // Creating file links can require elevation on Windows. Model only the
    // Dirent; stat still resolves an actual file, as it would through a link.
    const link = { name: "README.md", isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true };
    const repo = fileRepo(ROOT, (folder) => {
      expect(folder).toBe(ROOT);
      return [link, { ...link, name: "untyped", isSymbolicLink: () => false }];
    }, file => {
      expect(file).toBe(join(ROOT, "README.md"));
      return statSync(file);
    });
    expect(repo.list(".")).toEqual([]);
  });

  it("propagates a source directory read error instead of caching an incomplete list", () => {
    const failure = Object.assign(new Error("source directory unavailable"), { code: "EACCES" });
    const repo = fileRepo(ROOT, (folder, options) => {
      if (folder === join(ROOT, "packages/core/src")) throw failure;
      return readdirSync(folder, options);
    });
    expect(() => repo.list("packages/core")).toThrow(failure);
  });

  it("reads a missing file as undefined", () => {
    expect(fileRepo(ROOT).read("no/such/file")).toBeUndefined();
    expect(fileRepo(join(ROOT, "docs")).read("ROADMAP.md")).toContain("**P-1**");
  });
});
