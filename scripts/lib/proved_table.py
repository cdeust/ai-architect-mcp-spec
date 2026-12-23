"""How the Python of the CI reads a decision that a program of rattle/ proves.

A program prints its table and scripts/ci-rattle.sh holds the committed file to it, byte for
byte (docs/design/proved-ci-decisions.md). The rule is in the program and nowhere else: a
caller gives the facts, and a question that the table does not answer is an error.
"""

from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

Fact = bool | Callable[[], bool]
CELLS = {False: "0", True: "1"}


class ProvedTable:
    def __init__(self, path: Path) -> None:
        self.lines = path.read_text(encoding="utf-8").splitlines()

    def answer(self, section: str, *facts: Fact) -> str:
        """What the table says of `facts`, one for each column of `section`, in their order.

        A fact that costs a request is a function: it is called only while the answer depends
        on it, whatever the facts after it are."""
        known = f"{section}\t"
        for index, fact in enumerate(facts, 1):
            known += f"{CELLS[fact() if callable(fact) else fact]}\t"
            rows = [line for line in self.lines if line.startswith(known)]
            if len(rows) != 2 ** (len(facts) - index):
                break
            answers = {row.rpartition("\t")[2] for row in rows}
            if len(answers) == 1:
                return answers.pop()
        raise LookupError(f"the proved table does not answer {known!r} of {len(facts)} facts")

    def holds(self, section: str, *facts: Fact) -> bool:
        return self.answer(section, *facts) == "1"

    def some(self, rows: Iterable[Any], counts: Callable[[Any], bool]) -> bool:
        """Whether a row counts, wherever it is: the steps of the search are the table's (rattle/row_search)."""
        held = False
        for row in rows:
            held = self.holds("held", held, counts(row))
        return held
