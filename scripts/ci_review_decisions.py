#!/usr/bin/env python3
"""The decisions of the Claude reviews of a pull request, each a function of named facts and of nothing else.

Decision: docs/design/reviews-of-any-size.md.

The scripts that call them find the facts; nothing here asks GitHub or keeps a state. Every fact is a boolean, so each
decision is a finite table: rattle/review_request is proved to print the first three (`ci_review_request.table.tsv`) and
rattle/pull_review the others (`ci_review_decisions.table.tsv`; docs/design/proved-ci-decisions.md). A function here
says what its facts mean. What it answers is said by the table alone.

  admitted      whether a pull request of this author can start a model    (ci_review_budget.py)
  candidate     whether a review can be asked for a pull request           (ci_review_budget.py)
  found         whether the branch of a request has one to review            (ci_review_budget.py)
  admission     whether a request for a review calls the model             (ci_review_budget.py)
  standing      what the result of an earlier review is to a later one     (ci_review_later.py)
  scope         whether a later review starts from the last one            (ci_review_later.py)
  reading       what a later review reads of one file                      (ci_review_later.py)
  seen          whether the lines of one file are recorded as shown        (ci_review_later.py)
  display       what the diff shows of a file git takes for binary         (ci_review_shown.py)
  complete      whether the input is the whole pull request                (ci_review_input.py)
  verdict       what the answers of the sessions say together              (.github/claude-review/publish.py)
  explained     whether the answer about one part names what it blocks on  (.github/claude-review/publish.py)
  resumable     whether the next review may start from this one            (.github/claude-review/publish.py)
  loss_carried  whether the next review is told of a result that is lost   (.github/claude-review/publish.py)
  leaves        whether a run leaves an artifact by which it is found      (ci_review_budget.py)
  attempt       what an attempt of a run is to the reviews after it        (ci_review_budget.py)

A fact about every file, every part or every earlier review is asked with `some`, and one about more than one of them
with `several`, whose steps are the table's too.

Only the standard library.
"""

from __future__ import annotations

import runpy
from pathlib import Path

HERE = Path(__file__).resolve().parent
TABLE = runpy.run_path(str(HERE / "lib/proved_table.py"))["ProvedTable"]
REQUEST = TABLE(HERE / "ci_review_request.table.tsv")
PROVED = TABLE(HERE / "ci_review_decisions.table.tsv")

REVIEW = "review"
NO_PULL = "no pull request"
SPENT = "budget spent"
REVIEWED = "head reviewed"

TAKEN = "taken"
OPEN = "open"
LOST = "lost"

SINCE = "since"
WHOLE = "whole"
READ = "read"
PUSHED = "pushed"

SHOWN = "shown"
NAMED = "named"
CUT = "cut"

NOTHING = "nothing"

APPROVE = "approve"
BLOCK = "block"
NONE = "none"

# Whether something holds of some row of a list, wherever it is, and whether it holds of more than one.
some = PROVED.some
several = REQUEST.several


def admitted(*, trusted: bool, its_app: bool, dependabot: bool) -> bool:
    """Whether the author may start a model by opening a pull request. GitHub says each fact, and no text of the pull
    request does.

    trusted     the owner, a member or a collaborator of the repository
    its_app     the app that opens the pull request asked for with `@claude`
    dependabot  the account of Dependabot, whose low-risk updates merge by rule and the others by the owner's hand
    """
    return REQUEST.holds("admitted", trusted, its_app, dependabot)


def candidate(
    *, is_open: bool, this_head: bool, from_here: bool, into_default: bool, into_here: bool, admitted: bool
) -> bool:
    """Whether a review can be asked for this pull request. One that is no candidate is as if it were not there.

    is_open       it is neither merged nor closed
    this_head     its head is the commit of the request
    from_here     its branch is in this repository, and in no fork
    into_default  it goes to a branch of the name of the default one
    into_here     that branch is in this repository
    admitted      its author is (`admitted`)
    """
    return REQUEST.holds("candidate", is_open, this_head, from_here, into_default, into_here, admitted)


def found(*, some: bool, several: bool, ready: bool) -> bool:
    """Whether the branch of a request has one pull request to review. With two candidates, the review would not know of
    which one it speaks. The pull request of a stranger is none, so it can neither get a review nor take one away.

    some     a pull request of the branch is a `candidate`
    several  more than one is
    ready    one of them is no draft
    """
    return REQUEST.holds("found", some, several, ready)


def admission(*, pull_found: bool, budget_left: bool, asked_again: bool, head_reviewed: bool) -> str:
    """`review` calls the model; every other word says why no model is called.

    pull_found     the branch has one pull request to review (`found`)
    budget_left    fewer reviews were made than the budget allows, the one more of the label included
    asked_again    the pull request has the label that asks for one more review
    head_reviewed  a review of this very head was made
    """
    return PROVED.answer("admission", pull_found, budget_left, asked_again, head_reviewed)


def standing(*, taken_up: bool, readable: bool, loss_told: bool) -> str:
    """What the result of an earlier review is to a later one. `open`: the Blockers it leaves are given to the later
    one. `lost`: nobody knows them, and the later review blocks. `taken`: a review between them has answered for it.

    taken_up   the result of another review says that it was given this one's: it settled each Blocker or kept it open
    readable   the result can be read
    loss_told  a review whose result can be read has said, in a published comment, that this one is lost
    """
    return PROVED.answer("standing", taken_up, readable, loss_told)


def scope(*, result_whole: bool, results_known: bool, pushed_known: bool, pushed_shown: bool, head_moved: bool) -> str:
    """What a review reads: `since`, what the last review has not read (`reading`, for each file), or `whole`, the
    pull request again.

    result_whole   every result that is `open` (`standing`) is of a review that had read the whole pull request, itself
                   or with those before it, and there is one
    results_known  no result is `lost` (`standing`)
    pushed_known   git gives the diff from the commit it read to the head
    pushed_shown   that diff can be shown: no terminal control, and no `cut` (`display`) of a file the pull request
                   does not change any more, whose whole change nobody would be given instead
    head_moved     the head is another commit than the one it read
    """
    return PROVED.answer("scope", result_whole, results_known, pushed_known, pushed_shown, head_moved)


def reading(*, before_shown: bool, same_change: bool, same_base: bool, modified_since: bool, pushed_shown: bool) -> str:
    """What a review that starts from the last one reads of a file the pull request changes: nothing more when it was
    `read`, what was `pushed` after that review, or its `whole` change.

    Every line of the pull request is so read once. Nothing counts as read that no reader was shown: of an image, a
    session is given the name, so when one line of it changes, or its mode, and makes it a script, nobody has read the
    others. What was pushed adds to a change that was read; it says nothing of a side that moved under it, by a merge
    of the base or by one that kept the files of the branch. Nor does it say anything when its lines are not shown, as
    when a script is pushed over an image: git takes the file for binary between the two heads.

    before_shown    the result of the last review records that the lines of its change of this file were shown (`seen`)
    same_change     that change is this very one: the same two versions, under the same two names
    same_base       that change starts from the same version, under the same name
    modified_since  the file is there at both heads, and what was pushed modified it
    pushed_shown    the diff of what was pushed shows its lines: it is neither `named` nor a `cut` (`display`)
    """
    return PROVED.answer("reading", before_shown, same_change, same_base, modified_since, pushed_shown)


def seen(*, given_whole: bool, lines_shown: bool) -> bool:
    """Whether the result of a review records that the lines of a file were shown, by it or by those it started from.

    given_whole  its sessions were given the whole change of the file; a file they were given less of, or nothing, is
                 one whose lines the last review recorded as shown (`reading`)
    lines_shown  the diff of the whole change shows its lines: it is neither `named` nor a `cut` (`display`)
    """
    return PROVED.holds("seen", given_whole, lines_shown)


def loss_carried(*, results_known: bool, loss_said: bool) -> bool:
    """Whether the next review is to block on the earlier ones whose result is lost, since this one told nobody.

    results_known  no earlier review lost its result: the Blockers it left open are known
    loss_said      this review was published, and so said which results are lost and what to do
    """
    return PROVED.holds("loss_carried", results_known, loss_said)


def display(*, known_type: bool, readable: bool, removed: bool) -> str:
    """What the diff shows of a file git takes for binary, which git itself shows nothing of: its lines are `shown`, or
    it is `named` to the sessions, or it is a `cut`, a file nobody read, which blocks.

    known_type  each of its versions is an image or a font, by its first bytes and by its name, in a plain file: what
                the mode makes a program or a link is none, whatever it holds
    readable    its lines, shown as text, hold no terminal control character
    removed     the pull request removes it: the default branch, where the sessions work, has its content
    """
    return PROVED.answer("display", known_type, readable, removed)


def complete(*, lists_agree: bool, files_shown: bool, controls_found: bool) -> bool:
    """Whether the sessions are given the whole pull request.

    lists_agree     the diff and the list of files of GitHub name the same files
    files_shown     no file is a `cut` (`display`)
    controls_found  the pull request holds terminal control characters, and nothing of it is given
    """
    return PROVED.holds("complete", lists_agree, files_shown, controls_found)


def verdict(
    *, input_complete: bool, results_known: bool, all_answered: bool, all_approve: bool, blocker_open: bool
) -> str:
    """The verdict of a review: `none` gives none, and the merge waits for one.

    input_complete  the sessions were given the whole pull request (`complete`)
    results_known   no earlier review lost its result: the Blockers it left open are known
    all_answered    the session of every part, the last time it was started, gave an answer that satisfies the schema
    all_approve     every part was approved
    blocker_open    a Blocker was found, or one of an earlier review is not settled
    """
    return PROVED.answer("verdict", input_complete, results_known, all_answered, all_approve, blocker_open)


def explained(*, approves: bool, names_blocker: bool, earlier_open: bool) -> bool:
    """Whether the answer about one part says all that it holds against it. Asked of each part by itself: a Blocker of
    another part explains nothing here.

    approves       the session approves its part
    names_blocker  it names a Blocker
    earlier_open   it was given an earlier Blocker and did not settle it
    """
    return PROVED.holds("explained", approves, names_blocker, earlier_open)


def resumable(*, input_complete: bool, all_answered: bool, all_explained: bool) -> bool:
    """Whether the next review may start from this one: all was read, and all that was found is in its result.

    input_complete  the sessions were given the whole pull request, themselves or with the reviews before (`complete`)
    all_answered    every part has an answer that satisfies the schema
    all_explained   every part says all that it holds against it (`explained`)
    """
    return PROVED.holds("resumable", input_complete, all_answered, all_explained)


def leaves(*, looked_for: bool, left_before: bool) -> bool:
    """Whether a run leaves an artifact of a name, by which the next reader finds it.

    looked_for   the run is to be found by this name: that of the request it answers, or that of the pull request it
                 goes on to review
    left_before  an earlier attempt of the run left it: an upload in its place takes it away first, and nothing would
                 name the run if it then failed
    """
    return PROVED.holds("leaves", looked_for, left_before)


def attempt(*, answered_now: bool, every_part: bool) -> str:
    """What an attempt of a run is to the reviews after it. `review`: it counts in the budget, and its result is read.
    `in part`: a part has no answer, so it is no review and nothing counts, but what the others found is in its result,
    which is read. `nothing`: it gave no answer.

    answered_now  the answer of a session that ran in this attempt was heard
    every_part    the session of every part handed its answer over and ended well, in this attempt or in one before it
    """
    return PROVED.answer("attempt", answered_now, every_part)
