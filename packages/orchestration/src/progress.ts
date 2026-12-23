/**
 * When a repair loop asks for one more repair: while the last review brings
 * progress, never until a round number somebody chose.
 *
 * A round is what one review left open. The last round is progress when it
 * leaves fewer findings open than every round before it, or when it holds a
 * finding no round before it held (the reviewer found something else, so the
 * drafter has something new to repair). A finding that comes back after its
 * repair, with nothing new beside it, is not progress: asking the same
 * drafter for the same repair again only spends model calls.
 *
 * Termination: `statements` is the size of what is reviewed, fixed when the
 * loop starts (the criteria of a Define, the statements a review read, the
 * rules a section is held to). Each repair after the first either lowers the
 * smallest number of findings left open, which happens at most as often as
 * the first round has findings, or is charged to one statement, which happens
 * at most `statements` times. So a loop asks for at most
 * 1 + (findings of the first round) + `statements` repairs: the size of the
 * input decides the size of the work.
 */

/** Whether round `at` leaves fewer findings open than every round before it. */
const fewerOpen = <T>(rounds: readonly (readonly T[])[], at: number): boolean =>
  rounds.slice(0, at).every((earlier) => rounds[at]!.length < earlier.length);

/**
 * Whether the findings of the last of `rounds` are sent for repair.
 *
 * precondition:  `rounds` holds every round of the loop, one at least, oldest
 *                first, and each round before the last was sent for repair.
 * postcondition: false for a last round without findings; true for a first
 *                round with some; otherwise as the module's rule says, `same`
 *                telling whether two findings are one that came back.
 */
export function bringsProgress<T>(rounds: readonly (readonly T[])[], statements: number,
  same: (earlier: T, later: T) => boolean = Object.is): boolean {
  const last = rounds.length - 1;
  if (rounds[last]!.length === 0) return false;
  // Array.prototype.every is true of no element: a first round is always fewer than none.
  if (fewerOpen(rounds, last)) return true;
  const sent = rounds.slice(0, last);
  const charged = sent.filter((_, at) => !fewerOpen(rounds, at)).length;
  return charged < statements && rounds[last]!.some((finding) => !sent.flat().some((earlier) => same(earlier, finding)));
}
