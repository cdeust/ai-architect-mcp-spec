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
 * input decides the size of the work. `a_loop_ends` of rattle/asked_again
 * proves it for any rounds and any `same`, and what follows a round is read
 * from the table which that program prints (decisions/asked-again.ts).
 */
import { afterRound, some, type AfterRound } from "./decisions/asked-again.js";

/** Whether the findings of a round are sent for repair, from what follows it. */
const isSent = (next: AfterRound): boolean => next === "fewer" || next === "charged";

/**
 * Whether the findings of each of `rounds` are sent for repair after the
 * rounds before it, each compared once with those: a reader that asks of
 * every round does not replay the whole loop for each of them.
 *
 * precondition:  `rounds` holds every round of the loop, oldest first.
 * postcondition: for each round, false without findings; true for a first
 *                round with some; otherwise as the module's rule says, `same`
 *                telling whether two findings are one that came back. The
 *                answer for a round is right when each round before it was
 *                sent for repair.
 */
export function sentRounds<T>(rounds: readonly (readonly T[])[], statements: number,
  same: (earlier: T, later: T) => boolean = Object.is): boolean[] {
  let charged = 0;
  return rounds.map((round, at) => {
    const before = rounds.slice(0, at);
    const next = afterRound({
      nothingOpen: round.length === 0,
      fewer: !some(before, (earlier) => earlier.length <= round.length),
      allowanceLeft: charged < statements,
      bringsNew: some(round, (finding) => !before.some((earlier) => earlier.some((known) => same(known, finding)))),
    });
    if (next === "charged") charged += 1;
    return isSent(next);
  });
}

/** Whether the findings of the last of `rounds`, one at least, are sent for repair (sentRounds). */
export function bringsProgress<T>(rounds: readonly (readonly T[])[], statements: number,
  same?: (earlier: T, later: T) => boolean): boolean {
  return sentRounds(rounds, statements, same).at(-1) === true;
}
