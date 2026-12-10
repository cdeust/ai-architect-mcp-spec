import { test } from "node:test";
import assert from "node:assert/strict";
import { computeBackoffDelayMs, BASE_DELAY_MS, MAX_DELAY_MS, MIN_INTERVAL_MS } from "../lib/backoff.mjs";

test("MIN_INTERVAL_MS: mistral floor respects the task's ~2 req/min constraint (>= 30s between requests)", () => {
  assert.equal(MIN_INTERVAL_MS.mistral, 30_000);
  assert.equal(MIN_INTERVAL_MS.gemini, 0);
  assert.equal(MIN_INTERVAL_MS.custom, 0);
});

test("computeBackoffDelayMs: honors an integer-seconds Retry-After header exactly", () => {
  assert.equal(computeBackoffDelayMs(1, "5"), 5000);
  assert.equal(computeBackoffDelayMs(3, "0"), 0);
});

// The clock is the unit's seam: the case read the host's clock twice and allowed 2 s of jitter between the reads.
test("computeBackoffDelayMs: honors an HTTP-date Retry-After header", () => {
  const now = Date.parse("Thu, 10 Dec 2026 12:00:00 GMT");
  assert.equal(computeBackoffDelayMs(1, "Thu, 10 Dec 2026 12:00:10 GMT", () => now), 10_000);
  // A date already past waits for nothing.
  assert.equal(computeBackoffDelayMs(1, "Thu, 10 Dec 2026 11:59:50 GMT", () => now), 0);
});

test("computeBackoffDelayMs: measures an HTTP-date against the host's clock by default", () => {
  const before = Date.now();
  const delay = computeBackoffDelayMs(1, new Date(before + 60_000).toUTCString());
  // toUTCString keeps whole seconds: the date is up to 1 s before before + 60 s, and the default clock reads it later.
  assert.ok(delay <= 60_000 && delay > 0, `got ${delay}`);
});

test("computeBackoffDelayMs: falls back to exponential schedule when Retry-After is absent", () => {
  assert.equal(computeBackoffDelayMs(1, undefined), BASE_DELAY_MS);
  assert.equal(computeBackoffDelayMs(2, undefined), BASE_DELAY_MS * 2);
  assert.equal(computeBackoffDelayMs(3, undefined), BASE_DELAY_MS * 4);
});

test("computeBackoffDelayMs: caps the exponential schedule at MAX_DELAY_MS", () => {
  assert.equal(computeBackoffDelayMs(10, undefined), MAX_DELAY_MS);
});

test("computeBackoffDelayMs: falls back to exponential when Retry-After is unparseable garbage", () => {
  const delay = computeBackoffDelayMs(1, "not-a-valid-header");
  assert.equal(delay, BASE_DELAY_MS);
});
