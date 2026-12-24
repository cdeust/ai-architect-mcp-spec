/**
 * workflow-reader.mjs — what a view reads of the files of .github/workflows:
 * the name of a workflow, its jobs in their order with what each waits for, the
 * jobs whose success it asks for and the workflow it calls, and the workflows
 * whose end starts it. These files are laid out in one way (two spaces a
 * level), and that is all this reads: a file it finds no job in is refused by
 * the model, never drawn as empty.
 */

const listed = (written) => written.replace(/^\[|\]$/g, "").split(",").map((name) => name.trim()).filter(Boolean);
/** A value as it is written on its line, its comment and quotes taken off. */
const valueOf = (block, key, indent) => new RegExp(`^ {${indent}}${key}: *(.*?)(?: +#.*)?$`, "m").exec(block)?.[1].replace(/^(["'])(.*)\1$/, "$2");

export const workflowName = (text) => valueOf(text, "name", 0);

/** The names of the workflows whose end starts this one, as `on.workflow_run.workflows` lists them. */
export const wakers = (text) => listed(valueOf(text, "workflows", 4) ?? "");

/** The condition of a job: the text of its `if`, on one line or on those under it. */
const conditionOf = (block) => /^ {4}if:(.*(?:\n {6,}.*)*)/m.exec(block)?.[1] ?? "";

/** The text of each job, by its id, in the order of the file. */
function jobTexts(text) {
  const jobs = text.split(/^jobs:.*\n/m)[1] ?? "";
  const heads = [...jobs.matchAll(/^ {2}([\w-]+):[^\S\n]*(?:#.*)?$/gm)];
  return new Map(heads.map((head, index) => [head[1], jobs.slice(head.index, heads[index + 1]?.index)]));
}

/** The text of one job; empty when the workflow has none of that id. */
export const jobText = (text, id) => jobTexts(text).get(id) ?? "";

/** The jobs whose success a condition asks for, each in its own right: with another way in (`||`) it asks for none. */
const succeededIn = (condition) => (condition.includes("||") ? [] : [...condition.matchAll(/(?:^|&&)\s*needs\.([\w-]+)\.result == 'success'/g)].map(([, name]) => name));

/**
 * The jobs in the order of the file: the id of each, the jobs it needs, those
 * of them its condition wants successful, and the file of the workflow it calls.
 */
export function workflowJobs(text) {
  return [...jobTexts(text)].map(([id, block]) => {
    const calls = /\.github\/workflows\/([\w-]+\.yml)/.exec(valueOf(block, "uses", 4) ?? "")?.[1];
    const needs = listed(valueOf(block, "needs", 4) ?? "");
    return { id, needs, succeeded: succeededIn(conditionOf(block)).filter((name) => needs.includes(name)), calls };
  });
}
