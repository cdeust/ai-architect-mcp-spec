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
TABLES = [path for path in (ROOT / "rattle/tables.tsv").read_text().split() if path.endswith(".tsv")]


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

    def test_a_fact_that_makes_no_difference_is_not_asked_even_before_one_that_does(self):
        # Without the pass, the ticket decides. With it, the ticket makes no difference, and the alarm still does.
        text = "".join(f"way\t{has_pass}\t{ticket}\t{alarm}\t{'out' if alarm else 'in' if has_pass or ticket else 'buy'}\n"
                       for has_pass, ticket, alarm in itertools.product((0, 1), repeat=3))
        for has_pass, asked in ((True, ["alarm"]), (False, ["ticket", "alarm"])):
            with self.subTest(has_pass=has_pass):
                calls = []
                self.assertEqual(table(text).answer("way", has_pass, lambda: calls.append("ticket") or True,
                                                    lambda: calls.append("alarm") or False), "in")
                self.assertEqual(calls, asked)

    def test_a_question_that_the_table_does_not_answer_is_an_error(self):
        # A row that is missing or there twice is one too, even when the others agree on the answer.
        for text, facts in ((DOOR, ()), (DOOR, (True,)), (DOOR, (True, True, True)), ("", (True, True)), (HELD, (True, True)),
                            (DOOR.replace("door\t0\t1\topen\n", ""), (False, False)),
                            (DOOR + "door\t1\t1\tpush\n", (True, True)), (DOOR + "door\t1\topen\n", (True, True)),
                            ("door\t0\t0\topen\ndoor\t1\t1\tkey\n", (True,)),
                            (DOOR.replace("door\t0\t1\t", "door\t1\t1\t"), (True, False))):
            with self.subTest(text=text, facts=facts), self.assertRaisesRegex(LookupError, "does not answer"):
                table(text).answer("door", *facts)

    def test_a_fact_is_true_or_false_and_nothing_else(self):
        for facts in ((True, None), (True, "1"), (True, lambda: None), (False, None)):
            with self.subTest(facts=facts), self.assertRaises(LookupError):
                table(DOOR).answer("door", *facts)

    def test_the_first_stage_that_does_not_leave_it_to_the_next_one_decides(self):
        text = "gate\topen\tgate\ngate\t0\tshut\ngate\t1\tnext\n" + DOOR
        for is_open, shut, says, asked in ((False, True, "shut", []), (True, False, "open", ["shut"]),
                                           (True, True, "key", ["shut", "locked"])):
            with self.subTest(is_open=is_open, shut=shut):
                calls = []
                stages = (("gate", is_open), ("door", lambda: calls.append("shut") or shut,
                                              lambda: calls.append("locked") or True))
                self.assertEqual(table(text).decide(*stages), says)
                # Nothing is asked for a stage that is not reached.
                self.assertEqual(calls, asked)

    def test_a_decision_that_no_stage_makes_is_an_error(self):
        text = "gate\topen\tgate\ngate\t0\tshut\ngate\t1\tnext\n"
        for stages in ((), (("gate", True),), (("gate", True), ("gate", True))):
            with self.subTest(stages=stages), self.assertRaisesRegex(LookupError, "no stage of the proved table decides"):
                table(text).decide(*stages)

    def test_a_row_that_counts_is_found_wherever_it_is(self):
        for rows, found in (("x..", True), (".x.", True), ("..x", True), ("...", False), ("", False)):
            with self.subTest(rows=rows):
                asked = []
                self.assertIs(table(HELD).some(rows, lambda row: asked.append(row) or row == "x"), found)
                # Nothing is asked of a row after the one that counts.
                self.assertEqual("".join(asked), rows[: rows.index("x") + 1] if found else rows)

    def test_more_than_one_row_counts_when_one_of_those_after_the_first_that_does_counts_too(self):
        for rows, more in (("xx", True), ("x.x", True), (".x.x.", True), ("xxx", True), ("x..", False), ("..x", False),
                           ("...", False), ("", False)):
            with self.subTest(rows=rows):
                asked = []
                self.assertIs(table(HELD).several(rows, lambda row: asked.append(row) or row == "x"), more)
                # Nothing is asked of a row after the second one that counts, and nothing is asked twice.
                second = rows.find("x", rows.find("x") + 1)
                self.assertEqual("".join(asked), rows[: second + 1] if more else rows)

    def test_the_committed_tables_answer_every_question_of_their_sections(self):
        self.assertIn("scripts/rattle-record.table.tsv", TABLES)
        for name in TABLES:
            read = ProvedTable(ROOT / name)
            self.assertGreater(len(read.sections), 1)
            for section, rows in read.sections.items():
                columns = len(rows[0][0])
                with self.subTest(name, section=section):
                    for facts in itertools.product((False, True), repeat=columns):
                        self.assertTrue(read.answer(section, *facts))


if __name__ == "__main__":
    unittest.main()
