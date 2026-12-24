/**
 * workflow-reader.mjs — what a view reads of the files of .github/workflows:
 * the name of a workflow, its jobs in their order with what each waits for and
 * the workflow it calls, and the workflows whose end starts it. These files
 * are laid out in one way (two spaces a level), and that is all this reads: a
 * file it finds no job in is refused by the model, never drawn as empty.
 */

const listed = (written) => written.replace(/^\[|\]$/g, "").split(",").map((name) => name.trim()).filter(Boolean);
/** A value as it is written on its line, its comment and quotes taken off. */
const valueOf = (block, key, indent) => new RegExp(`^ {${indent}}${key}: *(.*?)(?: +#.*)?$`, "m").exec(block)?.[1].replace(/^(["'])(.*)\1$/, "$2");

export const workflowName = (text) => valueOf(text, "name", 0);

/** The names of the workflows whose end starts this one, as `on.workflow_run.workflows` lists them. */
export const wakers = (text) => listed(valueOf(text, "workflows", 4) ?? "");

/** The jobs in the order of the file: the id of each, the jobs it needs, and the file of the workflow it calls. */
export function workflowJobs(text) {
  const jobs = text.split(/^jobs:.*\n/m)[1] ?? "";
  const heads = [...jobs.matchAll(/^ {2}([\w-]+):[^\S\n]*(?:#.*)?$/gm)];
  return heads.map((head, index) => {
    const block = jobs.slice(head.index, heads[index + 1]?.index);
    const called = valueOf(block, "uses", 4);
    return { id: head[1], needs: listed(valueOf(block, "needs", 4) ?? ""), calls: called && /\.github\/workflows\/([\w-]+\.yml)/.exec(called)?.[1] };
  });
}
