/**
 * A `write_file` whose content does not fit one response (Codex review of
 * #435): the verification report keeps every finding of every review, and a
 * Plan review that sent three attempts back with 39,000-char findings made a
 * 117,516-char section. The envelope sheds the content whole into a stub, and
 * get_pipeline_state(format:"action") pages it back by `content_offset`; the
 * host appends the pages and writes the content once.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MAX_RESPONSE_CHARS } from "@prd-gen/orchestration";
import { boundEnvelopeResponse, type EnvelopePayload } from "../bound-envelope-action.js";
import {
  actionSha256, contentEnd, pageLastAction, pageWriteContent, type ActionPage, type ActionPageError,
} from "../page-action-response.js";

// A case that computes much, in this process, waits for nothing outside it: Vitest's default of 5 s cannot end it and
// would only read how fast the host is (docs/design/no-admitted-failure.md).
const NO_CLOCK = { timeout: 0 };

const run_id = "run_write";

function envelopeOf(content: string): EnvelopePayload {
  return {
    run_id,
    current_step: "self_check",
    messages: [],
    action: { kind: "write_file", path: `prd-output/${run_id}/verification-report.md`, content },
    state_summary: {},
  };
}

/** The content the pages give back, appended along next_offset from 0, with every page's measured size. */
function walk(content: string, budget: number): { text: string; sizes: number[]; pages: number } {
  const action = { kind: "write_file" as const, path: "r.md", content };
  let text = "";
  const sizes: number[] = [];
  let offset: number | null = 0;
  let pages = 0;
  while (offset !== null) {
    const page: ActionPage | ActionPageError = pageWriteContent(run_id, action, offset, budget);
    if ("error" in page) throw new Error(page.error);
    const served = page.action as { kind: string; path: string; content: string };
    expect(served).toMatchObject({ kind: "write_file", path: "r.md" });
    expect(page.__page.offset).toBe(offset);
    expect(page.__page.total).toBe(content.length);
    expect(page.__page.count).toBe(served.content.length);
    expect(JSON.stringify(page, null, 2).length).toBe(page.__page.final_chars);
    text += served.content;
    sizes.push(page.__page.final_chars);
    offset = page.__page.next_offset;
    pages += 1;
  }
  return { text, sizes, pages };
}

/** A report of `findings` lines of `detail`, quotes and newlines escaped on the wire. */
function report(findings: number, detail: string): string {
  return ["## Independent Plan Review", "",
    ...Array.from({ length: findings }, (_, i) => `- revision ${i % 3}: needs_attention AC-${i}: "${detail}"`)].join("\n");
}

describe("the envelope of a write_file over budget", () => {
  it("sheds the content whole into a stub that says where to read it, and fits the budget", () => {
    const content = report(3, "d".repeat(39_000));
    expect(JSON.stringify(envelopeOf(content), null, 2).length).toBeGreaterThan(MAX_RESPONSE_CHARS);
    const bounded = boundEnvelopeResponse(envelopeOf(content));
    expect(bounded.__bounded.final_chars).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
    expect(bounded.__bounded.final_chars).toBe(JSON.stringify(bounded, null, 2).length);
    expect(bounded.__bounded.applied).toEqual([
      { field: "action.content", kind: "omitted", reclaimed_chars: JSON.stringify(content).length, next_offset: 0 },
    ]);
    expect(bounded.action).toEqual({
      kind: "write_file",
      path: `prd-output/${run_id}/verification-report.md`,
      content: {
        omitted: true,
        chars: JSON.stringify(content).length,
        hint: 're-fetch via get_pipeline_state(run_id, format:"action", content_offset: 0) — the file\'s content in slices, ' +
          "paged under the response budget: append each page's action.content and follow __page.next_offset as " +
          "content_offset until it is null (restart from 0 if __page.action_sha256 changes), check the SHA-256 of " +
          "the UTF-8 bytes against action.content_sha256, then write the whole content",
      },
    });
  });

  it("keeps a write_file that fits whole, with nothing applied", () => {
    const bounded = boundEnvelopeResponse(envelopeOf(report(3, "short")));
    expect(bounded.__bounded.applied).toEqual([]);
    expect((bounded.action as { content: string }).content).toBe(report(3, "short"));
  });

  it("sheds the content even when the envelope stays over budget without it, the overshoot visible", () => {
    const content = report(3, "d".repeat(39_000));
    const payload = { ...envelopeOf(content), state_summary: { padding: "p".repeat(MAX_RESPONSE_CHARS) } };
    const bounded = boundEnvelopeResponse(payload);
    expect(bounded.__bounded.applied).toEqual([
      { field: "action.content", kind: "omitted", reclaimed_chars: JSON.stringify(content).length, next_offset: 0 },
    ]);
    expect(bounded.__bounded.final_chars).toBe(JSON.stringify(bounded, null, 2).length);
    expect(bounded.__bounded.final_chars).toBeGreaterThan(MAX_RESPONSE_CHARS);
    expect(bounded.__bounded.final_chars).toBeLessThan(bounded.__bounded.original_chars);
    expect((bounded.action as { content: { omitted: boolean } }).content.omitted).toBe(true);
  });

  it("keeps an empty content, which has nothing to shed, as it is even over budget", () => {
    const payload = { ...envelopeOf(""), state_summary: { padding: "p".repeat(MAX_RESPONSE_CHARS) } };
    const bounded = boundEnvelopeResponse(payload);
    expect(bounded.__bounded.applied).toEqual([]);
    expect((bounded.action as { content: string }).content).toBe("");
    expect(bounded.__bounded.final_chars).toBeGreaterThan(MAX_RESPONSE_CHARS);
  });
});

describe("the pages of a write_file content", () => {
  it("give back the report of the Codex scenario exactly, every page within the budget", () => {
    const content = report(3, "d".repeat(39_000));
    const { text, sizes, pages } = walk(content, MAX_RESPONSE_CHARS);
    expect(text).toBe(content);
    expect(pages).toBe(2);
    for (const size of sizes) expect(size).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
  });

  it("give back a content of many small findings full of escaped characters exactly, every page within the budget", NO_CLOCK, () => {
    // Each `"`, `\` and newline doubles on the wire: the page search measures the escaped size, not the length.
    const content = report(20_000, 'a "quoted" \\ path\tand a\nbreak');
    const budget = 20_000;
    const { text, sizes, pages } = walk(content, budget);
    expect(text).toBe(content);
    expect(pages).toBeGreaterThan(content.length / budget);
    for (const size of sizes) expect(size).toBeLessThanOrEqual(budget);
  });

  it("never cut a surrogate pair, so each page of a well-formed content is well-formed text on its own", () => {
    const content = "𝄞".repeat(5_000) + "x" + "🎉".repeat(5_000);
    for (const budget of [1_000, 1_001, 1_002, 1_003, 4_097]) {
      const action = { kind: "write_file" as const, path: "r.md", content };
      let offset: number | null = 0;
      let text = "";
      while (offset !== null) {
        const page = pageWriteContent(run_id, action, offset, budget) as ActionPage;
        const slice = (page.action as { content: string }).content;
        // encodeURIComponent throws on a lone surrogate.
        expect(() => encodeURIComponent(slice)).not.toThrow();
        expect(page.__page.final_chars).toBeLessThanOrEqual(budget);
        text += slice;
        offset = page.__page.next_offset;
      }
      expect(text).toBe(content);
    }
  });

  it("end a slice before a high surrogate it would end on, after one it holds alone, and anywhere else as asked", () => {
    // The first and the last high surrogates, U+10000 and U+10FFFF; the code units just outside them are no high surrogate.
    for (const high of ["\ud800", "\udbff"]) {
      const content = "a" + high + "\udc00" + "b";
      expect(contentEnd(content, 0, 2)).toBe(1);
      expect(contentEnd(content, 1, 1)).toBe(3);
      expect(contentEnd(content, 0, 3)).toBe(3);
    }
    for (const other of ["\ud7ff", "\udc00"]) expect(contentEnd("a" + other + "b", 0, 2)).toBe(2);
    // A high surrogate followed by no low half is lone: the end stays, whatever follows (here another pair).
    for (const next of ["b", "\ud834\udd1e", "\udbff"]) {
      expect(contentEnd("a\ud800" + next, 0, 2)).toBe(2);
      expect(contentEnd("a\ud800" + next, 1, 1)).toBe(2);
    }
    // A lone low surrogate after the end pairs with nothing before it: after a letter, or after another low half.
    expect(contentEnd("ab\udc00", 0, 2)).toBe(2);
    expect(contentEnd("a\udc00\udc01", 0, 2)).toBe(2);
    // The low half just inside and outside its range: 0xDFFF pairs, 0xE000 does not.
    expect(contentEnd("a\ud800\udfff", 0, 2)).toBe(1);
    expect(contentEnd("a\ud800\ue000", 0, 2)).toBe(2);
    // At the end of the content there is no low half left to keep with it.
    expect(contentEnd("ab\ud800", 0, 3)).toBe(3);
    expect(contentEnd("ab\ud800", 2, 1)).toBe(3);
  });

  it("never cut the pair after a lone high surrogate, even when only one code unit fits a page (review of #435)", () => {
    const content = "x\ud800𝄞y";
    const action = { kind: "write_file" as const, path: "r.md", content };
    let offset: number | null = 0;
    const slices: string[] = [];
    while (offset !== null) {
      const page = pageWriteContent(run_id, action, offset, 10) as ActionPage;
      slices.push((page.action as { content: string }).content);
      offset = page.__page.next_offset;
    }
    expect(slices).toEqual(["x", "\ud800", "𝄞", "y"]);
  });

  it("serve a lone high surrogate at the end of the content on its own page rather than lose it", () => {
    const content = "ab\ud800";
    const action = { kind: "write_file" as const, path: "r.md", content };
    const tight = JSON.stringify(pageWriteContent(run_id, { ...action, content: "a" }, 0, MAX_RESPONSE_CHARS), null, 2).length;
    const { text } = walk(content, tight);
    expect(text).toBe(content);
    expect(walk(content, MAX_RESPONSE_CHARS)).toMatchObject({ text: content, pages: 1 });
  });

  it("serve a pair whole, its overshoot visible, when not even the pair fits, and cut the content into its code units and that pair", () => {
    const content = "a🎉b";
    const action = { kind: "write_file" as const, path: "r.md", content };
    // No page fits 10 characters: the search answers its smallest page, one code unit, which is half a pair.
    const second = pageWriteContent(run_id, action, 1, 10) as ActionPage;
    expect((second.action as { content: string }).content).toBe("🎉");
    expect(second.__page).toMatchObject({ offset: 1, count: 2, next_offset: 3 });
    expect(second.__page.final_chars).toBeGreaterThan(second.__page.budget_chars);
    const slices = [0, 1, 3].map((offset) => (pageWriteContent(run_id, action, offset, 10) as ActionPage));
    expect(slices.map((page) => (page.action as { content: string }).content)).toEqual(["a", "🎉", "b"]);
    expect(slices.map((page) => page.__page.next_offset)).toEqual([1, 3, null]);
  });

  it("refuse an offset between the two halves of a pair: no page starts there (review of #435)", () => {
    const action = { kind: "write_file" as const, path: "r.md", content: "a🎉b" };
    expect(pageWriteContent(run_id, action, 2)).toEqual({
      error: "content_offset 2 falls between the two halves of a surrogate pair: no page starts there",
    });
    // A lone low surrogate after a letter is a code unit like any other.
    expect(pageWriteContent(run_id, { ...action, content: "a\udc00b" }, 1)).toMatchObject({ __page: { offset: 1 } });
  });

  it("name on every page the digest of the whole action, which changes with its content or its path", () => {
    const action = { kind: "write_file" as const, path: "r.md", content: report(200, "d".repeat(100)) };
    const digest = actionSha256(action);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    let offset: number | null = 0;
    let pages = 0;
    while (offset !== null) {
      const page = pageWriteContent(run_id, action, offset, 5_000) as ActionPage;
      expect(page.__page.action_sha256).toBe(digest);
      offset = page.__page.next_offset;
      pages += 1;
    }
    expect(pages).toBeGreaterThan(1);
    expect(actionSha256({ ...action, content: action.content + "x" })).not.toBe(digest);
    expect(actionSha256({ ...action, path: "s.md" })).not.toBe(digest);
    expect(actionSha256(undefined)).toBe(createHash("sha256").update("null").digest("hex"));
    const batch = { kind: "spawn_subagents", batch_id: "b", purpose: "judge", invocations: [{ invocation_id: "i", prompt: "p" }] };
    expect(pageLastAction(run_id, batch, { invocation_offset: 0, content_offset: 0 })).toMatchObject({
      __page: { action_sha256: actionSha256(batch) },
    });
  });

  it("answer an empty content with one page at 0, and refuse an offset past the end or not an integer", () => {
    const empty = { kind: "write_file" as const, path: "r.md", content: "" };
    expect(pageWriteContent(run_id, empty, 0)).toMatchObject({ action: empty, __page: { offset: 0, count: 0, total: 0, next_offset: null } });
    expect(pageWriteContent(run_id, empty, 1)).toEqual({ error: "content_offset 1 out of range: the content has 0 UTF-16 code units" });
    const action = { kind: "write_file" as const, path: "r.md", content: "abc" };
    expect(pageWriteContent(run_id, action, 3)).toEqual({ error: "content_offset 3 out of range: the content has 3 UTF-16 code units" });
    expect(pageWriteContent(run_id, action, -1)).toEqual({ error: "content_offset -1 is not a non-negative integer" });
    expect(pageWriteContent(run_id, action, 0.5)).toEqual({ error: "content_offset 0.5 is not a non-negative integer" });
  });
});

describe("the page of the last action", () => {
  const write = { kind: "write_file", path: "r.md", content: "abc" };
  const spawn = { kind: "spawn_subagents", batch_id: "b", invocations: [{ invocation_id: "i", prompt: "p" }] };

  it("pages a write_file by content_offset and any other action by invocation_offset", () => {
    expect(pageLastAction(run_id, write, { invocation_offset: 0, content_offset: 1 })).toMatchObject({
      action: { ...write, content: "bc" }, __page: { offset: 1, total: 3, next_offset: null },
    });
    expect(pageLastAction(run_id, spawn, { invocation_offset: 0, content_offset: 0 })).toMatchObject({
      action: spawn, __page: { offset: 0, count: 1, total: 1, next_offset: null },
    });
  });

  it("pages by invocation_offset what is not a write_file of text: no action, another kind, or a content that is not text", () => {
    for (const action of [null, undefined, "write_file", { kind: "emit_message", content: "abc" }, { kind: "write_file", content: 5 }]) {
      expect(pageLastAction(run_id, action, { invocation_offset: 0, content_offset: 1 })).toEqual({
        error: "content_offset 1 out of range: the last action is not a write_file",
      });
      expect(pageLastAction(run_id, action, { invocation_offset: 0, content_offset: 0 })).toMatchObject({ action, __page: { total: 0 } });
    }
  });

  it("refuses the offset of the other kind of page, which a host sends only while following another action", () => {
    expect(pageLastAction(run_id, write, { invocation_offset: 1, content_offset: 0 })).toEqual({
      error: "invocation_offset 1 out of range: the last action is a write_file, paged by content_offset",
    });
    expect(pageLastAction(run_id, spawn, { invocation_offset: 0, content_offset: 1 })).toEqual({
      error: "content_offset 1 out of range: the last action is not a write_file",
    });
  });
});
