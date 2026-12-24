"""A diff of any size is divided into parts, and nothing of it is left out.

Decision: docs/design/reviews-of-any-size.md."""

from pathlib import Path
from types import SimpleNamespace
import importlib.util
import json
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
HUNK = re.compile(rb"@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")


def load():
    spec = importlib.util.spec_from_file_location("parts", ROOT / "scripts/ci_review_parts.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def section(path, *hunks):
    return b"diff --git a/%s b/%s\n--- a/%s\n+++ b/%s\n" % ((path.encode(),) * 4) + b"".join(hunks)


def numbered(piece):
    """Every changed or kept line of a piece, with its numbers on both sides, as a reader of the diff counts them."""
    found, old, new = [], 0, 0
    for line in piece.splitlines(keepends=True):
        hunk = HUNK.match(line)
        if hunk:
            old = int(hunk[1]) + (hunk[2] == b"0")
            new = int(hunk[3]) + (hunk[4] == b"0")
        elif old or new:
            if line[:1] in b" -+":
                found.append((line, old if line[:1] in b" -" else None, new if line[:1] in b" +" else None))
                old += line[:1] in b" -"
                new += line[:1] in b" +"
    return found


class PartsTests(unittest.TestCase):
    def setUp(self):
        self.ns = load()

    def test_twelve_hundred_files_are_each_in_one_part(self):
        body = b"@@ -0,0 +1,40 @@\n" + b"+0123456789012345678901234567890123456789\n" * 40
        files = [(f"src/f{number:04d}.rs", section(f"src/f{number:04d}.rs", body)) for number in range(1200)]
        parts = self.ns.parts_of(files)
        self.assertGreater(len(parts), 1)
        self.assertEqual([piece for part in parts for piece in part], files)
        for part in parts:
            self.assertLessEqual(sum(len(piece) for _, piece in part), self.ns.PART_BYTES)

    def test_a_file_larger_than_a_part_goes_on_with_its_own_line_numbers(self):
        first = b"@@ -1,3 +1,30001 @@ fn a()\n one\n" + b"".join(b"+new line %06d of the first hunk\n" % n for n in range(30_000))
        first += b"-two\n three\n"
        second = b"@@ -90,2 +30088,30001 @@ fn b()\n kept\n" + b"".join(b"+other line %06d of the second\n" % n for n in range(30_000))
        second += b"-gone\n\\ No newline at end of file\n"
        whole = section("big.rs", first, second)
        parts = self.ns.parts_of([("big.rs", whole)])
        self.assertGreater(len(parts), 2)
        pieces = [piece for part in parts for _, piece in part]
        self.assertEqual([line for piece in pieces for line in numbered(piece)], numbered(whole))
        for piece in pieces:
            self.assertTrue(piece.startswith(b"diff --git a/big.rs b/big.rs\n--- a/big.rs\n+++ b/big.rs\n@@ "))
            self.assertFalse(re.search(rb"^@@[^\n]*\n\\", piece, re.M), "the mark of a line stays with it")
        self.assertEqual(b"".join(pieces).count(b"\\ No newline at end of file\n"), 1)

    def test_a_line_that_no_session_can_be_shown_at_once_is_written_as_several(self):
        """The Read tool gives nothing of a line past 25,000 tokens: a change behind such a prefix was read by nobody."""
        # The file has the words of the mark too: what is written of a line of it starts with its sign.
        prefix = "é€😀".encode() * 90_000
        before = b" kept\n+" + prefix + b"; at_the_end();\n+" + self.ns.GOES_ON + b"not that\n"
        whole = section("a.js", b"@@ -1,3 +1,5 @@\n" + before + b"-" + b"x" * 60_000 + b"\n+short\n last")
        parts = self.ns.parts_of([("a.js", whole), ("b", section("b", b"@@ -0,0 +1 @@\n+x\n"))])
        self.assertGreater(len(parts), 1)
        text = b"".join(piece for part in parts for _, piece in part)
        self.assertLessEqual(max(map(len, text.split(b"\n"))), 25_000)
        text.decode()  # no character is cut
        opening, body = whole.split(b"@@ ", 1)[0], whole.split(b" @@\n", 1)[1]
        pieces = [piece for part in parts for path, piece in part if path == "a.js"]
        for piece in pieces:
            self.assertTrue(piece.startswith(opening + b"@@ "))
            self.assertLess(len(piece), self.ns.PART_BYTES + 1000)
        joined = b"".join(piece.split(b" @@\n", 1)[1] for piece in pieces)
        self.assertTrue(joined.replace(b"\n" + self.ns.GOES_ON, b"") == body, "a byte is lost, or is one too many")
        # The number of each line is still its own.
        self.assertEqual([line[1:] for piece in pieces for line in numbered(piece)], [line[1:] for line in numbered(whole)])

    def test_a_line_that_can_be_shown_is_left_as_it_is(self):
        for text in (b"", b"+x", b"+" + b"x" * (self.ns.LINE_BYTES - 1), b"\n\n", b"+" + b"x" * (self.ns.LINE_BYTES - 1) + b"\n+y"):
            self.assertEqual(self.ns.readable(text), text)
        # A byte that is no text is cut as any other.
        cut = self.ns.readable(b"\x80" * 100_000)
        self.assertEqual(cut.replace(b"\n" + self.ns.GOES_ON, b""), b"\x80" * 100_000)
        self.assertLessEqual(max(map(len, cut.split(b"\n"))), 25_000)

    def test_a_line_is_cut_at_its_last_whole_character(self):
        self.assertEqual((self.ns.PART_BYTES, self.ns.MATRIX, self.ns.LINE_BYTES), (524_288, 256, 24_576))
        self.ns.LINE_BYTES = 8
        for pieces in (("x" * 8,), ("x" * 8, "x"), ("x" * 8, "x" * 8), ("x" * 8, "x" * 8, "x"), ("a" * 7, "€bb"), ("a" * 5, "😀bbb"),
                       ("éééé", "€€")):
            with self.subTest(pieces):
                self.assertEqual(self.ns.readable("".join(pieces).encode()).decode(), ("\n" + self.ns.GOES_ON.decode()).join(pieces))
        self.assertEqual(self.ns.readable(b"\x80" * 12).split(b"\n" + self.ns.GOES_ON), [b"\x80" * 5, b"\x80" * 7])

    def test_each_piece_of_a_file_has_its_own_heads(self):
        for text, room, pieces in (
            ("@@ -0,0 +1,4 @@ f\n+a\n+b\n+c\n+d\n", 6, ("@@ -0,0 +1,2 @@ f\n+a\n+b\n", "@@ -0,0 +3,2 @@ f\n+c\n+d\n")),
            ("@@ -1,2 +0,0 @@\n-a\n-b\n@@ -9 +7,2 @@ g\n c\n+d\n", 5, (
                "@@ -1,1 +0,0 @@\n-a\n", "@@ -2,1 +0,0 @@\n-b\n", "@@ -9,1 +7,1 @@ g\n c\n", "@@ -9,0 +8,1 @@ g\n+d\n")),
            ("@@ -1 +1 @@\n-a\n\\ No\n+b\n", 3, ("@@ -1,1 +0,0 @@\n-a\n\\ No\n", "@@ -1,0 +1,1 @@\n+b\n")),
            ("@@ -1 +1 @@\n-a\n+b\n", 18, ("@@ -1 +1 @@\n-a\n+b\n",)),  # its size and no more: left as it is
            ("Binary\n", 3, ("Binary\n",)),
        ):
            with self.subTest(text):
                self.assertEqual(self.ns.pieces(text.encode(), room), [piece.encode() for piece in pieces])

    def test_a_diff_without_a_last_line_feed_loses_nothing(self):
        whole = section("a.txt", b"@@ -0,0 +1,3 @@\n+one\n+two\n+three")
        pieces = self.ns.pieces(whole, 10)
        self.assertGreater(len(pieces), 1)
        self.assertEqual([line for piece in pieces for line in numbered(piece)], numbered(whole))

    def test_past_the_jobs_of_a_matrix_a_part_holds_more_and_the_diff_stays_whole(self):
        self.ns.PART_BYTES = 200
        files = [(f"f{number}", section(f"f{number}", b"@@ -0,0 +1 @@\n+x\n")) for number in range(1000)]
        parts = self.ns.parts_of(files)
        # source: https://docs.github.com/en/actions/reference/limits, 256 jobs for a matrix.
        self.assertLessEqual(len(parts), 256)
        self.assertEqual([piece for part in parts for piece in part], files)

    def test_there_is_always_one_part(self):
        self.assertEqual(self.ns.parts_of([]), [[]])

    def test_a_part_is_filled_and_none_is_empty(self):
        self.ns.PART_BYTES = 10
        large, one, two, whole = (("a", b"a" * 12), ("b", b"b" * 5), ("c", b"c" * 5), ("d", b"d" * 10))
        self.assertEqual(self.ns.parts_of([large, one, two, whole]), [[large], [one, two], [whole]])
        self.ns.MATRIX = 3
        self.assertEqual(self.ns.parts_of([whole] * 3), [[whole]] * 3)
        self.assertEqual(self.ns.parts_of([whole] * 4), [[whole] * 2] * 2)

    def test_an_earlier_blocker_goes_to_the_part_of_its_file_and_an_orphan_to_the_first(self):
        parts = [[("a", b"1"), ("b", b"2")], [("b", b"3"), ("c", b"4")]]
        earlier = [{"id": n, "file": file} for n, file in enumerate(["c", "b", "elsewhere"], 1)]
        self.ns.share(earlier, parts)
        self.assertEqual([one["part"] for one in earlier], [2, 1, 1])


class TakeTests(unittest.TestCase):
    def test_a_session_is_given_its_part_and_no_other(self):
        ns = load()
        ns.PART_BYTES = 60
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            files = [(name, section(name, b"@@ -0,0 +1 @@\n+x\n")) for name in ("a", "b")]
            last = SimpleNamespace(since="", before=SimpleNamespace(blockers=[{"id": 1, "file": "b"}, {"id": 2, "file": "a"}]))
            self.assertEqual(ns.write(files, {"a": "a", "b": "b"}, last, out), 2)
            (out / "parts/4.txt").write_text("")
            for part in ("0", "3", "4", "../1", ""):
                with self.subTest(part=part), self.assertRaisesRegex(SystemExit, "no such part"):
                    ns.take(out, part)
            ns.take(out, "2")
            self.assertEqual(sorted(file.name for file in out.iterdir()), ["earlier.json", "part.diff", "part.txt"])
            self.assertEqual((out / "part.txt").read_text(), "b\n")
            self.assertEqual(json.loads((out / "earlier.json").read_text()), [{"id": 1, "file": "b", "part": 2}])
            opening, rest = (out / "part.diff").read_bytes().split(b"\n", 1)
            self.assertIn(b"PART 2 OF 2 of the diff of the pull request", opening)
            self.assertEqual(rest, files[1][1])

    def test_the_job_runs_the_file_itself(self):
        program = [sys.executable, "-I", str(ROOT / "scripts/ci_review_parts.py")]
        for given in ((), ("take",), ("give", "1"), ("take", "1", "2")):
            done = subprocess.run([*program, *given], capture_output=True, text=True)
            self.assertEqual((done.returncode, done.stderr), (1, "usage: ci_review_parts.py take <part>\n"), given)
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp, "review-input")
            (out / "parts").mkdir(parents=True)
            for suffix in (".diff", ".txt", ".json"):
                (out / f"parts/1{suffix}").write_text(suffix)
            subprocess.run([*program, "take", "1"], cwd=tmp, check=True)
            self.assertEqual({file.name: file.read_text() for file in out.iterdir()},
                             {"part.diff": ".diff", "part.txt": ".txt", "earlier.json": ".json"})

    def test_a_session_is_told_of_the_lines_written_as_several_when_it_has_one(self):
        ns = load()
        with tempfile.TemporaryDirectory() as tmp:
            files = [("a", section("a", b"@@ -0,0 +1 @@\n+" + b"x" * 600_000 + b"\n")), ("b", section("b", b"@@ -0,0 +1 @@\n+x\n"))]
            files.append(("c", section("c", b"@@ -0,0 +1,2 @@\n" + b"+y\n" * 200_000)))
            last = SimpleNamespace(since="", before=SimpleNamespace(blockers=[]))
            count = ns.write(files, {"a": "a", "b": "b", "c": "c"}, last, Path(tmp))
            given = [(Path(tmp) / f"parts/{part}.diff").read_bytes().split(b"\n", 2) for part in range(1, count + 1)]
            self.assertEqual([second.startswith(b"# A line here is too long") for _, second, _ in given], [True, True, False, False])


if __name__ == "__main__":
    unittest.main()
