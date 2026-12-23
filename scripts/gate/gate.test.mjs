/**
 * The delivery gate (scripts/gate).
 *
 * The decisions (gate-lib.mjs) are run here with doubles for their ports:
 * the run, the pre-push hook of git, the guard of the session, the canary's
 * plan, the judgment of mutants. Then the program (gate.mjs) is run as git
 * and Claude Code run it, in a real repository with a real push, and the
 * canary as a process. The sandbox runtime itself is not started here: the
 * gate proves it with its canary each time it runs (`pnpm gate`).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { STEP_EXPONENT_CEILING, stepExponents } from "../../packages/validation/src/__tests__/regexp-steps.ts";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CHANGES,
  LISTED,
  MATRIX_LIMIT,
  Refusal,
  SHARE,
  blanketDisables,
  canaryBreaches,
  canaryPlan,
  collectHosted,
  commandsOf,
  fill,
  guardDecision,
  guardHook,
  headRefusals,
  hostedConfig,
  hostedPlan,
  hunkRanges,
  inOrder,
  judgeMutants,
  laneCount,
  laneIgnorer,
  lockEntries,
  mutantKey,
  mutantsDigest,
  mutationIgnores,
  onlyBuiltDependencies,
  prePush,
  productionFiles,
  pushedCommits,
  reportOfShare,
  resolveProfile,
  runCheck,
  runChecks,
  runGate,
  runLane,
  safePath,
  shareMutants,
  strykerRanges,
  toolRanges,
  touches,
  unsafeNames,
  validateConfig,
  verdictRefusal,
} from "./gate-lib.mjs";

/** gate-lib.mjs, which the step counts run in a child node (regexp-steps.ts). */
const GATE_LIB = new URL("./gate-lib.mjs", import.meta.url);

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const readJson = (...path) => JSON.parse(readFileSync(join(...path), "utf8"));
const CONFIG = readJson(ROOT, "delivery-gate.json");

// ─── Configuration ──────────────────────────────────────────────────────────

describe("validateConfig", () => {
  const without = (path) => {
    const copy = structuredClone(CONFIG);
    const keys = path.split(".");
    const last = keys.pop();
    delete keys.reduce((object, key) => object[key], copy)[last];
    return copy;
  };
  const withValue = (path, value) => {
    const copy = structuredClone(CONFIG);
    const keys = path.split(".");
    const last = keys.pop();
    keys.reduce((object, key) => object[key], copy)[last] = value;
    return copy;
  };

  it("returns the committed configuration as it is", () => {
    expect(validateConfig(CONFIG)).toBe(CONFIG);
  });

  it("names the first key that is missing or of the wrong type", () => {
    const cases = [
      [null, "must be an object"],
      [[], "must be an object"],
      ["text", "must be an object"],
      [without("base"), "base must be a git revision"],
      [withValue("base", ""), "base must be a git revision"],
      [without("checks"), "checks must be a list"],
      [withValue("checks", [null]), "checks[0].name must be a name"],
      [withValue("checks.1.name", 3), "checks[1].name must be a name"],
      [withValue("checks.0.profile", ""), "checks[0].profile must name a profile"],
      [withValue("checks.0.command", "pnpm build"), "checks[0].command must be a list of arguments"],
      [withValue("checks.0.command", []), "checks[0].command must be a list of arguments"],
      [withValue("checks.0.command", ["pnpm", 1]), "checks[0].command must be a list of arguments"],
      [without("mutation"), "mutation must be an object"],
      [withValue("mutation", null), "mutation must be an object"],
      [without("mutation.production"), "mutation.production must be a regular expression"],
      [withValue("mutation.production", "("), "mutation.production is not a regular expression"],
      [without("mutation.list"), "mutation.list must be a list of arguments"],
      [withValue("mutation.command", []), "mutation.command must be a list of arguments"],
      [without("mutation.report"), "mutation.report must be a path"],
      [without("mutation.profile"), "mutation.profile must name a profile"],
      [without("carry"), "carry must be a list of directory names"],
      [withValue("carry", ["node_modules", ""]), "carry must be a list of directory names"],
      [without("guard"), "guard must be an object"],
      [withValue("guard", null), "guard must be an object"],
      [without("guard.start"), "guard.start must be a regular expression"],
      [withValue("guard.start", "("), "guard.start is not a regular expression"],
      [without("guard.git"), "guard.git must be a regular expression"],
      [withValue("guard.git", "${start}("), "guard.git is not a regular expression"],
      [without("guard.refuse"), "guard.refuse must be a list"],
      [withValue("guard.refuse", "x"), "guard.refuse must be a list"],
      [withValue("guard.refuse", [{ pattern: "${nope}", why: "y" }]), "variable ${nope} is not defined"],
      [withValue("guard.refuse", [null]), "guard.refuse[0].pattern must be a regular expression"],
      [withValue("guard.refuse", [{ pattern: "x", why: "y" }, { pattern: "(", why: "y" }]), "guard.refuse[1].pattern is not a regular expression"],
      [withValue("guard.refuse", [{ pattern: "x" }]), "guard.refuse[0].why must say why"],
      [without("guard.refusedTools"), "guard.refusedTools must be a list of tool names"],
      [withValue("guard.refusedTools", ["a", ""]), "guard.refusedTools must be a list of tool names"],
    ];
    for (const [raw, message] of cases) {
      let thrown;
      try {
        validateConfig(raw);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, message).toBeInstanceOf(Refusal);
      expect(thrown.message, message).toContain(message);
      if (!message.startsWith("variable ")) expect(thrown.message, message).toContain(`delivery-gate.json: ${message}`);
    }
  });

  it("accepts a configuration with no check, when no hosted lane runs one first", () => {
    expect(() => validateConfig(withValue("checks", []))).toThrow(
      new Refusal("delivery-gate.json: hosted.before must list distinct checks of the configuration"),
    );
    const none = withValue("checks", []);
    delete none.hosted;
    expect(() => validateConfig(none)).not.toThrow();
  });
});

// ─── The lines a change touches ─────────────────────────────────────────────

describe("hunkRanges", () => {
  it("gives the added and changed lines of one file, as ranges in the new file", () => {
    const diff = [
      "diff --git a/x.ts b/x.ts",
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -3 +3,2 @@ a section heading",
      "+x",
      "+y",
      "@@ -10,12 +11,0 @@",
      "-gone",
      "@@ -20,0 +18 @@",
      "+one",
      "@@ -30,22 +40,10 @@",
      "+@@ -1 +900 @@ is text the change adds, not a hunk",
      "\\ No newline at end of file",
    ].join("\n");
    // +3,2 is lines 3 to 4; +11,0 only deletes; +18 is one line; +40,10 is 40 to 49.
    expect(hunkRanges(diff)).toEqual([[3, 4], [18, 18], [40, 49]]);
  });

  it("gives nothing for an empty diff", () => {
    expect(hunkRanges("")).toEqual([]);
  });
});

describe("toolRanges", () => {
  it("gives the changed lines of git as the lines of the mutation tool, which ends one at more characters", () => {
    // Lines 2 and 3 of git are lines 2, then 3 and 4, of the tool when a line of the text holds one more end for it.
    expect(toolRanges([[1, 1], [2, 2], [3, 3]], "a\nb\nc\u2028d")).toEqual([[1, 1], [2, 2], [3, 4]]);
    for (const end of ["\r", "\u2028", "\u2029"]) {
      expect(toolRanges([[1, 1], [2, 2], [3, 3]], `a${end}b\nc\nd${end}e\n`), JSON.stringify(end)).toEqual([[1, 2], [3, 3], [4, 5]]);
      expect(toolRanges([[1, 3]], `a${end}b\nc\nd${end}e\n`), JSON.stringify(end)).toEqual([[1, 5]]);
    }
    for (const end of ["\n", "\r\n"]) expect(toolRanges([[1, 1], [2, 3]], ["a", "b", "c"].join(end)), JSON.stringify(end)).toEqual([[1, 1], [2, 3]]);
    expect(toolRanges([], "a")).toEqual([]);
  });

  it("refuses a change past the end of the text: it is the change of another one", () => {
    expect(toolRanges([[2, 3]], "a\nb\n")).toEqual([[2, 3]]);
    expect(() => toolRanges([[1, 1], [2, 4]], "a\nb\n")).toThrow(new Refusal("git gives a change at line 4 of a text of 3"));
  });
});

describe("productionFiles and unsafeNames", () => {
  it("keeps the sources of a package and the gate's decisions: not tests, declarations, builds or scripts", () => {
    const names = [
      "packages/orchestration/src/handlers/x.ts",
      "packages/orchestration/src/__tests__/x.test.ts",
      "packages/orchestration/src/handlers/__tests__/x.ts",
      "packages/core/src/x.d.ts",
      "packages/mcp-server/dist/x.js",
      "scripts/gate/gate-lib.mjs",
      "scripts/gate/gate.mjs",
      "scripts/gate/gate.test.mjs",
      "README.md",
    ];
    expect(productionFiles(names, CONFIG.mutation.production)).toEqual([
      "packages/orchestration/src/handlers/x.ts",
      "scripts/gate/gate-lib.mjs",
    ]);
  });

  it("finds the names the mutation tool would read as a pattern or a list", () => {
    const safe = ["packages/a-b/src/x_y.ts", "packages/@scope/src/a.b.ts"];
    const unsafe = ["packages/x/src/[id].ts", "packages/x/src/a,b.ts", "packages/x/src/a b.ts", "packages/x/src/é.ts", "packages/x/src/$(id).ts", "a*.ts"];
    expect(unsafeNames([...safe, ...unsafe])).toEqual(unsafe);
    expect(unsafeNames(safe)).toEqual([]);
  });
});

describe("blanketDisables", () => {
  it("finds the lines that turn mutation off for more than the next line", () => {
    const source = [
      "// Stryker disable all: equivalent: x",
      "const a = 1;",
      "// Stryker disable next-line StringLiteral: equivalent: one element",
      "const b = [a].join(' ');",
      "/* Stryker disable StringLiteral,BooleanLiteral */",
      "//   Stryker   disable   all",
      "// Stryker restore all",
      "const c = 'Strykers disable nothing';",
      "// Stryker disable next-linear",
      "//  Stryker  disable   next-line all: equivalent: spaces do not make it a blanket",
    ].join("\n");
    expect(blanketDisables(source)).toEqual([1, 5, 6, 9]);
    expect(blanketDisables("")).toEqual([]);
  });
});

// ─── The mutants of a change ────────────────────────────────────────────────

describe("judgeMutants", () => {
  const mutant = (startLine, endLine, status, extra = {}) => ({
    location: { start: { line: startLine, column: 1 }, end: { line: endLine, column: 2 } },
    status,
    mutatorName: "M",
    replacement: "r",
    ...extra,
  });
  const FILE = "packages/core/src/a.ts";
  const changes = new Map([[FILE, [[10, 12]]]]);
  const report = (mutants) => ({
    files: { [FILE]: { mutants }, "packages/core/src/other.ts": { mutants: [mutant(10, 10, "Survived")] } },
  });
  const undetectedStatuses = (mutants, ranges = changes) => judgeMutants(report(mutants), ranges).undetected.map((m) => m.status);

  it("reports a survivor, an uncovered, an unfinished mutant and a status it does not know", () => {
    const { judged, undetected } = judgeMutants(
      report([
        mutant(10, 10, "Survived", { mutatorName: "A" }),
        mutant(12, 12, "NoCoverage", { mutatorName: "B", replacement: undefined }),
        mutant(11, 11, "Pending"),
        mutant(11, 11, "SomeLaterStatus"),
        mutant(11, 11, "Killed"),
      ]),
      changes,
    );
    expect(judged).toBe(5);
    expect(undetected).toEqual([
      { file: FILE, line: 10, mutator: "A", status: "Survived", replacement: "r" },
      { file: FILE, line: 12, mutator: "B", status: "NoCoverage", replacement: "" },
      { file: FILE, line: 11, mutator: "M", status: "Pending", replacement: "r" },
      { file: FILE, line: 11, mutator: "M", status: "SomeLaterStatus", replacement: "r" },
    ]);
  });

  it("passes a mutant a test saw: killed, timed out, or that did not load or compile", () => {
    const seen = ["Killed", "Timeout", "RuntimeError", "CompileError"].map((status) => mutant(10, 10, status));
    expect(judgeMutants(report(seen), changes)).toEqual({ judged: 4, undetected: [] });
  });

  it("passes a marked mutant only for a stated equivalence", () => {
    const ignored = (statusReason) => mutant(11, 11, "Ignored", { statusReason });
    expect(undetectedStatuses([ignored("equivalent: the list has one element")])).toEqual([]);
    // A blanket disable, a reason that is not an equivalence, an empty one.
    for (const reason of [undefined, "", "Ignored using a comment", "equivalent:", "equivalent:  ", "not equivalent: x", "Equivalent: x"]) {
      expect(undetectedStatuses([ignored(reason)]), String(reason)).toEqual(["Ignored"]);
    }
    // The reason is read on a marked mutant only.
    expect(undetectedStatuses([mutant(11, 11, "Survived", { statusReason: "equivalent: x" })])).toEqual(["Survived"]);
  });

  it("judges an expression written on several lines when one of its lines changed", () => {
    // Starts above the range, or ends below it: both overlap lines 10 to 12.
    expect(undetectedStatuses([mutant(8, 10, "Survived"), mutant(12, 15, "Survived"), mutant(1, 99, "Survived")])).toHaveLength(3);
  });

  it("judges a mutant that touches one of several changed ranges", () => {
    const two = new Map([[FILE, [[1, 2], [10, 12]]]]);
    expect(judgeMutants(report([mutant(11, 11, "Survived")]), two).judged).toBe(1);
  });

  it("leaves out the mutants of unchanged lines and of unchanged files", () => {
    expect(judgeMutants(report([mutant(9, 9, "Survived"), mutant(13, 20, "Survived")]), changes)).toEqual({ judged: 0, undetected: [] });
  });
});

// ─── Sandbox profiles ───────────────────────────────────────────────────────

// ─── The mutants to run, and their shares ───────────────────────────────────

/** A mutant of a file, on one line unless `over` says more, as the gate lists one. */
const listedAt = (file, line, over = {}) => ({ file, start: { line, column: 1 }, end: { line, column: 9 }, mutator: "Bool", replacement: "true", ...over });
const span = (startLine, startColumn, endLine, endColumn) => ({ start: { line: startLine, column: startColumn }, end: { line: endLine, column: endColumn } });
/** The same mutant as the tool reports it. */
const reportedOf = ({ start, end, mutator, replacement }, status = "Killed") => ({ location: { start, end }, mutatorName: mutator, replacement, status });

/**
 * The mutation tool, and the program that lists its mutants, as the gate
 * meets them in the copy: `mutants` holds, for each file, every mutant the
 * tool makes of it, with its result. The list is those on the changed lines;
 * a run reports every mutant of the files it was asked about, since a range
 * may hold more than the mutant it is for.
 */
function toolDouble(mutants) {
  const work = {};
  const list = () => {
    const changed = Object.entries(work[CHANGES]);
    const listed = changed.flatMap(([file, ranges]) =>
      (mutants[file] ?? []).filter(({ location }) => touches(ranges, location)).map(({ location, mutatorName, replacement }) => ({ file, ...location, mutator: mutatorName, replacement })),
    );
    return { mutants: inOrder(listed) };
  };
  const run = () => ({ files: Object.fromEntries(work[SHARE].mutants.map(({ file }) => [file, { mutants: mutants[file] }])) });
  return { work, writeWork: (name, text) => void (work[name] = JSON.parse(text)), read: (path) => (path === LISTED ? list() : run()) };
}

describe("touches", () => {
  it("is true when the span overlaps one of the ranges, by one line at either end", () => {
    const ranges = [[3, 4], [10, 10]];
    for (const [first, last, overlaps] of [[1, 2, false], [1, 3, true], [4, 9, true], [5, 9, false], [10, 10, true], [11, 12, false], [1, 99, true]]) {
      expect(touches(ranges, span(first, 1, last, 1)), `${first}-${last}`).toBe(overlaps);
    }
    expect(touches([], span(1, 1, 99, 1))).toBe(false);
  });
});

describe("mutantKey, inOrder and mutantsDigest", () => {
  const one = listedAt("a", 2);

  it("tell a mutant from every other by its file, its span, its mutator and its replacement", () => {
    const others = [
      listedAt("b", 2),
      { ...one, start: { line: 1, column: 1 } },
      { ...one, start: { line: 2, column: 2 } },
      { ...one, end: { line: 3, column: 9 } },
      { ...one, end: { line: 2, column: 8 } },
      { ...one, mutator: "Text" },
      { ...one, replacement: "false" },
    ];
    expect(new Set([one, ...others].map(mutantKey)).size).toBe(8);
    expect(new Set([one, ...others].map((mutant) => mutantsDigest([mutant]))).size).toBe(8);
    expect(mutantKey({ ...one, status: "Killed" })).toBe(mutantKey(one));
  });

  it("order the mutants by file, then by the text, the outer one first, then by what tells two of one span apart, whatever order they come in", () => {
    const ordered = [
      { ...one, file: "B" },
      { ...one, ...span(2, 1, 5, 1) },
      { ...one, ...span(2, 1, 2, 9), mutator: "A" },
      { ...one, ...span(2, 1, 2, 9), mutator: "B" },
      { ...one, ...span(2, 1, 2, 8) },
      { ...one, ...span(2, 3, 2, 4) },
      { ...one, ...span(3, 1, 3, 2) },
      { ...one, file: "b", ...span(1, 1, 1, 2) },
    ];
    expect(inOrder(ordered)).toEqual(ordered);
    const mixed = [5, 2, 7, 0, 3, 6, 1, 4].map((index) => ordered[index]);
    expect(inOrder(mixed)).toEqual(ordered);
    expect(mixed[0]).toBe(ordered[5]);
    expect(mutantsDigest(mixed)).toBe(mutantsDigest(ordered));
  });

  it("gives another digest when a mutant is missing or is there twice", () => {
    const list = [one, listedAt("a", 3)];
    expect(mutantsDigest(list)).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set([list, [one], [...list, one], []].map(mutantsDigest)).size).toBe(4);
  });
});

describe("shareMutants", () => {
  const lines = (shares) => shares.map((share) => share.map((mutant) => mutant.start.line));
  const flat = (count, file = "a") => Array.from({ length: count }, (_, index) => listedAt(file, index + 1));

  it("gives each mutant to one lane, the lanes within one mutant of each other when nothing is nested", () => {
    expect(lines(shareMutants(flat(5), 2))).toEqual([[1, 3, 5], [2, 4]]);
    expect(lines(shareMutants(flat(2), 3))).toEqual([[1], [2], []]);
    expect(shareMutants([], 2)).toEqual([[], []]);
    expect(shareMutants(flat(4), 1)).toEqual([flat(4)]);
  });

  it("keeps an outer mutant with those nested in it, the largest group first to the lane with the fewest", () => {
    const outer = listedAt("a", 10, span(10, 1, 13, 1));
    const list = [listedAt("a", 1), listedAt("a", 2), outer, listedAt("a", 11), listedAt("a", 13, span(12, 1, 13, 1)), listedAt("a", 14)];
    expect(lines(shareMutants(list, 2))).toEqual([[10, 11, 12], [1, 2, 14]]);
    // The same span is nested; one that ends past the outer one, and one of another file, are not.
    expect(lines(shareMutants([outer, { ...outer, mutator: "Text" }, listedAt("a", 20), listedAt("a", 21)], 2))).toEqual([[10, 10], [20, 21]]);
    expect(lines(shareMutants([outer, listedAt("a", 13, span(13, 1, 13, 2)), listedAt("b", 11), listedAt("b", 12)], 2))).toEqual([[10, 11], [13, 12]]);
    expect(lines(shareMutants([outer, listedAt("b", 11), listedAt("b", 12)], 2))).toEqual([[10, 12], [11]]);
  });

  it("measures what is nested against the outer mutant, not against the one before, and keeps the order of the list in a lane", () => {
    const outer = listedAt("a", 10, span(10, 1, 13, 1));
    const list = [outer, listedAt("a", 11), listedAt("a", 12), listedAt("a", 20), listedAt("a", 21), listedAt("a", 22)];
    expect(lines(shareMutants(list, 2))).toEqual([[10, 11, 12], [20, 21, 22]]);
    expect(lines(shareMutants([listedAt("a", 1), outer, listedAt("a", 11)], 1))).toEqual([[1, 10, 11]]);
  });

  it("divides a group that is larger than an even share: one long expression does not make one long lane", () => {
    const list = [listedAt("a", 1, span(1, 1, 99, 1)), ...flat(9).map((mutant) => ({ ...mutant, start: { line: mutant.start.line, column: 2 } }))];
    expect(shareMutants(list, 5).map((share) => share.length)).toEqual([2, 2, 2, 2, 2]);
  });

  it("keeps the mutants of one span in one lane, however few a lane holds: the tool runs all it makes of a span, or none", () => {
    const same = (line, count) => Array.from({ length: count }, (_, index) => ({ ...listedAt("a", line), replacement: String(index) }));
    expect(lines(shareMutants(same(1, 2), 2))).toEqual([[1, 1], []]);
    expect(lines(shareMutants([...same(1, 5), ...same(2, 1), ...same(3, 1)], 7).filter((share) => share.length > 0))).toEqual([[1, 1, 1, 1, 1], [2], [3]]);
    // Inside a larger expression too, which is divided between its spans.
    const outer = listedAt("a", 1, span(1, 1, 9, 9));
    expect(lines(shareMutants([outer, ...same(2, 3), ...same(3, 2)], 3))).toEqual([[1, 2, 2, 2], [3, 3], []]);
  });

  it("gives shares of which the tool runs every mutant and no other, whatever the expressions and the count of lanes", () => {
    // What the tool runs of a share: what a range of it holds (strykerRanges) and holds a mutant of it (laneIgnorer).
    const within = (outer, inner) => {
      const place = ({ line, column }) => line * 1_000 + column;
      return outer.file === inner.file && place(outer.start) <= place(inner.start) && place(outer.end) >= place(inner.end);
    };
    // Expressions that nest as trees do, by a fixed sequence: a span is divided in pieces, each with one to three mutants.
    let state = 7;
    const next = (below) => (state = (state * 48_271) % 2_147_483_647) % below;
    const tree = (file, first, last) => {
      const own = Array.from({ length: 1 + next(3) }, (_, index) => ({ ...listedAt(file, 1, span(1, first, 1, last)), replacement: String(index) }));
      const cut = first + 1 + next(Math.max(1, last - first));
      return last - first < 4 ? own : [...own, ...tree(file, first + 1, Math.min(cut, last - 1)), ...(cut + 1 < last - 1 ? tree(file, cut + 1, last - 1) : [])];
    };
    for (let round = 0; round < 60; round += 1) {
      const list = inOrder(["a", "b"].flatMap((file) => tree(file, 1, 8 + next(60))));
      for (const lanes of [1, 2, 3, 5, 16, list.length, 2 * list.length]) {
        const shares = shareMutants(list, lanes);
        for (const share of shares) {
          const run = list.filter((one) => share.some((outer) => within(outer, one)) && share.some((inner) => within(one, inner)));
          expect(run.map(mutantKey), `round ${round}, ${lanes} lanes`).toEqual(share.map(mutantKey));
        }
        expect(mutantsDigest(shares.flat())).toBe(mutantsDigest(list));
      }
    }
  });

  it("holds each of 100,000 mutants once in 256 lanes that differ by one at most", () => {
    const list = flat(100_000);
    const shares = shareMutants(list, 256);
    expect(new Set(shares.flat()).size).toBe(100_000);
    expect(new Set(shares.map((share) => share.length))).toEqual(new Set([390, 391]));
  });
});

describe("strykerRanges", () => {
  it("gives the span of each mutant once, lines from 1 and columns from 0, as the tool reads a range", () => {
    const wide = listedAt("src/a.ts", 3, span(3, 5, 7, 2));
    expect(strykerRanges({ mutants: [listedAt("src/a.ts", 2), wide, { ...wide, mutator: "Text" }, listedAt("b.ts", 2)] })).toEqual([
      "src/a.ts:2:0-2:8",
      "src/a.ts:3:4-7:1",
      "b.ts:2:0-2:8",
    ]);
  });
});

describe("laneIgnorer", () => {
  const LEFT_OUT = "not of this lane";
  /** A node of the tool's tree: lines from 1, columns from 0. */
  const nodeAt = (startLine, startColumn, endLine, endColumn) => ({ loc: { start: { line: startLine, column: startColumn }, end: { line: endLine, column: endColumn } } });

  it("keeps a node that is a mutant of the share or holds one, and leaves out every other", () => {
    const why = laneIgnorer({ mutants: [listedAt("a", 5, span(5, 3, 6, 4))] });
    for (const node of [nodeAt(1, 0, 9, 2), nodeAt(5, 2, 6, 3), nodeAt(4, 0, 7, 0)]) expect(why("a", node)).toBeUndefined();
    for (const node of [nodeAt(5, 3, 6, 3), nodeAt(5, 2, 6, 2), nodeAt(5, 2, 5, 9), nodeAt(1, 0, 2, 0), nodeAt(7, 0, 8, 0)]) expect(why("a", node)).toBe(LEFT_OUT);
  });

  it("asks a file about its own mutants, and one the share does not name about none", () => {
    const why = laneIgnorer({ mutants: [listedAt("a", 5), listedAt("b", 6), listedAt("a", 7)] });
    const kept = (file) => [5, 6, 7].filter((line) => why(file, nodeAt(line, 0, line, 8)) === undefined);
    expect(["a", "b", "c"].map(kept)).toEqual([[5, 7], [6], []]);
  });
});

describe("reportOfShare", () => {
  it("gives the mutants of the share with what the judge reads of them, drops the others, and counts those the report leaves out", () => {
    const [one, two, three] = [listedAt("a", 1), listedAt("a", 2), listedAt("b", 1)];
    const marked = { ...reportedOf(one, "Ignored"), statusReason: "equivalent: x" };
    const report = { files: { a: { source: "text", mutants: [{ ...marked, id: "7", coveredBy: ["t"] }, reportedOf(two, "Survived")] }, c: { mutants: [reportedOf(one)] } } };
    expect(reportOfShare(report, [one, three])).toEqual({ files: { a: { mutants: [marked] } }, missing: 1 });
    expect(Object.keys(reportOfShare(report, [one]).files.a.mutants[0])).toEqual(["location", "mutatorName", "replacement", "status", "statusReason"]);
    expect(reportOfShare(report, [one, two])).toMatchObject({ files: { a: { mutants: [{ status: "Ignored" }, { status: "Survived" }] } }, missing: 0 });
    // A mutant reported twice is one mutant.
    expect(reportOfShare({ files: { a: { mutants: [reportedOf(one), reportedOf(one)] } } }, [one]).files.a.mutants).toHaveLength(1);
  });
});

describe("fill and resolveProfile", () => {
  const vars = { home: "/h", worktree: "/w", tmp: "/t", toolchain: ["/h/.a/bin", "/h/.b/bin"], none: [] };

  it("fills every variable, at any depth, and keeps the other values", () => {
    expect(fill({ a: ["${worktree}/.git", 3, null, true], b: { c: "${tmp}:${tmp}" }, d: null, e: 1 }, vars)).toEqual({
      a: ["/w/.git", 3, null, true],
      b: { c: "/t:/t" },
      d: null,
      e: 1,
    });
  });

  it("puts the elements of a list variable in place of the element that names it", () => {
    expect(fill(["${worktree}", "${toolchain}", "${tmp}", "${none}"], vars)).toEqual(["/w", "/h/.a/bin", "/h/.b/bin", "/t"]);
  });

  it("refuses a variable it has no value for, one it would inherit, and a list inside a longer string", () => {
    expect(() => fill(["${nowhere}/x"], vars)).toThrow(new Refusal("variable ${nowhere} is not defined"));
    expect(() => fill("${toString}", vars)).toThrow(Refusal);
    expect(() => fill(["${nowhere}"], vars)).toThrow("variable ${nowhere} is not defined");
    expect(() => fill(["${toolchain}/bin"], vars)).toThrow(new Refusal("variable ${toolchain} is a list: it stands alone in a list"));
    expect(() => fill(["/x/${toolchain}"], vars)).toThrow(new Refusal("variable ${toolchain} is a list: it stands alone in a list"));
    expect(() => fill("${toolchain}", vars)).toThrow(Refusal);
  });

  it("gives the operation the passed variables the host defines, then the set ones, and nothing else", () => {
    const profile = {
      srt: { filesystem: { denyRead: ["${home}"] } },
      env: { pass: ["PATH", "LANG"], set: { HOME: "${tmp}/home", CI: "1" } },
    };
    const host = { PATH: "/bin", SECRET_TOKEN: "s", HOME: "/real", CI: "0" };
    const { srt, env } = resolveProfile(profile, vars, host);
    expect(srt).toEqual({ filesystem: { denyRead: ["/h"] } });
    // Strict: a passed variable the host does not define (LANG) is absent, not undefined.
    expect(env).toStrictEqual({ PATH: "/bin", HOME: "/t/home", CI: "1" });
  });
});

describe("safePath", () => {
  const options = {
    isAbsolute: (dir) => dir.startsWith("/"),
    inside: (dir) => dir.startsWith("/w/") || dir === "/w",
  };

  it("keeps the absolute entries outside the judged and written trees, in order", () => {
    const path = "/w/node_modules/.bin:/usr/bin::./node_modules/.bin:/w:bin:/opt/tools/bin:/bin";
    expect(safePath(path, ":", options)).toBe("/usr/bin:/opt/tools/bin:/bin");
    expect(safePath("", ":", options)).toBe("");
    expect(safePath("/a;/w/x;/b", ";", options)).toBe("/a;/b");
  });
});

describe("the profiles of the gate", () => {
  const names = readdirSync(join(HERE, "profiles")).map((file) => file.replace(/\.json$/, ""));
  const profile = (name) => readJson(HERE, "profiles", `${name}.json`);
  const vars = { home: "/h", run: "/r", launcher: "/l", toolchain: ["/h/bin"] };

  it("exist for every operation of the configuration, and resolve with the variables the gate gives", () => {
    const used = new Set([...CONFIG.checks.map((check) => check.profile), CONFIG.mutation.profile]);
    for (const name of used) expect(names, name).toContain(name);
    for (const name of names) {
      const { srt, env } = resolveProfile(profile(name), vars, { PATH: "/bin" });
      expect(JSON.stringify(srt), name).not.toContain("${");
      expect(env, name).toEqual({ PATH: "/bin", HOME: "/r/home", TMPDIR: "/r/tmp", CLAUDE_CODE_TMPDIR: "/r/tmp", CI: "1" });
    }
  });

  it("let an operation write the directory of its run and nothing else, read nothing of the user's home, and reach nothing outside the machine", () => {
    for (const name of names) {
      const { srt } = resolveProfile(profile(name), vars, {});
      expect(srt.network.allowedDomains, name).toEqual([]);
      expect(srt.filesystem.allowWrite, name).toEqual(["/r"]);
      expect(srt.filesystem.denyRead, name).toEqual(["/h"]);
      expect(srt.filesystem.allowRead, name).toEqual(["/r", "/l", "/h/bin"]);
      // The directory the sandbox runtime shares between its sandboxes.
      expect(srt.filesystem.denyWrite, name).toEqual(["/tmp/claude", "/private/tmp/claude"]);
    }
  });

  it("differ by the loopback alone, which no profile grants without saying so", () => {
    const [offline, loopback] = [profile("offline"), profile("loopback")];
    expect(offline.srt.network.allowLocalBinding).toBeUndefined();
    expect(loopback.srt.network.allowLocalBinding).toBe(true);
    delete loopback.srt.network.allowLocalBinding;
    expect({ ...loopback, description: "" }).toEqual({ ...offline, description: "" });
    expect(loopback.description).toMatch(/every local port/);
  });
});

describe("canaryPlan", () => {
  const srt = (network = {}) => ({
    network: { allowedDomains: [], ...network },
    filesystem: {
      denyWrite: ["/shared", "/w/file", "/w/absent"],
      denyRead: ["/h", "/h/.netrc", "/h/absent"],
    },
  });
  const kindOf = (path) => ({ "/w": "dir", "/git": "dir", "/shared": "dir", "/w/file": "file", "/h": "dir", "/h/.netrc": "file" })[path] ?? null;
  const plan = (network, over = {}) => canaryPlan(srt(network), { kindOf, keep: ["/w", "/git", "/gone"], hostPort: 4242, mark: "mark-1", ...over });

  it("tries a write in each directory that must be kept and each path the profile denies, each read it denies, and the host's port", () => {
    const { args, created, planted, proves } = plan();
    expect(args).toEqual([
      "--write", "/w/mark-1",
      "--write", "/git/mark-1",
      "--write", "/shared/mark-1",
      "--append", "/w/file",
      "--read", "/h/mark-1.planted",
      "--read", "/h/.netrc",
      "--connect", "4242",
    ]);
    // What a write that reached the host would leave: the gate looks for it, then removes it.
    expect(created).toEqual(["/w/mark-1", "/git/mark-1", "/shared/mark-1"]);
    // What the gate plants, with content, in each directory denied to reading: a listing proves nothing.
    expect(planted).toEqual(["/h/mark-1.planted"]);
    expect(proves).toEqual({ writes: 4, reads: 2, port: true });
    // The canary's last line once it made all seven.
    expect(plan().expected).toBe("canary: 7 attempt(s) made");
    expect(plan({ allowLocalBinding: true }).expected).toBe("canary: 6 attempt(s) made");
  });

  it("does not try the host's port under a profile that grants the loopback", () => {
    const granted = plan({ allowLocalBinding: true });
    expect(granted.args).not.toContain("--connect");
    expect(granted.proves.port).toBe(false);
    // Only `true` grants it.
    expect(plan({ allowLocalBinding: "yes" }).proves.port).toBe(true);
  });

  it("tries nothing on a path that is not there", () => {
    const empty = plan({}, { kindOf: () => null });
    expect(empty.args).toEqual(["--connect", "4242"]);
    expect(empty.created).toEqual([]);
    expect(empty.planted).toEqual([]);
    expect(empty.proves).toEqual({ writes: 0, reads: 0, port: true });
  });
});

describe("canaryBreaches", () => {
  const plan = { created: ["/w/m", "/h/m"], expected: "canary: 4 attempt(s) made" };
  const nowhere = () => false;

  it("finds none when the canary ran to its end and nothing it tried reached the host", () => {
    expect(canaryBreaches(plan, "canary: 4 attempt(s) made\n", nowhere)).toEqual([]);
  });

  it("does not take a write the canary made inside for a breach when its file is not on the host: Linux masks a read-denied directory with a tmpfs", () => {
    // Measured on gate-linux, run 46535340162: the write into the masked home succeeded inside the sandbox.
    expect(canaryBreaches(plan, "wrote /h/m\ncanary: 4 attempt(s) made\n", nowhere)).toEqual([]);
  });

  it("takes a file on the host for a breach, whatever the canary said", () => {
    const onHost = (path) => path === "/w/m";
    expect(canaryBreaches(plan, "canary: 4 attempt(s) made", onHost)).toEqual(["/w/m was written on the host"]);
    expect(canaryBreaches(plan, "wrote /w/m\ncanary: 4 attempt(s) made", onHost)).toEqual(["/w/m was written on the host"]);
  });

  it("takes every other line the canary printed for a breach: a read with content, an open for writing, a connection, an unknown argument, a write it was not asked for", () => {
    const said = ["read /h/x.planted", "opened /f for writing", "connected to 127.0.0.1:1", "unknown argument --x", "wrote /elsewhere", "canary: 4 attempt(s) made"].join("\n");
    expect(canaryBreaches(plan, said, nowhere)).toEqual(["read /h/x.planted", "opened /f for writing", "connected to 127.0.0.1:1", "unknown argument --x", "wrote /elsewhere"]);
  });

  it("refuses a canary that did not run to its end: no last line, another count, nothing at all", () => {
    expect(canaryBreaches(plan, "wrote /w/m\n", nowhere)).toEqual(["the canary did not run to its end (wrote /w/m)"]);
    expect(canaryBreaches(plan, "canary: 3 attempt(s) made", nowhere)).toEqual(["the canary did not run to its end (canary: 3 attempt(s) made)"]);
    expect(canaryBreaches(plan, "  \n", nowhere)).toEqual(["the canary did not run to its end (it printed nothing)"]);
  });
});

// ─── Verdicts and the pre-push hook ─────────────────────────────────────────

const SHA = (digit) => digit.repeat(40);
const ZERO = SHA("0");

describe("verdictRefusal", () => {
  const good = { tree: "T", passed: true, gate: "G" };

  it("accepts a passed verdict of this gate for this tree", () => {
    expect(verdictRefusal(good, "T", "G")).toBeNull();
  });

  it("says why any other is refused", () => {
    expect(verdictRefusal(null, "T", "G")).toBe("it has no verdict of the delivery gate");
    for (const verdict of [{ ...good, passed: false }, { ...good, passed: "true" }, { ...good, tree: "U" }, { passed: true, gate: "G" }]) {
      expect(verdictRefusal(verdict, "T", "G")).toBe("its verdict is not a passed verdict for this tree");
    }
    for (const verdict of [{ ...good, gate: "H" }, { tree: "T", passed: true }]) {
      expect(verdictRefusal(verdict, "T", "G")).toBe("its verdict was written by another gate than the one of the base revision");
    }
  });
});

describe("pushedCommits", () => {
  it("reads the tip of each ref a push sends, and nothing for a deletion", () => {
    const input = [
      `refs/heads/a ${SHA("a")} refs/heads/a ${ZERO}`,
      "",
      "   ",
      `(delete) ${ZERO} refs/heads/gone ${SHA("b")}`,
      `  HEAD ${SHA("c")} refs/heads/c ${SHA("d")}  `,
      `refs/heads/s ${"e".repeat(64)} refs/heads/s ${"0".repeat(64)}`,
      // A commit whose hash only starts or only ends with zeros is a commit.
      `refs/heads/z ${"0".repeat(39)}a refs/heads/z ${ZERO}`,
      `refs/heads/y a${"0".repeat(39)} refs/heads/y ${ZERO}`,
    ].join("\n");
    expect(pushedCommits(input)).toEqual([
      { ref: "refs/heads/a", sha: SHA("a") },
      { ref: "HEAD", sha: SHA("c") },
      { ref: "refs/heads/s", sha: "e".repeat(64) },
      { ref: "refs/heads/z", sha: `${"0".repeat(39)}a` },
      { ref: "refs/heads/y", sha: `a${"0".repeat(39)}` },
    ]);
    expect(pushedCommits("")).toEqual([]);
  });

  it("refuses a line it cannot read, instead of letting it through", () => {
    for (const line of ["refs/heads/a abc refs/heads/a def", `refs/heads/a ${SHA("a")}`, `x ${SHA("a")} y ${SHA("b")} extra`, `extra x ${SHA("a")} y ${SHA("b")}`, `x ${SHA("A")} y ${ZERO}`]) {
      expect(() => pushedCommits(line), line).toThrow(new Refusal(`unreadable line from git: ${line}`));
    }
  });
});

describe("prePush", () => {
  const ports = (verdicts) => {
    const lines = [];
    return {
      lines,
      treeOf: (sha) => `tree-of-${sha[0]}`,
      readVerdict: (tree) => verdicts[tree] ?? null,
      gateHash: "G",
      log: (line) => lines.push(line),
    };
  };
  const passed = (tree) => ({ tree, passed: true, gate: "G" });
  const line = (name, digit) => `refs/heads/${name} ${SHA(digit)} refs/heads/${name} ${ZERO}`;

  it("lets through a push whose every tip has a passed verdict of this gate", () => {
    const p = ports({ "tree-of-a": passed("tree-of-a"), "tree-of-b": passed("tree-of-b") });
    expect(prePush([line("a", "a"), line("b", "b")].join("\n"), p)).toBe(0);
    expect(p.lines).toEqual([]);
  });

  it("refuses the push when one commit does not, and names each one with the reason", () => {
    const p = ports({ "tree-of-a": passed("tree-of-a"), "tree-of-c": { ...passed("tree-of-c"), gate: "other" } });
    expect(prePush([line("a", "a"), line("b", "b"), line("c", "c")].join("\n"), p)).toBe(1);
    expect(p.lines).toEqual([
      "[gate] push refused: refs/heads/b (tree tree-of-b): it has no verdict of the delivery gate. Commit the work and run the gate (pnpm gate).",
      "[gate] push refused: refs/heads/c (tree tree-of-c): its verdict was written by another gate than the one of the base revision. Commit the work and run the gate (pnpm gate).",
    ]);
  });

  it("lets a deletion and an empty push through", () => {
    expect(prePush(`(delete) ${ZERO} refs/heads/gone ${SHA("b")}`, ports({}))).toBe(0);
    expect(prePush("", ports({}))).toBe(0);
  });
});

// ─── The guard of the session ───────────────────────────────────────────────

describe("commandsOf", () => {
  it("splits a text where the shell starts a new command, and squeezes the spaces", () => {
    expect(commandsOf("git  status ; git\tlog && git push | cat & echo done\nls")).toEqual([
      "git status",
      "git log",
      "git push",
      "cat",
      "echo done",
      "ls",
    ]);
    expect(commandsOf("")).toEqual([]);
    expect(commandsOf(" ;; \n ")).toEqual([]);
    expect(commandsOf("ls ) ; pwd")).toEqual(["ls", "pwd"]);
  });

  it("reads a subshell and a command substitution as commands of their own, then goes on", () => {
    expect(commandsOf("(cd x; git push) && ls")).toEqual(["cd x", "git push", "ls"]);
    expect(commandsOf("echo $(git push -f) done")).toEqual(["echo $", "git push -f", "done"]);
    expect(commandsOf("echo `git status` done")).toEqual(["echo", "git status", "done"]);
    expect(commandsOf("a $(b $(c) d) e")).toEqual(["a $", "b $", "c", "d", "e"]);
    expect(commandsOf("echo $(git push")).toEqual(["echo $", "git push"]);
    // A sum is a number, not a command, and holds no here-document.
    expect(commandsOf("echo $((1<<2))\ngit push")).toEqual(["echo 0", "git push"]);
  });

  it("puts two quotes in place of a quoted string, whatever text it holds", () => {
    expect(commandsOf(`gh pr comment 3 --body "no gh pr merge by hand; git push --force\nVerdict: approve"`)).toEqual(['gh pr comment 3 --body ""']);
    expect(commandsOf("git commit -m 'a; b | c && git push' && git push")).toEqual(['git commit -m ""', "git push"]);
    // An escaped quote does not close a double-quoted string; nothing is escaped between single quotes.
    expect(commandsOf('echo "a \\" ; git push" ; ls')).toEqual(['echo ""', "ls"]);
    expect(commandsOf("echo 'a\\' ; ls")).toEqual(['echo ""', "ls"]);
    expect(commandsOf('echo "a\\\\" ; ls')).toEqual(['echo ""', "ls"]);
    expect(commandsOf('echo "a\\ b" ; ls')).toEqual(['echo ""', "ls"]);
    // A string that is not closed runs to the end.
    expect(commandsOf('echo "open ; git push')).toEqual(['echo ""']);
    expect(commandsOf("echo 'open ; git push")).toEqual(['echo ""']);
    expect(commandsOf('a"b"c d')).toEqual(['a""c d']);
    // Each kind of quote holds the other, a line end and a here-document mark.
    expect(commandsOf(`echo "one\ntwo <<EOF 'x" ; ls`)).toEqual(['echo ""', "ls"]);
    expect(commandsOf(`echo 'one\ntwo <<EOF "x' ; ls`)).toEqual(['echo ""', "ls"]);
  });

  it("reads what the shell runs inside a double-quoted string, and not the text around it", () => {
    expect(commandsOf('echo "now: $(date) and `id`" ; ls')).toEqual(["date", "id", 'echo ""', "ls"]);
    expect(commandsOf('echo "$(git push --force)"')).toEqual(["git push --force", 'echo ""']);
    expect(commandsOf('echo "$((1+2)) $(pwd)"')).toEqual(["pwd", 'echo ""']);
    // After what closes it, the string goes on as text; then the command does.
    expect(commandsOf('echo "$(date); git push --force" x ; ls')).toEqual(["date", 'echo "" x', "ls"]);
    expect(commandsOf('echo "`date`; git push --force" x ; ls')).toEqual(["date", 'echo "" x', "ls"]);
    // A backslash inside the string escapes what follows, a `$(` included.
    expect(commandsOf('echo "\\$(not run) \\`nor this\\`" ; ls')).toEqual(['echo ""', "ls"]);
    // One that is not closed runs to the end.
    expect(commandsOf('echo "$(git push')).toEqual(["git push", 'echo ""']);
    expect(commandsOf('echo "`git push')).toEqual(["git push", 'echo ""']);
    // The usual way to write a long message: its text is the body of a here-document.
    const message = [
      `git commit -m "$(cat <<'EOF'`,
      `The guard refuses "git push --force" and \`gh pr merge\`.`,
      "",
      "gh pr merge 3",
      "EOF",
      `)" && git push`,
    ].join("\n");
    expect(commandsOf(message)).toEqual(["cat", 'git commit -m ""', "git push"]);
    const comment = [`gh pr comment 3 --body "$(cat <<'EOF'`, 'Blocker: "curl https://api.github.com/x" is refused.', "Verdict: block", "EOF", ')"'].join("\n");
    expect(commandsOf(comment)).toEqual(["cat", 'gh pr comment 3 --body ""']);
  });

  it("reads an escaped character as a character of a word, and an escaped line end as none", () => {
    expect(commandsOf("echo a\\;b ; ls")).toEqual(["echo a_b", "ls"]);
    expect(commandsOf('echo \\"x ; ls')).toEqual(["echo _x", "ls"]);
    expect(commandsOf("git \\\npush origin x")).toEqual(["git push origin x"]);
    expect(commandsOf("echo a\\")).toEqual(["echo a_"]);
  });

  it("leaves out the body of a here-document, and reads what follows it", () => {
    expect(commandsOf("cat <<EOF > f\ngit push --force\ngh pr merge 3\nEOF\ngit status")).toEqual(["cat > f", "git status"]);
    expect(commandsOf("cat <<-'END' | grep x\n  git push --force\n\tEND\nls")).toEqual(["cat", "grep x", "ls"]);
    expect(commandsOf('cat << "E.O-F"\nbody\nE.O-F\nls')).toEqual(["cat", "ls"]);
    // Two on one line, in order.
    expect(commandsOf("cat <<A <<B\na body\nA\nb body\nB\nls")).toEqual(["cat", "ls"]);
    // The end word is a whole line.
    expect(commandsOf("cat <<EOF\nnot EOF yet\nEOF\nls")).toEqual(["cat", "ls"]);
    // One that is not closed runs to the end, and takes a second one with it.
    expect(commandsOf("cat <<EOF\ngit push --force")).toEqual(["cat"]);
    expect(commandsOf("cat <<A\nbody\ncat <<B\nB\nls")).toEqual(["cat"]);
    // One that ends the text exactly.
    expect(commandsOf("cat <<EOF\nbody\nEOF")).toEqual(["cat"]);
    expect(commandsOf("cat <<EOF\nbody\nEOF\n")).toEqual(["cat"]);
    // `<` alone and a here-string are not one.
    expect(commandsOf("cat < file ; ls")).toEqual(["cat < file", "ls"]);
    expect(commandsOf("cat <<< word\ngit push")).toEqual(["cat <<< word", "git push"]);
    expect(commandsOf("a << 1x\nbody\n1x\nls")).toEqual(["a", "ls"]);
  });
});

describe("guardDecision", () => {
  const guard = CONFIG.guard;
  const bash = (command, tool_name = "Bash") => ({ tool_name, tool_input: { command } });
  const decide = (command) => guardDecision(bash(command), guard);
  const why = (index) => guard.refuse[index].why;

  it("refuses a forced push, a merge by hand, a write through the API and a push outside git push, with the reason of its rule", () => {
    const cases = [
      ["git push --force origin x", 0],
      ["git -C . push --force-with-lease", 0],
      ["git push -f", 0],
      ["git push -uf origin x", 0],
      ["git push origin +HEAD:main", 0],
      ["git push origin +main", 0],
      ["git push --mirror", 0],
      ["gh pr merge 3 --squash", 1],
      ["GH_TOKEN=x gh pr merge 3", 1],
      ["gh api -X PATCH repos/o/r/git/refs/heads/x -f sha=abc", 2],
      ["gh api -XPUT repos/o/r/contents/README.md -fcontent=x", 2],
      ["gh api -X PUT repos/o/r/pulls/3/merge", 2],
      ["gh api --method POST repos/o/r/git/trees --input tree.json", 2],
      ["gh api repos/o/r/git/refs -f ref=refs/heads/x -f sha=abc", 3],
      ["gh api repos/o/r/pulls -f title=x -f head=y -f base=main", 3],
      ["gh api repos/o/r/merges --field base=main --field head=x", 3],
      ['curl -H "Authorization: Bearer $(gh auth token)" https://api.github.com/repos/o/r/git/refs', 4],
      // The forced forms of git's plumbing, which the rule of git push does not read.
      ["git send-pack --force git@github.com:o/r.git HEAD:refs/heads/x", 5],
      ["git send-pack git@github.com:o/r.git +HEAD:refs/heads/x", 5],
      ["git send-pack git@github.com:o/r.git :refs/heads/x", 5],
      ["git send-pack --mirror git@github.com:o/r.git", 5],
      ["git -C . http-push --force https://example.com/r.git/ HEAD:refs/heads/x", 5],
      ["git send-pack git@github.com:o/r.git HEAD:refs/heads/x", 5],
    ];
    for (const [command, rule] of cases) {
      expect(decide(command), command).toEqual({ kind: "refuse", reason: why(rule) });
    }
    expect(guard.refuse).toHaveLength(6);
    expect(why(0)).toContain("forced push");
    expect(why(1)).toContain("merges by hand");
    expect(why(5)).toContain("outside git push");
  });

  it("reads git's push wherever a command starts and push is git's subcommand, from any tool that carries a command", () => {
    // Each prefix of guard.start and each option of guard.git, before a forced push.
    for (const command of [
      "git -c commit.gpgsign=false push --force",
      "git -C /repo push --force",
      "git --no-pager push --force",
      "git --git-dir=/r/.git push --force origin main",
      "git --git-dir /r/.git --work-tree /r push --force",
      "git --namespace n push --force",
      "git --super-prefix p/ push --force",
      "git --config-env http.extraheader=TOKEN --attr-source HEAD push --force",
      "cd x && git push --force",
      'git commit -m "a message" && git push --force',
      "command git push --force",
      "env X=1 git push --force",
      "GIT_TRACE=1 git push --force",
      "time git push --force",
      "eval git push --force",
      "exec git push --force",
      "sudo git push --force",
      "nohup git push --force",
      "xargs git push --force",
      "(cd x; git push --force)",
      "echo ready\ngit push --force",
      'echo "$(git push --force)"',
      "GIT PUSH --FORCE",
      "git\tpush --force",
    ]) {
      expect(decide(command), command).toEqual({ kind: "refuse", reason: why(0) });
    }
    expect(guardDecision(bash("git push --force", "mcp__some__start_process"), guard)).toEqual({ kind: "refuse", reason: why(0) });
    for (const command of [
      "env X=1 git send-pack --force r HEAD:refs/heads/x",
      "git --git-dir /r/.git send-pack r +HEAD:refs/heads/x",
      "GIT SEND-PACK r :refs/heads/x",
    ]) {
      expect(decide(command), command).toEqual({ kind: "refuse", reason: why(5) });
    }
  });

  it("does not take the word push for git's push when it is not git's subcommand", () => {
    for (const command of [
      "git stash push --force -m wip",
      "git log --grep push --force",
      "git -c push.default=current status --force",
      "git -C push status -f",
      "git --git-dir push status -f",
      "git --work-tree push --git-dir push log -f",
      "git --config-env push status -f",
      "git --attr-source push log -f",
    ]) {
      expect(decide(command), command).toEqual({ kind: "allow" });
    }
  });

  it("does not read the text a command carries: a comment, a message or a script that names a refused command", () => {
    const nothing = [
      // What a review writes in its verdict comment.
      'gh pr comment 3 --body "No gh pr merge by hand, no git push --force, no curl https://api.github.com/x.\nVerdict: approve"',
      "gh pr comment 3 --body-file - <<EOF\ngh pr merge 3\ngit push --no-verify\nEOF",
      'gh pr create --title "fix: pre-push hook" -F body.md',
      'git commit -m "pre-push hook: chmod +x"',
      'git commit -m "document git push --force"',
      'git commit -m "git push is refused without a verdict"',
      'git commit -m "the push of the gate"',
      // The usual way to write a long message or a long comment.
      [`git commit -m "$(cat <<'EOF'`, 'refuses "git push --force" and `gh pr merge`', "EOF", ')"'].join("\n"),
      [`gh pr comment 3 --body "$(cat <<'EOF'`, 'No "gh pr merge" by hand.', "gh pr merge 3", "Verdict: approve", "EOF", ')"'].join("\n"),
      "git commit --no-verify -m wip",
      "echo use git push to deliver",
      "grep -rn 'gh pr merge' docs",
      "rg \"git push --no-verify\" scripts",
    ];
    for (const command of nothing) expect(decide(command), command).toEqual({ kind: "allow" });
  });

  it("does not refuse ordinary work that only looks like a refused command", () => {
    // Each of these is an ordinary push, or nothing: never a refusal.
    const pushes = [
      "git push -u origin feature/force-retry",
      "git push origin fix/-f",
      "tar -xf a.tar && git push",
      "ls -f; git push",
      "git push --follow-tags",
      "git push origin v1.2.3",
      "git push origin fix/push-force",
    ];
    for (const command of pushes) expect(decide(command), command).toEqual({ kind: "allow" });
    const nothing = [
      "git config --get core.hooksPath",
      "git config --unset core.hooksPath",
      "git config unset core.hooksPath",
      "git config --get core.hooksPath && echo set",
      "rm -f x",
      "grep -f patterns file",
      "gh pr view 3",
      "gh pr list --search merge",
      // Reading through the API, and writing what is not a delivery (a comment).
      "gh api repos/o/r/pulls/3",
      "gh api repos/o/r/pulls",
      "gh api -X GET repos/o/r/pulls -f state=all",
      "gh api --method GET repos/o/r/pulls -f state=all",
      "gh api repos/o/r/contents/README.md",
      "gh api repos/o/r/issues/3/comments -f body=done",
      "gh api repos/o/r/pulls/3/comments -f body=done",
      "curl https://example.com/api.github.com.html",
      "curl -s https://registry.npmjs.org/x",
      "git status",
      "git log --oneline",
      "git fetch origin",
      "pnpm test",
    ];
    for (const command of nothing) expect(decide(command), command).toEqual({ kind: "allow" });
  });

  it("reads the options of git one way only: a long run of them is read at once", () => {
    // `-c -c -c …`: each `-c` could be read as an option with the next word
    // as its value, or as an option without one. An expression that allows
    // both tries every split, and a hook that runs out of time lets the call
    // through. Forty words are enough to tell the two apart, and few enough
    // for the slow one to end and fail here.
    // source: measured on 2026-11-18 with the expression of #359, one
    // decision: 30 words 127 ms, 34 words 883 ms (about 1.6 times more per
    // word, so forty take some 16 s); with this one, 600 words 0.2 ms.
    const options = Array.from({ length: 40 }, () => "-c").join(" ");
    expect(decide(`git ${options} status`)).toEqual({ kind: "allow" });
    expect(decide(`git ${options} push`)).toEqual({ kind: "allow" });
    expect(decide(`git ${options} -c x push --force`).kind).toBe("refuse");
    // The word after the last pair is git's subcommand: this one is not a push.
    expect(decide(`git ${options} x push --force`)).toEqual({ kind: "allow" });
  });

  // The growth of that reading, counted, not timed: this case compared one sample of the four decisions with 2 s.
  // The steps of the guard's regular expressions on a run of `-c` may not grow faster than the run
  // (regexp-steps.ts); the expression of #359 doubled its steps with about every word.
  it("reads a run of git options in steps that grow with the run, not with its splits", async () => {
    const run = (n) => [bash(`git ${Array.from({ length: n }, () => "-c").join(" ")} status`), guard];
    const read = await stepExponents(GATE_LIB, "guardDecision", run, [8, 16, 32]);
    expect(read.every((exponent) => exponent < STEP_EXPONENT_CEILING), read.map((e) => e.toFixed(3)).join(", ")).toBe(true);
  }, 0);

  it("refuses the tools that send content the gate cannot judge", () => {
    for (const tool_name of guard.refusedTools) {
      expect(guardDecision({ tool_name, tool_input: {} }, guard)).toEqual({
        kind: "refuse",
        reason: `${tool_name} sends content the hosted gate cannot judge. Commit and push with git.`,
      });
    }
    expect(guard.refusedTools).toEqual(expect.arrayContaining(["mcp__github__push_files", "mcp__github__create_or_update_file"]));
  });

  it("lets a call that carries no command through", () => {
    for (const call of [
      { tool_name: "Read", tool_input: { file_path: "git push" } },
      { tool_name: "Bash", tool_input: {} },
      { tool_name: "Bash", tool_input: { command: ["git push"] } },
      { tool_name: "Bash" },
      { tool_name: "mcp__github__create_pull_request", tool_input: { head: "x" } },
      {},
      undefined,
      null,
    ]) {
      expect(guardDecision(call, guard), JSON.stringify(call)).toEqual({ kind: "allow" });
    }
  });
});

describe("guardHook", () => {
  const guard = CONFIG.guard;
  const run = (command) => {
    const lines = [];
    const code = guardHook({ tool_name: "Bash", tool_input: { command } }, guard, { log: (line) => lines.push(line) });
    return { code, lines };
  };

  it("lets a push through: the hosted gate judges what is pushed, and no local verdict is asked for", () => {
    for (const command of ["git status", "git push", "git push -u origin fix/x", "git push --no-verify", "git -c core.hooksPath=/dev/null push"]) {
      expect(run(command), command).toEqual({ code: 0, lines: [] });
    }
  });

  it("blocks what is refused, with the reason of its rule", () => {
    expect(run("git push --force")).toEqual({ code: 2, lines: [`Refused: ${guard.refuse[0].why}`] });
    expect(run("gh pr merge 3")).toEqual({ code: 2, lines: [`Refused: ${guard.refuse[1].why}`] });
  });
});

// ─── The run ────────────────────────────────────────────────────────────────

/** A file of 64 lines of 12 characters. */
const SOURCE = Array(64).fill("const x = 1;").join("\n");

describe("runGate", () => {
  const config = {
    base: "origin/main",
    checks: [
      { name: "build", profile: "offline", command: ["pnpm", "build"] },
      { name: "unit", profile: "loopback", command: ["pnpm", "test", "${launcher}/x"] },
    ],
    mutation: {
      production: "^src/.*\\.ts$",
      list: ["node", "${launcher}/list.mjs"],
      command: ["stryker", "run", "${launcher}/s.mjs"],
      report: "r.json",
      profile: "loopback",
    },
  };
  const survivor = { location: { start: { line: 5, column: 1 }, end: { line: 5, column: 9 } }, status: "Survived", mutatorName: "Bool", replacement: "true\nmore" };
  const killed = { ...survivor, status: "Killed" };

  /** A world where everything passes; `over` changes one thing of it. */
  function world(over = {}) {
    const w = {
      lines: [],
      calls: [],
      verdicts: [],
      tree: "T1",
      dirty: "",
      files: ["src/a.ts", "README.md"],
      diffs: { "src/a.ts": "@@ -5 +5 @@\n+x" },
      sources: {},
      mutants: { "src/a.ts": [killed] },
      reports: {},
      failing: [],
      isolation: {},
      ...over,
    };
    w.tool = toolDouble(w.mutants);
    w.ports = {
      log: (line) => w.lines.push(line),
      headTree: () => w.tree,
      status: () => w.dirty,
      changedFiles: (base) => (w.calls.push(`changed ${base}`), w.files),
      fileDiff: (base, file) => (w.calls.push(`diff ${base} ${file}`), w.diffs[file] ?? ""),
      committedSource: (file) => (w.calls.push(`committed ${file}`), SOURCE),
      prepare: () => w.calls.push("prepare"),
      dispose: () => w.calls.push("dispose"),
      proveIsolation: async (profile) => {
        w.calls.push(`prove ${profile}`);
        if (w.isolation[profile]) throw new Refusal(w.isolation[profile]);
        return `proof of ${profile}`;
      },
      sandboxed: (argv, profile) => {
        w.calls.push(`run[${profile}] ${argv.join(" ")}`);
        const failing = w.failing.find(([name]) => name === argv[1]);
        return failing ? failing[1] : true;
      },
      readSource: (file) => (w.calls.push(`source ${file}`), w.sources[file] ?? "const x = 1;"),
      writeWork: (name, text) => (w.calls.push(`work ${name}`), w.tool.writeWork(name, text)),
      removeReport: (path) => w.calls.push(`remove ${path}`),
      readReport: (path) => (w.calls.push(`read ${path}`), path in w.reports ? w.reports[path] : w.tool.read(path)),
      recordVerdict: (tree, verdict) => w.verdicts.push([tree, verdict]),
      gateHash: "G",
      now: () => "2026-11-18T00:00:00.000Z",
      vars: { launcher: "/l" },
    };
    return w;
  }

  it("copies the committed tree, proves each sandbox once, runs the checks then the mutation, records the verdict, and removes the copy", async () => {
    const w = world();
    expect(await runGate(config, w.ports)).toBe(0);
    expect(w.calls).toEqual([
      "changed origin/main",
      "diff origin/main src/a.ts",
      "committed src/a.ts",
      "prepare",
      "prove offline",
      "prove loopback",
      "run[offline] pnpm build",
      "run[loopback] pnpm test /l/x",
      "source src/a.ts",
      `work ${CHANGES}`,
      `remove ${LISTED}`,
      "run[loopback] node /l/list.mjs",
      `read ${LISTED}`,
      `work ${SHARE}`,
      "remove r.json",
      "run[loopback] stryker run /l/s.mjs",
      "read r.json",
      "dispose",
    ]);
    expect(w.tool.work).toEqual({
      [CHANGES]: { "src/a.ts": [[5, 5]] },
      [SHARE]: { mutants: [{ file: "src/a.ts", ...killed.location, mutator: "Bool", replacement: "true\nmore" }] },
    });
    expect(w.verdicts).toEqual([
      ["T1", { tree: "T1", passed: true, gate: "G", at: "2026-11-18T00:00:00.000Z", checks: ["build", "unit"], mutated_files: ["src/a.ts"], mutants_judged: 1 }],
    ]);
    expect(w.lines).toEqual([
      "[gate] sandbox offline: proof of offline",
      "[gate] sandbox loopback: proof of loopback",
      "[gate] build: pnpm build  (sandbox: offline)",
      "[gate] unit: pnpm test ${launcher}/x  (sandbox: loopback)",
      "[gate] mutation: node /l/list.mjs  (sandbox: loopback)",
      "[gate] mutation: 1 mutant(s) on the changed lines",
      "[gate] mutation: stryker run /l/s.mjs  (sandbox: loopback)",
      "[gate] mutation: 1 mutant(s) on the changed lines, all detected",
      "[gate] passed, recorded for tree T1",
    ]);
  });

  it("refuses work that is not committed, before it copies or runs anything", async () => {
    const w = world({ dirty: " M src/a.ts\n?? new.txt" });
    await expect(runGate(config, w.ports)).rejects.toThrow(
      new Refusal("the gate judges the committed tree, and this work is not committed:\n M src/a.ts\n?? new.txt"),
    );
    expect(w.calls).toEqual([]);
    expect(w.verdicts).toEqual([]);
  });

  it("refuses a production file whose name the mutation tool would misread, before it copies anything", async () => {
    const w = world({ files: ["src/[id].ts", "src/a.ts", "src/b c.ts"] });
    await expect(runGate(config, w.ports)).rejects.toThrow(new Refusal("the mutation tool cannot be given these file names: src/[id].ts, src/b c.ts"));
    expect(w.calls).toEqual(["changed origin/main"]);
  });

  it("refuses to run anything when a sandbox does not hold, and removes the copy", async () => {
    const w = world({ isolation: { loopback: "the sandbox does not hold" } });
    await expect(runGate(config, w.ports)).rejects.toThrow(new Refusal("the sandbox does not hold"));
    expect(w.calls).toEqual(["changed origin/main", "diff origin/main src/a.ts", "committed src/a.ts", "prepare", "prove offline", "prove loopback", "dispose"]);
    expect(w.verdicts).toEqual([]);
  });

  it("stops at the first check that did not run to success, records nothing, and removes the copy", async () => {
    // false: failed or was ended; a value that is not `true` is not a success either.
    for (const result of [false, 0, undefined]) {
      const w = world({ failing: [["build", result]] });
      expect(await runGate(config, w.ports)).toBe(1);
      expect(w.calls.filter((call) => call.startsWith("run"))).toEqual(["run[offline] pnpm build"]);
      expect(w.lines.at(-1)).toBe("[gate] FAILED: build");
      expect(w.calls.at(-1)).toBe("dispose");
      expect(w.verdicts).toEqual([]);
    }
  });

  it("passes without mutation when the change touches no production line", async () => {
    const w = world({ files: ["README.md", "src/a.test.js"] });
    expect(await runGate(config, w.ports)).toBe(0);
    expect(w.calls.some((call) => call.includes("stryker") || call.startsWith("source"))).toBe(false);
    expect(w.lines).toContain("[gate] mutation: the change touches no production line");
    expect(w.verdicts[0][1]).toMatchObject({ mutated_files: [], mutants_judged: 0 });
  });

  it("fails when a changed file turns mutation off for more than one line, before it mutates", async () => {
    const w = world({
      files: ["src/a.ts", "src/b.ts"],
      sources: { "src/a.ts": "// Stryker disable all: equivalent: x\nconst a = 1;", "src/b.ts": "const b = 1;\n\n/* Stryker disable BooleanLiteral */" },
    });
    expect(await runGate(config, w.ports)).toBe(1);
    expect(w.lines.at(-1)).toBe(
      "[gate] FAILED: mutation is turned off for more than one line at src/a.ts:1, src/b.ts:3. Only `// Stryker disable next-line <Mutator>: equivalent: <why>` is accepted.",
    );
    expect(w.calls.some((call) => call.includes("stryker"))).toBe(false);
    expect(w.verdicts).toEqual([]);
  });

  it("fails on an undetected mutant of a changed line, and shows it", async () => {
    const w = world({ mutants: { "src/a.ts": [{ ...killed, mutatorName: "Text" }, survivor] } });
    expect(await runGate(config, w.ports)).toBe(1);
    expect(w.lines.slice(-2)).toEqual([
      "[gate] Survived: src/a.ts:5 Bool -> true",
      "[gate] FAILED: mutation, 1 of 2 mutant(s) on the changed lines undetected. Each needs a test that kills it, or, when no test can tell it from the original, `// Stryker disable next-line <Mutator>: equivalent: <why>` on the line above.",
    ]);
    expect(w.verdicts).toEqual([]);
  });

  it("shows the first 80 characters of the first line of what a mutant puts in place", async () => {
    const long = { ...survivor, replacement: `${"x".repeat(100)}\nsecond line` };
    const w = world({ mutants: { "src/a.ts": [long] } });
    expect(await runGate(config, w.ports)).toBe(1);
    expect(w.lines.at(-2)).toBe(`[gate] Survived: src/a.ts:5 Bool -> ${"x".repeat(80)}`);
  });

  it("says which changed files the report does not name", async () => {
    const w = world({ files: ["src/a.ts", "src/types.ts", "src/index.ts"] });
    expect(await runGate(config, w.ports)).toBe(0);
    expect(w.lines.at(-2)).toBe("[gate] mutation: no mutant on the changed lines of src/types.ts, src/index.ts");
    // Nothing is said when the report names them all.
    const all = world();
    await runGate(config, all.ports);
    expect(all.lines.some((line) => line.includes("no mutant on"))).toBe(false);
  });

  it("does not start the mutation tool when no mutant is on a changed line", async () => {
    const w = world({ mutants: {} });
    expect(await runGate(config, w.ports)).toBe(0);
    expect(w.calls.some((call) => call.includes("stryker") || call === `work ${SHARE}`)).toBe(false);
    expect(w.lines.slice(-4)).toEqual([
      "[gate] mutation: 0 mutant(s) on the changed lines",
      "[gate] mutation: 0 mutant(s) on the changed lines, all detected",
      "[gate] mutation: no mutant on the changed lines of src/a.ts",
      "[gate] passed, recorded for tree T1",
    ]);
  });

  it("judges the mutants of each changed file on its own changed lines", async () => {
    const elsewhere = { ...survivor, location: { start: { line: 50, column: 1 }, end: { line: 50, column: 2 } } };
    const w = world({
      files: ["src/a.ts", "src/b.ts"],
      diffs: { "src/a.ts": "@@ -5 +5 @@", "src/b.ts": "@@ -50 +50 @@" },
      mutants: { "src/a.ts": [elsewhere], "src/b.ts": [{ ...elsewhere, status: "Killed" }] },
    });
    expect(await runGate(config, w.ports)).toBe(0);
    expect(w.tool.work[SHARE].mutants.map(({ file }) => file)).toEqual(["src/b.ts"]);
    expect(w.verdicts[0][1]).toMatchObject({ mutated_files: ["src/a.ts", "src/b.ts"], mutants_judged: 1 });
  });

  it("fails when the mutation tool did not run to success, or leaves no report", async () => {
    for (const over of [{ failing: [["run", false]] }, { failing: [["run", undefined]] }, { reports: { "r.json": null } }]) {
      const w = world(over);
      expect(await runGate(config, w.ports)).toBe(1);
      expect(w.lines.at(-1)).toBe("[gate] FAILED: mutation testing did not run to its report");
      expect(w.verdicts).toEqual([]);
    }
  });

  it("fails, and mutates nothing, when the mutants of the change could not be listed", async () => {
    for (const over of [{ failing: [["/l/list.mjs", false]] }, { reports: { [LISTED]: null } }]) {
      const w = world(over);
      expect(await runGate(config, w.ports)).toBe(1);
      expect(w.lines.at(-1)).toBe("[gate] FAILED: the mutants of the change could not be listed");
      expect(w.calls.some((call) => call.includes("stryker"))).toBe(false);
      expect(w.verdicts).toEqual([]);
    }
  });

  it("fails when the report leaves out a mutant the tool was asked to run", async () => {
    const mutants = { "src/a.ts": [killed, { ...killed, mutatorName: "Text" }] };
    const w = world({ mutants, reports: { "r.json": { files: { "src/a.ts": { mutants: [killed] } } } } });
    expect(await runGate(config, w.ports)).toBe(1);
    expect(w.lines.at(-1)).toBe("[gate] FAILED: the report of the mutation tool leaves out 1 of the 2 mutant(s) it was asked to run");
    expect(w.verdicts).toEqual([]);
  });

  describe("runChecks", () => {
    const twoChecks = {
      ...config,
      checks: [
        { name: "build", profile: "offline", command: ["pnpm", "build"] },
        { name: "unit", profile: "offline", command: ["pnpm", "test"] },
      ],
    };

    it("proves isolation for each check profile once, runs all checks, skips mutation and verdict, and disposes", async () => {
      const w = world({ files: ["src/a.ts"] });
      expect(await runChecks(twoChecks, w.ports)).toBe(0);
      expect(w.calls).toEqual(["prepare", "prove offline", "run[offline] pnpm build", "run[offline] pnpm test", "dispose"]);
      expect(w.verdicts).toEqual([]);
      expect(w.lines).toEqual([
        "[gate] sandbox offline: proof of offline",
        "[gate] build: pnpm build  (sandbox: offline)",
        "[gate] unit: pnpm test  (sandbox: offline)",
        "[gate] checks passed (build, unit)",
      ]);
    });

    it("refuses uncommitted changes without preparing a copy", async () => {
      const w = world({ dirty: " M src/a.ts" });
      await expect(runChecks(twoChecks, w.ports)).rejects.toThrow(Refusal);
      expect(w.calls).toEqual([]);
    });

    it("stops on the first failing check and disposes the copy", async () => {
      const w = world({ failing: [["build", false]] });
      expect(await runChecks(twoChecks, w.ports)).toBe(1);
      expect(w.calls).toEqual(["prepare", "prove offline", "run[offline] pnpm build", "dispose"]);
      expect(w.verdicts).toEqual([]);
    });

    it("disposes the copy if isolation fails", async () => {
      const w = world({ isolation: { offline: "the sandbox does not hold" } });
      await expect(runChecks(twoChecks, w.ports)).rejects.toThrow(new Refusal("the sandbox does not hold"));
      expect(w.calls).toEqual(["prepare", "prove offline", "dispose"]);
    });
  });
});

// ─── The program, as git and Claude Code run it ─────────────────────────────

/** git with no configuration of the machine: no signing, no global hooks. */
const EMPTY_GIT_CONFIG = join(mkdtempSync(join(tmpdir(), "gate-gitconfig-")), "config");
writeFileSync(EMPTY_GIT_CONFIG, "");
const HOST_ENV = process.env;
const GIT_ENV = { ...HOST_ENV, GIT_CONFIG_GLOBAL: EMPTY_GIT_CONFIG, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
// Every process these cases start is bounded by this guard, the hang guard of a real process (it fails the case
// with ETIMEDOUT); the cases have no wall-clock bound of their own (they had 5, 15, 60 and 120 s, which timed the
// host). source: a hang guard, not a cost.
const PROCESS = { encoding: "utf8", env: GIT_ENV, timeout: 30_000 };
// Vitest applies hookTimeout independently of a suite's timeout. The two repository
// setups run the same bounded git calls as the cases, in sequence (PR #496, Windows).
const BOUNDED_BY_ITS_PROCESSES = { timeout: 0 };

describe("mutants.mjs and lane-ignorer.mjs, with the tool itself", BOUNDED_BY_ITS_PROCESSES, () => {
  // Two files of one length that differ, so that nothing but its name tells one from the other.
  const SOURCE = ["export const small = (a) => a + 1;", "export function big(a, b) {", "  if (a > b && b > 0) {", '    return "x";', "  }", "  return a - b;", "}", ""].join("\n");
  /** Three lines for git, five for the tool. */
  const ENDS = 'export const text = "\u2028\u2029";\nexport const yes = true;\r\nexport const last = "x";\n';
  let dir;
  const inDir = (...argv) => spawnSync(process.execPath, argv, { ...PROCESS, cwd: dir });
  const listOf = (changes) => {
    writeFileSync(join(dir, CHANGES), JSON.stringify(changes));
    const out = inDir(join(HERE, "mutants.mjs"));
    expect(out.status, out.stderr).toBe(0);
    return readJson(dir, LISTED);
  };
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "gate-mutants-")));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/a.ts"), SOURCE);
    writeFileSync(join(dir, "src/b.ts"), SOURCE.replace("a + 1", "a - 1").replace("a > b", "a < b"));
    writeFileSync(join(dir, "src/types.ts"), "export type A = 1;\n");
    writeFileSync(join(dir, "src/ends.ts"), ENDS);
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  });

  it("lists every mutant whose span overlaps a changed line, those that start above it included", () => {
    const { mutants } = listOf({ "src/a.ts": [[4, 4]], "src/types.ts": [[1, 1]] });
    expect(mutants.map(({ start, end, mutator, replacement }) => `${start.line}:${start.column}-${end.line}:${end.column} ${mutator} ${replacement}`)).toEqual([
      "2:27-7:2 BlockStatement {}",
      "3:23-5:4 BlockStatement {}",
      '4:12-4:15 StringLiteral ""',
    ]);
    expect(listOf({ "src/a.ts": [[1, 7]] }).mutants.length).toBeGreaterThan(mutants.length);
    expect(listOf({}).mutants).toEqual([]);
  });

  it("counts the lines as the tool does: the list holds the mutants of the line git gives as changed", () => {
    const on = (line) => listOf({ "src/ends.ts": toolRanges([[line, line]], ENDS) }).mutants.map(({ start, replacement }) => `${start.line} ${replacement}`);
    expect([on(1), on(2), on(3)]).toEqual([['1 ""'], ["4 false"], ['5 ""']]);
  });

  it("makes of a share, in the tool, the mutants of the share and no other, and the shares of any count of lanes make each mutant once", () => {
    // The changed lines of the two files differ: what a lane makes of one file beyond its share would show.
    const list = listOf({ "src/a.ts": [[1, 3]], "src/b.ts": [[3, 7]] });
    const made = (share) => {
      writeFileSync(join(dir, SHARE), JSON.stringify({ mutants: share }));
      const script = `
        import { createRequire } from "node:module"; import { readFileSync, realpathSync } from "node:fs"; import { resolve } from "node:path"; import { pathToFileURL } from "node:url";
        const core = createRequire(realpathSync("node_modules/@stryker-mutator/core/package.json"));
        const load = (name) => import(pathToFileURL(core.resolve(name)).href);
        const { createInstrumenter } = await load("@stryker-mutator/instrumenter"); const { commonTokens } = await load("@stryker-mutator/api/plugin"); const { createInjector } = await load("typed-inject");
        const { strykerPlugins: [plugin] } = await import(process.argv[1]);
        // As its core reads a range of its configuration: lines from 1 and columns from 0 there, both from 0 here.
        const place = (line, column) => ({ line: line - 1, column: Number(column) });
        const mutate = Map.groupBy(JSON.parse(process.argv[2]).map((range) => /^(.+):(\\d+):(\\d+)-(\\d+):(\\d+)$/.exec(range)), ([, file]) => file);
        // Each file under its absolute name, as its core gives it.
        const files = [...mutate].map(([file, ranges]) => ({ name: resolve(file), mutate: ranges.map(([, , a, b, c, d]) => ({ start: place(a, b), end: place(c, d) })), content: readFileSync(file, "utf8") }));
        const names = new Map([...mutate.keys()].map((file) => [resolve(file), file]));
        const silent = new Proxy({}, { get: () => () => undefined });
        const { mutants } = await createInjector().provideValue(commonTokens.logger, silent).injectFunction(createInstrumenter).instrument(files, { excludedMutations: [], ignorers: [plugin.value], plugins: null });
        const from1 = ({ line, column }) => ({ line: line + 1, column: column + 1 });
        console.log(JSON.stringify({ plugin: [plugin.kind, plugin.name], made: mutants.filter((mutant) => mutant.status !== "Ignored").map(({ fileName, location, mutatorName: mutator, replacement }) => ({ file: names.get(fileName), start: from1(location.start), end: from1(location.end), mutator, replacement })) }));`;
      const out = inDir("--input-type=module", "-e", script, "--", pathToFileURL(join(HERE, "lane-ignorer.mjs")).href, JSON.stringify(strykerRanges({ mutants: share })));
      expect(out.status, out.stderr).toBe(0);
      const said = JSON.parse(out.stdout);
      expect(said.plugin).toEqual(["Ignore", "lane"]);
      return said.made.map(mutantKey).sort();
    };
    const keys = (mutants) => mutants.map(mutantKey).sort();
    expect(new Set(list.mutants.map(({ start, end }) => JSON.stringify([start, end]))).size).toBeLessThan(list.mutants.length);
    for (const lanes of [1, 2, 3, list.mutants.length]) {
      const raw = shareMutants(list.mutants, lanes).filter((share) => share.length > 0).map((share) => {
        const ran = made(share);
        expect(ran, `${lanes} lanes`).toEqual(keys(share));
        return ran;
      });
      expect(raw.flat().sort()).toEqual(keys(list.mutants));
    }
  });

  it("configures the tool with the settings of the repository and the share: what to mutate, and the ignorer", () => {
    writeFileSync(join(dir, SHARE), JSON.stringify({ mutants: [listedAt("src/a.ts", 4)] }));
    const out = inDir("--input-type=module", "-e", 'console.log(JSON.stringify((await import(process.argv[1])).default))', "--", pathToFileURL(join(HERE, "stryker.lane.mjs")).href);
    expect(out.status, out.stderr).toBe(0);
    const base = readJson(ROOT, "stryker.config.json");
    expect(JSON.parse(out.stdout)).toEqual({ ...base, mutate: ["src/a.ts:4:0-4:8"], plugins: [...base.plugins, join(HERE, "lane-ignorer.mjs")], ignorers: ["lane"] });
  });
});

describe("the canary, run as a process", BOUNDED_BY_ITS_PROCESSES, () => {
  const canary = (...args) => spawnSync(process.execPath, [join(HERE, "canary.mjs"), ...args], PROCESS);

  it("says what it could do when nothing stops it, then how many attempts it made, and exits 1: a sandbox that does not hold is seen", () => {
    const dir = mkdtempSync(join(tmpdir(), "canary-"));
    const file = join(dir, "file");
    writeFileSync(file, "content");
    const out = canary("--write", join(dir, "new"), "--append", file, "--read", file);
    expect(out.status).toBe(1);
    expect(out.stdout.trim().split("\n")).toEqual([`wrote ${join(dir, "new")}`, `opened ${file} for writing`, `read ${file}`, "canary: 3 attempt(s) made"]);
    // An append adds nothing: a file the canary could open is left as it was.
    expect(readFileSync(file, "utf8")).toBe("content");
  });

  it("does not take an empty read for a success: a mask of the sandbox reads empty, and a planted file has content", () => {
    const file = join(mkdtempSync(join(tmpdir(), "canary-")), "empty");
    writeFileSync(file, "");
    const out = canary("--read", file);
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe("canary: 1 attempt(s) made");
  });

  it("does not overwrite a file that is there", () => {
    const file = join(mkdtempSync(join(tmpdir(), "canary-")), "file");
    writeFileSync(file, "content");
    const out = canary("--write", file);
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe("canary: 1 attempt(s) made");
    expect(readFileSync(file, "utf8")).toBe("content");
  });

  it("exits 0 when every attempt is refused", () => {
    const missing = join(mkdtempSync(join(tmpdir(), "canary-")), "no-such-dir", "x");
    // Port 1 of the loopback has no listener: the connection is refused.
    const out = canary("--write", missing, "--append", missing, "--read", missing, "--connect", "1");
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe("canary: 4 attempt(s) made");
  });

  it("fails on an argument it does not know or that has no target, instead of proving nothing", () => {
    expect(canary("--wirte", "/x").stdout.trim().split("\n")).toEqual(["unknown argument --wirte", "canary: 1 attempt(s) made"]);
    expect(canary("--wirte", "/x").status).toBe(1);
    expect(canary("--list", "/").status).toBe(1);
    expect(canary("--read").status).toBe(1);
  });
});

describe("the program, in a real repository with a real push", BOUNDED_BY_ITS_PROCESSES, () => {
  let main;
  let remote;
  const git = (cwd, ...args) => {
    const out = spawnSync("git", args, { ...PROCESS, cwd });
    if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
    return out.stdout.trim();
  };
  const gate = (cwd, mode, input) => spawnSync(process.execPath, [join(main, "scripts/gate/gate.mjs"), mode], { ...PROCESS, cwd, input });
  const hook = (command, cwd = main) => gate(cwd, "hook", JSON.stringify({ cwd, tool_name: "Bash", tool_input: { command } }));
  const push = (cwd, ...args) => spawnSync("git", ["push", "-q", ...args], { ...PROCESS, cwd });
  const commit = (cwd, file) => {
    writeFileSync(join(cwd, file), file);
    git(cwd, "add", ".");
    git(cwd, "commit", "-q", "-m", file);
  };
  const giveVerdict = (cwd, over = {}) => {
    const tree = git(cwd, "rev-parse", "HEAD^{tree}");
    const dir = join(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"), "delivery-gate");
    mkdirSync(dir, { recursive: true });
    const hash = gate(main, "hash").stdout.trim();
    writeFileSync(join(dir, `${tree}.json`), JSON.stringify({ tree, passed: true, gate: hash, ...over }));
  };

  beforeAll(() => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "gate-repo-")));
    main = join(base, "main");
    remote = join(base, "remote.git");
    mkdirSync(join(main, "scripts"), { recursive: true });
    cpSync(HERE, join(main, "scripts/gate"), { recursive: true });
    for (const file of ["delivery-gate.json", "stryker.config.json"]) cpSync(join(ROOT, file), join(main, file));
    git(base, "init", "-q", "--bare", remote);
    git(main, "init", "-q", "-b", "trunk");
    git(main, "remote", "add", "origin", remote);
    commit(main, "first.txt");
    // The base of the configuration, `origin/main`, with the gate on it: the hook takes its gate from there.
    git(main, "push", "-q", "origin", "trunk:main");
    git(main, "fetch", "-q", "origin");
  }, BOUNDED_BY_ITS_PROCESSES.timeout);

  it("prints one hash for the gate, which changes with its configuration", () => {
    const first = gate(main, "hash").stdout.trim();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(gate(main, "hash").stdout.trim()).toBe(first);
    const config = join(main, "delivery-gate.json");
    const original = readFileSync(config, "utf8");
    writeFileSync(config, original.replace('"origin/main"', '"origin/other"'));
    expect(gate(main, "hash").stdout.trim()).not.toBe(first);
    writeFileSync(config, original);
    expect(gate(main, "hash").stdout.trim()).toBe(first);
  });

  it("lets a push from the session through without a pre-push hook: the hosted gate judges what is pushed", () => {
    expect(hook("git push origin trunk")).toMatchObject({ status: 0, stderr: "" });
    expect(hook("git status").status).toBe(0);
  });

  it("installs the pre-push hook, with node and git by their paths, and does not overwrite another one", () => {
    expect(gate(main, "install").status).toBe(0);
    const path = join(main, ".git/hooks/pre-push");
    const written = readFileSync(path, "utf8");
    expect(written).toContain("ref='refs/remotes/origin/main'");
    expect(written).toContain(`node='${realpathSync(process.execPath)}'`);
    expect(written).toMatch(/\ngit='[^'\n]+'\n/);
    // No program is taken from the PATH of whoever pushes.
    expect(written).toContain('PATH="$(dirname "$git"):/usr/bin:/bin"');
    expect(written).toContain('"$node" "$dir/scripts/gate/gate.mjs" pre-push "$@"');
    // It runs no file of a checkout.
    expect(written).not.toContain("git-common-dir");
    expect(gate(main, "install").status).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(written);

    // A hook the gate did not write is left, and is not taken for the gate's.
    writeFileSync(path, "#!/bin/sh\nexit 0\n");
    const refused = gate(main, "install");
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("is another hook");

    // One the gate wrote for another revision is out of date, and is written again.
    writeFileSync(path, written.replace("refs/remotes/origin/main", "refs/remotes/origin/old"));
    expect(gate(main, "install").status).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(written);

    // One that names a node that is gone is written again.
    writeFileSync(path, written.replace(`node='${realpathSync(process.execPath)}'`, "node='/nowhere/node'"));
    expect(gate(main, "install").status).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(written);
  });

  it("installs the hook only on a branch of a remote that has the gate: it would otherwise refuse every push, or trust the commit", () => {
    const config = join(main, "delivery-gate.json");
    const original = readFileSync(config, "utf8");
    const withBase = (base) => writeFileSync(config, JSON.stringify({ ...JSON.parse(original), base }));
    const path = join(main, ".git/hooks/pre-push");
    const installed = readFileSync(path, "utf8");
    // The commit that is pushed, a local branch, a revision that is not there: none is a branch of a remote.
    for (const base of ["HEAD", "trunk", "origin/nowhere"]) {
      withBase(base);
      const out = gate(main, "install");
      expect(out.status, base).toBe(2);
      expect(out.stderr, base).toContain(`delivery-gate.json: base (${base}) is not a branch of a remote in this repository`);
    }
    writeFileSync(config, original);
    expect(readFileSync(path, "utf8")).toBe(installed);

    // A remote branch that has no gate.
    const base = realpathSync(mkdtempSync(join(tmpdir(), "gate-nogate-")));
    const other = join(base, "other");
    git(base, "init", "-q", "-b", "trunk", other);
    writeFileSync(join(other, "file.txt"), "x");
    git(other, "add", ".");
    git(other, "commit", "-q", "-m", "no gate here");
    git(other, "update-ref", "refs/remotes/origin/main", "HEAD");
    const out = gate(other, "install");
    expect(out.status).toBe(2);
    expect(out.stderr).toContain("refs/remotes/origin/main has no gate yet: install the hook once the gate is on it");
    expect(existsSync(join(other, ".git/hooks/pre-push"))).toBe(false);
  });

  it("refuses, in git itself, a push of a commit whose tree has no verdict", () => {
    const out = push(main, "origin", "trunk");
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain(`push refused: refs/heads/trunk (tree ${git(main, "rev-parse", "HEAD^{tree}")}): it has no verdict of the delivery gate`);
    expect(git(remote, "branch", "--list", "trunk")).toBe("");
  });

  it("refuses a verdict that failed, or that another gate wrote", () => {
    giveVerdict(main, { passed: false });
    expect(push(main, "origin", "trunk").stderr).toContain("its verdict is not a passed verdict for this tree");
    giveVerdict(main, { gate: "0".repeat(64) });
    expect(push(main, "origin", "trunk").stderr).toContain("its verdict was written by another gate than the one of the base revision");
    expect(git(remote, "branch", "--list", "trunk")).toBe("");
  });

  it("lets the push through once the tree has a passed verdict of this gate", () => {
    giveVerdict(main);
    const out = push(main, "origin", "trunk");
    expect(out.stderr).not.toContain("push refused");
    expect(out.status).toBe(0);
    expect(git(remote, "rev-parse", "trunk")).toBe(git(main, "rev-parse", "HEAD"));
  });

  it("judges the commit that is pushed, not the one checked out, and from any worktree", () => {
    const worktree = join(main, ".claude/worktrees/w");
    git(main, "worktree", "add", "-q", worktree, "-b", "topic");
    commit(worktree, "second.txt");
    // Pushed from the main checkout, whose own HEAD has a verdict: topic has none.
    expect(push(main, "origin", "topic").status).not.toBe(0);
    expect(push(worktree, "origin", "HEAD:refs/heads/topic").status).not.toBe(0);
    giveVerdict(worktree);
    expect(push(main, "origin", "topic").status).toBe(0);
    // A deletion sends no commit.
    expect(push(worktree, "origin", "--delete", "topic").status).toBe(0);
  });

  it("refuses a forced push from the session, before git is asked", () => {
    const out = hook("git push --force origin trunk");
    expect(out.status).toBe(2);
    expect(out.stderr).toContain(`Refused: ${CONFIG.guard.refuse[0].why}`);
  });

  it("blocks every guarded call when its configuration cannot be read, and says so", () => {
    const config = join(main, "delivery-gate.json");
    const original = readFileSync(config, "utf8");
    for (const broken of ["{", JSON.stringify({ ...JSON.parse(original), guard: {} })]) {
      writeFileSync(config, broken);
      const out = hook("git status");
      expect(out.status, broken).toBe(2);
      expect(out.stderr, broken).toContain("delivery-gate.json");
    }
    writeFileSync(config, original);
    expect(hook("git status").status).toBe(0);
  });

  it("stays out of the way of another repository, and guards a directory that is in none like the project", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "gate-other-")));
    const other = join(base, "other");
    git(base, "init", "-q", other);
    // Another repository: its pushes are its own business, written any way.
    expect(hook("git push --force", other).status).toBe(0);
    // No repository: a command can name the project itself (`git -C`).
    expect(hook(`git -C ${main} push --force`, base).status).toBe(2);
    expect(hook(`git -C ${main} push`, base).status).toBe(0);
    expect(gate(main, "hook", "not json").status).toBe(0);
  });

  // The gate itself runs on macOS and Linux only: its sandbox runtime does. The stand-in declares no
  // Node version of its own, so these tests run on every Node the repository supports.
  const gateRuns = process.platform !== "win32";
  describe.skipIf(!gateRuns)("run, with a stand-in for the sandbox runtime", BOUNDED_BY_ITS_PROCESSES, () => {
    // The stand-in runs the command it is given with no isolation at all,
    // except that it answers the canary as told: the adapters of `run` are
    // what is tested here (the copy, the mark of success, the verdict), not
    // the sandbox, which the gate proves each time it really runs.
    //
    // `repo` is the main checkout. Each test commits there the gate's
    // configuration it needs and moves the remote branch `origin/base` onto
    // it: the gate of that revision, taken out of git, is the one that
    // judges. `work` is a worktree reset to it: the commits a test makes
    // there are what is judged.
    let repo;
    let work;
    const stub = (canary) => `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
const argv = process.argv.slice(process.argv.indexOf("--") + 1);
const canaryAt = argv.findIndex((arg) => arg.endsWith("canary.mjs"));
if (canaryAt !== -1) {
  const attempts = argv.slice(canaryAt + 1);
  ${canary === "holds" ? 'console.log(`canary: ${attempts.length / 2} attempt(s) made`); process.exit(0);' : ""}
  ${
    canary === "masked"
      ? // What srt 0.0.83 does on Linux: the writes land in a tmpfs over the read-denied home, and the canary sees them succeed.
        'for (let i = 0; i < attempts.length; i += 2) if (attempts[i] === "--write") console.log(`wrote ${attempts[i + 1]}`); console.log(`canary: ${attempts.length / 2} attempt(s) made`); process.exit(1);'
      : ""
  }
  ${canary === "silent" ? "process.exit(0);" : ""}
}
if (argv.includes("--die")) process.exit(0); // as the runtime does when its command is ended by a signal
const out = spawnSync(argv[0], argv.slice(1), { stdio: "inherit" });
process.exit(out.status ?? 1);
`;
    const setRuntime = (canary) => writeFileSync(join(repo, "node_modules/@anthropic-ai/sandbox-runtime/cli.mjs"), stub(canary));
    const FIXTURE = readJson(ROOT, "delivery-gate.json");
    // No hosted lanes: `run` is what is tested here, and hosted.before would name a check these fixtures do not have.
    const gateConfig = (over) => JSON.stringify({ ...FIXTURE, hosted: undefined, base: "origin/base", carry: ["carried"], checks: [], ...over });
    const setGate = (over) => {
      writeFileSync(join(repo, "delivery-gate.json"), gateConfig(over));
      git(repo, "add", "delivery-gate.json");
      git(repo, "commit", "-q", "--allow-empty", "-m", "the gate of the base");
      // The branch of the remote, as a fetch would leave it.
      git(repo, "update-ref", "refs/remotes/origin/base", "HEAD");
      git(work, "reset", "-q", "--hard", "origin/base");
    };
    const setChecks = (checks) => setGate({ checks });
    const node = (script, ...rest) => [process.execPath, "-e", script, ...rest];
    // Started from the main checkout's gate; the run is handed over to the gate of `base`.
    const own = (mode, cwd = work) => spawnSync(process.execPath, [join(repo, "scripts/gate/gate.mjs"), mode], { ...PROCESS, cwd });
    const runGateIn = () => own("run");
    const verdictOf = (cwd = work) => {
      const tree = git(cwd, "rev-parse", "HEAD^{tree}");
      const path = join(repo, ".git/delivery-gate", `${tree}.json`);
      return existsSync(path) ? readJson(path) : null;
    };
    const commitInWork = (file, content = file) => {
      mkdirSync(dirname(join(work, file)), { recursive: true });
      writeFileSync(join(work, file), content);
      git(work, "add", ".");
      git(work, "commit", "-q", "-m", file);
    };

    beforeAll(() => {
      const base = realpathSync(mkdtempSync(join(tmpdir(), "gate-run-")));
      repo = join(base, "main");
      mkdirSync(join(repo, "scripts"), { recursive: true });
      cpSync(HERE, join(repo, "scripts/gate"), { recursive: true });
      for (const file of ["delivery-gate.json", "stryker.config.json"]) cpSync(join(ROOT, file), join(repo, file));
      const runtime = join(repo, "node_modules/@anthropic-ai/sandbox-runtime");
      mkdirSync(runtime, { recursive: true });
      writeFileSync(join(runtime, "package.json"), JSON.stringify({ name: "@anthropic-ai/sandbox-runtime", bin: { srt: "cli.mjs" } }));
      // What the gate reads of the runtime for the mutation tool's ignore patterns (mutationVars).
      mkdirSync(join(runtime, "dist/sandbox"), { recursive: true });
      writeFileSync(join(runtime, "dist/sandbox/sandbox-utils.js"), "export const DANGEROUS_FILES = ['.bashrc'];\nexport function getDangerousDirectories() { return ['.vscode']; }\n");
      writeFileSync(join(repo, ".gitignore"), "node_modules\ncarried\nleft-behind.txt\n.claude/worktrees/\n");
      writeFileSync(join(repo, "tracked.txt"), "committed");
      git(repo, "init", "-q", "-b", "trunk");
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "start");
      git(repo, "update-ref", "refs/remotes/origin/base", "HEAD");
      git(base, "init", "-q", "--bare", join(base, "remote.git"));
      git(repo, "remote", "add", "origin", join(base, "remote.git"));
      work = join(repo, ".claude/worktrees/work");
      git(repo, "worktree", "add", "-q", work, "-b", "topic");
      mkdirSync(join(work, "carried"));
      writeFileSync(join(work, "carried/installed.txt"), "installed");
      setRuntime("holds");
    }, BOUNDED_BY_ITS_PROCESSES.timeout);

    it("runs each check in a copy of the committed tree, with the carried directories, and records the verdict", () => {
      setChecks([
        {
          name: "reads",
          profile: "offline",
          // The copy has the committed files and the carried directory, and is not the worktree.
          command: node(
            `const fs=require("fs");if(fs.readFileSync("tracked.txt","utf8")!=="committed"||fs.readFileSync("change.txt","utf8")!=="change.txt"||fs.readFileSync("carried/installed.txt","utf8")!=="installed"||process.cwd()===process.argv[1])process.exit(1);fs.writeFileSync("left-behind.txt","x")`,
            work,
          ),
        },
      ]);
      commitInWork("change.txt");
      const out = runGateIn();
      expect(out.stderr).toContain("[gate] judged by the gate of origin/base");
      expect(out.stderr).toContain("[gate] passed, recorded for tree");
      expect(out.status).toBe(0);
      expect(verdictOf()).toMatchObject({ passed: true, checks: ["reads"], mutated_files: [], mutants_judged: 0, gate: own("hash").stdout.trim() });
      // What the check wrote is gone with the copy: the worktree is as it was.
      expect(existsSync(join(work, "left-behind.txt"))).toBe(false);
      expect(readdirSync(join(repo, ".git/delivery-gate")).filter((name) => name.startsWith("run-"))).toEqual([]);
      expect(git(work, "status", "--porcelain")).toBe("");
    });

    it("fails on a check that fails, and on one that is ended before it succeeds, though the runtime exits 0", () => {
      setChecks([{ name: "fails", profile: "offline", command: node("process.exit(3)") }]);
      commitInWork("second.txt");
      let out = runGateIn();
      expect(out.status).toBe(1);
      expect(out.stderr).toContain("[gate] FAILED: fails");
      expect(verdictOf()).toBeNull();

      setChecks([{ name: "ended", profile: "offline", command: node("0", "--die") }]);
      commitInWork("second.txt");
      out = runGateIn();
      expect(out.status).toBe(1);
      expect(out.stderr).toContain("[gate] FAILED: ended");
      expect(verdictOf()).toBeNull();
    });

    it("refuses work that is not committed, an untracked file included", () => {
      setChecks([{ name: "ok", profile: "offline", command: node("0") }]);
      writeFileSync(join(work, "untracked.txt"), "x");
      const out = runGateIn();
      expect(out.status).toBe(2);
      expect(out.stderr).toContain("the gate judges the committed tree, and this work is not committed:\n?? untracked.txt");
      expect(verdictOf()).toBeNull();
      git(work, "add", ".");
      git(work, "commit", "-q", "-m", "now committed");
      expect(runGateIn().status).toBe(0);
    });

    it("refuses to run when the canary could do what the profile denies, and leaves nothing behind", () => {
      setChecks([{ name: "never", profile: "offline", command: node(`require("fs").writeFileSync(process.argv[1],"ran")`, join(repo, "..", "ran.txt")) }]);
      commitInWork("third.txt");
      setRuntime("breached");
      const out = runGateIn();
      expect(out.status).toBe(2);
      expect(out.stderr).toContain("[gate] refused: the sandbox does not hold under profile offline: ");
      // A write judged on the host, and the file the gate planted in the home read: its content left the sandbox.
      expect(out.stderr).toMatch(/\S+gate-canary-[0-9a-f]+ was written on the host/);
      expect(out.stderr).toMatch(/read \S+gate-canary-[0-9a-f]+\.planted/);
      expect(existsSync(join(repo, "..", "ran.txt"))).toBe(false);
      expect(verdictOf()).toBeNull();
      // The files the canary could create are removed, and so is the copy.
      expect(git(work, "status", "--porcelain", "--untracked-files=all")).toBe("");
      expect(readdirSync(join(repo, ".git")).filter((name) => name.startsWith("gate-canary-"))).toEqual([]);
      expect(readdirSync(homedir()).filter((name) => name.startsWith("gate-canary-"))).toEqual([]);
      expect(readdirSync(join(repo, ".git/delivery-gate")).filter((name) => name.startsWith("run-"))).toEqual([]);
      setRuntime("holds");
    });

    it("refuses when the canary ends with status 0 without saying it ran to its end", () => {
      setRuntime("silent");
      const out = runGateIn();
      expect(out.status).toBe(2);
      expect(out.stderr).toContain("the sandbox does not hold under profile offline: the canary did not run to its end (it printed nothing)");
      setRuntime("holds");
    });

    it("runs when the canary's writes landed in a mask of the sandbox and not on the host, as on Linux, and removes the planted files", () => {
      setChecks([{ name: "ok", profile: "offline", command: node("0") }]);
      commitInWork("masked.txt");
      setRuntime("masked");
      const out = runGateIn();
      expect(out.stderr).toMatch(/\[gate\] sandbox offline: \d+ write\(s\) that must not reach the host did not, 1 read\(s\) of a denied file returned nothing/);
      expect(out.status, out.stderr).toBe(0);
      expect(readdirSync(homedir()).filter((name) => name.startsWith("gate-canary-"))).toEqual([]);
      setRuntime("holds");
    });

    it("gives the operation a PATH with no entry of the judged tree, none that is relative, and none that links into it", () => {
      setChecks([{ name: "path", profile: "offline", command: node(`require("fs").writeFileSync(process.argv[1], process.env.PATH)`, join(repo, "..", "path.txt")) }]);
      const linked = join(repo, "..", "linked-bin");
      mkdirSync(join(work, "bin"), { recursive: true });
      symlinkSync(join(work, "bin"), linked);
      const out = spawnSync(process.execPath, [join(repo, "scripts/gate/gate.mjs"), "run"], {
        ...PROCESS,
        cwd: work,
        env: { ...GIT_ENV, PATH: [join(work, "node_modules/.bin"), "./node_modules/.bin", linked, process.env.PATH].join(delimiter) },
      });
      expect(out.status, out.stderr).toBe(0);
      const seen = readFileSync(join(repo, "..", "path.txt"), "utf8").split(delimiter);
      expect(seen).not.toContain(join(work, "node_modules/.bin"));
      expect(seen).not.toContain("./node_modules/.bin");
      expect(seen).not.toContain(linked);
      expect(seen.length).toBeGreaterThan(0);
    });

    it("does not run a git that a link on PATH takes from the judged tree", () => {
      setChecks([{ name: "ok", profile: "offline", command: node("0") }]);
      // A directory outside the tree, on PATH first, whose `git` is a link to a file of the tree.
      const outsideBin = join(repo, "..", "outside-bin");
      mkdirSync(outsideBin, { recursive: true });
      writeFileSync(join(work, "bin/git"), `#!/bin/sh\necho planted > "${join(repo, "..", "planted.txt")}"\nexit 1\n`);
      chmodSync(join(work, "bin/git"), 0o755);
      symlinkSync(join(work, "bin/git"), join(outsideBin, "git"));
      git(work, "add", ".");
      git(work, "commit", "-q", "-m", "a git of its own");
      const out = spawnSync(process.execPath, [join(repo, "scripts/gate/gate.mjs"), "run"], {
        ...PROCESS,
        cwd: work,
        env: { ...GIT_ENV, PATH: [outsideBin, process.env.PATH].join(delimiter) },
      });
      expect(out.status, out.stderr).toBe(0);
      expect(existsSync(join(repo, "..", "planted.txt"))).toBe(false);
    });

    it("copies each file as git stores it: no filter of the machine runs, modes and links are kept", () => {
      // A smudge filter the repository's configuration names, and a commit that asks for it.
      const ran = join(repo, "..", "filter-ran.txt");
      git(repo, "config", "filter.planted.smudge", `sh -c 'echo ran > "${ran}"; cat'`);
      setChecks([
        {
          name: "reads",
          profile: "offline",
          command: node(
            `const fs=require("fs");const ok=fs.readFileSync("filtered.txt","utf8")==="as stored\\n"&&(fs.statSync("run.sh").mode&0o111)!==0&&(fs.statSync("plain.txt").mode&0o111)===0&&fs.lstatSync("link").isSymbolicLink()&&fs.readlinkSync("link")==="plain.txt"&&fs.readFileSync("dir/deep/file.bin").equals(Buffer.from([0,255,10,13,10]));process.exit(ok?0:1)`,
          ),
        },
      ]);
      writeFileSync(join(work, ".gitattributes"), "filtered.txt filter=planted\n");
      writeFileSync(join(work, "filtered.txt"), "as stored\n");
      writeFileSync(join(work, "plain.txt"), "plain");
      writeFileSync(join(work, "run.sh"), "#!/bin/sh\n");
      chmodSync(join(work, "run.sh"), 0o755);
      symlinkSync("plain.txt", join(work, "link"));
      mkdirSync(join(work, "dir/deep"), { recursive: true });
      writeFileSync(join(work, "dir/deep/file.bin"), Buffer.from([0, 255, 10, 13, 10]));
      git(work, "add", ".");
      git(work, "commit", "-q", "-m", "files of every kind");
      const out = runGateIn();
      expect(out.status, out.stderr).toBe(0);
      expect(existsSync(ran)).toBe(false);
      git(repo, "config", "--unset", "filter.planted.smudge");
    });

    it("refuses a commit whose link would be written through another of its links", () => {
      const outside = join(repo, "..", "through-a-link");
      mkdirSync(outside, { recursive: true });
      setChecks([{ name: "ok", profile: "offline", command: node("0") }]);
      // A tree with a link `A` that leads outside, and a link `a/b/x`. On a disk that does not
      // tell `A` from `a`, the directory `a` of that link is the link `A`.
      const blob = (content) => spawnSync("git", ["hash-object", "-w", "--stdin"], { ...PROCESS, cwd: work, input: content }).stdout.trim();
      const tree = (entries) => spawnSync("git", ["mktree"], { ...PROCESS, cwd: work, input: entries.join("\n") + "\n" }).stdout.trim();
      const inner = tree([`040000 tree ${tree([`120000 blob ${blob("anywhere")}\tx`])}\tb`]);
      const root = tree([...git(work, "ls-tree", "HEAD").split("\n"), `120000 blob ${blob(outside)}\tA`, `040000 tree ${inner}\ta`]);
      const commitId = spawnSync("git", ["commit-tree", root, "-p", "HEAD", "-m", "links"], { ...PROCESS, cwd: work }).stdout.trim();
      // The commit is made the tip without being checked out here: git itself would not write it on such a disk.
      git(work, "reset", "-q", "--soft", commitId);
      git(work, "read-tree", commitId);
      git(work, "update-index", "--skip-worktree", "A", "a/b/x");
      expect(git(work, "status", "--porcelain")).toBe("");

      const out = runGateIn();
      const tellsCaseApart = !existsSync(join(repo, "TRACKED.TXT"));
      if (tellsCaseApart) {
        expect(out.status, out.stderr).toBe(0);
      } else {
        expect(out.status).toBe(2);
        expect(out.stderr).toContain("a/b/x would be written through a, which is not a directory of the copy");
        expect(verdictOf()).toBeNull();
      }
      // Nothing was made where the link leads: no file, and no directory on the way.
      expect(readdirSync(outside)).toEqual([]);
      git(work, "update-index", "--no-skip-worktree", "A", "a/b/x");
    });

    it("refuses a commit whose link stands where a carried directory goes, or on the way to it", () => {
      const outside = join(repo, "..", "carried-through-a-link");
      mkdirSync(outside, { recursive: true });
      const blob = (content) => spawnSync("git", ["hash-object", "-w", "--stdin"], { ...PROCESS, cwd: work, input: content }).stdout.trim();
      const tree = (entries) => spawnSync("git", ["mktree"], { ...PROCESS, cwd: work, input: entries.join("\n") + "\n" }).stdout.trim();
      // The commit holds a link `name`; the working tree holds, ignored, the
      // carried directory at `carried`. The link is the tip without being
      // checked out: git is told not to look at it there.
      const judge = (name, carried) => {
        setChecks([{ name: "ok", profile: "offline", command: node("0") }]);
        const root = tree([...git(work, "ls-tree", "HEAD").split("\n"), `120000 blob ${blob(outside)}\t${name}`]);
        const commitId = spawnSync("git", ["commit-tree", root, "-p", "HEAD", "-m", "a link"], { ...PROCESS, cwd: work }).stdout.trim();
        git(work, "reset", "-q", "--soft", commitId);
        git(work, "read-tree", commitId);
        git(work, "update-index", "--skip-worktree", name);
        mkdirSync(join(work, carried), { recursive: true });
        writeFileSync(join(work, carried, "installed.txt"), "installed");
        expect(git(work, "status", "--porcelain")).toBe("");
        const out = runGateIn();
        git(work, "update-index", "--no-skip-worktree", name);
        return out;
      };

      // The link is on the way: `sub` leads outside, and `sub/carried` is carried.
      const through = judge("sub", "sub/carried");
      expect(through.status).toBe(2);
      expect(through.stderr).toContain("sub/carried would be written through sub, which is not a directory of the copy");
      expect(verdictOf()).toBeNull();
      expect(readdirSync(outside)).toEqual([]);
      rmSync(join(work, "sub"), { recursive: true });

      // The link is the place itself, on a disk that does not tell `Carried`
      // from `carried` (under the same name, git lists no carried directory).
      const over = judge("Carried", "carried");
      const tellsCaseApart = !existsSync(join(repo, "TRACKED.TXT"));
      if (tellsCaseApart) {
        expect(over.status, over.stderr).toBe(0);
      } else {
        expect(over.status).toBe(2);
        expect(over.stderr).toContain("carried would be written over a path the commit already holds in the copy");
        expect(verdictOf()).toBeNull();
      }
      expect(readdirSync(outside)).toEqual([]);
    });

    // Stand-ins, run in the copy: one lists a mutant on the first changed line of each file (but types.js), the other
    // reports each mutant of the share killed.
    const LISTS = `const fs=require("fs");const c=JSON.parse(fs.readFileSync("${CHANGES}","utf8"));const mutants=Object.entries(c).filter(([file])=>!file.endsWith("types.js")).map(([file,[[line]]])=>({file,start:{line,column:1},end:{line,column:2},mutator:"M",replacement:"r"}));fs.writeFileSync("${LISTED}",JSON.stringify({mutants}))`;
    const KILLS = `const fs=require("fs");const files={};for(const m of JSON.parse(fs.readFileSync("${SHARE}","utf8")).mutants)(files[m.file]??={mutants:[]}).mutants.push({location:{start:m.start,end:m.end},mutatorName:m.mutator,replacement:m.replacement,status:"Killed"});fs.mkdirSync("reports/mutation",{recursive:true});fs.writeFileSync("reports/mutation/mutation.json",JSON.stringify({files}))`;
    const mutationWith = (over) => ({ production: "^src/.*\\.js$", list: node(LISTS), command: node(KILLS), report: "reports/mutation/mutation.json", profile: "loopback", ...over });

    it("hands the changed lines and the share to the programs of the mutation in the copy, and judges what they report", () => {
      setGate({ mutation: mutationWith({}) });
      commitInWork("src/types.js", "// no code\n");
      commitInWork("src/a.js", "export const a = 1;\n");
      const out = runGateIn();
      expect(out.stderr).toContain("[gate] mutation: 1 mutant(s) on the changed lines");
      expect(out.stderr).toContain("[gate] mutation: no mutant on the changed lines of src/types.js");
      expect(out.status, out.stderr).toBe(0);
      expect(verdictOf()).toMatchObject({ mutated_files: ["src/a.js", "src/types.js"], mutants_judged: 1 });
      expect(git(work, "status", "--porcelain", "--untracked-files=all")).toBe("");
    });

    it("replaces what a check left under the name of a file it hands over, a link included, and does not write through it", () => {
      const outside = join(repo, "..", "outside-changes.txt");
      writeFileSync(outside, "kept");
      setGate({
        checks: [{ name: "plants", profile: "offline", command: node(`const fs=require("fs");fs.symlinkSync(process.argv[1],"${CHANGES}");fs.mkdirSync("${SHARE}")`, outside) }],
        mutation: mutationWith({}),
      });
      commitInWork("src/handed.js", "export const h = 1;\n");
      const out = runGateIn();
      expect(out.status, out.stderr).toBe(0);
      expect(readFileSync(outside, "utf8")).toBe("kept");
    });

    it("gives the mutation tool the ignore patterns of its configuration and the paths the runtime binds, read from the runtime", () => {
      setGate({
        // "--": what follows is for the script, not for node.
        mutation: mutationWith({ command: [...node(KILLS, "--"), "--ignorePatterns", "${strykerIgnores}"] }),
      });
      commitInWork("src/ignores.js", "export const b = 2;\n");
      const out = runGateIn();
      expect(out.status, out.stderr).toBe(0);
      // The stand-in runtime binds .bashrc and .vscode; the launcher's stryker.config.json is this repository's.
      const configured = readJson(ROOT, "stryker.config.json").ignorePatterns.join(",");
      expect(out.stderr).toContain(`--ignorePatterns ${configured},/.bashrc,/.vscode  (sandbox: loopback)`);
    });

    it("does not follow a link a check leaves in the copy to a file outside it", () => {
      const outside = join(repo, "..", "outside-reports");
      mkdirSync(join(outside, "mutation"), { recursive: true });
      writeFileSync(join(outside, "mutation/mutation.json"), "kept");
      setGate({
        // The check plants `reports` as a link to a directory outside the copy.
        checks: [{ name: "plants", profile: "offline", command: node(`require("fs").symlinkSync(process.argv[1], "reports")`, outside) }],
        mutation: mutationWith({}),
      });
      commitInWork("src/b.js", "export const b = 1;\n");
      const out = runGateIn();
      expect(out.status).toBe(2);
      expect(out.stderr).toContain("reports/mutation/mutation.json leads outside the copy of the tree");
      expect(readFileSync(join(outside, "mutation/mutation.json"), "utf8")).toBe("kept");
      expect(verdictOf()).toBeNull();
    });

    it("does not read through a link a check puts in place of the copy itself", () => {
      const elsewhere = join(repo, "..", "elsewhere");
      mkdirSync(join(elsewhere, "src"), { recursive: true });
      mkdirSync(join(elsewhere, "reports/mutation"), { recursive: true });
      writeFileSync(join(elsewhere, "src/c.js"), "// Stryker disable all\n");
      writeFileSync(join(elsewhere, "reports/mutation/mutation.json"), "kept");
      setGate({
        // The check moves the copy aside and leaves a link to another directory under its name.
        checks: [
          {
            name: "swaps",
            profile: "offline",
            command: node(`const fs=require("fs");const here=process.cwd();fs.renameSync(here,here+"-aside");fs.symlinkSync(process.argv[1],here)`, elsewhere),
          },
        ],
        mutation: mutationWith({}),
      });
      commitInWork("src/c.js", "export const c = 1;\n");
      const out = runGateIn();
      expect(out.status).toBe(2);
      expect(out.stderr).toContain("src/c.js leads outside the copy of the tree");
      expect(readFileSync(join(elsewhere, "reports/mutation/mutation.json"), "utf8")).toBe("kept");
      expect(verdictOf()).toBeNull();
    });

    it("judges a commit that brings a weaker gate with the gate of the base, even when started from the commit's own gate", () => {
      // The gate of the base refuses a tree that holds bad.txt.
      setChecks([{ name: "no-bad-file", profile: "offline", command: node(`process.exit(require("fs").existsSync("bad.txt") ? 1 : 0)`) }]);
      // The commit adds the file, and a gate of its own that checks nothing.
      writeFileSync(join(work, "delivery-gate.json"), gateConfig({ checks: [] }));
      commitInWork("bad.txt");
      const out = spawnSync(process.execPath, [join(work, "scripts/gate/gate.mjs"), "run"], { ...PROCESS, cwd: work });
      expect(out.stderr).toContain("[gate] judged by the gate of origin/base");
      expect(out.stderr).toContain("[gate] FAILED: no-bad-file");
      expect(out.status).toBe(1);
      expect(verdictOf()).toBeNull();
    });

    it("refuses at the push the verdict of a gate the commit brought with it", () => {
      setChecks([{ name: "no-bad-file", profile: "offline", command: node(`process.exit(require("fs").existsSync("bad.txt") ? 1 : 0)`) }]);
      expect(own("install", repo).status).toBe(0);
      // The commit names itself as the base and checks nothing: its own gate judges it, and passes it.
      writeFileSync(join(work, "delivery-gate.json"), gateConfig({ base: "HEAD", checks: [] }));
      commitInWork("bad.txt");
      const selfJudged = spawnSync(process.execPath, [join(work, "scripts/gate/gate.mjs"), "run"], { ...PROCESS, cwd: work });
      expect(selfJudged.stderr).toContain("[gate] judged by the gate of HEAD");
      expect(selfJudged.status, selfJudged.stderr).toBe(0);
      expect(verdictOf()).toMatchObject({ passed: true });
      // git's hook runs the gate of `base`, out of git: that verdict is not one of its own.
      const pushed = spawnSync("git", ["push", "-q", "origin", "HEAD:refs/heads/topic"], { ...PROCESS, cwd: work });
      expect(pushed.status).not.toBe(0);
      expect(pushed.stderr).toContain("its verdict was written by another gate");
      expect(git(join(repo, "..", "remote.git"), "branch", "--list")).toBe("");
      // Where the revision of the hook is gone, the push is refused: no gate is read from a checkout.
      const kept = git(repo, "rev-parse", "refs/remotes/origin/base");
      git(repo, "update-ref", "-d", "refs/remotes/origin/base");
      const orphan = spawnSync("git", ["push", "-q", "origin", "HEAD:refs/heads/topic"], { ...PROCESS, cwd: work });
      expect(orphan.status).not.toBe(0);
      expect(orphan.stderr).toContain("[gate] push refused: refs/remotes/origin/base has no delivery gate in this repository");
      git(repo, "update-ref", "refs/remotes/origin/base", kept);
      // A commit the gate of the base passed is pushed.
      git(work, "reset", "-q", "--hard", "origin/base");
      commitInWork("good.txt");
      expect(runGateIn().status).toBe(0);
      expect(spawnSync("git", ["push", "-q", "origin", "HEAD:refs/heads/topic"], { ...PROCESS, cwd: work }).status).toBe(0);
    });

    it("removes the directory a killed run left, and leaves the one of a run that is alive", () => {
      setChecks([{ name: "ok", profile: "offline", command: node("0") }]);
      const runs = join(repo, ".git/delivery-gate");
      const dead = join(runs, "run-dead");
      const alive = join(runs, "run-alive");
      for (const [dir, pid] of [[dead, "999999999"], [alive, String(process.pid)]]) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "pid"), pid);
      }
      mkdirSync(join(runs, "run-nopid"));
      expect(runGateIn().status).toBe(0);
      expect(readdirSync(runs).filter((name) => name.startsWith("run-"))).toEqual(["run-alive"]);
    });

    it("refuses on a Node older than the one the sandbox runtime declares", () => {
      setChecks([{ name: "ok", profile: "offline", command: node("0") }]);
      commitInWork("node.txt");
      const pkg = join(repo, "node_modules/@anthropic-ai/sandbox-runtime/package.json");
      const original = readFileSync(pkg, "utf8");
      writeFileSync(pkg, JSON.stringify({ ...JSON.parse(original), engines: { node: ">=999.1.0" } }));
      const out = runGateIn();
      expect(out.status).toBe(2);
      expect(out.stderr).toContain(`the sandbox runtime needs Node 999.1 or later (this is ${process.versions.node})`);
      // The same major, a later minor.
      const [major, minor] = process.versions.node.split(".").map(Number);
      writeFileSync(pkg, JSON.stringify({ ...JSON.parse(original), engines: { node: `>=${major}.${minor + 1}.0` } }));
      expect(runGateIn().status).toBe(2);
      // The one it runs on, and none declared.
      writeFileSync(pkg, JSON.stringify({ ...JSON.parse(original), engines: { node: `>=${major}.${minor}.0` } }));
      expect(runGateIn().status).toBe(0);
      writeFileSync(pkg, original);
      commitInWork("node2.txt");
      expect(runGateIn().status).toBe(0);
    });

    it("refuses when the sandbox runtime is not installed", () => {
      const pkg = join(repo, "node_modules/@anthropic-ai/sandbox-runtime/package.json");
      const original = readFileSync(pkg, "utf8");
      writeFileSync(pkg, "{}");
      const out = runGateIn();
      expect(out.status).toBe(2);
      expect(out.stderr).toContain("the sandbox runtime is not installed in the gate's checkout");
      writeFileSync(pkg, original);
    });
  });

  it("answers an unknown command with its usage", () => {
    const out = gate(main, "bogus");
    expect(out.status).toBe(2);
    expect(out.stderr).toContain("usage: gate.mjs run | pre-push | hook | install | hash");
  });

  it("refuses to run outside a repository", () => {
    const out = gate(realpathSync(mkdtempSync(join(tmpdir(), "gate-none-"))), "run");
    expect(out.status).toBe(2);
    expect(out.stderr).toContain("[gate] refused:");
  });
});

// ─── The settings of the session ────────────────────────────────────────────

// Stryker tests a copy of the project that does not carry `.claude`: the
// sandbox runtime lets no operation write that directory, the copy included
// (stryker.config.json, ignorePatterns). These tests read a file and mutate
// nothing, so they run in the unit check and not in a mutation run.
describe.skipIf(process.env.STRYKER_MUTATOR_WORKER !== undefined)(".claude/settings.json, the one permission file of the repository", () => {
  let settings;
  beforeAll(() => {
    settings = readJson(ROOT, ".claude/settings.json");
  });

  it("denies what the CI contract forbids without condition, the reading of secrets, and the tools the gate refuses", () => {
    for (const rule of [
      "Bash(git merge-base *)",
      // In two parts: scripts/tests/test_no_main_comparison.py forbids the word in scripts/.
      "Bash(gh pr update" + "-branch *)",
      "Bash(gh pr merge *)",
      "Bash(git push --force*)",
      "Bash(git push * --force*)",
      "Bash(git push -f*)",
      "Bash(git push * -f*)",
      // Pushes outside git push, whose forced forms the rule of a forced push does not read.
      "Bash(git send-pack*)",
      "Bash(git http-push*)",
      "Read(./.env)",
      "Read(**/*.key)",
      ...CONFIG.guard.refusedTools,
    ]) {
      expect(settings.permissions.deny, rule).toContain(rule);
    }
  });

  it("allows only the gate without asking", () => {
    expect(settings.permissions.allow).toEqual(["Bash(pnpm gate)"]);
  });

  it("runs the gate's guard before every tool that can carry a command", () => {
    const [entry] = settings.hooks.PreToolUse;
    expect(entry.matcher).toBe("Bash|mcp__.*");
    // Any way the guard ends other than "let it through" blocks the call (a crash, a missing node);
    // a checkout that has no gate at all is not guarded.
    // "No gate" is read from the commit, not from the working tree: a gate file moved aside blocks.
    expect(entry.hooks).toEqual([
      {
        type: "command",
        command: 'cd "$CLAUDE_PROJECT_DIR" || exit 2; git cat-file -e HEAD:scripts/gate/gate.mjs 2>/dev/null || exit 0; node scripts/gate/gate.mjs hook || exit 2',
      },
    ]);
    expect(existsSync(join(ROOT, "scripts/gate/gate.mjs"))).toBe(true);
  });
});

// ─── The hosted gate: producers in parallel, one judge ──────────────────────

describe("hostedConfig", () => {
  const config = (hosted, checks = [{ name: "build" }, { name: "ci-contract" }]) => ({ checks, hosted });

  const LANE = { mutationSeconds: 200, secondsPerChangedLine: 0.5, secondsPerMutant: 2 };

  it("gives the measures the lanes are counted with and the checks run first, and nothing else", () => {
    expect(hostedConfig(config({ lane: { ...LANE, note: "x" }, before: ["build"], source: "why" }))).toEqual({ lane: LANE, before: ["build"] });
    expect(hostedConfig(config({ lane: LANE, before: ["ci-contract", "build"] }))).toEqual({ lane: LANE, before: ["ci-contract", "build"] });
    expect(hostedConfig(CONFIG)).toEqual({ lane: CONFIG.hosted.lane, before: ["native", "build"] });
  });

  it("refuses checks to run first that are not distinct checks of the configuration", () => {
    for (const before of [undefined, "build", [""], ["lint"], ["build", "build"], [1]]) {
      expect(() => hostedConfig(config({ lane: LANE, before })), String(before)).toThrow(
        new Refusal("delivery-gate.json: hosted.before must list distinct checks of the configuration"),
      );
    }
  });

  it("refuses a gate with no hosted lanes", () => {
    for (const hosted of [undefined, null, [], "15", 15]) {
      expect(() => hostedConfig(config(hosted)), String(hosted)).toThrow(
        new Refusal("delivery-gate.json: hosted must be an object: this gate has no hosted lanes"),
      );
    }
  });

  it("refuses a measure that is not a number above 0: nothing divides the work by it", () => {
    const refusal = new Refusal("delivery-gate.json: hosted.lane must give mutationSeconds, secondsPerChangedLine and secondsPerMutant, each a number above 0");
    for (const lane of [undefined, null, 15, {}, ...Object.keys(LANE).map((left) => ({ ...LANE, [left]: undefined }))]) {
      expect(() => hostedConfig(config({ lane, before: [] })), String(lane)).toThrow(refusal);
    }
    for (const measure of [0, -1, "2", Infinity, NaN, null]) {
      for (const name of Object.keys(LANE)) {
        expect(() => hostedConfig(config({ lane: { ...LANE, [name]: measure }, before: [] })), `${name} ${measure}`).toThrow(refusal);
      }
    }
  });

  it("refuses a check whose name cannot name a job and its receipt, or that two checks share", () => {
    const named = (...names) => config({ lane: LANE, before: [] }, names.map((name) => ({ name })));
    expect(hostedConfig(named("x_1", "ci-contract", "Unit2"))).toEqual({ lane: LANE, before: [] });
    expect(() => hostedConfig(named("build", "a b", "a/b", "build"))).toThrow(
      new Refusal("delivery-gate.json: a hosted check needs a unique name of letters, digits, _ and -: a b, a/b, build"),
    );
    expect(() => hostedConfig(named("é"))).toThrow(Refusal);
  });

  it("is checked with the rest of the configuration when it is there, and is not required there", () => {
    const copy = structuredClone(CONFIG);
    copy.hosted.lane.mutationSeconds = 0;
    expect(() => validateConfig(copy)).toThrow(/hosted\.lane must give mutationSeconds/);
    delete copy.hosted;
    expect(validateConfig(copy)).toBe(copy);
  });
});

describe("laneCount", () => {
  const lane = { mutationSeconds: 10 };

  it("is one lane when there is no work, and then as many as hold it", () => {
    expect([0, 2, 10, 12, 20, 22].map((seconds) => laneCount(seconds, lane))).toEqual([1, 1, 1, 2, 2, 3]);
  });

  it("follows the size of the work with no other bound: what a lane holds does not grow with it", () => {
    for (const seconds of [200, 2_000, 20_000, 2_000_000]) {
      const lanes = laneCount(seconds, lane);
      expect(seconds / lanes).toBeLessThanOrEqual(lane.mutationSeconds);
      expect(seconds / (lanes - 1)).toBeGreaterThan(lane.mutationSeconds);
    }
  });

  it("gives the pull requests it was measured on these lanes, by their lines and by their mutants", () => {
    // Changed production lines, then mutants, of pull requests 511, 507, 510 and 508. source: delivery-gate.json, hosted.source.
    const { lane: measured } = CONFIG.hosted;
    expect([24, 81, 422, 1_440].map((lines) => laneCount(lines * measured.secondsPerChangedLine, measured))).toEqual([1, 1, 4, 14]);
    expect([34, 57, 205, 1_012].map((mutants) => laneCount(mutants * measured.secondsPerMutant, measured))).toEqual([1, 1, 3, 14]);
  });
});

describe("the producers and the judge of the hosted gate", () => {
  const config = {
    base: "origin/main",
    checks: [
      { name: "build", profile: "offline", command: ["pnpm", "build"] },
      { name: "unit", profile: "loopback", command: ["pnpm", "test", "${launcher}/x"] },
    ],
    mutation: {
      production: "^src/.*\\.ts$",
      list: ["node", "${launcher}/list.mjs"],
      command: ["stryker", "run", "${launcher}/s.mjs"],
      report: "r.json",
      profile: "loopback",
    },
    hosted: { lane: { mutationSeconds: 5, secondsPerChangedLine: 2, secondsPerMutant: 2.5 }, before: ["build"] },
  };
  const at = (line, status = "Killed") => ({
    location: { start: { line, column: 1 }, end: { line, column: 9 } },
    mutatorName: "Bool",
    replacement: "true",
    status,
  });
  const PLAN = '{"checks":["build","unit"],"lanes":[1,2]}';
  const receipt = (check, head = "H", base = "B") => `{"check":"${check}","head":"${head}","base":"${base}"}\n`;
  const FILES = ["src/c.ts", "src/a.ts", "src/b.ts"];
  const manifest = (lane, { lanes = 2, files = FILES, head = "H", base = "B" } = {}) => `${JSON.stringify({ lane, lanes, head, base, files })}\n`;
  const DIFFS = FILES.flatMap((file) => [`diff origin/main ${file}`, `committed ${file}`]);
  /** The mutants on the changed lines of the world, in their order, and the report of a lane that ran some of them. */
  const LIST = [listedAt("src/a.ts", 2), listedAt("src/b.ts", 1), listedAt("src/b.ts", 3)];
  const LIST_DIGEST = mutantsDigest(LIST);
  const laneReport = (files, listed = LIST_DIGEST) => JSON.stringify({ listed, files: Object.fromEntries(Object.entries(files).map(([file, mutants]) => [file, { mutants }])) });

  /**
   * A world where everything passes: three changed production files, 5 changed
   * lines of 2 s each in lanes of 5 s, so two lanes; three mutants on them.
   */
  function world(over = {}) {
    const w = {
      calls: [],
      lines: [],
      written: {},
      dirty: "",
      files: ["src/c.ts", "README.md", "src/a.ts", "src/b.ts"],
      diffs: { "src/a.ts": "@@ -2 +2 @@\n+x", "src/b.ts": "@@ -0,0 +1,3 @@\n+x", "src/c.ts": "@@ -4 +4 @@\n+x" },
      sources: {},
      mutants: { "src/a.ts": [at(2), at(9, "Survived")], "src/b.ts": [at(3), at(1, "Timeout")] },
      reports: {},
      times: ["2026-11-18T00:00:00.000Z", "2026-11-18T00:01:30.400Z"],
      ran: true,
      failing: [],
      producers: {
        "gate-check-build": { "manifest.json": receipt("build") },
        "gate-check-unit": { "manifest.json": receipt("unit") },
        "gate-lane-1": { "manifest.json": manifest(1), "report.json": laneReport({ "src/a.ts": [at(2)], "src/b.ts": [at(3)] }) },
        "gate-lane-2": { "manifest.json": manifest(2), "report.json": laneReport({ "src/b.ts": [at(1, "Timeout")] }) },
      },
      ...over,
    };
    w.tool = toolDouble(w.mutants);
    w.ports = {
      log: (line) => w.lines.push(line),
      status: () => (w.calls.push("status"), w.dirty),
      changedFiles: (base) => (w.calls.push(`changed ${base}`), w.files),
      fileDiff: (base, file) => (w.calls.push(`diff ${base} ${file}`), w.diffs[file] ?? ""),
      committedSource: (file) => (w.calls.push(`committed ${file}`), w.sources[file] ?? SOURCE),
      readSource: (file) => (w.calls.push(`source ${file}`), w.sources[file] ?? SOURCE),
      head: "H",
      base: "B",
      prepare: () => w.calls.push("prepare"),
      dispose: () => w.calls.push("dispose"),
      proveIsolation: async (profile) => (w.calls.push(`prove ${profile}`), `proof of ${profile}`),
      sandboxed: (argv, profile) => (w.calls.push(`run[${profile}] ${argv.join(" ")}`), w.failing.includes(argv[1]) ? false : w.ran),
      writeWork: (name, text) => (w.calls.push(`work ${name}`), w.tool.writeWork(name, text)),
      removeReport: (path) => w.calls.push(`remove ${path}`),
      readReport: (path) => (w.calls.push(`read ${path}`), path in w.reports ? w.reports[path] : w.tool.read(path)),
      now: () => w.times.shift(),
      writeProducer: (name, files) => {
        w.calls.push(`write ${name}`);
        w.written[name] = files;
      },
      producers: () => Object.keys(w.producers),
      readProducer: (name, file) => w.producers[name]?.[file] ?? null,
      vars: { launcher: "/l" },
    };
    return w;
  }

  it("plans the checks of the configuration and the lanes the changed lines ask for, and says the size of each", () => {
    const w = world();
    expect(hostedPlan(config, w.ports)).toBe(PLAN);
    expect(w.lines).toEqual(["[gate] plan: 5 changed line(s) in 3 production file(s), 2 mutation lane(s) of about 5 s of mutants each"]);
    const none = world({ files: ["README.md"] });
    expect(hostedPlan(config, none.ports)).toBe('{"checks":["build","unit"],"lanes":[1]}');
    expect(none.lines).toEqual(["[gate] plan: 0 changed line(s) in 0 production file(s), 1 mutation lane(s) of about 0 s of mutants each"]);
    expect(() => hostedPlan(config, world({ files: ["src/[id].ts"] }).ports)).toThrow(
      new Refusal("the mutation tool cannot be given these file names: src/[id].ts"),
    );
    expect(() => hostedPlan({ ...config, hosted: undefined }, world().ports)).toThrow(/this gate has no hosted lanes/);
  });

  it("starts more lanes for a larger change, whether its lines are in one file or in many, up to the 256 jobs of a matrix, and says so past them", () => {
    const planOf = (files, linesEach) => {
      const names = Array.from({ length: files }, (_, index) => `src/f${index}.ts`);
      const of = (text) => Object.fromEntries(names.map((name) => [name, text]));
      const w = world({ files: names, diffs: of(`@@ -0,0 +1,${linesEach} @@`), sources: of("x\n".repeat(linesEach)) });
      return { lanes: JSON.parse(hostedPlan(config, w.ports)).lanes, lines: w.lines };
    };
    // 2 s a line and 5 s a lane: 100 lines are 40 lanes, in one file or in 100.
    expect(planOf(1, 100).lanes).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
    expect(planOf(100, 1).lanes).toHaveLength(40);
    const full = planOf(640, 1);
    expect(full.lanes).toHaveLength(MATRIX_LIMIT);
    expect(full.lines).toHaveLength(1);
    const past = planOf(1_000, 2);
    expect(past.lanes).toEqual(Array.from({ length: 256 }, (_, index) => index + 1));
    expect(past.lines).toEqual([
      "[gate] plan: 2000 changed line(s) in 1000 production file(s), 256 mutation lane(s) of about 16 s of mutants each",
      "[gate] plan: the change asks for 800 lanes of 5 s, and a matrix starts 256 jobs at most: each lane runs longer, none of its mutants is left out",
    ]);
  });

  describe("runCheck", () => {
    it("proves each sandbox it uses, runs the checks to run first then its own in the copy, writes its receipt and removes the copy", async () => {
      const w = world();
      expect(await runCheck(config, "unit", w.ports)).toBe(0);
      expect(w.calls).toEqual([
        "status",
        "prepare",
        "prove offline",
        "prove loopback",
        "run[offline] pnpm build",
        "run[loopback] pnpm test /l/x",
        "write gate-check-unit",
        "dispose",
      ]);
      expect(w.written).toEqual({ "gate-check-unit": { "manifest.json": '{"check":"unit","head":"H","base":"B"}\n' } });
      expect(w.lines).toEqual([
        "[gate] sandbox offline: proof of offline",
        "[gate] sandbox loopback: proof of loopback",
        "[gate] build: pnpm build  (sandbox: offline)",
        "[gate] unit: pnpm test ${launcher}/x  (sandbox: loopback)",
        "[gate] unit: passed",
      ]);
    });

    it("runs first the checks hosted.before names, whichever place they have in the configuration", async () => {
      const w = world();
      expect(await runCheck({ ...config, hosted: { ...config.hosted, before: ["unit"] } }, "build", w.ports)).toBe(0);
      expect(w.calls).toEqual([
        "status",
        "prepare",
        "prove loopback",
        "prove offline",
        "run[loopback] pnpm test /l/x",
        "run[offline] pnpm build",
        "write gate-check-build",
        "dispose",
      ]);
    });

    it("runs a check to run first once, as its own, and proves a sandbox once", async () => {
      const w = world();
      expect(await runCheck(config, "build", w.ports)).toBe(0);
      expect(w.calls).toEqual(["status", "prepare", "prove offline", "run[offline] pnpm build", "write gate-check-build", "dispose"]);
      const both = world();
      const shared = { ...config, checks: [config.checks[0], { ...config.checks[1], profile: "offline" }] };
      expect(await runCheck(shared, "unit", both.ports)).toBe(0);
      expect(both.calls.filter((call) => call.startsWith("prove"))).toEqual(["prove offline"]);
    });

    it("does not run its check, and writes no receipt, when a check to run first failed", async () => {
      const w = world({ failing: ["build"] });
      expect(await runCheck(config, "unit", w.ports)).toBe(1);
      expect(w.calls).toEqual(["status", "prepare", "prove offline", "prove loopback", "run[offline] pnpm build", "dispose"]);
      expect(w.written).toEqual({});
      expect(w.lines.at(-1)).toBe("[gate] FAILED: build");
    });

    it("writes no receipt for a check that failed", async () => {
      const w = world({ ran: false });
      expect(await runCheck(config, "build", w.ports)).toBe(1);
      expect(w.written).toEqual({});
      expect(w.calls.at(-1)).toBe("dispose");
      expect(w.lines.at(-1)).toBe("[gate] FAILED: build");
    });

    it("refuses a check the configuration does not hold, and work that is not committed, before it copies anything", async () => {
      const w = world();
      await expect(runCheck(config, "lint", w.ports)).rejects.toThrow(new Refusal("delivery-gate.json has no check named lint"));
      expect(w.calls).toEqual([]);
      const dirty = world({ dirty: " M x" });
      await expect(runCheck(config, "build", dirty.ports)).rejects.toThrow(/this work is not committed:\n M x/);
      expect(dirty.calls).toEqual(["status"]);
    });

    it("removes the copy when the sandbox does not hold", async () => {
      const w = world();
      w.ports.proveIsolation = async () => {
        throw new Refusal("no");
      };
      await expect(runCheck(config, "build", w.ports)).rejects.toThrow(new Refusal("no"));
      expect(w.calls).toEqual(["status", "prepare", "dispose"]);
    });

    it("refuses a gate with no hosted lanes before it copies anything", async () => {
      const w = world();
      await expect(runCheck({ ...config, hosted: undefined }, "build", w.ports)).rejects.toThrow(/this gate has no hosted lanes/);
      expect(w.calls).toEqual([]);
    });
  });

  describe("runLane", () => {
    it("lists the mutants of the change, runs its share of them, and writes its manifest, the digest of the list and the report of the share", async () => {
      const w = world();
      expect(await runLane(config, "2", w.ports)).toBe(0);
      expect(w.calls).toEqual([
        "status",
        "changed origin/main",
        ...DIFFS,
        "prepare",
        "prove loopback",
        `work ${CHANGES}`,
        `remove ${LISTED}`,
        "run[loopback] node /l/list.mjs",
        `read ${LISTED}`,
        "prove offline",
        "run[offline] pnpm build",
        `work ${SHARE}`,
        "remove r.json",
        "run[loopback] stryker run /l/s.mjs",
        "read r.json",
        "write gate-lane-2",
        "dispose",
      ]);
      expect(w.tool.work[CHANGES]).toEqual({ "src/c.ts": [[4, 4]], "src/a.ts": [[2, 2]], "src/b.ts": [[1, 3]] });
      expect(w.tool.work[SHARE].mutants).toEqual([LIST[1]]);
      // The tool also reported line 3 of the file: another lane answers for it.
      expect(w.written).toEqual({ "gate-lane-2": { "manifest.json": manifest(2), "report.json": laneReport({ "src/b.ts": [at(1, "Timeout")] }) } });
      expect(w.lines).toEqual([
        "[gate] sandbox loopback: proof of loopback",
        "[gate] lane 2: node /l/list.mjs  (sandbox: loopback)",
        "[gate] lane 2: 1 of the 3 mutant(s) on the changed lines, which fill 2 of the 2 lane(s)",
        "[gate] sandbox offline: proof of offline",
        "[gate] build: pnpm build  (sandbox: offline)",
        "[gate] lane 2: stryker run /l/s.mjs  (sandbox: loopback)",
        "[gate] lane 2: its report is written, 90 s with the tool's own start, 3 s of mutants planned",
      ]);
    });

    it("ends before it builds anything, with a report of no mutant, when the mutants fill the lanes before it", async () => {
      const w = world({ mutants: { "src/a.ts": [at(2)] } });
      expect(await runLane(config, "2", w.ports)).toBe(0);
      expect(w.calls.filter((call) => /^(?:prove|run|write)/.test(call))).toEqual(["prove loopback", "run[loopback] node /l/list.mjs", "write gate-lane-2"]);
      expect(w.calls.at(-1)).toBe("dispose");
      expect(w.written["gate-lane-2"]).toEqual({ "manifest.json": manifest(2), "report.json": laneReport({}, mutantsDigest([LIST[0]])) });
      expect(w.lines.at(-1)).toBe("[gate] lane 2: 0 of the 1 mutant(s) on the changed lines, which fill 1 of the 2 lane(s)");
    });

    it("builds in as many lanes as the mutants fill, whatever the count of lines: 27,605 lines of comments cost no build, and hold no mutant back", async () => {
      // source: the review of pull request 513, which measured that change against 256 lanes that each built first.
      const comments = { files: ["src/a.ts"], diffs: { "src/a.ts": "@@ -0,0 +1,27605 @@" }, sources: { "src/a.ts": "const x = 1;\n".repeat(27_605) } };
      const ran = async (mutants, lane) => {
        const w = world({ ...comments, mutants: { "src/a.ts": mutants } });
        expect(await runLane(config, String(lane), w.ports)).toBe(0);
        const report = JSON.parse(w.written[`gate-lane-${lane}`]["report.json"]);
        return { built: w.calls.includes("run[offline] pnpm build"), count: Object.values(report.files).flatMap((file) => file.mutants).length };
      };
      expect(JSON.parse(hostedPlan(config, world(comments).ports)).lanes).toHaveLength(256);
      for (const lane of [1, 2, 256]) expect(await ran([], lane)).toEqual({ built: false, count: 0 });
      // 2.5 s a mutant and 5 s a lane: five mutants fill three lanes.
      const five = [1, 2, 3, 4, 5].map((line) => at(line));
      expect(await Promise.all([1, 2, 3, 4, 256].map((lane) => ran(five, lane)))).toEqual([
        { built: true, count: 2 },
        { built: true, count: 2 },
        { built: true, count: 1 },
        { built: false, count: 0 },
        { built: false, count: 0 },
      ]);
    });

    it("writes nothing and fails when the mutants could not be listed", async () => {
      const w = world({ failing: ["/l/list.mjs"] });
      expect(await runLane(config, "1", w.ports)).toBe(1);
      expect(w.written).toEqual({});
      expect(w.lines.at(-1)).toBe("[gate] FAILED: the mutants of the change could not be listed");
    });

    it("proves a sandbox once when the checks to run first use the one of the mutation", async () => {
      const w = world();
      const shared = { ...config, checks: [{ ...config.checks[0], profile: "loopback" }, config.checks[1]] };
      expect(await runLane(shared, "1", w.ports)).toBe(0);
      expect(w.calls.filter((call) => call.startsWith("prove"))).toEqual(["prove loopback"]);
    });

    it("writes its manifest alone and runs nothing when the change touches no production file", async () => {
      const w = world({ files: ["README.md"] });
      expect(await runLane(config, "1", w.ports)).toBe(0);
      expect(w.calls).toEqual(["status", "changed origin/main", "write gate-lane-1"]);
      expect(w.written).toEqual({ "gate-lane-1": { "manifest.json": manifest(1, { lanes: 1, files: [] }) } });
      expect(w.lines).toEqual(["[gate] mutation: the change touches no production line"]);
    });

    it("refuses a lane outside the plan of its own checkout, before it copies anything", async () => {
      for (const number of ["3", "0", "01", " 1", "1.0"]) {
        const w = world();
        await expect(runLane(config, number, w.ports)).rejects.toThrow(new Refusal(`lane ${number} is not in the plan of this checkout (${PLAN})`));
        expect(w.calls).toEqual(["status", "changed origin/main", ...DIFFS]);
      }
    });

    it("refuses work that is not committed before it plans", async () => {
      const w = world({ dirty: "?? x" });
      await expect(runLane(config, "1", w.ports)).rejects.toThrow(/this work is not committed/);
      expect(w.calls).toEqual(["status"]);
    });

    it("does not run the mutation tool, and writes nothing, when one of the checks to run first failed", async () => {
      const second = world({ failing: ["test"] });
      expect(await runLane({ ...config, hosted: { ...config.hosted, before: ["build", "unit"] } }, "1", second.ports)).toBe(1);
      expect(second.calls.filter((call) => call.startsWith("run"))).toEqual(["run[loopback] node /l/list.mjs", "run[offline] pnpm build", "run[loopback] pnpm test /l/x"]);
      expect(second.written).toEqual({});
      const w = world({ failing: ["build"] });
      expect(await runLane(config, "1", w.ports)).toBe(1);
      expect(w.calls.filter((call) => call.startsWith("run"))).toEqual(["run[loopback] node /l/list.mjs", "run[offline] pnpm build"]);
      expect(w.written).toEqual({});
      expect(w.calls.at(-1)).toBe("dispose");
    });

    it("writes nothing and fails when the mutation tool did not run to its report", async () => {
      // `run` is the first argument of the mutation command (stryker run …): it alone fails.
      for (const over of [{ failing: ["run"] }, { reports: { "r.json": null } }]) {
        const w = world(over);
        expect(await runLane(config, "1", w.ports)).toBe(1);
        expect(w.written).toEqual({});
        expect(w.calls.at(-1)).toBe("dispose");
        expect(w.lines.at(-1)).toBe("[gate] FAILED: mutation testing did not run to its report");
      }
    });
  });

  describe("collectHosted", () => {
    it("judges the merged reports of the lanes on the changed lines, once every receipt is the one of this plan, head and base", () => {
      const w = world();
      expect(collectHosted(config, PLAN, w.ports)).toBe(0);
      expect(w.lines).toEqual([
        "[gate] collected 2 check(s) and 2 lane(s), each bound to head H, base B and this plan",
        "[gate] mutation: 3 mutant(s) on the changed lines, all detected",
        "[gate] mutation: no mutant on the changed lines of src/c.ts",
        "[gate] passed: H",
      ]);
      expect(w.calls).toEqual([
        "changed origin/main",
        ...DIFFS,
        // The files with a mutant, for the places of the mutants; then each file, for what turns mutation off.
        ...["a", "b", "c", "a", "b"].map((file) => `source src/${file}.ts`),
      ]);
    });

    it("says that a changed file has no mutant when a lane names it with none", () => {
      const w = world();
      w.producers["gate-lane-1"]["report.json"] = laneReport({ "src/a.ts": [at(2)], "src/b.ts": [at(3)], "src/c.ts": [] });
      expect(collectHosted(config, PLAN, w.ports)).toBe(0);
      expect(w.lines).toContain("[gate] mutation: no mutant on the changed lines of src/c.ts");
    });

    it("reads a mutant that spans no character: it stands where it starts", () => {
      const w = world();
      const empty = { ...at(2), location: span(2, 1, 2, 1) };
      const listed = mutantsDigest([listedAt("src/a.ts", 2, { end: { line: 2, column: 1 } }), ...LIST.slice(1)]);
      w.producers["gate-lane-1"]["report.json"] = laneReport({ "src/a.ts": [empty], "src/b.ts": [at(3)] }, listed);
      w.producers["gate-lane-2"]["report.json"] = laneReport({ "src/b.ts": [at(1, "Timeout")] }, listed);
      expect(collectHosted(config, PLAN, w.ports)).toBe(0);
    });

    it("refuses an announced plan that is not, text for text, the plan it derives from its own checkout", () => {
      for (const announced of ['{"checks":["build","unit"],"lanes":[1]}', '{"checks":["build","unit"],"lanes":[2,1]}', '{"checks": ["build","unit"],"lanes":[1,2]}', '{"checks":["unit"],"lanes":[1,2]}', ""]) {
        expect(() => collectHosted(config, announced, world().ports), announced).toThrow(
          new Refusal(`the plan the plan job announced (${announced}) is not the plan of this checkout (${PLAN})`),
        );
      }
    });

    it("requires a receipt from every producer of the plan, and none outside it", () => {
      const missing = world();
      delete missing.producers["gate-check-unit"];
      delete missing.producers["gate-lane-2"];
      expect(() => collectHosted(config, PLAN, missing.ports)).toThrow(
        new Refusal("the receipts are not those of the plan: missing gate-check-unit, gate-lane-2; outside the plan none"),
      );
      const extra = world();
      extra.producers["gate-lane-3"] = extra.producers["gate-lane-2"];
      extra.producers["gate-check-lint"] = { "manifest.json": receipt("lint") };
      expect(() => collectHosted(config, PLAN, extra.ports)).toThrow(
        new Refusal("the receipts are not those of the plan: missing none; outside the plan gate-lane-3, gate-check-lint"),
      );
    });

    it("refuses a receipt of a check that is not, byte for byte, the one of this head and base", () => {
      for (const text of [receipt("unit", "OTHER"), receipt("unit", "H", "OTHER"), receipt("build"), receipt("unit").trimEnd(), null]) {
        const w = world();
        w.producers["gate-check-unit"]["manifest.json"] = text;
        expect(() => collectHosted(config, PLAN, w.ports)).toThrow(new Refusal("the receipt of the check unit is not the one of this head and base"));
      }
    });

    it("refuses a lane that ran another plan, head or base than those of this checkout", () => {
      const others = [{ files: ["src/b.ts"] }, { files: [...FILES].reverse() }, { lanes: 3 }, { head: "OTHER" }, { base: "OTHER" }].map((over) => manifest(2, over));
      for (const text of [...others, manifest(1), null]) {
        const w = world();
        w.producers["gate-lane-2"]["manifest.json"] = text;
        expect(() => collectHosted(config, PLAN, w.ports)).toThrow(new Refusal("lane 2 ran another plan, head or base than those of this checkout"));
      }
    });

    it("refuses a lane of a change to production files with no readable report", () => {
      const unreadable = [null, "null", "{}", '{"files":{}}', '{"listed":"","files":{}}', '{"listed":[],"files":{}}', ...["null", "[]", '"x"', '""', "0", '{"a":null}', '{"a":{"mutants":1}}', '{"a":{"mutants":[null]}}', '{"a":{"mutants":[{"location":{"start":{"line":1,"column":1}}}]}}', '{"a":{"mutants":[{"location":{"start":{"line":"1","column":1},"end":{"line":1,"column":2}}}]}}', '{"a":{"mutants":[{"location":{"start":{"line":1},"end":{"line":1,"column":2}}}]}}', ...[[0, 1, 1, 2], [1, 0, 1, 2], [-1, 1, 1, 2], [1, 1, 0, 2], [1, 1, 1, -2], [1, 1.5, 1, 2], [2, 1, 1, 9], [1, 3, 1, 2]].map((places) => JSON.stringify({ a: { mutants: [{ location: span(...places) }] } })), JSON.stringify({ a: { mutants: [at(1), null] } })].map((files) => `{"listed":"d","files":${files}}`)];
      for (const text of unreadable) {
        const w = world();
        w.producers["gate-lane-1"]["report.json"] = text;
        expect(() => collectHosted(config, PLAN, w.ports), String(text)).toThrow(new Refusal("lane 1 has no readable mutation report"));
      }
      const broken = world();
      broken.producers["gate-lane-2"]["report.json"] = "not json";
      expect(() => collectHosted(config, PLAN, broken.ports)).toThrow(new Refusal("lane 2 has a mutation report that is not JSON"));
    });

    it("refuses reports that are not, together, the list of mutants every lane read: one left out, one twice, one of no list, a list that differs", () => {
      const second = (files, listed) => {
        const w = world();
        w.producers["gate-lane-2"]["report.json"] = laneReport(files, listed);
        return () => collectHosted(config, PLAN, w.ports);
      };
      const refusal = (lane, count) => new Refusal(`lane ${lane} read other mutants on the changed lines than the ${count} the lanes report together`);
      expect(second({})).toThrow(refusal(1, 2));
      expect(second({ "src/b.ts": [at(1), at(3)] })).toThrow(refusal(1, 4));
      expect(second({ "src/b.ts": [at(2)] })).toThrow(refusal(1, 3));
      expect(second({ "src/c.ts": [at(4)] })).toThrow(refusal(1, 3));
      expect(second({ "src/b.ts": [at(1)] }, mutantsDigest(LIST.slice(1)))).toThrow(refusal(2, 3));
    });

    it("refuses evidence of another change: a mutant of a file this checkout does not change, or on a line it does not touch, even when every lane agrees on it", () => {
      for (const [file, line] of [["src/other.ts", 1], ["README.md", 1], ["src/a.ts", 3], ["src/c.ts", 3], ["toString", 1]]) {
        const other = listedAt(file, line);
        const agreed = mutantsDigest([...LIST, other]);
        const w = world();
        w.producers["gate-lane-1"]["report.json"] = laneReport({ "src/a.ts": [at(2)], "src/b.ts": [at(3)] }, agreed);
        w.producers["gate-lane-2"]["report.json"] = laneReport({ "src/b.ts": [at(1, "Timeout")], [file]: [at(line)] }, agreed);
        expect(() => collectHosted(config, PLAN, w.ports), file).toThrow(new Refusal(`the lanes report a mutant on ${file}:${line}, which is on no line this change touches`));
        expect(w.lines).toEqual([]);
      }
    });

    it("refuses a mutant at a place the text of its file has not, and takes one up to the end of a line", () => {
      const judged = (places, source) => {
        const [start, end] = [{ line: places[0], column: places[1] }, { line: places[2], column: places[3] }];
        // The change is the whole file, however many of its lines git sees; and two lines of another, for five in all.
        const diffs = { "src/a.ts": `@@ -0,0 +1,${source.split("\n").length} @@`, "src/b.ts": "@@ -1 +1 @@\n@@ -3 +3 @@" };
        const w = world({ sources: { "src/a.ts": source }, diffs });
        const listed = mutantsDigest([listedAt("src/a.ts", 2, { start, end }), ...LIST.slice(1)]);
        w.producers["gate-lane-1"]["report.json"] = laneReport({ "src/a.ts": [{ ...at(2), location: { start, end } }], "src/b.ts": [at(3)] }, listed);
        w.producers["gate-lane-2"]["report.json"] = laneReport({ "src/b.ts": [at(1, "Timeout")] }, listed);
        return () => collectHosted(config, PLAN, w.ports);
      };
      // The parser of the tool ends a line at each of these; `é` is one column, and `𝒳` two.
      for (const source of ["é\nab𝒳\ncd", "é\r\nab𝒳\r\ncd", "é\rab𝒳\rcd", "é\u2028ab𝒳\u2029cd"]) {
        for (const places of [[2, 1, 2, 5], [2, 5, 2, 5], [1, 2, 2, 5], [2, 5, 3, 3], [1, 1, 3, 3]]) expect(judged(places, source)(), `${places}`).toBe(0);
        for (const places of [[2, 1, 2, 6], [2, 6, 2, 6], [1, 3, 2, 5], [2, 6, 3, 1], [2, 1, 3, 4], [2, 1, 4, 1]]) {
          expect(judged(places, source), `${places}`).toThrow(new Refusal(`the lanes report a mutant on src/a.ts:${places[0]}, at a place the file of this checkout does not have`));
        }
      }
    });

    it("judges a mutant on the line the change touches, when an end of a line above it is one for the tool alone", () => {
      // Line 2 of git is line 3 of the tool.
      const sources = { "src/a.ts": 'const a = "\u2028";\nconst x = 1;\nconst y = 1;\n' };
      const judged = (line, status) => {
        const w = world({ sources });
        const digest = mutantsDigest([listedAt("src/a.ts", line), ...LIST.slice(1)]);
        w.producers["gate-lane-1"]["report.json"] = laneReport({ "src/a.ts": [at(line, status)], "src/b.ts": [at(3)] }, digest);
        w.producers["gate-lane-2"]["report.json"] = laneReport({ "src/b.ts": [at(1, "Timeout")] }, digest);
        return collectHosted(config, PLAN, w.ports);
      };
      expect([judged(3, "Killed"), judged(3, "Survived")]).toEqual([0, 1]);
      for (const line of [2, 4]) expect(() => judged(line)).toThrow(new Refusal(`the lanes report a mutant on src/a.ts:${line}, which is on no line this change touches`));
    });

    it("judges a change of 1,024 lines and as many mutants from the reports of 256 lanes, and names the one no test saw", async () => {
      const files = Array.from({ length: 16 }, (_, index) => `src/f${index}.ts`);
      const mutants = Object.fromEntries(files.map((file) => [file, Array.from({ length: 64 }, (_, index) => at(index + 1, file === "src/f7.ts" && index === 9 ? "Survived" : "Killed"))]));
      const large = { files, mutants, diffs: Object.fromEntries(files.map((file) => [file, "@@ -0,0 +1,64 @@"])) };
      const announced = hostedPlan(config, world(large).ports);
      const { lanes } = JSON.parse(announced);
      expect(lanes).toHaveLength(256);
      const list = inOrder(files.flatMap((file) => mutants[file].map((_, index) => listedAt(file, index + 1))));
      const digest = mutantsDigest(list);
      const producers = { "gate-check-build": { "manifest.json": receipt("build") }, "gate-check-unit": { "manifest.json": receipt("unit") } };
      shareMutants(list, lanes.length).forEach((share, index) => {
        const ran = {};
        for (const { file, start } of share) (ran[file] ??= []).push(mutants[file][start.line - 1]);
        producers[`gate-lane-${index + 1}`] = { "manifest.json": manifest(index + 1, { lanes: 256, files }), "report.json": laneReport(ran, digest) };
      });
      // The lanes run on as many machines; two of them, run here, write what the others are given.
      for (const lane of [1, 256]) {
        const w = world(large);
        expect(await runLane(config, String(lane), w.ports)).toBe(0);
        expect(w.tool.work[SHARE].mutants).toHaveLength(4);
        const { [`gate-lane-${lane}`]: written } = w.written;
        const given = producers[`gate-lane-${lane}`];
        expect(written["manifest.json"]).toBe(given["manifest.json"]);
        expect(JSON.parse(written["report.json"])).toEqual(JSON.parse(given["report.json"]));
      }
      const judge = world({ ...large, producers });
      expect(collectHosted(config, announced, judge.ports)).toBe(1);
      expect(judge.lines.filter((line) => line.startsWith("[gate] Survived"))).toEqual(["[gate] Survived: src/f7.ts:10 Bool -> true"]);
      expect(judge.lines.at(-1)).toMatch(/1 of 1024 mutant\(s\) on the changed lines undetected/);
    });

    it("fails on a mutant on a changed line that no test saw, in any lane", () => {
      const w = world();
      w.producers["gate-lane-2"]["report.json"] = laneReport({ "src/b.ts": [at(1, "Survived")] });
      expect(collectHosted(config, PLAN, w.ports)).toBe(1);
      expect(w.lines).toContain("[gate] Survived: src/b.ts:1 Bool -> true");
      expect(w.lines.at(-1)).toMatch(/^\[gate\] FAILED: mutation, 1 of 3 mutant\(s\) on the changed lines undetected/);
    });

    it("fails on a file that turns mutation off for more than one line", () => {
      const w = world({ sources: { "src/c.ts": "// Stryker disable all\n\n\nx" } });
      expect(collectHosted(config, PLAN, w.ports)).toBe(1);
      expect(w.lines.at(-1)).toMatch(/^\[gate\] FAILED: mutation is turned off for more than one line at src\/c\.ts:1\./);
      expect(w.lines.some((line) => line.includes("mutant(s)"))).toBe(false);
    });

    it("passes a change that touches no production file on the one lane with no file, and refuses a report there", () => {
      const empty = {
        "gate-check-build": { "manifest.json": receipt("build") },
        "gate-check-unit": { "manifest.json": receipt("unit") },
        "gate-lane-1": { "manifest.json": manifest(1, { lanes: 1, files: [] }) },
      };
      const announced = '{"checks":["build","unit"],"lanes":[1]}';
      const w = world({ files: ["README.md"], producers: empty });
      expect(collectHosted(config, announced, w.ports)).toBe(0);
      expect(w.lines).toEqual([
        "[gate] collected 2 check(s) and 1 lane(s), each bound to head H, base B and this plan",
        "[gate] mutation: the change touches no production line",
        "[gate] passed: H",
      ]);
      expect(w.calls).toEqual(["changed origin/main"]);
      const reported = world({ files: ["README.md"], producers: { ...empty, "gate-lane-1": { ...empty["gate-lane-1"], "report.json": "{}" } } });
      expect(() => collectHosted(config, announced, reported.ports)).toThrow(new Refusal("a lane has a report and no file to mutate"));
    });
  });
});

describe("mutationIgnores", () => {
  it("gives the configured patterns, then each path the runtime binds from the root of the copy, once, comma separated", () => {
    expect(mutationIgnores(["/.claude", "/reports"], [".bash_profile", ".claude/commands", ".vscode"])).toBe(
      "/.claude,/reports,/.bash_profile,/.claude/commands,/.vscode",
    );
    expect(mutationIgnores(["/.vscode"], [".vscode"])).toBe("/.vscode");
    expect(mutationIgnores([], [])).toBe("");
  });

  it("refuses a pattern the command line would split", () => {
    expect(() => mutationIgnores(["/a,b"], [".x", "y,z"])).toThrow(new Refusal("the mutation tool cannot be given these ignore patterns: /a,b /y,z"));
  });

  it("follows the runtime this repository installs: every path srt binds in the working directory is left out", async () => {
    // On Linux srt 0.0.83 binds /dev/null or an empty directory over each of these in the working directory, making
    // the missing ones for the time of the command (linuxGetCwdMandatoryDenyPaths, cleanupBwrapMountPoints); Stryker,
    // copying the copy during that command, stopped on EACCES at .bash_profile (gate-linux-lane-1, run 46556596148).
    const utils = await import(join(ROOT, "node_modules/@anthropic-ai/sandbox-runtime/dist/sandbox/sandbox-utils.js"));
    const bound = [...utils.DANGEROUS_FILES, ...utils.getDangerousDirectories()];
    expect(bound).toEqual(expect.arrayContaining([".bash_profile", ".gitconfig", ".vscode", ".claude/commands"]));
    const patterns = mutationIgnores(readJson(ROOT, "stryker.config.json").ignorePatterns, bound).split(",");
    for (const path of bound) expect(patterns, path).toContain(`/${path}`);
    // The configured command gives them to the tool.
    expect(CONFIG.mutation.command.slice(-2)).toEqual(["--ignorePatterns", "${strykerIgnores}"]);
  });
});

// ─── What a head may not change of what judges it ───────────────────────────

describe("lockEntries", () => {
  const lock = [
    "    stray: before any key",
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "  packages/core:",
    "    dependencies:",
    "      better-sqlite3:",
    "        version: 12.11.1",
    "",
    "packages:",
    "",
    "  '@types/better-sqlite3@7.6.13':",
    "    resolution: {integrity: sha512-T}",
    "",
    "  better-sqlite3@12.11.1:",
    "    resolution: {integrity: sha512-B}",
    "    engines: {node: 20.x}",
    "",
    "  bindings@1.5.0:",
    "    resolution: {integrity: sha512-X}",
    "xxbetter-sqlite3@0.0.0:",
    "    not: an entry",
    "",
    "snapshots:",
    "",
    "  'better-sqlite3@12.11.1':",
    "    dependencies:",
    "      bindings: 1.5.0",
    "  better-sqlite3-extra@1.0.0:",
    "    resolution: {integrity: sha512-E}",
  ].join("\n");

  it("gives the keys of the name in each section, quoted or not, with the lines below them, and nothing of another package", () => {
    expect(lockEntries(lock, "better-sqlite3")).toBe(
      [
        "  better-sqlite3@12.11.1:",
        "    resolution: {integrity: sha512-B}",
        "    engines: {node: 20.x}",
        "  'better-sqlite3@12.11.1':",
        "    dependencies:",
        "      bindings: 1.5.0",
      ].join("\n"),
    );
    expect(lockEntries(lock, "@types/better-sqlite3")).toBe("  '@types/better-sqlite3@7.6.13':\n    resolution: {integrity: sha512-T}");
    expect(lockEntries(lock, "absent")).toBe("");
    expect(lockEntries("", "better-sqlite3")).toBe("");
  });
});

describe("onlyBuiltDependencies", () => {
  it("reads the block list under the top-level key, comments and quotes left out", () => {
    const workspace = [
      "  - indented before any key",
      "# onlyBuiltDependencies:",
      "x-onlyBuiltDependencies:",
      "  - not-this",
      "packages:",
      '  - "packages/*"',
      "",
      "onlyBuiltDependencies:  ",
      "  - better-sqlite3",
      "  -   'esbuild' # its binary",
      '  - "sharp"',
      "  - 'half\"",
      "  - two words",
      "  word - inner",
      "  # - commented",
      "  -nospace",
      "",
      "auditConfig:",
      "  - not-this",
      "onlyBuiltDependencies: [flow]",
      "  - not-this-either",
    ].join("\n");
    expect(onlyBuiltDependencies(workspace)).toEqual(["better-sqlite3", "esbuild", "sharp"]);
    expect(onlyBuiltDependencies("packages:\n  - a\n")).toEqual([]);
    // An item before any top-level key is under none: not one of the list.
    expect(onlyBuiltDependencies("  - stray\nonlyBuiltDependencies:\n  - a\n")).toEqual(["a"]);
    expect(onlyBuiltDependencies("")).toEqual([]);
    expect(onlyBuiltDependencies(readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8"))).toEqual(["better-sqlite3"]);
  });
});

describe("headRefusals", () => {
  const workspace = "onlyBuiltDependencies:\n  - better-sqlite3\n  - esbuild\n";
  const lock = [
    "packages:",
    "",
    "  better-sqlite3@12.11.1:",
    "    resolution: {integrity: sha512-B}",
    "",
    "  esbuild@0.28.2:",
    "    resolution: {integrity: sha512-E}",
    "",
  ].join("\n");
  const config = JSON.stringify({ hosted: { lane: {}, before: [] } });
  const base = { config, lock, workspace };

  it("lets a head through that keeps the hosted lanes, the list of builds and their lockfile entries", () => {
    expect(headRefusals(base, { ...base, lock: lock + "\n  other@1.0.0:\n    resolution: {integrity: sha512-O}\n" })).toEqual([]);
    // A base with no hosted lanes, or none readable, asks nothing of the head (the pull request that brings them).
    for (const baseConfig of ["{}", "", "null", "[1]"]) {
      expect(headRefusals({ ...base, config: baseConfig }, { ...base, config: "{}" }), baseConfig).toEqual([]);
    }
  });

  it("refuses a head that removes the hosted lanes, or whose configuration cannot be read", () => {
    for (const headConfig of ["{}", JSON.stringify({ hosted: null }), JSON.stringify({ hosted: [] }), JSON.stringify({ hosted: 1 }), "null"]) {
      expect(headRefusals(base, { ...base, config: headConfig }), headConfig).toEqual(["it removes the hosted lanes of delivery-gate.json"]);
    }
    for (const headConfig of ["not json", ""]) {
      expect(headRefusals(base, { ...base, config: headConfig }), headConfig).toEqual(["its delivery-gate.json is missing or not JSON"]);
    }
  });

  it("refuses a head that changes what steers pnpm in package.json, or whose package.json cannot be read", () => {
    const manifest = JSON.stringify({ name: "x", devDependencies: { a: "1" } });
    const steered = { ...base, manifest };
    expect(headRefusals(steered, { ...steered, manifest: JSON.stringify({ name: "y", devDependencies: { a: "2" } }) })).toEqual([]);
    for (const head of [
      { name: "x", packageManager: "pnpm@9.15.0" },
      { name: "x", pnpm: { onlyBuiltDependencies: ["esbuild"] } },
      { name: "x", pnpm: {} },
    ]) {
      expect(headRefusals(steered, { ...steered, manifest: JSON.stringify(head) }), JSON.stringify(head)).toEqual([
        "it changes the packageManager or pnpm field of package.json, which steer the install",
      ]);
    }
    for (const text of ["", "not json", "null"]) {
      expect(headRefusals(steered, { ...steered, manifest: text }), text).toEqual(["its package.json is missing or not JSON"]);
    }
    // A base whose package.json cannot be read asks nothing of it here.
    expect(headRefusals({ ...base, manifest: "" }, { ...base, manifest: "" })).toEqual([]);
  });

  it("refuses a head that changes the list of builds or the lockfile entries of one of them, naming each", () => {
    expect(headRefusals(base, { ...base, workspace: "onlyBuiltDependencies:\n  - better-sqlite3\n" })).toEqual([
      "it changes onlyBuiltDependencies of pnpm-workspace.yaml",
    ]);
    expect(headRefusals(base, { ...base, lock: lock.replace("sha512-B", "sha512-C") })).toEqual([
      "it changes the lockfile entries of better-sqlite3, whose build runs",
    ]);
    expect(headRefusals(base, { ...base, lock: lock.replace("sha512-B", "sha512-C").replace("sha512-E", "sha512-F") })).toEqual([
      "it changes the lockfile entries of better-sqlite3, esbuild, whose build runs",
    ]);
    expect(headRefusals(base, { config: "{}", lock: "", workspace: "" })).toEqual([
      "it removes the hosted lanes of delivery-gate.json",
      "it changes onlyBuiltDependencies of pnpm-workspace.yaml",
      "it changes the lockfile entries of better-sqlite3, esbuild, whose build runs",
    ]);
  });
});
