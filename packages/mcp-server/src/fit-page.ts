/**
 * Page fitting under a response budget, shared by every paged response: the
 * search is stated here once, on sizes alone, so that a pager only says how
 * large a page of `count` items is. Where the search goes on, where a page
 * may start and whether one follows is decided in orchestration
 * (decisions/reply-pages.ts).
 */
import { searchOn } from "@prd-gen/orchestration";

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
 * What is measured next is about twice what fits, until the middle is
 * nearer: no page is measured of more than twice the items it ends up with,
 * and one (halving from the start would measure half of what remains first).
 * `proofs/Fitting.antt` of rattle/reply_pages proves the postcondition for
 * any sizes, and that this choice always lies between the two bounds.
 */
export function largestFittingCount(
  sizeOf: (count: number) => number,
  remaining: number,
  budgetChars: number,
): number {
  // The longest count that is known to fit, or the one item a page holds in any case; the shortest that is known not to.
  let fit = Math.min(1, remaining);
  let over = remaining + 1;
  for (;;) {
    const between = fit + 1 < over;
    const middle = Math.min(2 * fit + 1, Math.floor((fit + over) / 2));
    switch (searchOn({ between, fits: between && sizeOf(middle) <= budgetChars })) {
      case "found": return fit;
      case "longer": fit = middle; break;
      case "shorter": over = middle; break;
    }
  }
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
