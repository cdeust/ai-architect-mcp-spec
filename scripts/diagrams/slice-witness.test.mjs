/**
 * The slice tells the truth in both directions: nothing is drawn ready that the
 * repository does not show built and tested, and nothing built is drawn as a
 * gap. A witness is a test Vitest itself collects.
 */

import { describe, expect, it, vi } from "vitest";
import path, { dirname, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { markedCapabilities, validateSlice, vitestProjects, witnessLine } from "./slice-model.mjs";
import { REPO, ROOT, SLICE, at, cap, codes, copy, mark, overlay, vitestImports } from "./test-support.mjs";

// Two cases ask Vitest itself what it collects, in a process bounded by this guard, which fails the case by name; a case
// has no clock of its own (the default of 5 s timed the host). source: a hang guard, not a cost.
const COLLECTOR = { encoding: "utf8", timeout: 60_000 };
vi.setConfig({ testTimeout: 0 });

// Vitest returns absolute module IDs with slash separators. Only convert the
// native separator; on POSIX a backslash is an ordinary filename character.
function collectionId(root, relative, paths = path) {
  return paths.resolve(root, relative).split(paths.sep).join("/");
}

/** First establish uniqueness in the collector, including modes our static evidence grammar refuses. */
function uniquelyCollected(rows, file, title, line) {
  const matches = rows.filter(row => row.file === file && (row.name === title || row.name.endsWith(" > " + title)));
  return matches.length === 1 && matches[0].location?.line === line;
}
const HEX40 = "a".repeat(40);

describe("a lie in the slice is refused", () => {
  const ready = (s) => cap(s, "plan-review");
  const syntheticGap = (s) => {
    const c = {
      id: "synthetic-gap", stage: "verify", title: "Synthetic missing capability", status: "gap",
      practice: "evals", page: 34, gap: "missing",
      absent: [{ path: "ci.json", symbol: "never_written_here" }],
    };
    s.capabilities.push(c);
    return c;
  };
  const GAP_AT = `capabilities[${SLICE.capabilities.length}]`;
  const lies = [
    ["a gap drawn ready with no evidence", (s) => { const c = syntheticGap(s); c.status = "ready"; delete c.gap; delete c.absent; }, "READY_WITHOUT_EVIDENCE", GAP_AT],
    ["a ready capability with code but no test", (s) => { ready(s).tests = []; }, "READY_WITHOUT_EVIDENCE", at("plan-review")],
    ["a ready capability with no code", (s) => { ready(s).code = []; }, "READY_WITHOUT_EVIDENCE", at("plan-review")],
    ["a ready capability with tests that are not a list", (s) => { ready(s).tests = {}; }, "READY_WITHOUT_EVIDENCE", at("plan-review")],
    ["a ready capability with a test but no code", (s) => { delete ready(s).code; }, "READY_WITHOUT_EVIDENCE", at("plan-review")],
    ["a ready capability that keeps a gap reason", (s) => { ready(s).gap = "still open"; }, "READY_WITH_OPEN_ITEM", at("plan-review")],
    ["a ready capability that keeps a roadmap entry", (s) => { ready(s).roadmap = "P-1"; }, "READY_WITH_OPEN_ITEM", at("plan-review")],
    ["a ready capability that keeps an absence probe", (s) => { ready(s).absent = []; }, "READY_WITH_OPEN_ITEM", at("plan-review")],
    ["code that does not exist", (s) => { ready(s).code[0].path = "packages/orchestration/src/nowhere.ts"; }, "EVIDENCE_MISSING_FILE", `${at("plan-review")}.code[0]:packages/orchestration/src/nowhere.ts`],
    ["a symbol the code lacks", (s) => { ready(s).code[0].symbol = "reviewPlanNowhere"; }, "EVIDENCE_SYMBOL_ABSENT", `${at("plan-review")}.code[0]:reviewPlanNowhere`],
    ["a blank symbol", (s) => { ready(s).code[0].symbol = " "; }, "EVIDENCE_SYMBOL_ABSENT", `${at("plan-review")}.code[0]: `],
    ["a test that does not exist", (s) => { ready(s).tests[0].path = "packages/orchestration/src/__tests__/nowhere.test.ts"; }, "EVIDENCE_MISSING_FILE", `${at("plan-review")}.tests[0]:packages/orchestration/src/__tests__/nowhere.test.ts`],
    ["a test title the file lacks", (s) => { ready(s).tests[0].title = "proves everything"; }, "EVIDENCE_TEST_TITLE_ABSENT", `${at("plan-review")}.tests[0]:proves everything`],
    ["a test that names nothing the code holds", (s) => { ready(s).tests[0].mentions = "describe"; }, "EVIDENCE_TEST_UNLINKED", `${at("plan-review")}.tests[0]:describe`],
    ["a test that does not name the code's symbol", (s) => { ready(s).tests[0].mentions = "export function"; }, "EVIDENCE_TEST_UNLINKED", `${at("plan-review")}.tests[0]:export function`],
    ["a test with no link named", (s) => { ready(s).tests[0].mentions = ""; }, "EVIDENCE_TEST_UNLINKED", `${at("plan-review")}.tests[0]:`],
    ["a package file that is not a test", (s) => { ready(s).tests[0].path = "packages/orchestration/vitest.config.ts"; }, "EVIDENCE_TEST_NOT_RUN", `${at("plan-review")}.tests[0]:packages/orchestration/vitest.config.ts`],
    ["a source file under src that is not a test", (s) => { ready(s).tests[0].path = "packages/orchestration/src/reviewed-plan.ts"; }, "EVIDENCE_TEST_NOT_RUN", `${at("plan-review")}.tests[0]:packages/orchestration/src/reviewed-plan.ts`],
    ["a script test of a project the config does not list", (s) => { ready(s).tests[0].path = "scripts/plugin-launcher.test.mjs"; }, "EVIDENCE_TEST_NOT_RUN", `${at("plan-review")}.tests[0]:scripts/plugin-launcher.test.mjs`],
    ["a script of a listed project that is not a test", (s) => { ready(s).tests[0].path = "scripts/gate/gate-lib.mjs"; }, "EVIDENCE_TEST_NOT_RUN", `${at("plan-review")}.tests[0]:scripts/gate/gate-lib.mjs`],
    ["a next item with no roadmap id", (s) => { delete cap(s, "verdict-return-host").roadmap; }, "NEXT_WITHOUT_ROADMAP", at("verdict-return-host")],
    ["a next item the roadmap does not hold", (s) => { cap(s, "verdict-return-host").roadmap = "P-99"; }, "NEXT_WITHOUT_ROADMAP", at("verdict-return-host")],
    ["a next item that does not say what is missing", (s) => { delete cap(s, "verdict-return-host").missing; }, "NEXT_WITHOUT_REASON", at("verdict-return-host")],
    ["a next item with a blank reason", (s) => { cap(s, "verdict-return-host").missing = " "; }, "NEXT_WITHOUT_REASON", at("verdict-return-host")],
    ["a ready capability that says something is missing", (s) => { ready(s).missing = "Nothing."; }, "READY_WITH_OPEN_ITEM", at("plan-review")],
    ["a gap that gives its reason twice", (s) => { syntheticGap(s).missing = "It."; }, "GAP_WITH_ROADMAP", GAP_AT],
    ["a next item with a gap reason", (s) => { cap(s, "verdict-return-host").gap = "open"; }, "NEXT_WITH_GAP", at("verdict-return-host")],
    ["a next item with an absence probe", (s) => { cap(s, "verdict-return-host").absent = []; }, "NEXT_WITH_GAP", at("verdict-return-host")],
    ["a next item with code", (s) => { cap(s, "verdict-return-host").code = []; }, "OPEN_WITH_EVIDENCE", at("verdict-return-host")],
    ["a gap with tests", (s) => { syntheticGap(s).tests = []; }, "OPEN_WITH_EVIDENCE", GAP_AT],
    ["a gap without a reason", (s) => { syntheticGap(s).gap = " "; }, "GAP_WITHOUT_REASON", GAP_AT],
    ["a gap with a roadmap entry", (s) => { syntheticGap(s).roadmap = "P-1"; }, "GAP_WITH_ROADMAP", GAP_AT],
    ["a gap with no absence probe", (s) => { delete syntheticGap(s).absent; }, "GAP_WITHOUT_PROBE", GAP_AT],
    ["a gap with an empty absence probe", (s) => { syntheticGap(s).absent = []; }, "GAP_WITHOUT_PROBE", GAP_AT],
    ["a gap whose probe names nothing", (s) => { syntheticGap(s).absent[0].symbol = ""; }, "SLICE_MISSING_TEXT", `${GAP_AT}.absent[0]`],
    ["a gap whose probe has no path", (s) => { syntheticGap(s).absent[0].path = ""; }, "SLICE_MISSING_TEXT", `${GAP_AT}.absent[0]`],
    ["a gap whose probe has an unknown key", (s) => { syntheticGap(s).absent[0].glob = "*"; }, "SLICE_UNKNOWN_KEY", `${GAP_AT}.absent[0].glob`],
    ["a gap that is built", (s) => { syntheticGap(s).absent.push({ path: "packages/orchestration/src/reviewed-plan.ts", symbol: "reviewPlan" }); }, "GAP_BUILT", `${GAP_AT}.absent[1]:reviewPlan`],
    ["a practice neither cited nor set outside", (s) => { delete s.practices[2].outside; }, "PRACTICE_UNACCOUNTED", "skills"],
    ["a practice without an id, uncited", (s) => { delete s.practices[2].id; delete s.practices[2].outside; }, "PRACTICE_UNACCOUNTED", undefined],
    ["a cited practice set outside", (s) => { s.practices[0].outside = "not ours"; }, "PRACTICE_CITED_AND_OUTSIDE", "capture-intent"],
    ["a capability on an architect-os stage", (s) => { ready(s).stage = "deliver"; }, "CAPABILITY_OUTSIDE_SPEC", at("plan-review")],
    ["a page past its practice", (s) => { ready(s).page = 22; }, "SLICE_PAGE_OUTSIDE_PRACTICE", at("plan-review")],
    ["a page below its practice", (s) => { ready(s).page = 18; }, "SLICE_PAGE_OUTSIDE_PRACTICE", at("plan-review")],
    ["a practice without a page", (s) => { delete ready(s).page; }, "SLICE_PAGE_OUTSIDE_PRACTICE", at("plan-review")],
    ["a page without a practice", (s) => { delete ready(s).practice; }, "SLICE_UNKNOWN_PRACTICE", at("plan-review")],
    ["a practice the figure lacks", (s) => { ready(s).practice = "ship-it"; }, "SLICE_UNKNOWN_PRACTICE", at("plan-review")],
    ["a live run that exercised a gap", (s) => { syntheticGap(s); s.live_runs[0].exercised.push("synthetic-gap"); }, "LIVE_RUN_NOT_READY", "live_runs[0]:synthetic-gap"],
    ["a live run whose exercised is not a list", (s) => { s.live_runs[0].exercised = "plan-review"; }, "SLICE_NOT_LIST", "live_runs[0].exercised"],
    ["a live run with a short record commit", (s) => { s.live_runs[0].record.commit = "35ea1edd"; }, "SLICE_BAD_COMMIT", "live_runs[0].record.commit"],
    ["a live record commit with a prefix", (s) => { s.live_runs[0].record.commit = `x${HEX40}`; }, "SLICE_BAD_COMMIT", "live_runs[0].record.commit"],
    ["a live record commit with a suffix", (s) => { s.live_runs[0].record.commit = `${HEX40}x`; }, "SLICE_BAD_COMMIT", "live_runs[0].record.commit"],
    ["a live run with a short Spec commit", (s) => { s.live_runs[0].spec_commit = "013204a3"; }, "SLICE_BAD_COMMIT", "live_runs[0].spec_commit"],
    ["a Spec commit with a prefix", (s) => { s.live_runs[0].spec_commit = `x${HEX40}`; }, "SLICE_BAD_COMMIT", "live_runs[0].spec_commit"],
    ["a Spec commit with a suffix", (s) => { s.live_runs[0].spec_commit = `${HEX40}x`; }, "SLICE_BAD_COMMIT", "live_runs[0].spec_commit"],
    ["a live run that does not say what came of it", (s) => { delete s.live_runs[0].outcome; }, "SLICE_MISSING_TEXT", "live_runs[0].outcome"],
    ["a live run that does not say what it left out", (s) => { s.live_runs[0].not_exercised = ""; }, "SLICE_MISSING_TEXT", "live_runs[0].not_exercised"],
    ["a live run record with an unknown key", (s) => { s.live_runs[0].record.url = "x"; }, "SLICE_UNKNOWN_KEY", "live_runs[0].record.url"],
    ["a status word in a title", (s) => { ready(s).title = "Plan review, Ready"; }, "TYPOGRAPHY_STATUS_WORD", at("plan-review")],
  ];
  it.each(lies)("%s", (_name, lie, code, where) => {
    const slice = copy();
    lie(slice);
    expect(validateSlice(slice, REPO)).toContainEqual({ code, where });
  });

  it("refuses a ready capability turned into a gap while its test still proves it", () => {
    const slice = copy();
    const demoted = cap(slice, "write-receipts");
    const test = demoted.tests[0].path;
    Object.assign(demoted, { status: "gap", gap: "said missing", absent: [{ path: "packages/core/src/index.ts", symbol: "never_written_here" }] });
    delete demoted.code;
    delete demoted.tests;
    expect(validateSlice(slice, REPO)).toEqual([{ code: "OPEN_STILL_PROVEN", where: `${at("write-receipts")}:${mark("write-receipts")}` }]);
    Object.assign(demoted, { status: "next", roadmap: "P-1", missing: "It is not built." });
    delete demoted.gap;
    delete demoted.absent;
    expect(codes(slice)).toEqual(["OPEN_STILL_PROVEN"]);
    const unmarked = REPO.read(test).replace(mark("write-receipts"), "no marker");
    expect(codes(slice, overlay({ [test]: unmarked }))).toEqual([]);
  });

  it("refuses a ready capability whose test does not carry its marker", () => {
    const test = cap(SLICE, "write-receipts").tests[0].path;
    const unmarked = REPO.read(test).replace(mark("write-receipts"), "no marker");
    expect(validateSlice(SLICE, overlay({ [test]: unmarked }))).toEqual([
      { code: "EVIDENCE_TEST_UNMARKED", where: `${at("write-receipts")}.tests[0]:write-receipts` },
    ]);
  });

  it("reads markers only in the tests the suite runs", () => {
    const files = {
      "vitest.config.mts": '"./scripts/x/vitest.config.mts" "./packages/p/vitest.config.ts"',
      "scripts/x/a.test.mjs": vitestImports + `// ${mark("one")} ${mark("two")}\nit("case", () => {});`,
      "scripts/x/b.mjs": vitestImports + `// ${mark("three")}\nit("case", () => {});`,
      "packages/p/src/c.test.ts": vitestImports + `// ${mark("four")}\nit("case", () => {});`,
      "packages/p/d.test.ts": vitestImports + `// ${mark("five")}\nit("case", () => {});`,
      "scripts/y/e.test.mjs": vitestImports + `// ${mark("six")}\nit("case", () => {});`,
    };
    const repo = { read: (path) => files[path], list: (dir) => Object.keys(files).filter((path) => path.startsWith(`${dir}/`)) };
    expect([...markedCapabilities(repo, vitestProjects(repo))].sort()).toEqual(["four", "one", "two"]);
  });

  it("accepts a gap whose probe names a file that does not exist yet", () => {
    const slice = copy();
    slice.capabilities.push({
      id: "synthetic-gap", stage: "verify", title: "Synthetic missing capability", status: "gap",
      practice: "evals", page: 34, gap: "missing",
      absent: [{ path: ".github/workflows/not-yet.yml", symbol: "claude" }],
    });
    expect(codes(slice)).toEqual([]);
  });

  it("refuses a gap once its probe's name lands in the repository", () => {
    const slice = copy();
    const probe = { path: "ci.json", symbol: "never_written_here" };
    slice.capabilities.push({
      id: "synthetic-gap", stage: "verify", title: "Synthetic missing capability", status: "gap",
      practice: "evals", page: 34, gap: "missing", absent: [probe],
    });
    const landed = `${REPO.read(probe.path)}\nexport const ${probe.symbol} = {};\n`;
    expect(validateSlice(slice, overlay({ [probe.path]: landed }))).toEqual([
      { code: "GAP_BUILT", where: `capabilities[${SLICE.capabilities.length}].absent[0]:${probe.symbol}` },
    ]);
  });

  it("accepts a test in a listed scripts project, and one whose code has two files", () => {
    const slice = copy();
    const entry = ready(slice).tests[0];
    const fake = vitestImports + `// ${mark("plan-review")}\nit("${entry.title}", () => ${entry.mentions});`;
    entry.path = "scripts/gate/fake.test.mjs";
    ready(slice).code.unshift({ path: "packages/orchestration/src/verified-plan.ts", symbol: "buildVerifiedPlan" });
    expect(codes(slice, overlay({ "scripts/gate/fake.test.mjs": fake }))).toEqual([]);
    entry.path = "packages/orchestration/fake.test.ts";
    expect(codes(slice, overlay({ "packages/orchestration/fake.test.ts": fake }))).toEqual(["EVIDENCE_TEST_NOT_RUN"]);
  });

  it("refuses a ready capability whose test was renamed in the repository", () => {
    const path = cap(SLICE, "plan-review").tests[0].path;
    const renamed = REPO.read(path).replace(cap(SLICE, "plan-review").tests[0].title, "something else");
    expect(codes(SLICE, overlay({ [path]: renamed }))).toEqual(["EVIDENCE_TEST_TITLE_ABSENT"]);
  });

  it("matches the collector's Windows and POSIX file identities without conflating neighbours", () => {
    const witness = "src/witness.test.ts";
    expect(collectionId("X:\\work\\spec", witness, win32)).toBe("X:/work/spec/src/witness.test.ts");
    expect(collectionId("X:\\work\\spec", "other/witness.test.ts", win32)).not.toBe("X:/work/spec/src/witness.test.ts");
    expect(collectionId("/work/spec", witness, posix)).toBe("/work/spec/src/witness.test.ts");
    expect(collectionId("/work/spec", "src\\witness.test.ts", posix)).not.toBe("/work/spec/src/witness.test.ts");
  });

  it("binds every ready witness to the exact file and line Vitest statically collects", () => {
    const witnesses = SLICE.capabilities.flatMap(c => c.tests ?? []);
    const paths = [...new Set(witnesses.map(t => t.path))];
    const cli = join(dirname(fileURLToPath(import.meta.resolve("vitest/package.json"))), "vitest.mjs");
    // list with staticParse does not execute the cited test files.
    const rows = JSON.parse(execFileSync(process.execPath, [cli, "list", ...paths, "--staticParse", "--json"],
      { ...COLLECTOR, cwd: ROOT }));
    for (const { path, title } of witnesses) {
      const line = witnessLine(path, REPO.read(path), title);
      expect(uniquelyCollected(rows, collectionId(ROOT, path), title, line), path + ":" + title).toBe(true);
    }
  });

  it("will not bind markers in prose, inactive suites or sibling test bodies", () => {
    const entry = cap(SLICE, "plan-review").tests[0];
    const title = JSON.stringify(entry.title);
    const marker = "// " + mark("plan-review");
    const witness = `it(${title}, () => expect(${entry.mentions}).toBeDefined());`;
    const cases = [
      [`${witness}\n${marker}`, "EVIDENCE_TEST_UNMARKED"],
      [`describe.skip("later", () => {\n${marker}\n${witness} });`, "EVIDENCE_TEST_TITLE_ABSENT"],
      [`${marker}\n${witness}\n${witness}`, "EVIDENCE_TEST_TITLE_ABSENT"],
      [`${marker}\nit(${title}, () => { /* ${entry.mentions} */ });\nit("other", () => ${entry.mentions});`, "EVIDENCE_TEST_UNLINKED"],
    ];
    for (const [source, error] of cases) expect(codes(SLICE, overlay({ [entry.path]: vitestImports + source }))).toContain(error);
  });

  it("recognizes only real named value imports, not type-only, default or namespace imports", () => {
    const title = "nominal";
    function line(imports, registrar = "proof") {
      const source = `${imports}\n${registrar}("nominal", () => {});`;
      return witnessLine("nominal.test.ts", source, title);
    }
    expect(line('import { it as proof } from "vitest";')).toBe(2);
    expect(line('import { type it as proof } from "vitest";')).toBeUndefined();
    expect(line('import type { it as proof } from "vitest";')).toBeUndefined();
    expect(line('import proof from "vitest";')).toBeUndefined();
    expect(line('import * as proof from "vitest";')).toBeUndefined();
    expect(line('import { expect as proof } from "vitest";')).toBeUndefined();
  });

  it("distinguishes a same-named local helper from a case actually registered with Vitest", () => {
    const entry = cap(SLICE, "plan-review").tests[0];
    const local = 'import {test, expect} from "vitest";\nconst it = () => {};\n' +
      `// ${mark("plan-review")}\nit(${JSON.stringify(entry.title)}, () => expect(${entry.mentions}).toBeDefined());\n` +
      'test("genuine registration", () => expect(1).toBe(1));\n' +
      'test.concurrent("genuine registration", () => expect(2).toBe(2));';
    expect(codes(SLICE, overlay({ [entry.path]: local }))).toContain("EVIDENCE_TEST_TITLE_ABSENT");
    const dir = mkdtempSync(join(tmpdir(), "spec-registration-"));
    try {
      symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "junction");
      const file = join(dir, "registration.test.mjs");
      writeFileSync(file, local);
      const cli = join(dirname(fileURLToPath(import.meta.resolve("vitest/package.json"))), "vitest.mjs");
      // Runtime collection of this single synthetic file only (no repository tests or application code).
      const rows = JSON.parse(execFileSync(process.execPath, [cli, "list", "registration.test.mjs", "--no-staticParse", "--includeTaskLocation", "--json"],
        { ...COLLECTOR, cwd: dir }));
      expect(rows.map(row => row.name)).toEqual(["genuine registration", "genuine registration"]);
      expect(uniquelyCollected(rows, rows[0].file, rows[0].name, rows[0].location.line)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    const test = `// ${mark("plan-review")}\nit(${JSON.stringify(entry.title)}, () => ${entry.mentions});`;
    const shadowed = vitestImports + `describe("suite", () => { const { it } = { it: () => {} };\n${test} });`;
    expect(codes(SLICE, overlay({ [entry.path]: shadowed }))).toContain("EVIDENCE_TEST_TITLE_ABSENT");
  });

  it("accepts a test title in single quotes, and refuses one that only appears as prose", () => {
    const entry = cap(SLICE, "plan-review").tests[0];
    const text = REPO.read(entry.path);
    const single = text.replace(`("${entry.title}"`, `('${entry.title}'`);
    expect(codes(SLICE, overlay({ [entry.path]: single }))).toEqual([]);
    const prose = text.replace(`("${entry.title}"`, `(\`${entry.title}\``);
    expect(codes(SLICE, overlay({ [entry.path]: prose }))).toEqual(["EVIDENCE_TEST_TITLE_ABSENT"]);
    const described = text.replace(`it("${entry.title}"`, `describe("${entry.title}"`);
    expect(codes(SLICE, overlay({ [entry.path]: described }))).toEqual(["EVIDENCE_TEST_TITLE_ABSENT"]);
    const tested = 'import { test } from "vitest";\n' + text.replace(`it("${entry.title}"`, `test('${entry.title}'`);
    expect(codes(SLICE, overlay({ [entry.path]: tested }))).toEqual([]);
  });

  it("refuses a ready capability whose code file was removed, and a next item the roadmap dropped", () => {
    const code = cap(SLICE, "plan-review").code[0].path;
    expect(codes(SLICE, overlay({ [code]: undefined }))).toContain("EVIDENCE_MISSING_FILE");
    const roadmap = REPO.read("docs/ROADMAP.md").replace("**P-1**", "P-1");
    expect(codes(SLICE, overlay({ "docs/ROADMAP.md": roadmap }))).toEqual(["NEXT_WITHOUT_ROADMAP"]);
    expect(codes(SLICE, overlay({ "docs/ROADMAP.md": undefined }))).toContain("NEXT_WITHOUT_ROADMAP");
  });
});
