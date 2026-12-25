/**
 * The views of the slice follow it in both directions: the status of each
 * capability, the coverage of each practice, and the links of the playbook's
 * figure, in words. A value of the slice never becomes markup.
 */

import { describe, expect, it } from "vitest";
import { FLOW_PATH, PLAYBOOK_PATH } from "./spec-diagrams.mjs";
import { entryPractices, practiceCoverage } from "./slice-model.mjs";
import { renderFlow } from "./flow-view.mjs";
import { practiceLinks, renderPlaybook } from "./playbook-view.mjs";
import { renderReadmeBlock } from "./readme-block.mjs";
import { REPO, SLICE, cap, codes, copy, groupOf, mark, overlay, textsOf, vitestImports } from "./test-support.mjs";

const badgeIn = (svg, id) => groupOf(svg, id).match(/class="badge" data-status="(\w+)"/)?.[1];
const coverageIn = (svg, id) => svg.match(new RegExp(`<g id="practice-${id}" data-status="(\\w+)"`))?.[1];

describe("the views follow the slice in both directions", () => {
  it("draws a gap turned ready as ready, and its practice covered", async () => {
    const withGap = copy();
    withGap.capabilities = withGap.capabilities.filter((c) => c.id !== "model-evals-live");
    const open = cap(withGap, "model-evals");
    Object.assign(open, {
      status: "gap", gap: "missing", absent: [{ path: "ci.json", symbol: "never_written_here" }],
    });
    delete open.code;
    delete open.tests;

    const slice = copy();
    slice.capabilities = slice.capabilities.filter((c) => c.id !== "model-evals-live");
    const turned = cap(slice, "model-evals");
    Object.assign(turned, { status: "ready", code: cap(slice, "clarify-request").code, tests: cap(slice, "clarify-request").tests });
    const test = turned.tests[0].path;
    expect(codes(slice, overlay({ [test]: `${REPO.read(test)}\n// ${mark("model-evals")}\n` }))).toContain("EVIDENCE_TEST_UNMARKED");
    // Positive synthetic landing: assert the eval runner result, not an unrelated test.
    const code = "packages/orchestration/src/model-eval-runner.ts";
    const witness = "packages/orchestration/src/__tests__/model-eval-runner.test.ts";
    turned.code = [{ path: code, symbol: "runModelEval" }];
    turned.tests = [{ path: witness, title: "runs the prompt eval gate", mentions: "runModelEval" }];
    const implementation = 'export function runModelEval(score) { return score >= 0.8; }';
    const synthetic = vitestImports + `// ${mark("model-evals")}\nit("runs the prompt eval gate", () => { expect(runModelEval(0.9)).toBe(true); });`;
    expect(codes(slice, overlay({ [code]: implementation, [witness]: synthetic }))).toEqual([]);
    const { runModelEval } = await import("data:text/javascript," + encodeURIComponent(implementation));
    expect(runModelEval(0.9)).toBe(true);
    expect(badgeIn(renderFlow(withGap), "cap-model-evals")).toBe("gap");
    expect(badgeIn(renderFlow(slice), "cap-model-evals")).toBe("ready");
    expect(coverageIn(renderPlaybook(withGap), "evals")).toBe("partial");
    expect(coverageIn(renderPlaybook(slice), "evals")).toBe("covered");
  });

  it("draws a ready capability turned gap as a gap, and its practice partial", () => {
    const slice = copy();
    const turned = cap(slice, "review-dossier");
    Object.assign(turned, { status: "gap", gap: "not built" });
    delete turned.code;
    delete turned.tests;
    expect(badgeIn(renderFlow(slice), "cap-review-dossier")).toBe("gap");
    expect(coverageIn(renderPlaybook(SLICE), "pr-review")).toBe("planned");
    expect(coverageIn(renderPlaybook(slice), "pr-review")).toBe("partial");
    expect(renderReadmeBlock(slice)).toContain("| The file a reviewer of the code needs | 3 · Define and Plan | `gap` | PR review, p. 38 | not built |");
  });

  it("draws one badge per capability with its status, and the legend's three", () => {
    const svg = renderFlow(SLICE);
    for (const word of ["ready", "gap", "next"]) {
      const drawn = svg.match(new RegExp(`data-status="${word}"`, "g")).length;
      expect(drawn).toBe(SLICE.capabilities.filter((c) => c.status === word).length + 1);
    }
    for (const c of SLICE.capabilities) expect(badgeIn(svg, `cap-${c.id}`)).toBe(c.status);
  });

  it("computes coverage from the capabilities alone, counting ready of all", () => {
    const coverage = practiceCoverage(SLICE);
    expect([...coverage.keys()].sort()).toEqual(["capture-intent", "evals", "feedback-loop", "plan-mode", "pr-review", "requirements-design"]);
    expect(coverage.get("pr-review")).toEqual({ state: "planned", ready: 2, total: 3 });
    expect(coverage.get("feedback-loop")).toEqual({ state: "covered", ready: 2, total: 2 });
    expect(coverage.get("plan-mode")).toEqual({ state: "covered", ready: 4, total: 4 });
    expect(coverage.get("requirements-design")).toEqual({ state: "covered", ready: 7, total: 7 });
    expect(coverage.get("evals")).toEqual({ state: "planned", ready: 1, total: 2 });
    expect(coverage.get("capture-intent")).toEqual({ state: "covered", ready: 2, total: 2 });
    const svg = renderPlaybook(SLICE);
    expect(textsOf(groupOf(svg, "practice-plan-mode"))).toContain("p. 19–21 · 4 of 4 built");
    for (const [id, { state }] of coverage) expect(coverageIn(svg, id)).toBe(state);
  });

  it("draws one card per stage of Spec with its example, and the paired items in a card only when there are some", () => {
    const flow = renderFlow(SLICE);
    expect(flow.match(/<g id="stage-/g)).toHaveLength(SLICE.stages.length);
    for (const stage of SLICE.stages) {
      const said = textsOf(groupOf(flow, `stage-${stage.id}`)).join(" ");
      for (const each of [stage.title, stage.text, ...stage.example.says.flat()]) expect(said).toContain(each);
      const own = SLICE.capabilities.filter((c) => c.stage === stage.id);
      expect(said).toContain(`${own.length} of ${own.length} built`);
      for (const c of own) expect(said).toContain(c.title);
    }
    expect(textsOf(groupOf(flow, "paired"))).toContain("0 of 4 built");
    const none = copy();
    none.capabilities = none.capabilities.filter((c) => c.stage !== "paired");
    expect(groupOf(renderFlow(none), "paired")).toBe("");
  });

  it("says under each open capability what is still missing, in both views and in the README", () => {
    const slice = copy();
    Object.assign(cap(slice, "review-dossier"), { status: "gap", gap: "Nobody wrote it." });
    const [flow, playbook, readme] = [renderFlow(slice), renderPlaybook(slice), renderReadmeBlock(slice)];
    const open = slice.capabilities.filter((c) => c.status !== "ready");
    expect(open).toHaveLength(5);
    for (const c of open) {
      const reason = c.status === "gap" ? c.gap : c.missing;
      for (const svg of [flow, ...(c.practice ? [playbook] : [])]) expect(textsOf(groupOf(svg, `cap-${c.id}`)).join(" ")).toBe(`${c.status} ${c.title} ${reason}`);
      expect(flow.match(/<desc id="d">([^<]*)</)[1]).toContain(reason);
      expect(readme).toContain(`| ${reason}`);
    }
    const built = slice.capabilities.filter((c) => c.status === "ready");
    for (const c of built) expect(textsOf(groupOf(flow, `cap-${c.id}`)).join(" ")).toBe(`ready ${c.title}`);
  });

  it("counts the stages and the practices, and types neither number", () => {
    const slice = copy();
    slice.stages.pop();
    slice.practices.pop();
    expect(textsOf(renderFlow(slice)).join(" ")).toContain("2 stages, one request.");
    expect(textsOf(renderPlaybook(slice)).join(" ")).toContain("names 11 practices");
  });

  it("shows how the stages work, not the history of their runs", () => {
    const said = textsOf(renderFlow(SLICE)).join(" ");
    for (const run of SLICE.live_runs) for (const each of [run.id, run.date, run.spec_commit.slice(0, 8)]) expect(said).not.toContain(each);
  });
});

describe("the playbook's figure, in words", () => {
  const titles = new Map(SLICE.practices.map((practice) => [practice.id, practice.title]));
  const touched = [...practiceCoverage(SLICE).keys()];

  it("says on each card every arrow the figure draws into its practice, by kind, with the card it comes from", () => {
    const svg = renderPlaybook(SLICE);
    expect(svg.match(/<g id="practice-/g)).toHaveLength(touched.length);
    for (const id of touched) {
      const card = groupOf(svg, `practice-${id}`);
      const said = textsOf(card).join(" ");
      expect(textsOf(card)[0]).toBe(String(touched.indexOf(id) + 1));
      const links = Object.fromEntries(practiceLinks(SLICE, id));
      for (const [kind, word] of [["requires", "Needs"], ["helps", "Helped by"]]) {
        const into = SLICE.edges.filter((edge) => edge.kind === kind && edge.to === id);
        const names = into.map(({ from }) => `${titles.get(from)} (${touched.includes(from) ? `card ${touched.indexOf(from) + 1}` : "outside Spec"})`);
        expect(links[word] ?? []).toEqual(kind === "requires" && entryPractices(SLICE).has(id) ? ["nothing: an entry point"] : names);
        for (const name of names) expect(said).toContain(name);
      }
    }
    expect(practiceLinks(SLICE, "evals")).toEqual([["Needs", ["CLAUDE.md (outside Spec)", "Feedback loop (card 5)"]]]);
  });

  it("lists the practices outside Spec with their pages, and gives them no card and no status", () => {
    const svg = renderPlaybook(SLICE);
    const texts = textsOf(svg.slice(svg.indexOf(">Outside Spec<") - 200));
    for (const practice of SLICE.practices.filter((each) => each.outside)) {
      expect(groupOf(svg, `practice-${practice.id}`)).toBe("");
      expect(texts[texts.indexOf(practice.title) + 1]).toBe(`p. ${practice.pages.join("–")}`);
    }
  });
});

describe("a value of the slice stays a value", () => {
  // A strict reading of the subset of XML these views use: balanced elements,
  // attribute values in double quotes, and no raw < or & outside an entity.
  const wellFormed = (xml) => {
    const stack = [];
    const entity = /&(amp|lt|gt|quot|#39);/g;
    const tokens = xml.split(/(<[^>]*>)/);
    for (const token of tokens) {
      if (!token.startsWith("<")) {
        if (token.includes(">") || token.replace(entity, "").includes("&")) return `text: ${token}`;
        continue;
      }
      if (token.startsWith("<!--")) continue;
      const tag = token.match(/^<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>$/);
      if (!tag) return `tag: ${token}`;
      if (tag[3].replace(entity, "").includes("&")) return `attribute: ${token}`;
      if (tag[1]) { if (stack.pop() !== tag[2]) return `close: ${token}`; }
      else if (!tag[4]) stack.push(tag[2]);
    }
    return stack.length === 0 ? null : `open: ${stack.join(",")}`;
  };

  it("keeps a hostile title inside its SVG element", () => {
    expect(wellFormed(REPO.read(FLOW_PATH))).toBeNull();
    expect(wellFormed(REPO.read(PLAYBOOK_PATH))).toBeNull();
    const slice = copy();
    cap(slice, "plan-review").title = `<script>&"x'</script>`;
    slice.practices[0].title = `<b>&'"</b>`;
    slice.stages[0].example.says[0][1] = `</text><script>alert(1)</script>&`;
    const flow = renderFlow(slice);
    const playbook = renderPlaybook(slice);
    expect(wellFormed(flow)).toBeNull();
    expect(wellFormed(playbook)).toBeNull();
    expect(flow).toContain("&lt;script&gt;&amp;&quot;x&#39;&lt;/script&gt;");
    expect(flow).toContain("&lt;/text&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;");
    expect(playbook).toContain("&lt;b&gt;&amp;&#39;&quot;&lt;/b&gt;");
    expect(wellFormed("<a><b></a>")).toBe("close: </a>");
    expect(wellFormed("<a>x & y</a>")).toBe("text: x & y");
    expect(wellFormed('<a t="&x"/>')).toBe('attribute: <a t="&x"/>');
  });

  it("renders the same bytes twice, with LF line ends", () => {
    expect(renderFlow(SLICE)).toBe(renderFlow(copy()));
    expect(renderPlaybook(SLICE)).not.toContain("\r");
  });

  it("refuses, by the name of its place, a word too wide for it", () => {
    // Rooms in brick-text (10 per x) and section-title (18.816): a card 526, a row title 422 after its badge.
    const refused = (render, breakIt) => { const slice = copy(); breakIt(slice); return () => render(slice); };
    const at = (count) => "x".repeat(count);
    expect(refused(renderFlow, (s) => { s.stages[0].text = at(53); })).toThrow("LAYOUT_TEXT_OVERFLOW: analyse");
    expect(refused(renderFlow, (s) => { s.stages[0].text = at(52); })).not.toThrow();
    expect(refused(renderFlow, (s) => { s.stages[0].title = at(28); })).toThrow("LAYOUT_TEXT_OVERFLOW: stage-analyse");
    expect(refused(renderFlow, (s) => { s.stages[0].title = at(27); })).not.toThrow();
    expect(refused(renderFlow, (s) => { cap(s, "plan-review").title = at(43); })).toThrow("LAYOUT_TEXT_OVERFLOW: plan-review");
    expect(refused(renderFlow, (s) => { cap(s, "plan-review").title = at(42); })).not.toThrow();
    expect(refused(renderPlaybook, (s) => { s.practices[0].title = at(28); })).toThrow("LAYOUT_TEXT_OVERFLOW: practice-capture-intent");
  });
});
