/**
 * The order of a run is the one of the code: the stage each handler hands the
 * run to. A step drawn elsewhere, or a capability in a stage that does not run
 * its code, refuses the pictures.
 */

import { describe, expect, it } from "vitest";
import { RUNNER_PATH, handlerSources, stageOfFile, stageOrder } from "./run-order.mjs";
import { runSteps, validateStructure } from "./structure-model.mjs";
import { REPO, STRUCTURE, at, cap, codes, copy, overlay, replaced } from "./test-support.mjs";
import { validateSlice } from "./slice-model.mjs";

const HANDLERS = "packages/orchestration/src/handlers";
/** A runner of its own: each stage with the text of its handler. */
function fake(stages) {
  const names = Object.keys(stages);
  const runner = [
    ...names.map((name) => `import { ${name}Handler } from "./handlers/${name}.js";`), 'import { refuse } from "./refuse.js";',
    "const HANDLERS: Record<string, Handler> = {", ...names.map((name) => `  ${name}: ${name}Handler,`), "  old_stage: refuse,", "};",
  ].join("\n");
  const files = { [RUNNER_PATH]: runner, ...Object.fromEntries(names.map((name) => [`${HANDLERS}/${name}.ts`, stages[name]])) };
  return { read: (path) => files[path], list: () => [] };
}
const to = (stage) => `export const go = () => ({ current_step: "${stage}" });`;

describe("the stages of a run, in the order of the code", () => {
  it("start at the one nothing leads to and follow what each handler names", () => {
    expect(stageOrder(fake({ last: to("complete"), first: to("middle"), middle: `${to("last")} // current_step: "first"` }))).toEqual(["first", "middle", "last"]);
  });

  it("stop where a handler names several, and are none for a runner that cannot be read", () => {
    expect(stageOrder(fake({ a: to("b"), b: `${to("c")}\nexport const back = () => ({ current_step: "d" });`, c: to("complete"), d: to("complete") }))).toEqual(["a", "b"]);
    expect(stageOrder(fake({ a: to("b"), b: to("a") }))).toEqual([]);
    expect(stageOrder({ read: () => undefined, list: () => [] })).toEqual([]);
  });

  it("are the ones the committed pictures follow", () => {
    expect(stageOrder(REPO)).toEqual(runSteps(STRUCTURE.run).flatMap((step) => step.runs ?? []));
    expect(stageOrder(REPO)).toEqual(copy().stages.flatMap((stage) => stage.runs ?? []));
  });

  it("of a file is the stage of its handler, by its name, and none for another file", () => {
    expect(stageOfFile(REPO, `${HANDLERS}/self-check-replies.ts`)).toBe("self_check");
    expect(stageOfFile(REPO, `${HANDLERS}/section-generation/validate-and-advance.ts`)).toBe("section_generation");
    expect(stageOfFile(REPO, `${HANDLERS}/define-findings.ts`)).toBeUndefined();
    expect(handlerSources(REPO, `${HANDLERS}/section-generation`)).toContain(`${HANDLERS}/section-generation/validate-and-advance.ts`);
  });
});

describe("a picture that leaves the order of the code is refused", () => {
  const structureCodes = (structure, repo = REPO) => validateStructure(structure, repo).map(({ code }) => code);

  it("a step of the run drawn before another, or left out", () => {
    const swapped = structuredClone(STRUCTURE);
    const { steps } = swapped.run.parts.find((part) => part.steps.some((step) => step.runs));
    [steps[2], steps[3]] = [steps[3], steps[2]];
    expect(structureCodes(swapped)).toEqual(["STRUCTURE_ORDER_DIFFERS"]);
    steps.pop();
    expect(structureCodes(swapped)).toEqual(["STRUCTURE_ORDER_DIFFERS"]);
  });

  it("a handler that hands the run to another stage", () => {
    const moved = replaced(`${HANDLERS}/budget.ts`, 'current_step: "section_generation"', 'current_step: "file_export"');
    expect(structureCodes(STRUCTURE, moved)).toEqual(["STRUCTURE_ORDER_DIFFERS"]);
    expect(codes(copy(), moved)).toEqual(["SLICE_RUN_ORDER_DIFFERS"]);
  });

  it("a capability drawn in a stage that does not run its code", () => {
    const wrong = copy();
    cap(wrong, "write-receipts").stage = "define-plan";
    expect(validateSlice(wrong, REPO)).toContainEqual({ code: "CAPABILITY_OUTSIDE_ITS_STAGE", where: `${at("write-receipts")}: ${HANDLERS}/file-export.ts runs in verify` });
  });
});
