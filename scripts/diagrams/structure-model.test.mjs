/**
 * The two views of docs/diagrams/spec-structure.json state nothing the code
 * does not show: every package is drawn once, no dependency points upward, each
 * step names code the repository holds, and the actions are those a host gets.
 */

import { describe, expect, it } from "vitest";
import { ARCHITECTURE_PATH, README_PATH, RUN_PATH, generate, staleViews } from "./spec-diagrams.mjs";
import { ACTIONS_PATH, STRUCTURE_PATH, nextActionKinds, packageLayers, runSteps, validateStructure, workspacePackages } from "./structure-model.mjs";
import { architectureDescription, renderArchitecture } from "./architecture-view.mjs";
import { renderRun, runDescription } from "./run-view.mjs";
import { figureDefects } from "./figure-check.mjs";
import { REPO, STRUCTURE, groupOf, overlay, source, textsOf } from "./test-support.mjs";

const ACTIONS = `
export const AskUserActionSchema = z.object({ kind: z.literal("ask_user") });
export const EmitMessageActionSchema = z
  .object({ kind: z.literal("emit_message") });
export const DoneActionSchema = z.object({ kind: z.literal("done") });
export const HandlerActionSchema = z.discriminatedUnion("kind", [AskUserActionSchema, EmitMessageActionSchema, DoneActionSchema]);
export const NextActionSchema = z.discriminatedUnion("kind", [
  AskUserActionSchema,
  DoneActionSchema,
]);`;

/** A repository of its own: the named packages, each with its dependencies, the actions, one proved program, a server that starts git, and one file a step names. */
function fake(packages) {
  const files = {
    "src/step.ts": "export function go() {}", [ACTIONS_PATH]: ACTIONS, [PROOFS_PATH]: "holds\ttable.tsv\n",
    "src/profiles.ts": 'export const PROFILES = ["all", "few"] as const;\nexport const FEW = [\n  "look",\n] as const;\n',
    "few.json": '{ "args": ["--profile", "few"] }', "all.json": "{}",
    [SERVER]: 'import { execFile } from "node:child_process";\nexecFile("git");\n',
  };
  for (const [folder, dependencies] of Object.entries(packages)) {
    files[`packages/${folder}/package.json`] = JSON.stringify({
      name: `@x/${folder}`,
      ...(dependencies && { dependencies: Object.fromEntries(dependencies.map((name) => [name, "*"])) }),
    });
  }
  return { read: (path) => files[path], list: () => [...Object.keys(files), "packages/a/node_modules.json"] };
}

const CODE = [{ path: "src/step.ts", symbol: "go()" }];
const step = (more) => ({ by: "Host", title: "S", says: "does it.", code: CODE, ...more });
const PROOFS_PATH = STRUCTURE.architecture.proofs.path;
const PROOFS = { path: PROOFS_PATH, title: "Proved", says: "Tables.", groups: [{ title: "Read by a", programs: [["holds", "must it wait"]] }] };
const SERVER = "packages/mcp-server/src/index.ts";
const STARTS = {
  path: "src/profiles.ts", title: "Starts", says: "One word.", code: [{ symbol: "export const FEW" }],
  profiles: [{ profile: "all", says: "All of it.", hosts: [["H", "all.json"]] }, { profile: "few", says: "A few.", list: "FEW", tools: ["look"], hosts: [["K", "few.json"]] }],
};
const REACHES = [{ path: SERVER, symbol: 'execFile("git")' }];
const structure = (layers, steps = []) => ({
  architecture: { title: "Which?", lead: "L.", starts: STARTS, proofs: PROOFS, layers: layers.map((names) => ({ title: "R", packages: names.map((name) => ({ package: name, says: name })) })) },
  run: { title: "Who?", lead: "Lead.", reaches: REACHES, parts: [{ title: "P", steps }] },
});

describe("the committed structure", () => {
  it("matches the repository's packages, files, actions and examples", () => {
    expect(validateStructure(STRUCTURE, REPO)).toEqual([]);
  });

  it("reads only the workspace dependencies of each package, sorted", () => {
    const repo = fake({ a: ["@x/c", "left-pad", "@x/b"], b: [], c: undefined });
    expect([...workspacePackages(repo)]).toEqual([["a", ["b", "c"]], ["b", []], ["c", []]]);
  });

  it("reads the actions a host gets from the union the runner returns, not from the handlers' own", () => {
    expect(nextActionKinds(ACTIONS)).toEqual(["ask_user", "done"]);
    expect(nextActionKinds("")).toEqual([]);
    expect(nextActionKinds(REPO.read(ACTIONS_PATH))).toEqual(["ask_user", "call_pipeline_tool", "call_cortex_tool", "spawn_subagents", "write_file", "done", "failed"]);
  });

  it("states in words what the images draw", () => {
    const repo = fake({ a: ["@x/c", "@x/b"], b: ["@x/c"], c: [] });
    const drawn = structure([["a"], ["b"], ["c"]], [
      step({ exchange: [{ from: "Host", carries: "go" }], stop: "it cannot" }),
      step({ by: "You", chain: ["A", "B", "C"], back: "Again.", actions: [["ask_user", "ask"], ["done", "end"]] }),
    ]);
    drawn.architecture.layers[0].draft = { says: "enters." };
    expect(architectureDescription(drawn, repo)).toBe(
      "Which? L. Layer 1, R: a may use b (2), c (3). A draft: enters. Layer 2, R: b may use c (3). Layer 3, R: c may use no other package. " +
      "Starts: One word. all: All of it. Started by: H. few: A few. Started by: K. Tools: look. Proved: Tables. Read by a: holds, must it wait.",
    );
    expect(runDescription(drawn)).toBe("Who? Lead. 1, the host, S: does it. Host sends go. Stops if it cannot. 2, you, S: does it. A, then B, then C. Again. ask_user, ask; done, end.");
  });
});

describe("the images of the structure", () => {
  it("draws one card per layer, each package with exactly what its package.json lets it use, and the layer of each", () => {
    const svg = REPO.read(ARCHITECTURE_PATH);
    expect(svg).toBe(renderArchitecture(STRUCTURE, REPO));
    const [packages, layers] = [workspacePackages(REPO), packageLayers(STRUCTURE.architecture)];
    STRUCTURE.architecture.layers.forEach((layer, index) => {
      const texts = textsOf(groupOf(svg, `layer-${index + 1}`));
      expect(texts).toContain(layer.title);
      layer.packages.forEach((box, place) => {
        const from = texts.indexOf("May use", texts.indexOf(box.package));
        const until = place + 1 < layer.packages.length ? texts.indexOf(layer.packages[place + 1].package) : layer.draft ? texts.indexOf("A draft") : texts.length;
        const said = texts.slice(from + 1, until).join(" ").split(", ");
        const held = packages.get(box.package).map((name) => `${name} (${layers.get(name)})`);
        expect(said.sort(), box.package).toEqual(held.length > 0 ? held.sort() : ["no other package"]);
      });
    });
  });

  it("draws each step of a run with who acts, what it says and what passes", () => {
    const svg = REPO.read(RUN_PATH);
    expect(svg).toBe(renderRun(STRUCTURE));
    const steps = runSteps(STRUCTURE.run);
    expect(svg.match(/<g id="step-/g)).toHaveLength(steps.length);
    steps.forEach((each, index) => {
      const texts = textsOf(groupOf(svg, `step-${index + 1}`));
      expect(texts.slice(0, 2)).toEqual([String(index + 1), { Host: "THE HOST", Spec: "SPEC", You: "YOU" }[each.by]]);
      const said = texts.join(" ");
      for (const words of [each.title, each.says, ...(each.exchange ?? []).map((one) => one.carries), ...(each.chain ? [each.back] : []), ...(each.stop ? [each.stop] : []), ...(each.actions ?? []).flat(), ...(each.example?.says ?? []).flat()]) expect(said, each.title).toContain(words);
    });
  });

  it("points each arrow to the side that receives", () => {
    const heads = (from) => [...renderRun(structure([], [step({ exchange: [{ from, carries: "go" }] })])).matchAll(/<path d="M([\d.]+) \d+L([\d.]+) \d+L\1 \d+"/g)].map(([, barb, tip]) => Math.sign(tip - barb));
    // The first head of each is the one of the axis, which always enters the card.
    expect(heads("Host")).toEqual([1, 1]);
    expect(heads("Spec")).toEqual([1, -1]);
    expect(figureDefects(renderRun(structure([], [step({ exchange: [{ from: "Spec", carries: "go" }] })])))).toEqual([]);
  });
});

describe("a structure the code contradicts is refused, by name", () => {
  const repo = fake({ a: ["@x/b"], b: [] });
  const codes = (drawn) => validateStructure(drawn, repo).map((error) => `${error.code} ${error.where}`);
  const stepCodes = (more) => codes(structure([["a"], ["b"]], [step(more)]));

  it("a package drawn twice, unknown or left out", () => {
    expect(codes(structure([["a"], ["b"], ["b"]]))).toEqual(["STRUCTURE_PACKAGE_TWICE b"]);
    expect(codes(structure([["a"], ["b", "z"]]))).toEqual(["STRUCTURE_PACKAGE_UNKNOWN z"]);
    expect(codes(structure([["a"]]))).toEqual(["STRUCTURE_PACKAGE_MISSING b"]);
  });

  it("a dependency that points to the same layer or above", () => {
    expect(codes(structure([["a", "b"]]))).toEqual(["STRUCTURE_DEPENDENCY_UPWARD a uses b"]);
    expect(codes(structure([["b"], ["a"]]))).toEqual(["STRUCTURE_DEPENDENCY_UPWARD a uses b"]);
  });

  it("a step by nobody the view knows, or a message from a side it does not hold", () => {
    expect(stepCodes({ by: "Cloud" })).toEqual(["STRUCTURE_BAD_ACTOR S: Cloud"]);
    expect(stepCodes({ exchange: [{ from: "You", carries: "x" }] })).toEqual(["STRUCTURE_BAD_ACTOR S: You"]);
  });

  it("a step without code, or that names code the repository does not hold", () => {
    expect(stepCodes({ code: [] })).toEqual(["STRUCTURE_STEP_WITHOUT_CODE S"]);
    expect(stepCodes({ code: undefined })).toEqual(["STRUCTURE_STEP_WITHOUT_CODE S"]);
    expect(stepCodes({ code: [{ path: "src/gone.ts", symbol: "go()" }] })).toEqual(["STRUCTURE_PATH_MISSING src/gone.ts"]);
    expect(stepCodes({ code: [{ path: "src/step.ts", symbol: "stop()" }] })).toEqual(["STRUCTURE_SYMBOL_ABSENT src/step.ts:stop()"]);
    expect(stepCodes({ code: [{ path: "src/step.ts", symbol: "" }] })).toEqual(["STRUCTURE_SYMBOL_ABSENT src/step.ts:"]);
    const drafted = structure([["a"], ["b"]]);
    drafted.architecture.layers[0].draft = { says: "x", path: "src/step.ts", symbol: "stop()" };
    expect(codes(drafted)).toEqual(["STRUCTURE_SYMBOL_ABSENT src/step.ts:stop()"]);
  });

  it("a way to start the server the code does not offer, that a host does not ask for, or whose tools are others", () => {
    const started = (change) => {
      const drawn = structuredClone(structure([["a"], ["b"]]));
      change(drawn.architecture.starts);
      return codes(drawn);
    };
    expect(started((starts) => starts.profiles.push({ profile: "none", says: "x" }))).toEqual(["STRUCTURE_STARTS_DIFFER src/profiles.ts: all, few, none is not all, few"]);
    expect(started((starts) => { starts.profiles[1].tools = ["touch"]; })).toEqual(["STRUCTURE_TOOLS_DIFFER src/profiles.ts, FEW: touch is not look"]);
    expect(started((starts) => { starts.profiles[0].hosts = [["K", "few.json"]]; })).toEqual(["STRUCTURE_START_DIFFERS few.json: all is not few"]);
    expect(started((starts) => { starts.profiles[1].hosts = [["H", "all.json"], ["G", "gone.json"]]; })).toEqual([
      "STRUCTURE_START_DIFFERS all.json: few is not all", "STRUCTURE_START_DIFFERS gone.json: few is not nothing",
    ]);
    expect(started((starts) => { starts.code = [{ symbol: "return all" }]; })).toEqual(["STRUCTURE_SYMBOL_ABSENT src/profiles.ts:return all"]);
  });

  it("a list of actions that is not the one a host gets, and an example no file holds", () => {
    expect(stepCodes({ actions: [["done", "x"], ["ask_user", "y"]] })).toEqual([]);
    expect(stepCodes({ actions: [["done", "x"]] })).toEqual([`STRUCTURE_ACTIONS_DIFFER ${ACTIONS_PATH}: done is not ask_user, done`]);
    expect(stepCodes({ example: { path: "src/step.ts", says: [["You ask", "go away"]] } })).toEqual(["EXAMPLE_NOT_HELD S.example:go away"]);
  });

  it("a proved program the picture forgets, invents or draws twice", () => {
    const drawn = (programs) => ({ ...structure([["a"], ["b"]]), architecture: { ...structure([["a"], ["b"]]).architecture, proofs: { ...PROOFS, groups: [{ title: "G", programs }] } } });
    expect(codes(drawn([]))).toEqual([`STRUCTURE_PROOFS_DIFFER ${PROOFS_PATH}:  is not holds`]);
    expect(codes(drawn([["holds", "x"], ["held", "y"]]))).toEqual([`STRUCTURE_PROOFS_DIFFER ${PROOFS_PATH}: held, holds is not holds`]);
    expect(codes(drawn([["holds", "x"], ["holds", "y"]]))).toEqual([`STRUCTURE_PROOFS_DIFFER ${PROOFS_PATH}: holds, holds is not holds`]);
    const added = overlay({ [PROOFS_PATH]: `${REPO.read(PROOFS_PATH)}tag_hold\tscripts/tag-hold.table.tsv\n` });
    expect(generate(added).errors.map((error) => error.code)).toEqual(["STRUCTURE_PROOFS_DIFFER"]);
  });

  it("a limit that moved in the code: the committed pictures are stale, and one that is gone is refused", () => {
    const path = "packages/orchestration/src/handlers/section-generation-constants.ts";
    const raised = overlay({ [path]: REPO.read(path).replace("MAX_ATTEMPTS = 3", "MAX_ATTEMPTS = 4") });
    const { errors, views } = generate(raised);
    expect(errors).toEqual([]);
    expect(staleViews(raised, views)).toEqual([RUN_PATH, README_PATH]);
    expect(textsOf(views.get(RUN_PATH)).join(" ")).toContain("A broken rule sends it back: 4 attempts for each");
    const gone = overlay({ [path]: REPO.read(path).replace("MAX_ATTEMPTS = 3", "MAX_ATTEMPTS = LIMITS.draft") });
    expect(generate(gone)).toEqual({ errors: [{ code: "FACT_NOT_READ", where: `attempts: ${path} gives MAX_ATTEMPTS no single number` }], views: new Map() });
  });

  it("gives no view at all", () => {
    const broken = source(STRUCTURE_PATH);
    broken.architecture.layers.pop();
    const { errors, views } = generate(overlay({ [STRUCTURE_PATH]: JSON.stringify(broken) }));
    expect(errors).toContainEqual({ code: "STRUCTURE_PACKAGE_MISSING", where: "core" });
    expect(views.size).toBe(0);
  });
});
