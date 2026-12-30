/** The pages say in full what the images say in a few words, whole and inert: each generated block equals its sources. */

import { describe, expect, it } from "vitest";
import { posix } from "node:path";
import {
  PAGES, beginOf, endOf, markdownText, renderChangeBlock, renderHeroBlock, renderLoopBlock, renderPages, renderPlaybookBlock,
  renderSliceBlock, renderStructureBlock, replaceBlock,
} from "./doc-block.mjs";
import { SHARED_VIEW_PATH, sharedDescription } from "./shared-data.mjs";
import { packageLayers, runSteps, workspacePackages } from "./structure-model.mjs";
import { besideRows, stepWorkflows } from "./change-model.mjs";
import { heroDescription } from "./hero-view.mjs";
import { runDescription } from "./run-view.mjs";
import { architectureDescription } from "./architecture-view.mjs";
import { flowDescription } from "./flow-view.mjs";
import { changeDescription } from "./change-view.mjs";
import { workflowName } from "./workflow-reader.mjs";
import { CHANGE, HERO, REPO, SLICE, STRUCTURE, blockOf, cap, copy, entryOf, overlay } from "./test-support.mjs";

const plain = (text) => text.replace(/\\(.)/g, "$1");
/** The links of a text to files of the repository, as paths from its root, for a block of the page `name` stands on. */
const linked = (name, text) => [...text.matchAll(/\]\(([^)#:]+)\)/g)].map(([, to]) => posix.join(posix.dirname(PAGES[name]), to));

describe("each block stands on its page as its sources give it", () => {
  it.each([
    ["spec-hero", () => renderHeroBlock(HERO)],
    ["spec-loop", () => renderLoopBlock(REPO.read(SHARED_VIEW_PATH))],
    ["spec-structure", () => renderStructureBlock(STRUCTURE, REPO)],
    ["spec-slice", () => renderSliceBlock(SLICE)],
    ["spec-playbook", () => renderPlaybookBlock(SLICE)],
    ["spec-change", () => renderChangeBlock(CHANGE, REPO)],
  ])("%s", (name, render) => {
    expect(blockOf(name)).toBe(render());
    const files = linked(name, blockOf(name));
    for (const path of files) expect(REPO.read(path), `${PAGES[name]} links to ${path}`).toBeDefined();
  });

  it("shows each picture where its block stands, under the words the picture holds", () => {
    const [run, architecture] = [runDescription(STRUCTURE.run), architectureDescription(STRUCTURE.architecture, REPO)];
    const pictures = [
      ["spec-hero", heroDescription(HERO), "docs/diagrams/spec-hero.svg"], ["spec-loop", sharedDescription(REPO.read(SHARED_VIEW_PATH)), SHARED_VIEW_PATH],
      ["spec-structure", run, "docs/diagrams/spec-run.svg"], ["spec-structure", architecture, "docs/diagrams/spec-architecture.svg"],
      ["spec-slice", flowDescription(SLICE), "docs/diagrams/spec-delivery-flow.svg"], ["spec-change", changeDescription(CHANGE), "docs/diagrams/spec-change.svg"],
    ];
    for (const [name, says, path] of pictures) {
      expect(blockOf(name)).toContain(`![${markdownText(says)}](${posix.relative(posix.dirname(PAGES[name]), path)})`);
    }
  });

  it("writes only between its marks: every page keeps its prose", () => {
    const [name, path] = ["spec-change", PAGES["spec-change"]];
    const page = REPO.read(path);
    const pages = renderPages({ hero: HERO, slice: SLICE, structure: STRUCTURE, change: CHANGE }, overlay({ [path]: page.replace(blockOf(name), `${beginOf(name)} old ${endOf(name)}`) }));
    expect(pages.get(path)).toBe(page);
    expect([...pages.keys()]).toEqual([...new Set(Object.values(PAGES))]);
  });
});

describe("the page of the playbook", () => {
  it("lists what is not built under its practice, and nothing that is", () => {
    const block = renderPlaybookBlock(SLICE);
    expect(block).toContain("- Evals: Tests of the prompts with real models `next`.");
    expect(block).not.toContain("Tests of the prompts, with a pass mark");
    expect(block).not.toContain("The verdicts of architect-os sent to Spec `ready`");
  });

  it("says so when every capability of a practice is built", () => {
    const built = { ...SLICE, capabilities: SLICE.capabilities.filter((cap) => cap.status === "ready") };
    const block = renderPlaybookBlock(built);
    expect(block).toContain("Every capability of the practices Spec touches is built.");
    expect(block).not.toContain("Not built yet");
  });

  it("keeps every arrow of the playbook's figure in its table, and the reason of each practice outside Spec", () => {
    const block = blockOf("spec-playbook");
    const titles = new Map(SLICE.practices.map((practice) => [practice.id, markdownText(practice.title)]));
    const row = (id) => block.split("\n").find((each) => each.startsWith(`| ${titles.get(id)} |`)).split(" | ");
    const outside = new Set(SLICE.practices.filter((each) => each.outside).map(({ id }) => id));
    for (const edge of SLICE.edges) {
      expect(row(edge.to)[edge.kind === "requires" ? 3 : 4], `${edge.from} > ${edge.to}`).toContain(`${titles.get(edge.from)} (${outside.has(edge.from) ? "outside" : "in"} Spec)`);
    }
    const names = SLICE.practices.flatMap((practice) => row(practice.id).slice(3, 5)).flatMap((each) => each.match(/\((?:in|outside) Spec\)/g) ?? []);
    expect(names).toHaveLength(SLICE.edges.length);
    expect(row("feedback-loop").slice(3, 5)).toEqual(["nothing: an entry point", "none"]);
    for (const practice of SLICE.practices) expect(row(practice.id)[2]).toBe(`p. ${practice.pages.join("–")}`);
    for (const practice of SLICE.practices.filter((each) => each.outside)) expect(row(practice.id)[5]).toContain(`Outside Spec: ${markdownText(practice.outside)}`);
    expect(row("evals")[5]).toBe("`planned`, 1 of 2 built |");
    for (const said of [SLICE.playbook.sha256, SLICE.playbook.pdf, markdownText(SLICE.playbook.outside_figure)]) expect(block).toContain(said);
  });
});

describe("what an image leaves out stands under it", () => {
  it("keeps each live run: what it exercised, its record at its commit, what came of it, and all it did not exercise", () => {
    const block = blockOf("spec-slice");
    expect(SLICE.live_runs).toHaveLength(4);
    for (const run of SLICE.live_runs) {
      const line = block.split("\n").find((each) => each.startsWith(`- **${markdownText(run.id)}** (${run.date}, Spec \`${run.spec_commit.slice(0, 8)}\`)`));
      expect(line, run.id).toBeDefined();
      for (const id of run.exercised) expect(line).toContain(markdownText(cap(SLICE, id).title));
      expect(line).toContain(`(https://github.com/${run.record.repository}/blob/${run.record.commit}/${run.record.path})`);
      expect(line.endsWith(`. ${markdownText(run.outcome)} **Not exercised:** ${markdownText(run.not_exercised)}`), line).toBe(true);
    }
    const { note, repository, commit } = SLICE.architect_os;
    expect(block).toContain(`${markdownText(note)} [${commit.slice(0, 8)}](https://github.com/${repository}/tree/${commit})`);
  });

  it("gives each stage its full text, and each capability its status and its evidence", () => {
    const block = blockOf("spec-slice");
    for (const stage of SLICE.stages) expect(entryOf(block, stage.number, stage.title)).toContain(stage.text);
    for (const c of SLICE.capabilities) {
      const line = block.split("\n").find((each) => each.startsWith(`| ${c.title} |`));
      expect(line.split(" | ")[2]).toBe(`\`${c.status}\``);
      expect(linked("spec-slice", line)).toEqual(c.status === "ready" ? [...c.code, ...c.tests].map(({ path }) => path) : ["docs/ROADMAP.md"]);
    }
  });

  it("tells each step of a run in full: what passes, what stops it, and every file it is read from", () => {
    const block = blockOf("spec-structure");
    runSteps(STRUCTURE.run).forEach((step, index) => {
      const said = entryOf(block, index + 1, step.title);
      const passes = (step.exchange ?? []).map(({ from, carries }) => `${from} sends ${carries}`).join("; ");
      const told = [`(${step.by}). ${step.says}`, passes, ...(step.chain ? [`${step.chain.join(", then ")}. ${step.back}`] : []),
        ...(step.stop ? [`Stops if ${step.stop}.`] : []), ...(step.actions ?? []).map(([name, says]) => `\`${name}\`: ${says}`),
        ...(step.example?.says ?? []).map(([who, words]) => `${who}: "${words}"`)];
      for (const words of told) expect(said, step.title).toContain(words);
      expect(linked("spec-structure", said)).toEqual([...new Set(step.code.map(({ path }) => path))]);
    });
    for (const part of STRUCTURE.run.parts) expect(plain(block)).toContain(`### ${part.title}\n`);
  });

  it("tells what each package holds and may use, where a draft passes, how the server starts and what is proved", () => {
    const block = blockOf("spec-structure");
    const text = plain(block);
    const { layers, starts, proofs, title } = STRUCTURE.architecture;
    const [packages, numbers] = [workspacePackages(REPO), packageLayers(STRUCTURE.architecture)];
    const below = block.slice(block.indexOf(`## ${title}`));
    layers.forEach((layer, index) => {
      const said = entryOf(below, index + 1, layer.title);
      for (const box of layer.packages) {
        const line = said.split("\n").find((each) => each.startsWith(`   - \`${box.package}\`: ${box.says} May use: `));
        const held = packages.get(box.package).map((name) => `${name} (${numbers.get(name)})`);
        expect(line.split(" May use: ")[1].slice(0, -1).split(", ").sort(), box.package).toEqual(held.length > 0 ? held.sort() : ["no other package"]);
      }
      expect(said.includes("One draft of a section:")).toBe(layer.draft !== undefined);
      if (layer.draft) expect(said).toContain(`One draft of a section: ${layer.draft.says}`);
    });
    for (const { profile, says, hosts = [], tools = [] } of starts.profiles) {
      const line = text.split("\n").find((each) => each.startsWith(`- \`${profile}\`: ${says}`));
      expect(line).toContain(`Started by ${hosts.length > 0 ? hosts.map(([host]) => host).join(", ") : "no host, unless you ask for it"}.`);
      for (const tool of tools) expect(line).toContain(`\`${tool}\``);
    }
    for (const { title: group, programs } of proofs.groups) {
      expect(text).toContain(`- ${group}:\n${programs.map(([name, decides]) => `  - \`${name}\`: ${decides}`).join("\n")}\n`);
    }
  });

  it("tells each step of a change in full: every check, job and hold, and the files it is read from, then the workflows beside them", () => {
    const block = blockOf("spec-change");
    CHANGE.steps.forEach((step, index) => {
      const said = entryOf(block, index + 1, step.title);
      const rows = [step.checks, step.wakes, step.requires].flatMap((each) => each ?? []);
      for (const [name, says] of rows) expect(said, step.title).toContain(`- \`${name}\`: ${says}`);
      for (const words of [step.says, step.also].filter(Boolean)) expect(said, step.title).toContain(words);
      for (const { workflow, rows: jobs } of step.jobs ?? []) {
        expect(said).toContain(`- Jobs of the workflow ${workflowName(REPO.read(`.github/workflows/${workflow}`))}: ${jobs.map(([job, does]) => `\`${job}\` ${does}`).join("; ")}.`);
      }
      for (const group of step.holds ?? []) expect(said).toContain(`- ${group.title}: ${[...group.rows.map(([, why]) => why), ...(group.also ?? [])].join("; ")}.`);
      expect(linked("spec-change", said)).toEqual([...new Set([...stepWorkflows(step), ...step.code.map(({ path }) => path)])]);
    });
    const beside = plain(block).split(`## ${CHANGE.beside.title}\n\n`)[1];
    expect(beside).toBe(`${besideRows(CHANGE, REPO).map(([name, says]) => `- ${name}: ${says}`).join("\n")}\n${endOf("spec-change")}`);
    expect(entryOf(block, 5, "Merge it")).toContain("It waits when: the pull request is a draft; it is closed;");
    expect(entryOf(block, 5, "Merge it")).toContain("The owner merges by hand: a change that touches what judges the changes; a change from another copy of the repository;");
  });

  it("indents what stands under an entry by the width of its number, and leaves an empty line empty", () => {
    const block = blockOf("spec-structure");
    expect(block).toMatch(/\n9\. [^\n]+\n {3}- /);
    expect(block).toMatch(/\n10\. [^\n]+\n {4}- /);
    expect(blockOf("spec-change")).not.toMatch(/[ \t]\n/);
  });
});

describe("a page the generator cannot trust is refused, and no value leaves its place", () => {
  const [BEGIN, END] = [beginOf("spec-slice"), endOf("spec-slice")];
  it("refuses a page without exactly one block, its end after its beginning", () => {
    for (const page of [undefined, "no block", `${BEGIN} only`, `${END}\n${BEGIN}`, `${BEGIN}${END}${BEGIN}`, `${BEGIN}${END}${END}`]) {
      expect(() => replaceBlock(page, "docs/a.md", "spec-slice", "new"), page).toThrow("PAGE_BLOCK_MISSING: docs/a.md needs exactly one spec-slice block");
    }
    expect(replaceBlock(`a ${BEGIN} old ${END} b`, "docs/a.md", "spec-slice", "new $& $1")).toBe("a new $& $1 b");
    expect(replaceBlock(`${BEGIN}${END}`, "docs/a.md", "spec-slice", "new")).toBe("new");
  });

  // The cells of one GitHub table row: a backslash escapes the next character, an unescaped | ends a cell.
  const cells = (line) => {
    const out = [""];
    for (let i = 0; i < line.length; i += 1) {
      if (line[i] === "\\") { out[out.length - 1] += line[i] + (line[i + 1] ?? ""); i += 1; }
      else if (line[i] === "|") out.push("");
      else out[out.length - 1] += line[i];
    }
    return out.slice(1, -1).map((c) => c.trim());
  };
  const unescape = (text) => text.replace(/\\(.)/g, "$1");

  it("keeps every hostile value inside its cell, read back as written", () => {
    const hostile = ["a\\|b", "a\\\\|b", "ends with \\", "a | b", "a\r\nb", "a\rb", "a\u2028b\u2029c", "use `code`", "<script>x</script> & [l](u) *e* _e_ ~s~ $m$ #h"];
    for (const value of hostile) {
      const slice = copy();
      cap(slice, "model-evals").status = "gap";
      cap(slice, "model-evals").gap = value;
      cap(slice, "model-evals").title = value.replace(/\s+/g, " ").slice(0, 40) || "t";
      const line = renderSliceBlock(slice).split("\n").find((l) => l.includes("| 2 · Verify the PRD | `gap` | Evals, p. 34 |"));
      expect(line).toBeDefined();
      const row = cells(line);
      expect(row).toHaveLength(5);
      expect(unescape(row[4])).toBe(value.replace(/\r\n|[\r\n\u2028\u2029]/g, " "));
      expect(row[4]).not.toMatch(/(^|[^\\])(\\\\)*[|`*_~[\]<>&$#]/);
    }
  });

  it("escapes each active character once, the backslash first", () => {
    expect(markdownText("a\\|b")).toBe("a\\\\\\|b");
    expect(markdownText("x\\")).toBe("x\\\\");
    expect(markdownText("\\|`*_~[]<>&$#")).toBe("\\\\\\|\\`\\*\\_\\~\\[\\]\\<\\>\\&\\$\\#");
    expect(markdownText("a\r\nb\nc\rd\u2028e\u2029f")).toBe("a b c d e f");
    expect(markdownText("plain words, p. 12 (D5)")).toBe("plain words, p. 12 (D5)");
  });

  it("escapes a pipe or a line break of a cell", () => {
    const slice = copy();
    cap(slice, "model-evals").status = "gap";
    cap(slice, "model-evals").gap = "a | b\nc";
    expect(renderSliceBlock(slice)).toContain("| a \\| b c |");
  });

  it("keeps a hostile reason and note inert", () => {
    const slice = copy();
    slice.practices[2].outside = "</title><script>alert(1)</script>& | x";
    slice.architect_os.note = "<desc> `q` [a](b)";
    expect(renderPlaybookBlock(slice)).toContain("\\</title\\>\\<script\\>alert(1)\\</script\\>\\& \\| x");
    expect(renderSliceBlock(slice)).toContain("\\<desc\\> \\`q\\` \\[a\\](b)");
  });

  it("reads the description once, entities undone, and keeps it one inert Markdown text", () => {
    expect(sharedDescription('<desc id="d">a &amp;lt; b &lt;i&gt; &quot;c&quot; it&apos;s it&#39;s</desc>')).toBe(`a &lt; b <i> "c" it's it's`);
    expect(renderLoopBlock('<desc id="d">a](x) &lt;b&gt;</desc>')).toContain(`![${markdownText("a](x) <b>")}](`);
  });
});
