/**
 * How the room of one model action is divided among the sections it embeds:
 * the arithmetic of section-share.ts, which measures the actions and says
 * which texts each embeds. Every count is in reviewChars.
 */

/** One model action that embeds the document or a part of it. */
export interface Reader {
  /** What the action leaves the sections it embeds, when it repeats none. */
  readonly room: number;
  /** Whether it embeds, once, the section at each place of the plan. */
  readonly embeds: readonly boolean[];
  /** How many times it may repeat the section at each place, for one section at most: a claim judged, or the text a revision starts from. */
  readonly repeats: readonly number[];
  /** What it takes, as measured, to repeat the costliest section already written; no cost at all (-Infinity) for a judge without a claim to read, who is not asked. */
  readonly repeated: number;
  /** The even shares it keeps for what a revision may add. */
  readonly kept: number;
}

/** The size of each section, in plan order: undefined while it is still to be drafted. */
export type Sizes = ReadonlyArray<number | undefined>;

/** What `reader` leaves beside the sections written, with an even share kept for each text still to come: in all, and beside the section it repeats. */
function left({ room, embeds, repeats, repeated, kept }: Reader, sizes: Sizes): { total: number; besideRepeated: number } {
  // The drafter that revises the first section reads no other and keeps nothing: it needs no share.
  const even = Math.max(0, Math.floor(room / Math.max(1, embeds.filter(Boolean).length + Math.max(...repeats) + kept)));
  const total = room - kept * even - embeds.reduce((sum, embedded, at) => sum + (embedded ? sizes[at] ?? even : 0), 0);
  // The section it repeats is one already written, or one still to draft, at its even share.
  const toCome = repeats.flatMap((times, at) => sizes[at] === undefined ? [times * even] : []);
  return { total, besideRepeated: total - Math.max(repeated, ...toCome) };
}

/** Whether `reader` holds the text of the section at `at`. */
export const reads = ({ embeds, repeats }: Reader, at: number): boolean => embeds[at]! || repeats[at]! > 0;

/** The size the section at `at`, which `reader` reads, may take: `sizes` counts it as empty. */
export function roomOf(reader: Reader, sizes: Sizes, at: number): number {
  const { total, besideRepeated } = left(reader, sizes);
  return Math.min(besideRepeated, Math.floor(total / (Number(reader.embeds[at]) + reader.repeats[at]!)));
}

/** By how many characters `sizes` exceed what `reader` leaves them: 0 when they fit. */
export const excess = (reader: Reader, sizes: Sizes): number => Math.max(0, -left(reader, sizes).besideRepeated);

/**
 * How many characters the section at `at` must lose for `sizes` to fit what
 * `reader`, which reads it, leaves them. One that embeds it is relieved of
 * each character once; one that only repeats it, of what each costs it (a
 * section without one costs nothing: what is over is then not its own).
 */
export function overrunOf(reader: Reader, sizes: Sizes, at: number): number {
  const over = excess(reader, sizes);
  return reader.embeds[at] || reader.repeated === 0 ? over : Math.ceil(over * sizes[at]! / reader.repeated);
}
