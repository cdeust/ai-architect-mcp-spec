/**
 * Page fitting under a response budget, shared by every paged response: the
 * search is stated here once, on sizes alone, so that a pager only says how
 * large a page of `count` items is. Where a page may start and whether one
 * follows is decided in orchestration (decisions/reply-pages.ts).
 */

/**
 * precondition:  `zeroChars` is the serialized size of a response whose
 *                self-measuring field (`__page.final_chars`) holds 0, an
 *                integer >= 1.
 * postcondition: the size `s` of that response once the field holds `s`
 *                itself: `s = zeroChars - 1 + digits(s)`, since replacing the
 *                one-character `0` by `s` changes nothing but that number's
 *                digits. The smallest such `s` is returned; one exists
 *                because `zeroChars - 1 + d` has at most `d` digits as soon
 *                as `d` reaches the digit count of `zeroChars`, plus one.
 */
export function selfMeasuredChars(zeroChars: number): number {
  for (let digits = 1; ; digits++) {
    const size = zeroChars - 1 + digits;
    if (String(size).length === digits) return size;
  }
}

/**
 * precondition:  `remaining >= 0`; `sizeOf(n)` is the serialized size of the
 *                page holding the next `n` items, for 1 <= n <= remaining,
 *                and does not decrease when `n` grows.
 * postcondition: 0 when nothing remains; else the largest `n` with
 *                `sizeOf(n) <= budgetChars`, or 1 when even one item does
 *                not fit: a page holds one item as soon as there is one, so
 *                that a walk along `next_offset` makes progress.
 *
 * The largest fitting count is bracketed by doubling from 1, then found by
 * binary search inside the bracket, so no probe measures more than about
 * twice a page (a binary search over the whole remainder would measure half
 * of it first).
 */
export function largestFittingCount(
  sizeOf: (count: number) => number,
  remaining: number,
  budgetChars: number,
): number {
  let fit = Math.min(1, remaining);
  let over = remaining + 1;
  for (let probe = 2; probe <= remaining; probe *= 2) {
    if (sizeOf(probe) > budgetChars) {
      over = probe;
      break;
    }
    fit = probe;
  }
  let lo = fit + 1;
  let hi = over - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (sizeOf(mid) <= budgetChars) {
      fit = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return fit;
}

/**
 * precondition:  `build(n)` is the page holding the next `n` items, and its
 *                size grows with `n`.
 * postcondition: the page of largestFittingCount: the empty one when nothing
 *                remains, else the longest that fits, of one item at least.
 */
export function largestFittingPage<Page extends { readonly __page: { readonly final_chars: number } }>(
  build: (count: number) => Page,
  remaining: number,
  budgetChars: number,
): Page {
  return build(largestFittingCount((count) => build(count).__page.final_chars, remaining, budgetChars));
}
