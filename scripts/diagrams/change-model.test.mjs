/**
 * The view of a change states what the workflows do: every job of a workflow it
 * draws, after the jobs it waits for, the checks of the gate, what a merge
 * requires, what wakes the robot, and every workflow of the repository.
 */

import { describe, expect, it } from "vitest";
import {
  CHANGE_PATH, GATE_CHECKS_PATH, MERGE_PATH, REQUIRED_PATH, WORKFLOWS, besideRows, gateChecks, requiredJobs, validateChange,
} from "./change-model.mjs";
import { changeDescription, renderChange } from "./change-view.mjs";
import { CHANGE_VIEW_PATH, generate } from "./spec-diagrams.mjs";
import { wakers, workflowJobs, workflowName } from "./workflow-reader.mjs";
import { CHANGE, REPO, SLICE, groupOf, overlay, replaced, source, textsOf } from "./test-support.mjs";

const GATE = `${WORKFLOWS}/gate.yml`;
const refusals = (change, repo = REPO) => validateChange(change, repo).map(({ code, where }) => `${code} ${where}`);
const codesOf = (change, repo = REPO) => validateChange(change, repo).map((error) => error.code);
/** A copy of the view's file with one thing broken in it. */
const broken = (breakIt) => { const change = structuredClone(CHANGE); breakIt(change); return change; };
const stepOf = (change, title) => change.steps.find((step) => step.title === title);

describe("a workflow file, read", () => {
  const text = [
    "# name: not this", 'name: "Tests"  # what GitHub shows', "on:", "  workflow_run:", "    workflows: [gate, PR Review]  # both", "    types: [completed]",
    "env:", "  jobs: none", "jobs:", "  # first: a comment", "  plan:", "    runs-on: x", "    steps:", "      - uses: actions/checkout@v7", "  test: # each", "    needs: plan",
    "    uses: ./.github/workflows/lane.yml", "  judge:", "    needs: [plan, test]",
    "    if: >-", "      always()", "      && needs.test.result == 'success'", "      && needs.plan.result != 'failure'", "    uses: o/r/.github/workflows/sign.yml@main", "",
  ].join("\n");

  it("gives its name, what wakes it, and its jobs with what each waits for and calls", () => {
    expect(workflowName(text)).toBe("Tests");
    expect(wakers(text)).toEqual(["gate", "PR Review"]);
    expect(workflowJobs(text)).toEqual([
      { id: "plan", needs: [], succeeded: [], calls: undefined }, { id: "test", needs: ["plan"], succeeded: [], calls: "lane.yml" },
      { id: "judge", needs: ["plan", "test"], succeeded: ["test"], calls: "sign.yml" },
    ]);
    // With another way in, a condition asks for the success of none.
    expect(workflowJobs(text.replace("always()", "github.event_name == 'push' ||")).at(-1).succeeded).toEqual([]);
  });

  it("gives nothing for a file without them", () => {
    expect([workflowName(""), wakers(""), workflowJobs("")]).toEqual([undefined, [], []]);
  });
});

describe("the committed change", () => {
  it("matches the workflows, the checks of the gate and what a merge requires", () => {
    expect(refusals(CHANGE)).toEqual([]);
    expect(gateChecks(REPO)).toContain("unit");
    expect(requiredJobs(REPO)).toEqual(["gate-linux", "gate-macos", "gate-linux-proofs"]);
    expect(requiredJobs(overlay({ [REQUIRED_PATH]: undefined }))).toEqual([]);
  });

  it("is drawn in its order, one card per step: who acts and, in a few words, what happens", () => {
    const svg = REPO.read(CHANGE_VIEW_PATH);
    expect(svg).toBe(renderChange(CHANGE));
    expect(svg.match(/<g id="change-/g)).toHaveLength(CHANGE.steps.length);
    CHANGE.steps.forEach((step, index) => {
      const texts = textsOf(groupOf(svg, `change-${index + 1}`));
      expect(texts.slice(0, 2)).toEqual([String(index + 1), { You: "YOU", GitHub: "GITHUB", Claude: "CLAUDE", Robot: "THE ROBOT" }[step.by]]);
      expect(texts.slice(2).join(" ")).toBe(`${step.title} ${step.short}`);
    });
  });

  it("says of the tests of the prompts what the pipeline view says: GitHub holds the switch, no file does", () => {
    const [, says] = CHANGE.beside.workflows.find(([file]) => file === "prompt-evals.yml");
    const open = SLICE.capabilities.find(({ id }) => id === "model-evals-live");
    expect(says.includes("switched off")).toBe(open?.missing?.includes("switched off") ?? false);
  });

  it("says in words what the image draws", () => {
    expect(changeDescription({ title: "How?", steps: [{ by: "You", title: "Open", short: "It starts." }, { by: "Robot", title: "Merge", short: "It ends." }] }))
      .toBe("How? 1, You, Open: It starts. 2, Robot, Merge: It ends.");
  });
});

describe("a workflow that moves away from the picture refuses it, by name", () => {
  it("a job added, renamed or removed", () => {
    const added = overlay({ [GATE]: `${REPO.read(GATE)}\n  gate-windows:\n    runs-on: windows-latest\n` });
    expect(refusals(CHANGE, added)[0]).toMatch(/^CHANGE_JOBS_DIFFER gate\.yml: .* is not .*gate-windows$/);
    expect(codesOf(CHANGE, replaced(GATE, "\n  gate-macos:", "\n  gate-mac:"))).toEqual(["STRUCTURE_SYMBOL_ABSENT", "CHANGE_JOBS_DIFFER"]);
    expect(codesOf(CHANGE, overlay({ [GATE]: "name: gate\n" }))).toContain("CHANGE_JOBS_DIFFER");
    expect(generate(added)).toEqual({ errors: [expect.objectContaining({ code: "CHANGE_JOBS_DIFFER" })], views: new Map() });
  });

  it("a job drawn before one it waits for", () => {
    expect(refusals(CHANGE, replaced(`${WORKFLOWS}/pipeline-post-merge.yml`, "  close-issues:\n    needs: resolve", "  close-issues:\n    needs: tag"))).toEqual([
      "CHANGE_JOB_BEFORE_ITS_NEED pipeline-post-merge.yml: close-issues waits for tag",
    ]);
  });

  it("a workflow added, removed, or said twice", () => {
    const file = `${WORKFLOWS}/nightly.yml`;
    const more = { ...overlay({ [file]: "name: Nightly\njobs:\n  run:\n" }), list: (dir) => [...REPO.list(dir), file] };
    expect(codesOf(CHANGE, more)).toEqual(["CHANGE_WORKFLOWS_DIFFER"]);
    expect(codesOf(broken((change) => { change.beside.workflows.pop(); }))).toEqual(["CHANGE_WORKFLOWS_DIFFER"]);
    expect(refusals(broken((change) => { change.beside.workflows.push(["gate-lane.yml", "x"]); }))).toEqual(["CHANGE_WORKFLOW_TWICE gate-lane.yml"]);
  });

  it("a check of the gate, a job a merge requires or a workflow that wakes the robot, added", () => {
    const checks = JSON.parse(REPO.read(GATE_CHECKS_PATH));
    checks.checks.push({ name: "lint" });
    expect(codesOf(CHANGE, overlay({ [GATE_CHECKS_PATH]: JSON.stringify(checks) }))).toEqual(["CHANGE_CHECKS_DIFFER"]);
    expect(codesOf(CHANGE, replaced(REQUIRED_PATH, 'return ("gate-linux", ', 'return ("gate-linux", "gate-windows", '))).toEqual(["CHANGE_REQUIRED_DIFFER"]);
    expect(codesOf(CHANGE, replaced(MERGE_PATH, "workflows: [gate, PR Review, Pipeline]", "workflows: [gate, PR Review]"))).toEqual(["CHANGE_WAKERS_DIFFER"]);
  });

  it("a step by nobody the view knows, without its few words, without code, or whose code is gone", () => {
    for (const short of [undefined, ""]) expect(refusals(broken((change) => { change.steps[0].short = short; }))).toEqual(["CHANGE_STEP_WITHOUT_SHORT Open a pull request"]);
    expect(refusals(broken((change) => { change.steps[0].by = "Cloud"; }))).toEqual(["CHANGE_BAD_ACTOR Open a pull request: Cloud"]);
    expect(refusals(broken((change) => { change.steps[0].code = []; }))).toEqual(["CHANGE_STEP_WITHOUT_CODE Open a pull request"]);
    expect(refusals(CHANGE, replaced(".github/gate/judge.sh", "rev=HEAD^1\n", "rev=HEAD\n"))).toEqual(["STRUCTURE_SYMBOL_ABSENT .github/gate/judge.sh:rev=HEAD^1\n"]);
    expect(codesOf(broken((change) => { change.beside.code[0].symbol = "asks for nothing"; }))).toEqual(["STRUCTURE_SYMBOL_ABSENT"]);
  });

  it("the file of the view itself, forgotten in one list", () => {
    const short = source(CHANGE_PATH);
    stepOf(short, "Test it on Linux and macOS").checks.pop();
    const { errors, views } = generate(overlay({ [CHANGE_PATH]: JSON.stringify(short) }));
    expect(errors.map((error) => error.code)).toEqual(["CHANGE_CHECKS_DIFFER"]);
    expect(views.size).toBe(0);
  });
});
