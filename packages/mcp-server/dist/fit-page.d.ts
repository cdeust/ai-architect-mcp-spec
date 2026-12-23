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
export declare function selfMeasuredChars(zeroChars: number): number;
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
export declare function largestFittingCount(sizeOf: (count: number) => number, remaining: number, budgetChars: number): number;
/**
 * precondition:  `build(n)` is the page holding the next `n` items, and its
 *                size grows with `n`.
 * postcondition: the page of largestFittingCount: the empty one when nothing
 *                remains, else the longest that fits, of one item at least.
 */
export declare function largestFittingPage<Page extends {
    readonly __page: {
        readonly final_chars: number;
    };
}>(build: (count: number) => Page, remaining: number, budgetChars: number): Page;
//# sourceMappingURL=fit-page.d.ts.map