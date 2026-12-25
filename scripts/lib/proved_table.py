"""How the Python of the CI reads a decision that a program of rattle/ proves.

A program prints its table and scripts/ci-rattle.sh holds the committed file to it, byte for
byte (docs/design/proved-ci-decisions.md). The rule is in the program and nowhere else: a
caller gives the facts, and a question that the table does not answer is an error.
"""

from collections.abc import Callable, Iterable, Sequence
from pathlib import Path
from typing import Any

Fact = bool | Callable[[], bool]
CELLS = {False: "0", True: "1"}
# What a stage of a decision answers when it leaves it to the one after it.
NEXT = "next"


class ProvedTable:
    def __init__(self, path: Path) -> None:
        # The rows of each section, as cells and answer. The names of its columns are not cells.
        self.sections: dict[str, list[tuple[str, str]]] = {}
        for line in path.read_text(encoding="utf-8").splitlines():
            section, *cells, answer = line.split("\t")
            if set(cells) <= set(CELLS.values()):
                self.sections.setdefault(section, []).append(("".join(cells), answer))

    def _answers(self, section: str, width: int) -> dict[str, str]:
        """The answer to each combination of `width` facts, by its cells."""
        rows = self.sections.get(section, [])
        answers = {cells: answer for cells, answer in rows if len(cells) == width}
        if not len(answers) == len(rows) == 2**width:
            raise LookupError(f"the proved table does not answer {section!r} of {width} facts")
        return answers

    def answer(self, section: str, *facts: Fact) -> str:
        """What the table says of `facts`, one for each column of `section`, in their order.

        A fact that costs a request is a function: it is called only when the answer still depends
        on it, that is when some combination of the facts after it makes a difference."""
        answers = self._answers(section, len(facts))
        for fact in facts:
            sides = {
                side: {cells[1:]: answer for cells, answer in answers.items() if cells[0] == side}
                for side in CELLS.values()
            }
            if callable(fact):
                fact = sides["0"] != sides["1"] and fact()
            answers = sides[CELLS[fact]]
        return answers[""]

    def decide(self, *stages: "tuple[str, *tuple[Fact, ...]]") -> str:
        """What the stages of one decision say, each a section with its facts: the answer of the first that does not
        leave it to the one after it (`read_on` of rattle/decision_table). No fact of a later stage is asked."""
        for section, *facts in stages:
            answer = self.answer(section, *facts)
            if answer != NEXT:
                return answer
        raise LookupError(f"no stage of the proved table decides: {', '.join(section for section, *_ in stages)}")

    def holds(self, section: str, *facts: Fact) -> bool:
        return self.answer(section, *facts) == "1"

    def some(self, rows: Iterable[Any], counts: Callable[[Any], bool]) -> bool:
        """Whether a row counts, wherever it is: the steps of the search are the table's (rattle/row_search).
        Once one counts, the table asks nothing of the rows after it."""
        held = False
        for row in rows:
            held = self.holds("held", held, lambda one=row: counts(one))
        return held

    def several(self, rows: Sequence[Any], counts: Callable[[Any], bool]) -> bool:
        """Whether more than one row counts: one does, and so does one of those after the first that does
        (`several` of rattle/review_request)."""
        for place, row in enumerate(rows):
            if self.some([row], counts):
                return self.some(rows[place + 1 :], counts)
        return False
