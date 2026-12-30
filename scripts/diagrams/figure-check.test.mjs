/**
 * The check reads a figure the way an eye does: the committed views hold
 * no defect, and a broken copy of one, or a small figure with one fault, is
 * refused with what a reader would see.
 */

import { describe, expect, it } from "vitest";
import { ARCHITECTURE_PATH, CHANGE_VIEW_PATH, FLOW_PATH, HERO_VIEW_PATH, RUN_PATH } from "./spec-diagrams.mjs";
import { figureDefects } from "./figure-check.mjs";
import { BANNER } from "./banner-kit.mjs";
import { LOOK, measure, say } from "./svg-kit.mjs";
import { REPO } from "./test-support.mjs";

const VIEWS = [HERO_VIEW_PATH, FLOW_PATH, ARCHITECTURE_PATH, RUN_PATH, CHANGE_VIEW_PATH];
/** The defects of a committed view or of a copy of it, read where that view is read. */
const defectsOf = (path, svg) => (path === HERO_VIEW_PATH ? figureDefects(svg, BANNER) : figureDefects(svg));
const FONT = 'data-type-role="brick-text" font-size="20" fill="#261d17"';
const figure = (body, width = 720) => `<svg viewBox="0 0 ${width} 400">\n${body}\n</svg>\n`;
const text = (x, y, said = "xxxxx", more = "") => `<text x="${x}" y="${y}" ${FONT}${more}>${said}</text>`;

describe("the committed views", () => {
  it.each(VIEWS)("%s: no text touches another, meets an edge, is covered, leaves the image or is too small", (path) => {
    expect(defectsOf(path, REPO.read(path))).toEqual([]);
  });

  it.each(VIEWS)("%s: a copy with one text moved onto another is refused", (path) => {
    const svg = REPO.read(path);
    const [first, second] = [...svg.matchAll(/<text x="(\d+)" y="(\d+)" data-type-role="brick-text"[^>]*>([^<]+)</g)];
    const moved = svg.replace(second[0], second[0].replace(`x="${second[1]}" y="${second[2]}"`, `x="${first[1]}" y="${first[2]}"`));
    expect(moved).not.toBe(svg);
    expect(defectsOf(path, moved).some((defect) => / touches /.test(defect))).toBe(true);
  });

  it.each(VIEWS)("%s: a copy with a text drawn longer than its card is refused", (path) => {
    const svg = REPO.read(path);
    const [whole, said] = /data-type-role="section-title"[^>]*>([^<]+)</.exec(svg);
    const longer = svg.replace(whole, whole.replace(said, `${said} and much more than its card can hold`));
    expect(defectsOf(path, longer).join("\n")).toMatch(/runs on|leaves the image/);
  });
});

describe("one fault at a time", () => {
  // Five x of brick-text: 50 wide; the capital rises 14.8 over the baseline, the descender 4.4 under it.
  it("two texts that touch, and not two that stand apart", () => {
    expect(measure("xxxxx", "brick-text")).toBeCloseTo(50, 10);
    expect(figureDefects(figure(text(100, 100) + "\n" + text(152, 100, "yyyyy")))).toEqual(['"xxxxx" touches "yyyyy"']);
    expect(figureDefects(figure(text(100, 100) + "\n" + text(153, 100, "yyyyy")))).toEqual([]);
    expect(figureDefects(figure(text(100, 100) + "\n" + text(100, 122, "yyyyy")))).toEqual(['"xxxxx" touches "yyyyy"']);
    expect(figureDefects(figure(text(100, 100) + "\n" + text(100, 123, "yyyyy")))).toEqual([]);
  });

  it("reads where a text stands from its anchor", () => {
    const right = text(200, 100, "yyyyy", ' text-anchor="end"');
    expect(figureDefects(figure(text(98, 100) + "\n" + right))).toEqual(['"xxxxx" touches "yyyyy"']);
    expect(figureDefects(figure(text(97, 100) + "\n" + right))).toEqual([]);
    expect(figureDefects(figure(text(27, 100, "xxxxx", ' text-anchor="middle"')))).toEqual(['"xxxxx" leaves the image']);
    expect(figureDefects(figure(text(28, 100, "xxxxx", ' text-anchor="middle"')))).toEqual([]);
  });

  it("a text that leaves the image, on each side", () => {
    for (const [x, y] of [[2, 100], [668, 100], [100, 17], [100, 393]]) expect(figureDefects(figure(text(x, y)))).toEqual(['"xxxxx" leaves the image']);
    for (const [x, y] of [[3, 100], [667, 100], [100, 18], [100, 392]]) expect(figureDefects(figure(text(x, y)))).toEqual([]);
  });

  it("an edge that runs on a text: a line, the side of a frame, a disc", () => {
    const line = (d, width = 2) => `<path d="${d}" fill="none" stroke="#4b4038" stroke-width="${width}"/>`;
    const on = (name) => [`an edge of a ${name} runs on "xxxxx"`];
    expect(figureDefects(figure(line("M0 95H300") + "\n" + text(100, 100)))).toEqual(on("path"));
    expect(figureDefects(figure(line("M0 0L300 200") + "\n" + text(100, 80)))).toEqual(on("path"));
    expect(figureDefects(figure(line("M0 0V200H300") + "\n" + text(100, 100)))).toEqual([]);
    expect(figureDefects(figure(line("M0 81H300") + "\n" + text(100, 100)))).toEqual([]);
    expect(figureDefects(figure(line("M0 81H300", 4) + "\n" + text(100, 100)))).toEqual(on("path"));
    expect(figureDefects(figure(line("M10 10L200 10L200 200Z") + "\n" + text(100, 110)))).toEqual(on("path"));
    expect(figureDefects(figure('<rect x="120" y="60" width="200" height="80" fill="#ffffff"/>\n' + text(100, 100)))).toEqual(on("rect"));
    expect(figureDefects(figure('<rect x="80" y="60" width="200" height="80" fill="#ffffff"/>\n' + text(100, 100)))).toEqual([]);
    expect(figureDefects(figure('<circle cx="100" cy="95" r="20" fill="#ffffff"/>\n' + text(100, 100)))).toEqual(on("circle"));
  });

  it("a shape drawn over a text, and not under it", () => {
    const over = '<rect x="50" y="50" width="200" height="100" fill="#ffffff"/>';
    expect(figureDefects(figure(text(100, 100) + "\n" + over))).toEqual(['a rect is drawn over "xxxxx"']);
    expect(figureDefects(figure(text(100, 100) + "\n" + over.replace("#ffffff", "none")))).toEqual([]);
  });

  it("a text too small on the phone", () => {
    const label = say(100, 100, "label", "ab");
    expect(LOOK.portrait).toMatchObject({ width: 720, phone: 390, floor: 10 });
    expect(figureDefects(figure(label))).toEqual([]);
    expect(figureDefects(figure(label, 742))).toEqual(['"ab" is 10.0 px tall on a phone, 10 px at least']);
  });

  it("a text too small in the column of a README, for its banner", () => {
    const small = say(100, 100, "label", "ab", { type: BANNER.type });
    expect(figureDefects(figure(small, 838), BANNER)).toEqual([]);
    expect(figureDefects(figure(small, 860), BANNER)).toEqual(['"ab" is 15.6 px tall in the column of a README, 16 px at least']);
    expect(figureDefects(figure(small, 838))).toEqual(['"ab" is not in the size of its role']);
  });

  it("what it cannot read, by name, never skipped", () => {
    const cases = [
      ['<image x="0"/>', 'the figure holds "image", which this check does not read'],
      ['<g transform="scale(2)"></g>', 'a g holds "transform", which this check does not read'],
      [text(100, 100, "é"), '"é" cannot be measured'],
      [text("1e2", 100), '"xxxxx" has no plain number for "x"'],
      [text(100, 100).replace('font-size="20"', 'font-size="30"'), '"xxxxx" is not in the size of its role'],
      [text(100, 100).replace("brick-text", "footnote"), '"xxxxx" cannot be measured'],
      [text(100, 100, "xxxxx", ' text-anchor="top"'), '"xxxxx" is anchored in a way this check does not read'],
      ['<path d="M0 0C1 1 2 2 3 3" fill="none"/>', "a path is drawn in a way this check does not read"],
      ['<path fill="none"/>', "a path is drawn in a way this check does not read"],
      ['<rect x="0" y="0" width="10" fill="none"/>', 'a rect has no plain number for "height"'],
      ['<circle cx="50" cy="50" r="9" fill="none" stroke="#4b4038"/>', 'a circle has no plain number for "stroke-width"'],
    ];
    for (const [body, defect] of cases) expect(figureDefects(figure(body)), body).toEqual([defect]);
    expect(figureDefects(figure("<g id='x'></g>"))).toEqual(['this check does not read "<g id=\'x\'></g>\n</svg>\n"']);
    expect(figureDefects("<svg>")).toEqual(["the figure has no viewBox from 0 0"]);
  });

  it("the words of a text, entities undone, and no comment", () => {
    expect(figureDefects(figure(`<!-- <image/> -->${text(100, 100, "a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;")}\n${text(100, 102, "yyyyy")}`)))
      .toEqual([`"a <b> & "c" 'd'" touches "yyyyy"`]);
  });

  it("reads a comment where it stands: what is around one is never joined", () => {
    const joined = "<!<!-- -->-- <image/> -->";
    expect(figureDefects(figure(joined))).toEqual([`this check does not read "${figure(joined).slice(figure(joined).indexOf(joined)).slice(0, 40)}"`]);
    expect(figureDefects(figure("<!-- a --> words"))).toEqual(['this check does not read "words\n</svg>\n"']);
    expect(figureDefects(figure("<!-- a -->\n<!-- b -->\n" + text(100, 100)))).toEqual([]);
  });
});
