/**
 * change-model.mjs — the reading of docs/diagrams/spec-change.json: how a
 * change of this repository gets into main. The file states the words; the
 * workflows state the facts, and this module refuses a file they contradict.
 * Each job of a workflow the steps draw is said once, after the jobs it waits
 * for; the checks are those of delivery-gate.json, what the merge requires is
 * what the resolver requires, what holds it is what the resolver holds it for,
 * what wakes it is what its workflow lists; the version is tagged after the
 * jobs the picture says; and every file of .github/workflows is in the view, so
 * a new one cannot be forgotten.
 */

import { checkCode, checkNames, codeOf } from "./code-line.mjs";
import { wakers, workflowJobs, workflowName } from "./workflow-reader.mjs";

export const CHANGE_PATH = "docs/diagrams/spec-change.json";
export const WORKFLOWS = ".github/workflows";
export const GATE_CHECKS_PATH = "delivery-gate.json";
export const REQUIRED_PATH = ".github/claude-review/gate_run.py";
export const HOLDS_PATH = ".github/claude-review/resolver.py";
export const MERGE_PATH = `${WORKFLOWS}/pipeline-after-merge.yml`;
export const CHANGE_ACTORS = { You: "YOU", GitHub: "GITHUB", Claude: "CLAUDE", Robot: "THE ROBOT" };

const at = (workflow) => `${WORKFLOWS}/${workflow}`;
const jobsOf = (repo, workflow) => workflowJobs(repo.read(at(workflow)) ?? "");
/** The first column of rows of a name and what it means. */
const names = (rows = []) => rows.map(([name]) => name);

/** The names of the checks the gate runs, from the file it reads them in. */
export const gateChecks = (repo) => JSON.parse(repo.read(GATE_CHECKS_PATH)).checks.map((check) => check.name);

/** The jobs a merge requires, as the resolver names them; what follows a name says which commit, and is left out. */
export function requiredJobs(repo) {
  const returned = /def required_jobs\([\s\S]*?\n {4}return \((.*)\)\n/.exec(repo.read(REQUIRED_PATH) ?? "")?.[1] ?? "";
  return [...returned.matchAll(/"([\w-]+)[^"]*"/g)].map(([, name]) => name);
}

/** What holds a merge, by the names the resolver gives them: the keys of its table HOLDS, one for each answer it has. */
export function mergeHolds(repo) {
  const table = /^HOLDS = \{\n([\s\S]*?)^\}/m.exec(codeOf(HOLDS_PATH, repo.read(HOLDS_PATH) ?? ""))?.[1] ?? "";
  return [...table.matchAll(/^ {4}"(\w+)":/gm)].map(([, name]) => name);
}

/** The jobs the steps draw of each workflow, in their order. */
function drawnJobs(steps) {
  const drawn = new Map();
  for (const { jobs = [] } of steps) for (const { workflow, rows } of jobs) drawn.set(workflow, [...(drawn.get(workflow) ?? []), ...names(rows)]);
  return drawn;
}

function checkJobs(steps, repo, errors) {
  for (const [workflow, drawn] of drawnJobs(steps)) {
    const held = jobsOf(repo, workflow);
    checkNames(drawn, held.map((job) => job.id), { code: "CHANGE_JOBS_DIFFER", where: workflow }, errors);
    for (const { id, needs } of held) for (const need of needs) {
      if (drawn.indexOf(need) > drawn.indexOf(id)) errors.push({ code: "CHANGE_JOB_BEFORE_ITS_NEED", where: `${workflow}: ${id} waits for ${need}` });
    }
  }
}

/** Every workflow of the repository is drawn by a step, called by a job of one, or named beside them; none is named twice. */
function checkWorkflows({ steps, beside }, repo, errors) {
  const held = repo.list(WORKFLOWS).map((path) => path.slice(WORKFLOWS.length + 1));
  const drawn = [...drawnJobs(steps).keys()];
  const reached = new Set(drawn);
  // A workflow that is reached is added to the set while it is read, so what it calls is reached too.
  for (const workflow of reached) for (const { calls } of jobsOf(repo, workflow)) if (calls) reached.add(calls);
  const apart = names(beside.workflows);
  for (const workflow of apart) if (reached.has(workflow)) errors.push({ code: "CHANGE_WORKFLOW_TWICE", where: workflow });
  checkNames([...new Set([...reached, ...apart])], held, { code: "CHANGE_WORKFLOWS_DIFFER", where: WORKFLOWS }, errors);
}

/** The job `id`, with the jobs it waits for, and those they wait for in turn. */
function waitedFor(id, jobs) {
  const { succeeded = [] } = jobs.get(id) ?? {};
  const reached = new Set(succeeded);
  // A job that is reached is added to the set while it is read, so what it waits for is reached too.
  for (const each of reached) for (const need of jobs.get(each)?.needs ?? []) reached.add(need);
  return reached;
}

/** The job `last` runs only when every other job the step draws of its workflow succeeded, but those named in `apart`. */
function checkLast({ last: { workflow, job, apart }, jobs: drawn }, repo, errors) {
  const held = new Map(jobsOf(repo, workflow).map((each) => [each.id, each]));
  const others = drawn.filter((each) => each.workflow === workflow).flatMap(({ rows }) => names(rows)).filter((id) => id !== job);
  const waited = waitedFor(job, held);
  checkNames([...others.filter((id) => waited.has(id)), ...apart], others, { code: "CHANGE_LAST_DIFFERS", where: `${workflow}, job ${job}` }, errors);
}

function checkStep(step, repo, errors) {
  if (!step.short) errors.push({ code: "CHANGE_STEP_WITHOUT_SHORT", where: step.title });
  if (!Object.hasOwn(CHANGE_ACTORS, step.by)) errors.push({ code: "CHANGE_BAD_ACTOR", where: `${step.title}: ${step.by}` });
  if (!step.code?.length) errors.push({ code: "CHANGE_STEP_WITHOUT_CODE", where: step.title });
  for (const entry of step.code ?? []) checkCode(entry, repo, errors);
  if (step.checks) checkNames(names(step.checks), gateChecks(repo), { code: "CHANGE_CHECKS_DIFFER", where: GATE_CHECKS_PATH }, errors);
  if (step.requires) checkNames(names(step.requires), requiredJobs(repo), { code: "CHANGE_REQUIRED_DIFFER", where: REQUIRED_PATH }, errors);
  if (step.holds) checkNames(step.holds.flatMap(({ rows }) => names(rows)), mergeHolds(repo), { code: "CHANGE_HOLDS_DIFFER", where: HOLDS_PATH }, errors);
  if (step.last) checkLast(step, repo, errors);
  if (step.wakes) checkNames(names(step.wakes), wakers(repo.read(MERGE_PATH) ?? ""), { code: "CHANGE_WAKERS_DIFFER", where: MERGE_PATH }, errors);
}

/** The reasons the change view does not match the repository; none when it does. */
export function validateChange(change, repo) {
  const errors = [];
  for (const step of change.steps) checkStep(step, repo, errors);
  checkJobs(change.steps, repo, errors);
  checkWorkflows(change, repo, errors);
  for (const entry of change.beside.code) checkCode(entry, repo, errors);
  return errors;
}

/** The name GitHub shows for a workflow. */
export const shownName = (repo, workflow) => workflowName(repo.read(at(workflow)));

/** The workflows beside the steps, each under the name GitHub shows for it. */
export const besideRows = ({ beside }, repo) => beside.workflows.map(([workflow, says]) => [shownName(repo, workflow), says]);

/** The workflow files a step is read from: those whose jobs it draws. */
export const stepWorkflows = (step) => (step.jobs ?? []).map(({ workflow }) => at(workflow));
