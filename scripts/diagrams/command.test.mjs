/**
 * The command checks, writes and refuses, run as a reader runs it: on this
 * repository, on a stale copy and on a broken one. No view is edited by hand.
 */

import { describe, expect, it, vi } from "vitest";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import {
  ARCHITECTURE_PATH, CHANGE_VIEW_PATH, FLOW_PATH, HERO_VIEW_PATH, RUN_PATH, SLICE_PATH, fileRepo, generate, isEntry, main, staleViews,
} from "./spec-diagrams.mjs";
import { PAGES, beginOf, endOf } from "./doc-block.mjs";
import { PAGE_PATHS, REPO, ROOT, SLICE, SOURCES, blockOf, groupOf, overlay, source } from "./test-support.mjs";

/** What the command writes, in its order. */
const VIEWS = [HERO_VIEW_PATH, FLOW_PATH, ARCHITECTURE_PATH, RUN_PATH, CHANGE_VIEW_PATH, ...PAGE_PATHS];

// Each process a case starts is bounded by this guard, which fails the case by name (ETIMEDOUT); a case has no clock of
// its own: Vitest's default of 5 s, which no configuration declared, timed the host (5,121 ms on a loaded one).
// source: a hang guard, not a cost: one run of the command takes 0.5 s of processor time (2026-12-23).
const COMMAND = { stdio: "pipe", timeout: 60_000 };
vi.setConfig({ testTimeout: 0 });

describe("a view edited by hand is refused", () => {
  const edits = [
    ["a next item redrawn ready", FLOW_PATH, (svg) => svg.replace(groupOf(svg, "cap-model-evals-live"), groupOf(svg, "cap-model-evals-live").replace(/>next</, ">ready<"))],
    ["a planned practice said covered", PAGES["spec-playbook"], (md) => md.replace("`planned`, 1 of 2 built", "`covered`, 1 of 2 built")],
    ["the finding of the example redrawn", HERO_VIEW_PATH, (svg) => svg.replace("They disagree", "They agree")],
    ["a row of a capability turned ready", PAGES["spec-slice"], (md) => md.replace("| Tests of the prompts with real models | Paired loop | `next`", "| Tests of the prompts with real models | Paired loop | `ready`")],
  ];
  it.each(edits)("%s", (_name, path, edit) => {
    const { views } = generate(REPO);
    const edited = edit(REPO.read(path));
    expect(edited).not.toBe(REPO.read(path));
    expect(staleViews(overlay({ [path]: edited }), views)).toEqual([path]);
  });
});

describe("the command", () => {
  it("checks, writes, and refuses a broken slice with every reason", () => {
    const written = [];
    const lines = [];
    expect(main([], REPO, () => written.push("x"), (l) => lines.push(l))).toBe(0);
    expect(written).toEqual([]);
    expect(main(["--write"], REPO, (p, c) => written.push([p, c === REPO.read(p)]), (l) => lines.push(l))).toBe(0);
    expect(written).toEqual(VIEWS.map((path) => [path, true]));
    expect(lines).toEqual([]);
    const stale = overlay({ [FLOW_PATH]: "<svg/>" });
    expect(main([], stale, () => {}, (l) => lines.push(l))).toBe(1);
    expect(lines).toEqual([`VIEW_STALE ${FLOW_PATH}: run \`pnpm diagrams\``]);
    const broken = source(SLICE_PATH);
    broken.version = 2;
    const refused = [];
    const brokenRepo = overlay({ [SLICE_PATH]: JSON.stringify(broken) });
    expect(main(["--write"], brokenRepo, () => refused.push("w"), (l) => refused.push(l))).toBe(2);
    expect(refused).toEqual(["SLICE_BAD_VERSION version"]);
    expect(generate(brokenRepo).views.size).toBe(0);
  });

  it("refuses to render without a page it writes into", () => {
    const path = PAGES["spec-change"];
    expect(() => generate(overlay({ [path]: undefined }))).toThrow(`PAGE_BLOCK_MISSING: ${path} needs exactly one spec-change block`);
  });

  it("knows when it runs as the command", () => {
    const self = join(ROOT, "scripts/diagrams/spec-diagrams.mjs");
    const url = pathToFileURL(self).href;
    expect(isEntry(self, url)).toBe(true);
    expect(isEntry(join(ROOT, "scripts/diagrams/../diagrams/spec-diagrams.mjs"), url)).toBe(true);
    expect(isEntry(join(ROOT, "README.md"), url)).toBe(false);
    expect(isEntry(undefined, url)).toBe(false);
  });

  it("dispatches a command through a directory alias but keeps an import inert", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-entry-alias-"));
    try {
      // A Windows junction needs no elevated symlink privilege.
      const alias = join(dir, "repo");
      symlinkSync(ROOT, alias, "junction");
      const script = join(alias, "scripts/diagrams/spec-diagrams.mjs");
      let observed;
      try { execFileSync(process.execPath, [script, "--ordinary-unknown"], COMMAND); }
      catch (error) { observed = [error.status, String(error.stderr).trim()]; }
      expect(observed).toEqual([2, "USAGE: node scripts/diagrams/spec-diagrams.mjs [--write]"]);
      const imported = execFileSync(process.execPath, ["--input-type=module", "-e",
        `await import(${JSON.stringify(pathToFileURL(script).href)}); console.log("imported")`], { ...COMMAND, encoding: "utf8" });
      expect(imported.trim()).toBe("imported");
      expect(isEntry(join(dir, "not-an-entry"), pathToFileURL(script).href)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("refuses any other arguments", () => {
    for (const argv of [["--check"], ["--write", "--write"], ["node", "--write"]]) {
      const lines = [];
      expect(main(argv, REPO, () => lines.push("w"), (l) => lines.push(l))).toBe(2);
      expect(lines).toEqual(["USAGE: node scripts/diagrams/spec-diagrams.mjs [--write]"]);
    }
  });

  it("runs as a command: writes every view of a copy whose views are stale", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-diagrams-"));
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "junction");
    const files = [SLICE_PATH, "docs/ROADMAP.md", "vitest.config.mts", ...SOURCES,
      ...SLICE.capabilities.flatMap((c) => [...(c.code ?? []), ...(c.tests ?? [])].map((e) => e.path)),
      ...readdirSync(join(ROOT, "scripts/diagrams")).filter((n) => n.endsWith(".mjs")).map((n) => `scripts/diagrams/${n}`)];
    try {
      for (const path of files) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        copyFileSync(join(ROOT, path), join(dir, path));
      }
      const emptied = (path) => Object.keys(PAGES).filter((name) => PAGES[name] === path)
        .reduce((page, name) => page.replace(blockOf(name), beginOf(name) + endOf(name)), REPO.read(path));
      for (const path of PAGE_PATHS) writeFileSync(join(dir, path), emptied(path));
      const script = join(dir, "scripts/diagrams/spec-diagrams.mjs");
      const run = (args) => {
        try {
          execFileSync(process.execPath, [script, ...args], COMMAND);
          return { status: 0, stderr: "" };
        } catch (error) {
          return { status: error.status, stderr: String(error.stderr) };
        }
      };
      for (const path of VIEWS.filter((each) => each.endsWith(".svg"))) expect(fileRepo(dir).read(path)).toBeUndefined();
      expect(run([])).toEqual({ status: 1, stderr: VIEWS.map((view) => `VIEW_STALE ${view}: run \`pnpm diagrams\`\n`).join("") });
      expect(run(["--write"])).toEqual({ status: 0, stderr: "" });
      const copied = fileRepo(dir);
      for (const path of VIEWS) expect(copied.read(path)).toBe(REPO.read(path));
      expect(run([])).toEqual({ status: 0, stderr: "" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs as a command: exit 2 and every reason for a refused slice", () => {
    const dir = mkdtempSync(join(tmpdir(), "spec-diagrams-"));
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "junction");
    try {
      mkdirSync(join(dir, "scripts/diagrams"), { recursive: true });
      mkdirSync(join(dir, "docs/diagrams"), { recursive: true });
      for (const name of readdirSync(join(ROOT, "scripts/diagrams")).filter((n) => n.endsWith(".mjs"))) {
        copyFileSync(join(ROOT, "scripts/diagrams", name), join(dir, "scripts/diagrams", name));
      }
      for (const path of [...SOURCES]) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        copyFileSync(join(ROOT, path), join(dir, path));
      }
      const broken = source(SLICE_PATH);
      broken.version = 2;
      writeFileSync(join(dir, SLICE_PATH), JSON.stringify(broken));
      let status = 0;
      let stderr = "";
      try {
        execFileSync(process.execPath, [join(dir, "scripts/diagrams/spec-diagrams.mjs")], COMMAND);
      } catch (error) {
        status = error.status;
        stderr = String(error.stderr);
      }
      expect(status).toBe(2);
      expect(stderr).toContain("SLICE_BAD_VERSION version");
      expect(stderr).toContain("EVIDENCE_MISSING_FILE");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses, by name and with exit 2, a source that is not JSON and a text that does not fit", () => {
    const run = (files) => { const lines = []; return [main([], overlay(files), () => {}, (line) => lines.push(line)), lines]; };
    expect(run({ [SLICE_PATH]: "{" })).toEqual([2, [`SOURCE_NOT_JSON ${SLICE_PATH}`]]);
    expect(run({ [SLICE_PATH]: undefined })).toEqual([2, [`SOURCE_MISSING ${SLICE_PATH}`]]);
    const wide = source(SLICE_PATH);
    wide.stages[0].title = "x".repeat(40);
    const [code, lines] = run({ [SLICE_PATH]: JSON.stringify(wide) });
    expect(code).toBe(2);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^LAYOUT_TEXT_OVERFLOW: stage-analyse/);
    const page = PAGES["spec-loop"];
    expect(run({ [page]: REPO.read(page).replace(endOf("spec-loop"), "") })).toEqual([2, [`PAGE_BLOCK_MISSING: ${page} needs exactly one spec-loop block`]]);
  });

  it("refuses, by name and with exit 2, a view in which a reader would see marks run into each other", async () => {
    vi.doMock("./figure-check.mjs", () => ({ figureDefects: (svg) => (svg.includes("Who does what in a run?</title>") ? ['"a" touches "b"'] : []) }));
    vi.resetModules();
    try {
      const command = await import("./spec-diagrams.mjs");
      const lines = [];
      expect(command.main(["--write"], REPO, () => lines.push("written"), (line) => lines.push(line))).toBe(2);
      expect(lines).toEqual([`FIGURE_DEFECT ${RUN_PATH}: "a" touches "b"`]);
    } finally {
      vi.doUnmock("./figure-check.mjs");
      vi.resetModules();
    }
  });
});
