/** A text is measured before it is placed, refused by name when it does not fit, and never becomes markup. */

import { describe, expect, it } from "vitest";
import { badge, badgeWidth, esc, fit, measure, wrap } from "./svg-kit.mjs";

describe("the marks of a view", () => {
  it("measures each role at the widest advance of its font stack, and refuses what it cannot measure", () => {
    // Arial's x is 500/1000 em, Arial Bold's 556; the mono stack draws 603; the
    // bold serif A is Georgia Bold's 758, wider than Times Bold's 722.
    expect(measure("x", "brick-text")).toBeCloseTo(10, 10);
    expect(measure("x", "legend")).toBeCloseTo(11.12, 10);
    expect(measure("ab", "label")).toBeCloseTo(22.914, 10);
    expect(measure("A", "diagram-title")).toBeCloseTo(37.9, 10);
    expect(measure("·→§", "label")).toBeCloseTo(3 * 11.457, 10);
    expect(measure("é", "brick-text")).toBeUndefined();
    expect(measure("é", "label")).toBeUndefined();
    expect(() => fit("é", "brick-text", 100, "here")).toThrow("LAYOUT_TEXT_UNMEASURED: here");
  });

  it("refuses a text wider than its place, and wraps prose under its width", () => {
    expect(() => fit("x".repeat(40), "brick-text", 100, "here")).toThrow("LAYOUT_TEXT_OVERFLOW: here: \"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\" needs 400.0 of 100");
    const exact = measure("x".repeat(10), "brick-text");
    expect(exact).toBeCloseTo(100);
    expect(fit("x".repeat(10), "brick-text", exact, "here")).toBe("x".repeat(10));
    expect(() => fit("x".repeat(10), "brick-text", exact - 0.01, "here")).toThrow("LAYOUT_TEXT_OVERFLOW");
    expect(wrap("xx yy zz", "brick-text", 30)).toEqual(["xx", "yy", "zz"]);
    expect(wrap("xx yy zz", "brick-text", 50)).toEqual(["xx yy", "zz"]);
    expect(wrap("xx yy", "brick-text", measure("xx yy", "brick-text"))).toEqual(["xx yy"]);
    expect(wrap("  xx \n yy ", "brick-text", 200)).toEqual(["xx yy"]);
    expect(wrap("", "brick-text", 30)).toEqual([]);
    expect(() => wrap("ok toolongword", "brick-text", 20, "lead")).toThrow("LAYOUT_TEXT_OVERFLOW: lead");
  });

  it("wraps a list between its entries only", () => {
    expect(wrap(["aa (1),", "bb (2)"], "brick-text", measure("aa (1), bb", "brick-text"))).toEqual(["aa (1),", "bb (2)"]);
    expect(wrap("aa (1), bb (2)", "brick-text", measure("aa (1), bb", "brick-text"))).toEqual(["aa (1), bb", "(2)"]);
  });

  it("escapes the five characters SVG reserves", () => {
    expect(esc(`<a href="x" t='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; t=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
    expect(esc("&amp;")).toBe("&amp;amp;");
  });

  it("draws a badge as one group that carries its word", () => {
    expect(badge("next", 10, 20)).toBe('<g class="badge" data-status="next"><rect x="10" y="3" width="20" height="22" rx="5" fill="#ffffff" stroke="#61554e" stroke-width="2" stroke-dasharray="3 2.5"/><text x="40" y="20" data-type-role="badge" font-family="Menlo, Consolas, DejaVu Sans Mono, Liberation Mono, monospace" font-size="19" font-weight="600" fill="#61554e">next</text></g>');
    expect(badge("covered", 0, 20)).toContain('fill="#0a693c" stroke="#0a693c" stroke-width="2"/>');
    expect(badge("partial", 0, 20)).toContain('fill="#845b00" stroke="#845b00" stroke-width="2"/>');
    expect(badgeWidth("next")).toBeCloseTo(30 + 4 * 11.457, 10);
  });
});
