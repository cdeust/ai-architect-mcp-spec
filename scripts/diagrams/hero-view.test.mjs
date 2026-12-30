/** The banner of the README: its frame, its steps, and quotes that README.md holds word for word. */

import { describe, expect, it } from "vitest";
import { BANNER, bannerView } from "./banner-kit.mjs";
import { HERO_PATH, heroDescription, renderHero, validateHero } from "./hero-view.mjs";
import { HERO_VIEW_PATH, generate, main } from "./spec-diagrams.mjs";
import { measure } from "./svg-kit.mjs";
import { HERO, REPO, groupOf, overlay, source, textsOf } from "./test-support.mjs";

const README = "README.md";
const refusals = (hero, repo = REPO) => validateHero(hero, repo).map(({ code, where }) => `${code} ${where}`);
const broken = (breakIt) => { const hero = structuredClone(HERO); breakIt(hero); return hero; };

/**
 * What a banner shows of its frame: its size, the size of each role, where its title stands, and the box of each card.
 * The numbers stand here again, apart from banner-kit.mjs, so that a frame changed there alone is refused.
 */
function frameOf(svg) {
  const [, view, width, height] = /^<svg [^>]*viewBox="([^"]+)" width="(\d+)" height="(\d+)"/.exec(svg);
  const type = Object.fromEntries([...svg.matchAll(/data-type-role="([\w-]+)"[^>]*? font-size="(\d+)"/g)].map(([, role, size]) => [role, Number(size)]));
  const [, ...title] = /<text x="(\d+)" y="(\d+)" data-type-role="diagram-title"/.exec(svg).map(Number);
  const cards = [...svg.matchAll(/<rect x="([\d.]+)" y="(\d+)" width="([\d.]+)" height="(\d+)" rx="(\d+)" [^>]*stroke=/g)].map(([, ...box]) => box.map(Number));
  return { view, width: Number(width), height: Number(height), type, title, cards };
}
/** The frame of the banner, with three cards. */
const FRAME = {
  view: "0 0 838 340", width: 838, height: 340, title: [21, 76],
  type: { label: 16, "diagram-title": 38, "section-title": 20, "brick-name": 16, badge: 16, "brick-text": 16, legend: 16 },
  cards: [[21, 112, 252, 206, 14], [293, 112, 252, 206, 14], [565, 112, 252, 206, 14]],
};

describe("the frame of the banner", () => {
  const svg = REPO.read(HERO_VIEW_PATH);

  it("is the frame of the committed banner, and no other size passes for it", () => {
    expect(frameOf(svg)).toEqual(FRAME);
    for (const [from, to] of [['width="838" height="340"', 'width="720" height="340"'], ['width="838" height="340"', 'width="838" height="360"'], ['viewBox="0 0 838 340"', 'viewBox="0 0 838 1111"']]) {
      const other = svg.replace(from, to);
      expect(other).not.toBe(svg);
      expect(frameOf(other)).not.toEqual(FRAME);
    }
  });

  it("is shown at its own size: the README gives it none", () => {
    expect(REPO.read(README)).toMatch(/^!\[[^\]]+\]\(docs\/diagrams\/spec-hero\.svg\)$/m);
    expect(REPO.read(README)).not.toMatch(/<img/);
  });

  it("holds as many cards as there are steps, side by side, with one arrow between two", () => {
    const drawn = (count) => bannerView({ kicker: "K", title: "T", desc: "D", from: "a source", cards: Array.from({ length: count }, (_, i) => ({ id: `c${i}`, label: "L", tag: "YOU", title: "T", ink: "#a53e00", sheet: "#f8f7f2", says: [] })) });
    expect(frameOf(drawn(4)).cards.map(([x, , width]) => [x, width])).toEqual([[21, 184], [225, 184], [429, 184], [633, 184]]);
    expect(drawn(4).match(/<path d="M[^"]+L[^"]+L/g)).toHaveLength(3);
  });

  it("refuses, by the name of its card, a text that runs past it", () => {
    const said = (lines) => broken((hero) => { hero.steps[2].says = Array(lines).fill("x".repeat(25)).join(" "); });
    // A card holds five lines under a title of one line: the ring, the tag, the title, then the five.
    expect(textsOf(groupOf(renderHero(said(5)), "hero-3"))).toHaveLength(8);
    expect(() => renderHero(said(6))).toThrow("LAYOUT_CARD_OVERFLOW: hero-3: its last line stands at 320, 304 at most");
    // Two lines of title, then two paragraphs of two lines: the last stands at 304, the lowest place of a card.
    const full = broken((hero) => { Object.assign(hero.steps[2], { title: "x".repeat(15) + " " + "x".repeat(15), says: `${"x".repeat(27)} x`, quotes: [`${"x".repeat(27)} x`] }); });
    expect(textsOf(groupOf(renderHero(full), "hero-3"))).toHaveLength(8);
    expect(renderHero(full)).toMatch(/<text x="579" y="304"/);
    const lines = [];
    expect(main([], overlay({ [HERO_PATH]: JSON.stringify(said(6)) }), () => {}, (line) => lines.push(line))).toBe(2);
    expect(lines).toEqual(["LAYOUT_CARD_OVERFLOW: hero-3: its last line stands at 320, 304 at most"]);
  });
});

describe("a word wider than its room is refused by name", () => {
  // Each x is 9.6 or 22.3 units wide in the mono and the title; the rooms are 796 across, and 180 beside the ring of a card.
  it.each([
    ["the kicker", (hero, count) => { hero.kicker = "x".repeat(count); }, "label", 796, "kicker"],
    ["the title", (hero, count) => { hero.title = "x".repeat(count); }, "diagram-title", 796, "title"],
    ["a tag", (hero, count) => { hero.steps[1].tag = "x".repeat(count); }, "badge", 180, "hero-2"],
  ])("%s", (_name, widen, role, room, where) => {
    const most = Math.floor(room / measure("x", role, BANNER.type));
    expect(() => renderHero(broken((hero) => widen(hero, most)))).not.toThrow();
    expect(() => renderHero(broken((hero) => widen(hero, most + 1)))).toThrow(`LAYOUT_TEXT_OVERFLOW: ${where}: `);
  });
});

describe("the banner of the README", () => {
  it("is drawn in its order, one card per step: who acts, what happens, and the words it quotes", () => {
    const svg = REPO.read(HERO_VIEW_PATH);
    expect(svg).toBe(renderHero(HERO));
    expect(svg.match(/<g id="hero-/g)).toHaveLength(HERO.steps.length);
    HERO.steps.forEach(({ tag, title, says, quotes = [] }, index) => {
      const texts = textsOf(groupOf(svg, `hero-${index + 1}`));
      expect(texts.slice(0, 2)).toEqual([String(index + 1), tag]);
      expect(texts.slice(2).join(" ")).toBe([title, says, ...quotes].filter(Boolean).join(" "));
    });
  });

  it("draws in bold what Spec answers, and nothing else of a card", () => {
    const bold = (id) => [...groupOf(REPO.read(HERO_VIEW_PATH), id).matchAll(/data-type-role="legend"[^>]*>([^<]+)</g)].map(([, said]) => said.replaceAll("&quot;", '"')).join(" ");
    expect(["hero-1", "hero-2", "hero-3"].map(bold)).toEqual(["", HERO.steps[1].quotes[0], ""]);
  });

  it("never ends a line between a number and the word it counts", () => {
    const hero = broken(({ steps }) => { steps[0].quotes = ["The password reset link you ask for expires after 15 minutes."]; });
    const lines = textsOf(groupOf(renderHero(hero), "hero-1")).slice(3);
    expect(lines.at(-1)).toMatch(/^(.* )?15 minutes\.$/);
    expect(lines.filter((line) => / 15$/.test(line))).toEqual([]);
  });

  it("says in words what it draws", () => {
    const hero = { title: "Which?", steps: [{ title: "One", quotes: ["A: x.", "B: y."] }, { title: "Two", says: "Here." }] };
    expect(heroDescription(hero)).toBe("Which? 1. One: A: x. B: y. 2. Two: Here.");
  });
});

describe("a banner the README does not hold, or without its words, is refused by name", () => {
  it.each([
    ["no steps", (hero) => { delete hero.steps; }, [`HERO_WITHOUT_STEPS ${HERO_PATH}`]],
    ["steps that are no list", (hero) => { hero.steps = { by: "You" }; }, [`HERO_WITHOUT_STEPS ${HERO_PATH}`]],
    ["an empty list of steps", (hero) => { hero.steps = []; }, [`HERO_WITHOUT_STEPS ${HERO_PATH}`]],
    ["no title and no kicker", (hero) => { delete hero.title; hero.kicker = " "; }, ["HERO_MISSING_TEXT kicker", "HERO_MISSING_TEXT title"]],
    ["a step by nobody it knows", (hero) => { hero.steps[1].by = "Cloud"; }, ["HERO_BAD_ACTOR steps[1]: Cloud"]],
    ["a step that is nothing", (hero) => { hero.steps[2] = null; }, ["HERO_MISSING_TEXT steps[2].tag", "HERO_MISSING_TEXT steps[2].title", "HERO_BAD_ACTOR steps[2]: undefined"]],
    ["a sentence without words", (hero) => { hero.steps[2].says = ""; }, ["HERO_MISSING_TEXT steps[2].says"]],
    ["a sentence that is null", (hero) => { hero.steps[2].says = null; }, ["HERO_MISSING_TEXT steps[2].says"]],
    ["quotes that are null", (hero) => { hero.steps[0].quotes = null; }, ["HERO_MISSING_TEXT steps[0].quotes"]],
    ["quotes that are no list", (hero) => { hero.steps[0].quotes = "FR-001"; }, ["HERO_MISSING_TEXT steps[0].quotes"]],
    ["a quote without words", (hero) => { hero.steps[0].quotes[1] = ""; }, ["HERO_MISSING_TEXT steps[0].quotes"]],
  ])("%s", (_name, breakIt, expected) => {
    expect(refusals(HERO)).toEqual([]);
    expect(refusals(broken(breakIt))).toEqual(expected);
  });

  it("draws a step whose optional fields are absent, and nothing for them", () => {
    const hero = broken(({ steps }) => { delete steps[2].says; delete steps[2].quotes; });
    expect(refusals(hero)).toEqual([]);
    expect(textsOf(groupOf(renderHero(hero), "hero-3"))).toEqual(["3", "YOU DECIDE", "You settle it"]);
  });

  it.each(["says", "quotes"])("writes no file when the %s of a step are null, and exits 2", (key) => {
    const hero = source(HERO_PATH);
    hero.steps[1][key] = null;
    const [written, lines] = [[], []];
    expect(main(["--write"], overlay({ [HERO_PATH]: JSON.stringify(hero) }), (path) => written.push(path), (line) => lines.push(line))).toBe(2);
    expect([written, lines]).toEqual([[], [`HERO_MISSING_TEXT steps[1].${key}`]]);
  });

  it.each(["null", "[]", "3", '"a hero"'])("writes no file when the whole source is %s, and exits 2", (text) => {
    const [written, lines] = [[], []];
    expect(main(["--write"], overlay({ [HERO_PATH]: text }), (path) => written.push(path), (line) => lines.push(line))).toBe(2);
    expect([written, lines]).toEqual([[], [`SOURCE_NOT_OBJECT ${HERO_PATH}`]]);
  });

  it("words the README no longer says, even while the description of the picture still does", () => {
    const [, quote] = HERO.steps[0].quotes;
    const told = REPO.read(README).split("\n").map((line) => (line.startsWith("![") ? line : line.replace(quote, "FR-003: The link never expires."))).join("\n");
    expect(told).toContain(quote);
    expect(refusals(HERO, overlay({ [README]: told }))).toEqual([`EXAMPLE_NOT_HELD steps[0].quotes: ${quote}`]);
    expect(refusals(HERO, overlay({ [README]: undefined }))).toEqual(["EXAMPLE_FILE_MISSING README.md"]);
  });

  it("gives no view at all, and the command says why with exit 2", () => {
    const hero = source(HERO_PATH);
    delete hero.steps;
    const repo = overlay({ [HERO_PATH]: JSON.stringify(hero) });
    expect(generate(repo)).toEqual({ errors: [{ code: "HERO_WITHOUT_STEPS", where: HERO_PATH }], views: new Map() });
    const lines = [];
    expect(main([], repo, () => {}, (line) => lines.push(line))).toBe(2);
    expect(lines).toEqual([`HERO_WITHOUT_STEPS ${HERO_PATH}`]);
  });
});
