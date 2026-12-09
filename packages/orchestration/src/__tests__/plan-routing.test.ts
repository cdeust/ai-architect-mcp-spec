/**
 * withReceipts: the ledger keeps one entry per invocation and receipt, and
 * an entry carries the digest of its reply only when the reply is JSON.
 * An entry of the same invocation under another provider, model or session,
 * and an entry of another invocation under the same receipt, are kept.
 * replyDigest: the digest of the canonical form the recursive writer gave,
 * byte for byte, at any depth of nesting.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { newPipelineState, type ActionResult, type PipelineState } from "../index.js";
import { boundReply, replyDigest, undigestedReceipt, withReceipts } from "../plan-routing.js";
import { type PlanReceipt } from "../types/plan-review.js";
import { MODEL_REPLY_MAX_CHARS } from "../types/state/bounded-io.js";

type BatchResult = Extract<ActionResult, { kind: "subagent_batch_result" }>;

const receipt: PlanReceipt = { provider: "anthropic", model: "claude-opus-5-5", session_id: "session-a" };
const base = newPipelineState({ run_id: "run_routing", feature_description: "routing", skip_preflight: true });

function answered(invocation_id: string, raw_text?: string): BatchResult {
  return {
    kind: "subagent_batch_result", batch_id: invocation_id,
    responses: [{ invocation_id, ...raw_text === undefined ? {} : { raw_text } }],
  } as BatchResult;
}

function withLedger(entries: PipelineState["model_receipts"]): PipelineState {
  return { ...base, model_receipts: entries };
}

describe("withReceipts", () => {
  it("records the digest of a JSON reply, and the digest of no value for a reply without text, empty or not JSON", () => {
    const json = withReceipts(base, new Map([["inv", receipt]]), answered("inv", '{"b":1,"a":2}'));
    expect(json.model_receipts).toStrictEqual([{ invocation_id: "inv", ...receipt, reply_sha256: replyDigest({ a: 2, b: 1 }) }]);
    const unread = [undefined, "", "not json", "not json either"].map(raw_text => {
      const out = withReceipts(base, new Map([["inv", receipt]]), answered("inv", raw_text));
      expect(out.model_receipts).toStrictEqual([{ invocation_id: "inv", ...receipt, reply_sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
      // No value binds to it: not the text as a JSON string, nor what an absent reply reads as.
      for (const value of [raw_text ?? "", raw_text ?? null, "unread reply\n" + (raw_text ?? "")]) {
        expect(boundReply(out, "inv", receipt, value)).toBeUndefined();
      }
      // An entry this version wrote is never read as one written before digests.
      expect(undigestedReceipt(out, "inv", receipt)).toBeUndefined();
      return out.model_receipts![0]!.reply_sha256;
    });
    // An absent text and an empty one are the same reply; any other text has its own digest.
    expect(unread[0]).toBe(unread[1]);
    expect(new Set(unread).size).toBe(3);
  });

  it("reads as written before digests only the sole entry of an invocation that carries none, on its route", () => {
    const before = withLedger([{ invocation_id: "inv", ...receipt }]);
    expect(undigestedReceipt(before, "inv", receipt)).toStrictEqual(receipt);
    expect(undigestedReceipt(before, "inv", { ...receipt, model: "another-model" })).toBeUndefined();
    expect(undigestedReceipt(before, "other", receipt)).toBeUndefined();
    expect(undigestedReceipt(withLedger([{ invocation_id: "inv", ...receipt }, { invocation_id: "inv", ...receipt, session_id: "later" }]),
      "inv", receipt)).toBeUndefined();
    expect(undigestedReceipt(withLedger([{ invocation_id: "inv", ...receipt, reply_sha256: replyDigest(1) }]), "inv", receipt)).toBeUndefined();
  });

  it("gives each invocation of a batch the digest of its own reply, whatever the order of the replies", () => {
    const result = {
      kind: "subagent_batch_result", batch_id: "batch",
      responses: [{ invocation_id: "second", raw_text: "2" }, { invocation_id: "first", raw_text: "1" }],
    } as BatchResult;
    const out = withReceipts(base, new Map([["first", receipt], ["second", receipt]]), result);
    expect(out.model_receipts).toStrictEqual([
      { invocation_id: "first", ...receipt, reply_sha256: replyDigest(1) },
      { invocation_id: "second", ...receipt, reply_sha256: replyDigest(2) },
    ]);
  });

  it("replaces the entry of the same invocation under the same receipt, and moves it to the end", () => {
    const state = withLedger([{ invocation_id: "inv", ...receipt }, { invocation_id: "other", ...receipt }]);
    const out = withReceipts(state, new Map([["inv", receipt]]), answered("inv", "1"));
    expect(out.model_receipts).toStrictEqual([
      { invocation_id: "other", ...receipt },
      { invocation_id: "inv", ...receipt, reply_sha256: replyDigest(1) },
    ]);
  });

  it.each([
    ["another invocation", { invocation_id: "other", ...receipt }],
    ["another provider", { invocation_id: "inv", ...receipt, provider: "openai" }],
    ["another model", { invocation_id: "inv", ...receipt, model: "claude-sonnet-5" }],
    ["another session", { invocation_id: "inv", ...receipt, session_id: "session-b" }],
  ])("keeps an entry of %s", (_, kept) => {
    const out = withReceipts(withLedger([kept]), new Map([["inv", receipt]]), answered("inv", "1"));
    expect(out.model_receipts).toStrictEqual([kept, { invocation_id: "inv", ...receipt, reply_sha256: replyDigest(1) }]);
  });
});

/** The canonical form as the recursive writer built it before #435: the oracle the stack-based writer must match byte for byte. */
function recursiveCanonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(recursiveCanonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${recursiveCanonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function recursiveDigest(value: unknown): string {
  return createHash("sha256").update(recursiveCanonicalJson(value)).digest("hex");
}

/** A deterministic generator (mulberry32), so a failing value is the same on every run. */
function generator(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KEYS = ["a", "b", "B", "é", "\u00e9", "z", "\ud83d\ude00", "10", "9", "", "\"q\"", "line\nbreak", "\u0000"];
const LEAVES: unknown[] = [0, -0, 1, -1.5, 1e21, 2 ** 53, null, true, false, "", "x", "é", "\ud83d\ude00", "\"\\/\b\f\n\r\t", "\u0001", "\ud800"];

function randomValue(next: () => number, depth: number): unknown {
  const roll = next();
  if (depth === 0 || roll < 0.4) return LEAVES[Math.floor(next() * LEAVES.length)];
  const size = Math.floor(next() * 4);
  if (roll < 0.7) return Array.from({ length: size }, () => randomValue(next, depth - 1));
  const out: Record<string, unknown> = {};
  for (let i = 0; i < size; i += 1) out[KEYS[Math.floor(next() * KEYS.length)]!] = randomValue(next, depth - 1);
  return out;
}

describe("replyDigest", () => {
  it("gives the digest of the recursive canonical form on 5,000 generated JSON values", () => {
    const next = generator(435);
    for (let n = 0; n < 5000; n += 1) {
      const value = randomValue(next, 5);
      expect(replyDigest(value), JSON.stringify(value)).toBe(recursiveDigest(value));
    }
  });

  it("gives the recursive form for the edge values: empty containers, -0, escapes, keys sorted by UTF-16 code unit", () => {
    const values: unknown[] = [
      0, -0, "x", null, true, [], {}, [[]], [{}], { a: [] }, { a: {} }, [1, [2, [3, {}]]],
      { "\ud83d\ude00": 1, "\uffff": 2, "é": 3, Z: 4, a: 5, "": 6 },
      { b: [3, 2, 1], a: { d: [1, { f: "x", e: null }], c: 2 } },
    ];
    for (const value of values) expect(replyDigest(value), JSON.stringify(value)).toBe(recursiveDigest(value));
  });

  it("writes a value JSON.stringify does not write as the recursive form did: empty in an array, `undefined` in an object", () => {
    const fn = () => 1;
    const values: unknown[] = [
      [undefined], [1, undefined, 2], [undefined, undefined], [fn], { a: undefined }, { a: undefined, b: 1 }, { a: fn },
      [{ a: undefined }, [undefined]],
      // Holes: not JSON, but an in-memory value the recursive writer wrote as empty text.
      [, 1], [1, , 2],
    ];
    for (const value of values) expect(replyDigest(value)).toBe(recursiveDigest(value));
    expect(replyDigest([1, undefined])).toBe(createHash("sha256").update("[1,]").digest("hex"));
    expect(replyDigest({ a: undefined })).toBe(createHash("sha256").update('{"a":undefined}').digest("hex"));
  });

  it("writes a reply nested 100,000 deep without exhausting the call stack", () => {
    let deep: unknown = 0;
    for (let i = 0; i < 100_000; i += 1) deep = i % 2 === 0 ? [deep] : { k: deep };
    const expected = createHash("sha256").update(`${'{"k":['.repeat(50_000)}0${"]}".repeat(50_000)}`).digest("hex");
    expect(replyDigest(deep)).toBe(expected);
  });
});

describe("replyDigest on a value JSON has not", () => {
  it("refuses a container inside itself with a TypeError, at any depth", () => {
    const self: Record<string, unknown> = { a: 1 };
    self.self = self;
    const inner: unknown[] = [];
    const outer = { list: [0, { inner }] };
    inner.push(outer);
    for (const cyclic of [self, outer, [outer]]) expect(() => replyDigest(cyclic)).toThrow(new TypeError("A cyclic value has no canonical JSON form"));
  });

  it("writes a container met twice but never inside itself as the recursive writer did", () => {
    const shared = { k: [1, 2] };
    const value = { a: shared, b: [shared, shared], c: { d: shared } };
    expect(replyDigest(value)).toBe(recursiveDigest(value));
  });
});

describe("withReceipts on a reply longer than a Plan reply", () => {
  it("records the digest of a reply of MODEL_REPLY_MAX_CHARS, and the digest of no value for a longer one, which parseReply never reads", () => {
    const fits = JSON.stringify("a".repeat(MODEL_REPLY_MAX_CHARS - 2));
    expect(fits).toHaveLength(MODEL_REPLY_MAX_CHARS);
    const kept = withReceipts(base, new Map([["inv", receipt]]), answered("inv", fits));
    expect(kept.model_receipts).toStrictEqual([{ invocation_id: "inv", ...receipt, reply_sha256: replyDigest(JSON.parse(fits)) }]);
    const longer = withReceipts(base, new Map([["inv", receipt]]), answered("inv", `${fits} `));
    // The longer reply is never parsed: its entry carries the digest of no value, not the one of the value it would read as.
    expect(longer.model_receipts).toStrictEqual([{ invocation_id: "inv", ...receipt, reply_sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
    expect(boundReply(longer, "inv", receipt, JSON.parse(fits))).toBeUndefined();
    // Nor does a longer reply already in canonical form bind to its value: the hashed text is the one of no value.
    const canonical = JSON.stringify("a".repeat(MODEL_REPLY_MAX_CHARS - 1));
    const unread = withReceipts(base, new Map([["inv", receipt]]), answered("inv", canonical));
    expect(unread.model_receipts![0]!.reply_sha256).not.toBe(replyDigest(JSON.parse(canonical)));
    expect(boundReply(unread, "inv", receipt, JSON.parse(canonical))).toBeUndefined();
  });
});

describe("withReceipts on a deeply nested reply", () => {
  it("records the digest of a JSON reply nested 5,000 deep, where the recursive writer threw", () => {
    const raw_text = `${"[".repeat(5000)}${"]".repeat(5000)}`;
    let value: unknown = [];
    for (let i = 1; i < 5000; i += 1) value = [value];
    const out = withReceipts(base, new Map([["inv", receipt]]), answered("inv", raw_text));
    expect(out.model_receipts).toStrictEqual([{ invocation_id: "inv", ...receipt, reply_sha256: replyDigest(value) }]);
    expect(replyDigest(value)).toBe(createHash("sha256").update(raw_text).digest("hex"));
  });
});
