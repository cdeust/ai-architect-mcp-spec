/**
 * How the room of one model action is divided among the sections it embeds:
 * the arithmetic of section-share.ts, which measures the actions and says
 * which texts each embeds. Every count is in reviewChars.
 */

/** One model action that embeds the document or a part of it. */
export interface Reader {
  /** What the action leaves the sections it embeds, beside an empty claim for a judge. */
  readonly room: number;
  /** How many times it embeds the section at each place of the plan. */
  readonly embeds: readonly number[];
  /** How many times more it may repeat one section: a judged claim's text and its evidence. */
  readonly repeats: 0 | 2;
  /** What it leaves the document beside the costliest claim already written: no bound while a judge has none to read. */
  readonly beside: number;
  /** The even shares it keeps for what a revision may add. */
  readonly kept: number;
}

/** The size of each section, in plan order: undefined while it is still to be drafted. */
export type Sizes = ReadonlyArray<number | undefined>;

const sum = (counts: readonly number[]): number => counts.reduce((total, count) => total + count, 0);

/** What `reader` leaves beside the sections written, with an even share kept for each text still to come: in all, and beside its costliest claim. */
function left({ room, embeds, repeats, beside, kept }: Reader, sizes: Sizes): { total: number; besideClaims: number } {
  // The drafter that revises the first section embeds no other and keeps nothing: it needs no share.
  const even = Math.max(0, Math.floor(room / Math.max(1, sum(embeds) + repeats + kept)));
  const total = room - kept * even - sum(embeds.map((times, at) => times * (sizes[at] ?? even)));
  // The costliest claim is one already written, or that of a section still to draft: twice its even share. Without either no judge is asked.
  const claims = Math.max(room - beside, sizes.includes(undefined) ? repeats * even : -Infinity);
  return { total, besideClaims: total - claims };
}

/** The size the section at `at`, which `reader` embeds, may take: `sizes` counts it as empty. */
export function roomOf(reader: Reader, sizes: Sizes, at: number): number {
  const { total, besideClaims } = left(reader, sizes);
  return Math.min(besideClaims, Math.floor(total / (reader.embeds[at]! + reader.repeats)));
}

/** By how many characters `sizes` exceed what `reader` leaves them: 0 when they fit. */
export const excess = (reader: Reader, sizes: Sizes): number => Math.max(0, -left(reader, sizes).besideClaims);
