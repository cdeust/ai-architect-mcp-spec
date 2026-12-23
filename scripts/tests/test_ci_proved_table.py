"""How the CI's Python reads a proved table: scripts/lib/proved_table.py (docs/design/proved-ci-decisions.md)."""

import itertools
from pathlib import Path
import runpy
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
ProvedTable = runpy.run_path(str(ROOT / "scripts/lib/proved_table.py"))["ProvedTable"]
HELD = "held\tbefore\tcounts\theld\nheld\t0\t0\t0\nheld\t0\t1\t1\nheld\t1\t0\t1\nheld\t1\t1\t1\n"
DOOR = "door\tshut\tlocked\tdoor\ndoor\t0\t0\topen\ndoor\t0\t1\topen\ndoor\t1\t0\tpush\ndoor\t1\t1\tkey\n"
# The tables that Python reads.
TABLES = ("scripts/ci_job_retry.table.tsv", ".github/claude-review/merge-hold.table.tsv")


def table(text):
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "a.table.tsv"
        path.write_text(text)
        return ProvedTable(path)


class ProvedTableTests(unittest.TestCase):
    def test_it_gives_what_the_row_of_the_facts_says(self):
        read = table(HELD + DOOR)
        self.assertEqual([read.answer("door", *facts) for facts in itertools.product((False, True), repeat=2)],
                         ["open", "open", "push", "key"])
        self.assertEqual([read.holds("held", False, False), read.holds("held", True, False)], [False, True])

    def test_a_fact_is_asked_only_while_the_answer_depends_on_it(self):
        for shut, asked in ((False, 0), (True, 1)):
            calls = []
            self.assertEqual(table(DOOR).answer("door", lambda: shut, lambda: calls.append(1) or True),
                             "key" if shut else "open")
            self.assertEqual(len(calls), asked)

    def test_a_question_that_the_table_does_not_answer_is_an_error(self):
        # A row that is missing or there twice is one too, even when the others agree on the answer.
        for text, facts in ((DOOR, ()), (DOOR, (True,)), (DOOR, (True, True, True)), ("", (True, True)), (HELD, (True, True)),
                            (DOOR.replace("door\t0\t1\topen\n", ""), (False, False)),
                            (DOOR + "door\t1\t1\tpush\n", (True, True))):
            with self.subTest(text=text, facts=facts), self.assertRaisesRegex(LookupError, "does not answer"):
                table(text).answer("door", *facts)

    def test_a_fact_is_true_or_false_and_nothing_else(self):
        for fact in (None, "1", lambda: None):
            with self.subTest(fact=fact), self.assertRaises(LookupError):
                table(DOOR).answer("door", True, fact)

    def test_a_row_that_counts_is_found_wherever_it_is(self):
        for rows, found in (("x..", True), (".x.", True), ("..x", True), ("...", False), ("", False)):
            with self.subTest(rows=rows):
                self.assertIs(table(HELD).some(rows, lambda row: row == "x"), found)

    def test_the_committed_tables_answer_every_question_of_their_sections(self):
        for name in TABLES:
            read = ProvedTable(ROOT / name)
            sections = {}
            for line in read.lines:
                section, *cells = line.split("\t")
                sections.setdefault(section, len(cells) - 1)
            for section, columns in sections.items():
                with self.subTest(name, section=section):
                    for facts in itertools.product((False, True), repeat=columns):
                        self.assertTrue(read.answer(section, *facts))


if __name__ == "__main__":
    unittest.main()
