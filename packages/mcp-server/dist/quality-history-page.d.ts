/** One page of the quality history: as many of the newest scores as one MCP response holds, and where the next page starts. */
import type { EvidenceRepository } from "@prd-gen/core";
/**
 * precondition:  `limit` >= 1; `before` is the `next_before` of the page
 *                before, absent for the first one.
 * postcondition: the text of `{ records, __page }`: the newest scores first,
 *                `limit` at most and as many as the response holds.
 *                `__page.total` counts the whole history, and `next_before`
 *                is null on the last page. Following it reads every score
 *                once, whatever is recorded meanwhile.
 */
export declare function qualityHistoryPage(repo: Pick<EvidenceRepository, "getQualityHistory" | "qualityScoreCount">, { limit, before }: {
    readonly limit: number;
    readonly before?: number;
}): string;
//# sourceMappingURL=quality-history-page.d.ts.map