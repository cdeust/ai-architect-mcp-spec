import { readFile, mkdir, rm, writeFile } from "node:fs/promises";
import { tempDirectory } from "./real-run-cli-harness.js";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/unstable/sync";
import { isBinaryExpression, isPropertyAccessExpression, isPropertyAssignment, isShorthandPropertyAssignment, SyntaxKind, type Node } from "typescript/unstable/ast";
import { expect, it } from "vitest";
import { step } from "@prd-gen/orchestration";
import { selfCheckState } from "../../../orchestration/src/__tests__/verify-budget-fixture.js";
import { loadArms } from "../real-run/plan-file.js";

const handlers = fileURLToPath(new URL("../../../orchestration/src/handlers/", import.meta.url));
const orchestration = join(handlers, "../..");
// The reducer this file runs is the built package (`@prd-gen/orchestration` resolves to dist/), so the
// questions it can emit are read from that build. The sources are the wrong witness under mutation
// testing: Stryker rewrites every literal of a mutated file in place, `"id"` becoming
// `stryMutAct(n) ? "" : (stryCov(n), "id")`, whose type is no longer one string literal.
const built = join(orchestration, "dist");
const unreachable = new Map([
  ["prd_context", "Both plans declare the PRD kind."],
  ["feasibility_focus", "The OAuth feature description does not trigger the epic gate."],
  ["pr_gate", "Both plans select PRD only at the implementation gate."],
  ["define_acceptance", "Only a planning run is asked to accept its Define, and no arm of either plan starts one."],
]);

function assignedQuestion(node: Node) {
  if (isPropertyAssignment(node) && node.name.getText() === "question_id") return node.initializer;
  if (isShorthandPropertyAssignment(node) && node.name.getText() === "question_id") return node.name;
  if (isBinaryExpression(node) && node.operatorToken.kind === SyntaxKind.EqualsToken &&
      isPropertyAccessExpression(node.left) && node.left.name.getText() === "question_id") return node.right;
}

/** A test file emits no question: it sits under a `__tests__` directory or is named `*.test.*` / `*.spec.*`. */
function isTestFile(sourcePath: string) {
  // Every file here has an extension, so the segment `__tests__` can only be a directory.
  return sourcePath.split("/").includes("__tests__") || /\.(?:test|spec)\.[^.]+$/.test(sourcePath);
}

/** A project over the JavaScript of `sources`, written beside nothing it reads. */
async function compiledProject(sources: string) {
  const root = await tempDirectory("bench-question-ids-js-");
  const config = join(root, "tsconfig.json");
  await writeFile(config, JSON.stringify({
    compilerOptions: { allowJs: true, noEmit: true, module: "Node16", moduleResolution: "Node16", target: "ES2022" },
    // A tsconfig pattern is a glob, whose separator is "/" on every platform: a Windows path's "\\" would match nothing.
    include: [sources.split(sep).join("/") + "/**/*.js"],
  }));
  return { root, config, sources };
}

async function builtQuestionIds() {
  const project = await compiledProject(built);
  try {
    return emittedQuestionIds(project);
  } finally {
    await rm(project.root, { recursive: true, force: true });
  }
}

function emittedQuestionIds({ root, config, sources }: { root: string; config: string; sources: string }) {
  const api = new API({ cwd: root });
  const ids = new Set<string>();
  try {
    const project = api.updateSnapshot({ openProjects: [config] }).getProject(config)!;
    for (const file of project.rootFiles) {
      const sourcePath = relative(sources, file).split(sep).join("/");
      if (sourcePath.startsWith("../") || isTestFile(sourcePath)) continue;
      const module = sourcePath.replace(/\.[jt]s$/, "");
      const source = project.program.getSourceFile(file)!;
      function visit(node: Node) {
        const value = assignedQuestion(node);
        if (value) {
          // These are schema declarations and echoes of the question in a canned answer.
          const spelling = value.getText();
          const schema = module === "types/actions" && spelling === "z.string()";
          const echo = module === "canned-dispatcher" && spelling === "action.question_id";
          // The question about a finding of a refused Define review is asked under a digest of the run, of what
          // was reviewed and of the finding, so that its answer names all three (handlers/define-findings.ts): it
          // has no literal a plan could register. Only a planning run is asked it, and no arm starts one
          // (real-run/run-bench.ts, initialState gives no planning request).
          const finding = module === "handlers/define-findings" &&
            spelling === "findingQuestionId(state.run_id, round.reviewed_sha256, finding)";
          if (!schema && !echo && !finding) {
            const binding = isShorthandPropertyAssignment(node) && project.checker.getShorthandAssignmentValueSymbol(node);
            const type = binding ? project.checker.getTypeOfSymbol(binding) : project.checker.getTypeAtLocation(value);
            if (!type?.isStringLiteralType()) throw new Error(`${file}: resolve question_id ${spelling}`);
            ids.add(type.value);
          }
        }
        node.forEachChild(visit);
      }
      visit(source);
    }
  } finally {
    api.close();
  }
  return ids;
}

it.each(["pilot", "smoke"])("%s arms register all reachable handler questions", async name => {
  const arms = await loadArms(fileURLToPath(new URL(`../../real-run/plans/${name}.json`, import.meta.url)));
  const emitted = await builtQuestionIds();
  const question_id = "self_check_verify_budget";
  expect(emitted).toContain(question_id);
  const pending = step({ state: selfCheckState(28, true) });
  expect(pending.action).toMatchObject({ kind: "ask_user", question_id });
  for (const { plan } of arms) {
    for (const [id, reason] of unreachable) expect(plan.answers, reason).not.toHaveProperty(id);
    for (const id of emitted) {
      if (!unreachable.has(id)) expect(plan.answers, id).toHaveProperty(id);
    }
    const answer = plan.answers[question_id];
    expect(answer).toEqual({ selected: ["Reduced sample"] });
    const next = step({ state: pending.state, result: { kind: "user_answer", question_id, ...answer } });
    expect(next.action).toMatchObject({ kind: "spawn_subagents", purpose: "judge" });
    expect(next.state.verification_plan?.sampled).toBe(true);
  }
});
it.each([
  ["source tree", ".ts", handlers],
  ["built package", ".js", join(built, "handlers")],
])("finds literal, local, imported, shorthand and assigned question IDs across the %s", async (_, extension, from) => {
  const root = await tempDirectory("bench-question-ids-");
  try {
    const src = join(root, "src");
    await mkdir(join(src, "nested"), { recursive: true });
    const project = extension === ".ts"
      ? { root, config: join(root, "tsconfig.json"), sources: src }
      : await compiledProject(src);
    if (extension === ".ts") await writeFile(project.config, JSON.stringify({ include: ["src/**/*"] }));
    const handler = await readFile(join(from, "context-detection" + extension), "utf8");
    const property = "question_id: QUESTION_ID,";
    expect(handler).toContain(property);
    await writeFile(join(src, "shared" + extension), 'export const ID = "imported";');
    for (const [name, declaration, field] of [
      ["literal", "", 'question_id: "literal",'],
      ["local", 'const id = "local";', "question_id: id,"],
      ["imported", 'import { ID as imported } from "../shared.js";', "question_id: imported,"],
      ["shorthand", 'const question_id = "shorthand";', "question_id,"],
      ["assigned", 'const x = { question_id: "initial" }; x.question_id = "assigned";', ""],
    ]) {
      await writeFile(join(src, "nested", name + extension), declaration + "\n" + handler.replace(property, field));
    }
    // Test files are skipped; names that only resemble one are read.
    await mkdir(join(src, "nested", "__tests__"), { recursive: true });
    await mkdir(join(src, "my__tests__"), { recursive: true });
    for (const [path, id] of [
      ["nested/__tests__/fixture", "in_tests_directory"],
      ["nested/case.test", "in_test_file"],
      ["nested/case.spec", "in_spec_file"],
      ["__tests__", "file_named_tests"],
      ["my__tests__/kept", "directory_ending_in_tests"],
      ["nested/case.test.helper", "test_not_last"],
      ["nested/latest", "test_without_dot"],
    ]) {
      await writeFile(join(src, path + extension), `export const answer = { question_id: "${id}" };`);
    }
    try {
      expect(emittedQuestionIds(project)).toEqual(new Set([
        "literal", "local", "imported", "shorthand", "initial", "assigned",
        "file_named_tests", "directory_ending_in_tests", "test_not_last", "test_without_dot",
      ]));
    } finally {
      if (project.root !== root) await rm(project.root, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
