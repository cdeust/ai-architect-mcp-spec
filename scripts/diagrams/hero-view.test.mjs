/** The picture of README.md shows the example README.md tells, word for word, and says nothing the page does not hold. */

import { describe, expect, it } from "vitest";
import { HERO_PATH, heroDescription, renderHero, validateHero } from "./hero-view.mjs";
import { HERO_VIEW_PATH, generate } from "./spec-diagrams.mjs";
import { HERO, REPO, groupOf, overlay, source, textsOf } from "./test-support.mjs";

const README = "README.md";
const refusals = (hero, repo = REPO) => validateHero(hero, repo).map(({ code, where }) => `${code} ${where}`);
const broken = (breakIt) => { const hero = structuredClone(HERO); breakIt(hero); return hero; };

describe("the picture of the README", () => {
  it("is drawn in its order, one card per step: who acts, what happens, and the words of the example", () => {
    const svg = REPO.read(HERO_VIEW_PATH);
    expect(svg).toBe(renderHero(HERO));
    expect(svg.match(/<g id="hero-/g)).toHaveLength(HERO.steps.length);
    HERO.steps.forEach(({ tag, title, says, example }, index) => {
      const texts = textsOf(groupOf(svg, `hero-${index + 1}`));
      expect(texts.slice(0, 2)).toEqual([String(index + 1), tag]);
      expect(texts.slice(2).join(" ")).toBe([title, says, ...(example?.says ?? []).flat()].filter(Boolean).join(" "));
    });
  });

  it("never ends a line between a number and the word it counts", () => {
    const lines = textsOf(groupOf(REPO.read(HERO_VIEW_PATH), "hero-1")).slice(3);
    expect(lines.filter((line) => line.endsWith("minutes."))).toEqual(["15 minutes.", "60 minutes."]);
  });

  it("says in words what it draws", () => {
    const hero = { title: "Which?", steps: [{ title: "One", example: { says: [["A", "x."], ["B", "y."]] } }, { title: "Two", says: "Here." }] };
    expect(heroDescription(hero)).toBe("Which? One: A x. B y. Two: Here.");
  });
});

describe("a picture the README does not hold is refused, by name", () => {
  it("a step by nobody it knows", () => {
    expect(refusals(HERO)).toEqual([]);
    expect(refusals(broken((hero) => { hero.steps[1].by = "Cloud"; }))).toEqual(["HERO_BAD_ACTOR steps[1]: Cloud"]);
  });

  it("words the README no longer says, even while the description of the picture still does", () => {
    const [, says] = HERO.steps[0].example.says[1];
    const page = REPO.read(README);
    const told = page.split("\n").map((line) => (line.startsWith("![") ? line : line.replace(says, "The link never expires."))).join("\n");
    expect(told).toContain(says);
    expect(refusals(HERO, overlay({ [README]: told }))).toEqual([`EXAMPLE_NOT_HELD steps[0].example:${says}`]);
    expect(refusals(HERO, overlay({ [README]: undefined }))).toEqual(["EXAMPLE_FILE_MISSING steps[0].example:README.md", "EXAMPLE_FILE_MISSING steps[2].example:README.md"]);
  });

  it("gives no view at all", () => {
    const hero = source(HERO_PATH);
    hero.steps[0].by = "Nobody";
    expect(generate(overlay({ [HERO_PATH]: JSON.stringify(hero) }))).toEqual({ errors: [{ code: "HERO_BAD_ACTOR", where: "steps[0]: Nobody" }], views: new Map() });
  });
});
