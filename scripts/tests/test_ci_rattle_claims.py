"""What a program of rattle/ is proved to claim, and what a weakened set may change (scripts/rattle_export.py).

A program runs, on the machine that says whether it is proved, once it is proved to keep its own claim. So the claim is
held: a program prints its table, and does nothing else. docs/design/proved-ci-decisions.md says why.
"""

import json
import re
import unittest

from rattle_played import PRINTING, RATTLE, SCRIPTS, WEAKENING, Played, a_program, refusal

ALPHA = a_program("alpha")
CLAIM, PROOFS = "rattle/alpha/proofs/Guarantee.antt", "rattle/alpha/proofs/Lib.antt"
SOURCE, PATCH, PINS = "rattle/alpha/src/main.rt", "rattle/weakened/rule.patch", "scripts/rattle-tools.json"


class ClaimTests(unittest.TestCase):
    def test_a_program_that_claims_less_stops_the_stage(self):
        claim, printing = ALPHA[CLAIM], (RATTLE / PRINTING).read_text()
        cases = {
            "it may make other calls": (CLAIM, claim.replace("always = AlwaysOfCalls (Printing output)", "always = _")),
            "it may end otherwise": (CLAIM, claim.replace("Exits output status calls", "Unit {0}")),
            "it may panic": (CLAIM, claim.replace("may_panic = false", "may_panic = true")),
            "nothing says that it is its claim": (CLAIM, claim.replace("its_claim = refl", "")),
            "it is the claim of another": (CLAIM, a_program("beta_rule")["rattle/beta_rule/proofs/Guarantee.antt"]),
            "it has none": (CLAIM, None),
            "printing is something else": (f"rattle/{PRINTING}", f"{printing}\n"),
            "nothing says what printing is": (f"rattle/{PRINTING}", None),
        }
        for name, (path, body) in cases.items():
            with self.subTest(name):
                self.assertNotIn(body, (claim, printing))
                said = refusal(files={path: body})
                self.assertIn(f"{path} is not the claim of {PINS}", said)

    def test_a_program_whose_proofs_leave_its_claim_out_stops_the_stage(self):
        proofs = ALPHA[PROOFS]
        cases = {
            "there are none": None,
            "they have it in a comment": proofs.replace("mod Guarantee", "-- mod Guarantee"),
            "a comment begins before it": proofs.replace("mod Guarantee", "{-\nmod Guarantee\n-}"),
            "they have it under another name": proofs.replace("mod Guarantee", "mod Guarantees"),
            "another text comes first": f"-- A comment.\n{proofs}",
        }
        for name, body in cases.items():
            with self.subTest(name):
                self.assertNotEqual(body, proofs)
                self.assertIn(f"{PROOFS} doesn't check the claim of its program", refusal(files={PROOFS: body}))

    def test_the_proofs_may_say_more_after_the_claim(self):
        played = Played(files={PROOFS: f"{ALPHA[PROOFS]}mod Properties\n"})
        self.assertEqual(played.result.returncode, 0, played.result.stderr)

    def test_the_pins_say_which_claim(self):
        """A change to them waits for the owner's hand (.github/claude-review/merge_hold.py)."""
        pins = json.loads((SCRIPTS / "rattle-tools.json").read_text())
        for name, path in (("program", CLAIM), ("printing", f"rattle/{PRINTING}")):
            with self.subTest(name):
                claim = {**pins["claim"], name: "0" * 64}
                self.assertIn(f"{path} is not the claim", refusal(files={PINS: json.dumps({**pins, "claim": claim})}))


class WeakenedSetTests(unittest.TestCase):
    def test_a_set_that_changes_more_than_sources_stops_the_stage(self):
        """Before anything runs. A set could otherwise be refused for another reason than the change it describes, or
        leave a proof out of the build that is to refuse it."""
        cases = {
            "how a program is built": (
                "--- a/alpha/BUILD.bazel\n+++ b/alpha/BUILD.bazel\n@@ -1 +1 @@\n-load\n+other\n",
                "alpha/BUILD.bazel",
            ),
            "a new source": ("--- /dev/null\n+++ b/alpha/src/new.rt\n@@ -0,0 +1 @@\n+wrong\n", "alpha/src/new.rt"),
            "a new file for Bazel": ("--- /dev/null\n+++ b/.bazelrc\n@@ -0,0 +1 @@\n+build\n", ".bazelrc"),
            "a source that goes": (
                "--- a/alpha/src/main.rt\n+++ /dev/null\n@@ -1 +0,0 @@\n-right\n",
                "delete alpha/src/main.rt",
            ),
            "the name of a source": (
                "diff --git a/alpha/src/main.rt b/alpha/src/other.rt\n"
                "similarity index 100%\nrename from alpha/src/main.rt\nrename to alpha/src/other.rt\n",
                "alpha/src/other.rt",
            ),
            "the mode of a source": (
                "diff --git a/alpha/src/main.rt b/alpha/src/main.rt\nold mode 100644\nnew mode 100755\n",
                "mode change 100644 => 100755 alpha/src/main.rt",
            ),
            "a source of another folder": (
                "--- a/../scripts/x.rt\n+++ b/../scripts/x.rt\n@@ -1 +1 @@\n-right\n+wrong\n",
                "../scripts/x.rt",
            ),
            "a weakened set": (
                "--- a/weakened/rule.patch\n+++ b/weakened/rule.patch\n@@ -1 +1 @@\n-right\n+wrong\n",
                "weakened/rule.patch",
            ),
            "a source that the commit has not": (
                "--- a/alpha/src/lib.rt\n+++ b/alpha/src/lib.rt\n@@ -1 +1 @@\n-right\n+wrong\n",
                "alpha/src/lib.rt",
            ),
        }
        for name, (change, named) in cases.items():
            with self.subTest(name):
                # It comes after a change of sources, which every set has.
                said = refusal(files={PATCH: WEAKENING + change, "scripts/x.rt": "right\n"})
                self.assertIn("rule.patch changes more than sources: ", said)
                self.assertIn(named, said)

    def test_a_set_that_changes_nothing_stops_the_stage(self):
        self.assertIn("No valid patches", refusal(files={PATCH: "Refused: alpha/src/main.rt\n"}))

    def test_each_set_at_fault_is_named(self):
        said = refusal(
            files={PATCH: "Refused: alpha/src/main.rt\n", "rattle/weakened/the_last.patch": "Refused: none\n"}
        )
        for name in ("rule", "the_last"):
            self.assertIn(f"rattle/weakened/{name}.patch is no change that git reads: ", said)

    def test_a_set_says_which_sources_are_to_be_refused(self):
        """Without it, any refusal would do, and so would none."""
        for said, named in (("", ""), ("Refused: alpha/src/lib.rt", "alpha/src/lib.rt"), (" Refused: alpha", "")):
            with self.subTest(said):
                text = re.sub("^Refused: .*$", said, WEAKENING, flags=re.M)
                self.assertIn(
                    f"rule.patch doesn't say which sources are to be refused: {named}\n", refusal(files={PATCH: text})
                )

    def test_a_set_may_change_a_source_and_a_proof(self):
        change = "--- a/alpha/proofs/Lib.antt\n+++ b/alpha/proofs/Lib.antt\n@@ -4 +4 @@\n-mod Guarantee\n+mod Other\n"
        self.assertEqual(ALPHA[PROOFS].splitlines()[3], "mod Guarantee")
        played = Played(files={PATCH: WEAKENING + change})
        self.assertEqual(played.result.returncode, 0, played.result.stderr)


class RepositoryTests(unittest.TestCase):
    def test_every_program_of_this_repository_has_the_one_claim(self):
        """Nothing here needs another: none of them reads anything, or writes anywhere else."""
        claims = {
            path.read_text().replace(f" Rattle.{path.parts[-3]}.", " Rattle.<program>.")
            for path in RATTLE.glob("*/proofs/Guarantee.antt")
        }
        self.assertEqual(len(claims), 1)
        self.assertEqual(
            {path.parts[-3] for path in RATTLE.glob("*/src/main.rt")},
            {path.parts[-3] for path in RATTLE.glob("*/proofs/Guarantee.antt")},
        )
        self.assertEqual(
            {path.parts[-3] for path in RATTLE.glob("*/src/main.rt")},
            {row.split("\t")[0] for row in (RATTLE / "tables.tsv").read_text().splitlines()},
        )


if __name__ == "__main__":
    unittest.main()
