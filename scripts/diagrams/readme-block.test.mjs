/** The README says what the images say, whole and inert: each generated block equals its sources. */

import { describe, expect, it } from "vitest";
import { README_PATH } from "./spec-diagrams.mjs";
import {
  BEGIN, CHANGE_BEGIN, CHANGE_END, END, LOOP_BEGIN, LOOP_END, PLAYBOOK_BEGIN, PLAYBOOK_END, STRUCTURE_BEGIN, STRUCTURE_END,
  markdownText, renderLoopBlock, renderPlaybookBlock, renderChangeBlock, renderReadmeBlock, renderStructureBlock,
  withChangeBlock, withPlaybookBlock, withReadmeBlock, withReadmeBlocks, withStructureBlock,
} from "./readme-block.mjs";
import { SHARED_VIEW_PATH, sharedDescription } from "./shared-data.mjs";
import { runSteps } from "./structure-model.mjs";
import { CHANGE, REPO, SLICE, STRUCTURE, cap, copy } from "./test-support.mjs";

describe("the playbook section of the README", () => {
  it("lists what is not built under its practice, and nothing that is", () => {
    const block = renderPlaybookBlock(SLICE);
    const readme = REPO.read(README_PATH);
    expect(readme.slice(readme.indexOf(PLAYBOOK_BEGIN), readme.indexOf(PLAYBOOK_END) + PLAYBOOK_END.length)).toBe(block);
    expect(block).toContain("## Which of the playbook's practices does Spec cover, and where are its gaps?");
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

  it("refuses a README without exactly one playbook section", () => {
    expect(() => withPlaybookBlock(`${PLAYBOOK_BEGIN} only`, SLICE)).toThrow("README_BLOCK_MISSING: README.md needs exactly one spec-playbook block");
    expect(withPlaybookBlock(`a ${PLAYBOOK_BEGIN} old ${PLAYBOOK_END} b`, SLICE)).toBe(`a ${renderPlaybookBlock(SLICE)} b`);
  });
});

describe("what an image leaves out stands in the README", () => {
  const readme = REPO.read(README_PATH);

  it("keeps each live run: what it exercised, its record at its commit, and all it did not exercise", () => {
    const block = readme.slice(readme.indexOf(BEGIN), readme.indexOf(END));
    expect(SLICE.live_runs).toHaveLength(3);
    for (const run of SLICE.live_runs) {
      const line = block.split("\n").find((each) => each.startsWith(`- **${markdownText(run.id)}** (${run.date}, Spec \`${run.spec_commit.slice(0, 8)}\`)`));
      expect(line, run.id).toBeDefined();
      for (const id of run.exercised) expect(line).toContain(markdownText(cap(SLICE, id).title));
      expect(line).toContain(`(https://github.com/${run.record.repository}/blob/${run.record.commit}/${run.record.path})`);
      expect(line).toContain(markdownText(run.not_exercised));
    }
    const { note, repository, commit } = SLICE.architect_os;
    expect(block).toContain(`${markdownText(note)} [${commit.slice(0, 8)}](https://github.com/${repository}/tree/${commit})`);
  });

  it("keeps every arrow of the playbook's figure in its table, and the reason of each practice outside Spec", () => {
    const block = readme.slice(readme.indexOf(PLAYBOOK_BEGIN), readme.indexOf(PLAYBOOK_END));
    const titles = new Map(SLICE.practices.map((practice) => [practice.id, markdownText(practice.title)]));
    const row = (id) => block.split("\n").find((each) => each.startsWith(`| ${titles.get(id)} |`)).split(" | ");
    for (const edge of SLICE.edges) expect(row(edge.to)[edge.kind === "requires" ? 3 : 4], `${edge.from} > ${edge.to}`).toContain(`${titles.get(edge.from)} (`);
    const names = SLICE.practices.flatMap((practice) => row(practice.id).slice(3, 5)).flatMap((each) => each.match(/\((?:card \d|outside Spec)\)/g) ?? []);
    expect(names).toHaveLength(SLICE.edges.length);
    for (const practice of SLICE.practices.filter((each) => each.outside)) expect(row(practice.id)[5]).toContain(`Outside Spec: ${markdownText(practice.outside)}`);
    expect(row("evals")[5]).toBe("`planned`, 1 of 2 built |");
    for (const said of [SLICE.playbook.sha256, SLICE.playbook.pdf, markdownText(SLICE.playbook.outside_figure)]) expect(block).toContain(said);
  });

  it("links each step of a run to every file it is read from", () => {
    const block = renderStructureBlock(STRUCTURE, REPO);
    expect(readme.slice(readme.indexOf(STRUCTURE_BEGIN), readme.indexOf(STRUCTURE_END) + STRUCTURE_END.length)).toBe(block);
    runSteps(STRUCTURE.run).forEach((step, index) => {
      const line = block.split("\n").find((each) => each.startsWith(`| ${index + 1} | ${step.title} | ${step.by} |`));
      for (const { path } of step.code) expect(line, step.title).toContain(`](${path})`);
    });
  });
});

describe("the change section of the README", () => {
  it("shows the picture, then each step with the workflows and the files it is read from", () => {
    const readme = REPO.read(README_PATH);
    const block = renderChangeBlock(CHANGE, REPO);
    expect(readme.slice(readme.indexOf(CHANGE_BEGIN), readme.indexOf(CHANGE_END) + CHANGE_END.length)).toBe(block);
    expect(block).toContain("](docs/diagrams/spec-change.svg)");
    CHANGE.steps.forEach((step, index) => {
      const line = block.split("\n").find((each) => each.startsWith(`| ${index + 1} | ${step.title} |`));
      for (const path of [...(step.jobs ?? []).map(({ workflow }) => `.github/workflows/${workflow}`), ...step.code.map((entry) => entry.path)]) {
        expect(line.split(`](${path})`), `${step.title}: ${path}`).toHaveLength(2);
      }
    });
  });

  it("refuses a README without exactly one", () => {
    expect(() => withChangeBlock("no block", CHANGE, REPO)).toThrow("README_BLOCK_MISSING: README.md needs exactly one spec-change block");
    expect(withChangeBlock(`a ${CHANGE_BEGIN}${CHANGE_END} b`, CHANGE, REPO)).toBe(`a ${renderChangeBlock(CHANGE, REPO)} b`);
  });
});

describe("a README the generator cannot trust is refused, and no value leaves its place", () => {
  it("gives the README the status the file gives each capability", () => {
    const readme = REPO.read(README_PATH);
    const block = readme.slice(readme.indexOf(BEGIN), readme.indexOf(END));
    for (const c of SLICE.capabilities) {
      const line = block.split("\n").find((each) => each.startsWith(`| ${c.title} |`));
      expect(line.split(" | ")[2]).toBe(`\`${c.status}\``);
    }
  });

  it("refuses a README without exactly one block, END after BEGIN", () => {
    expect(() => withReadmeBlock(undefined, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock("no block", SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock(`${BEGIN} only`, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock(`${END}\n${BEGIN}`, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock(`${BEGIN}${END}${BEGIN}`, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(() => withReadmeBlock(`${BEGIN}${END}${END}`, SLICE)).toThrow("README_BLOCK_MISSING");
    expect(withReadmeBlock(`a ${BEGIN} old ${END} b`, SLICE)).toBe(`a ${renderReadmeBlock(SLICE)} b`);
    expect(withReadmeBlock(`${BEGIN}${END}`, SLICE)).toBe(renderReadmeBlock(SLICE));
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

  it("keeps every hostile value inside its README cell, read back as written", () => {
    const hostile = ["a\\|b", "a\\\\|b", "ends with \\", "a | b", "a\r\nb", "a\rb", "a\u2028b\u2029c", "use `code`", "<script>x</script> & [l](u) *e* _e_ ~s~ $m$ #h"];
    for (const value of hostile) {
      const slice = copy();
      cap(slice, "model-evals").status = "gap";
      cap(slice, "model-evals").gap = value;
      cap(slice, "model-evals").title = value.replace(/\s+/g, " ").slice(0, 40) || "t";
      const line = renderReadmeBlock(slice).split("\n").find((l) => l.includes("| 2 · Verify the PRD | `gap` | Evals, p. 34 |"));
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
    expect(renderReadmeBlock(slice)).toContain("| a \\| b c |");
  });

  it("keeps a hostile reason and note inert", () => {
    const slice = copy();
    slice.practices[2].outside = "</title><script>alert(1)</script>& | x";
    slice.architect_os.note = "<desc> `q` [a](b)";
    expect(renderPlaybookBlock(slice)).toContain("\\</title\\>\\<script\\>alert(1)\\</script\\>\\& \\| x");
    expect(renderReadmeBlock(slice)).toContain("\\<desc\\> \\`q\\` \\[a\\](b)");
  });

  it("refuses a README without exactly one structure block", () => {
    expect(() => withStructureBlock("no block", STRUCTURE, REPO)).toThrow("README_BLOCK_MISSING");
    expect(withStructureBlock(`a ${STRUCTURE_BEGIN}${STRUCTURE_END} b`, STRUCTURE, REPO)).toBe(`a ${renderStructureBlock(STRUCTURE, REPO)} b`);
  });

  it("shows the picture in the README under the description it holds", () => {
    const picture = REPO.read(SHARED_VIEW_PATH);
    const block = renderLoopBlock(picture);
    expect(block).toBe(`${LOOP_BEGIN}\n![${markdownText(sharedDescription(picture))}](docs/diagrams/three-repositories.svg)\n${LOOP_END}`);
    const readme = REPO.read(README_PATH);
    expect(readme.slice(readme.indexOf(LOOP_BEGIN), readme.indexOf(LOOP_END) + LOOP_END.length)).toBe(block);
    expect(() => withReadmeBlocks(readme.replace(LOOP_END, ""), SLICE, picture)).toThrow("README_BLOCK_MISSING: README.md needs exactly one spec-loop block");
  });

  it("reads the description once, entities undone, and keeps it one inert Markdown text", () => {
    expect(sharedDescription('<desc id="d">a &amp;lt; b &lt;i&gt; &quot;c&quot; it&apos;s it&#39;s</desc>')).toBe(`a &lt; b <i> "c" it's it's`);
    expect(renderLoopBlock('<desc id="d">a](x) &lt;b&gt;</desc>')).toContain(`![${markdownText("a](x) <b>")}](`);
  });
});
