/**
 * The two views of docs/diagrams/spec-structure.json state nothing the code
 * does not show: every package is drawn once, no dependency points upward, and
 * each step of a run names a file the repository holds.
 */

import { describe, expect, it } from "vitest";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fileRepo, generate } from "./spec-diagrams.mjs";
import {
  STRUCTURE_PATH, architectureDescription, renderRun, runDescription, validateStructure, workspacePackages,
} from "./structure-view.mjs";
import { STRUCTURE_BEGIN, STRUCTURE_END, withStructureBlock } from "./readme-block.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = fileRepo(ROOT);
const STRUCTURE = JSON.parse(REPO.read(STRUCTURE_PATH));

const copy = () => structuredClone(STRUCTURE);
const overlay = (files) => ({ read: (path) => (path in files ? files[path] : REPO.read(path)), list: (dir) => REPO.list(dir) });

/** A repository of its own: the named packages, each with its dependencies, and one file a step names. */
function fake(packages) {
  const files = { "src/step.ts": "" };
  for (const [folder, dependencies] of Object.entries(packages)) {
    files[`packages/${folder}/package.json`] = JSON.stringify({
      name: `@x/${folder}`,
      ...(dependencies && { dependencies: Object.fromEntries(dependencies.map((name) => [name, "*"])) }),
    });
  }
  return { read: (path) => files[path], list: () => [...Object.keys(files), "packages/a/node_modules.json"] };
}

const structure = (layers, steps = []) => ({
  architecture: { title: "T", lead: "L.", layers: layers.map((row) => row.map((name) => ({ package: name, says: name }))) },
  run: { title: "R", lead: "Lead.", lanes: ["Host", "Spec"], steps },
});
const step = (more) => ({ from: "Host", to: "Spec", says: "s", path: "src/step.ts", ...more });

describe("the committed structure", () => {
  it("matches the repository's packages and files", () => {
    expect(validateStructure(STRUCTURE, REPO)).toEqual([]);
  });

  it("reads only the workspace dependencies of each package, sorted", () => {
    const repo = fake({ a: ["@x/c", "left-pad", "@x/b"], b: [], c: undefined });
    expect([...workspacePackages(repo)]).toEqual([["a", ["b", "c"]], ["b", []], ["c", []]]);
  });

  it("states in words what the images draw", () => {
    const repo = fake({ a: ["@x/b", "@x/c"], b: [], c: [] });
    const drawn = structure([["a"], ["b", "c"]], [step(), step({ from: "Spec", to: undefined, says: "alone" })]);
    expect(architectureDescription(drawn, repo)).toBe(
      "T. L. From the top, row 1: a, uses b, c. row 2: b, uses no workspace package; c, uses no workspace package.",
    );
    expect(runDescription(drawn)).toBe("R. Lead. 1, Host to Spec: s 2, Spec: alone");
  });

  it("draws an arrow toward the lane a step goes to, and a mark for a step inside one lane", () => {
    const right = renderRun(structure([], [step()]));
    const left = renderRun(structure([], [step({ from: "Spec", to: "Host" })]));
    const inside = renderRun(structure([], [step({ to: undefined })]));
    expect(right).toContain('x1="1040"');
    expect(right).toContain('x2="1352"');
    expect(left).toContain('x2="1048"');
    expect(inside).not.toContain("marker-end");
  });
});

describe("a structure the code contradicts is refused, by name", () => {
  const repo = fake({ a: ["@x/b"], b: [] });
  const codes = (drawn) => validateStructure(drawn, repo).map((error) => `${error.code} ${error.where}`);

  it("a package drawn twice, unknown or left out", () => {
    expect(codes(structure([["a"], ["b"], ["b"]]))).toEqual(["STRUCTURE_PACKAGE_TWICE b"]);
    expect(codes(structure([["a"], ["b", "z"]]))).toEqual(["STRUCTURE_PACKAGE_UNKNOWN z"]);
    expect(codes(structure([["a"]]))).toEqual(["STRUCTURE_PACKAGE_MISSING b"]);
  });

  it("a dependency that points to the same row or above", () => {
    expect(codes(structure([["a", "b"]]))).toEqual(["STRUCTURE_DEPENDENCY_UPWARD a uses b"]);
    expect(codes(structure([["b"], ["a"]]))).toEqual(["STRUCTURE_DEPENDENCY_UPWARD a uses b"]);
  });

  it("a step on a lane the view does not hold, or from a lane to itself", () => {
    const layers = [["a"], ["b"]];
    for (const more of [{ from: "Cloud" }, { to: "Cloud" }, { to: "Host" }]) {
      expect(codes(structure(layers, [step(more)]))).toEqual(["STRUCTURE_BAD_LANE s"]);
    }
  });

  it("a step naming a file the repository does not hold", () => {
    expect(codes(structure([["a"], ["b"]], [step({ path: "src/gone.ts" })]))).toEqual(["STRUCTURE_PATH_MISSING src/gone.ts"]);
  });

  it("gives no view at all", () => {
    const broken = copy();
    broken.architecture.layers.pop();
    const { errors, views } = generate(overlay({ [STRUCTURE_PATH]: JSON.stringify(broken) }));
    expect(errors).toContainEqual({ code: "STRUCTURE_PACKAGE_MISSING", where: "core" });
    expect(views.size).toBe(0);
  });

  it("a README without its structure block", () => {
    expect(() => withStructureBlock("no block", STRUCTURE, REPO)).toThrow("README_BLOCK_MISSING");
    expect(withStructureBlock(`a ${STRUCTURE_BEGIN}${STRUCTURE_END} b`, STRUCTURE, REPO)).toContain("spec-run.svg");
  });
});
