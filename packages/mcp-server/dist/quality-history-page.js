import { MAX_RESPONSE_CHARS } from "@prd-gen/orchestration";
import { largestFittingCount, selfMeasuredChars } from "./fit-page.js";
import { isAnotherPage } from "./reply-pages.js";
/** The shortest record there is, so that a page never reads more rows than it can show. */
const SHORTEST_RECORD = JSON.stringify({
    id: 0, prdId: "", prdContext: "", rulesChecked: 0, rulesPassed: 0, criticalViolations: 0, totalScore: 0, auditFlagsRaised: 0,
}).length;
/**
 * precondition:  `limit` >= 1; `before` is the `next_before` of the page
 *                before, absent for the first one.
 * postcondition: the text of `{ records, __page }`: the newest scores first,
 *                `limit` at most and as many as the response holds.
 *                `__page.total` counts the whole history, and `next_before`
 *                is null on the last page. Following it reads every score
 *                once, whatever is recorded meanwhile.
 */
export function qualityHistoryPage(repo, { limit, before }) {
    const rows = repo.getQualityHistory(Math.min(limit, Math.ceil(MAX_RESPONSE_CHARS / SHORTEST_RECORD)), before);
    const total = repo.qualityScoreCount();
    const page = (count) => {
        const records = rows.slice(0, count);
        const last = records.at(-1)?.id;
        const more = isAnotherPage({ holdsItems: count > 0, moreLeft: repo.getQualityHistory(1, last).length > 0 });
        const text = (final_chars) => JSON.stringify({
            records,
            __page: { count: records.length, total, next_before: more ? last : null, final_chars, budget_chars: MAX_RESPONSE_CHARS },
        });
        return text(selfMeasuredChars(text(0).length));
    };
    return page(largestFittingCount((count) => page(count).length, rows.length, MAX_RESPONSE_CHARS));
}
//# sourceMappingURL=quality-history-page.js.map