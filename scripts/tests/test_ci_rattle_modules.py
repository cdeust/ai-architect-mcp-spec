"""No file of this repository answers for a module by its name: every Python program that a workflow or a script starts
is started here with a file planted for each module of Python (docs/design/proved-ci-decisions.md)."""

from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
# What starts programs: the workflows with their actions and scripts, the scripts, and the commands that are data.
DATA = ("ci.json", "delivery-gate.json", "package.json", "manifest.json")
STARTS = (*DATA, "scripts/**/*.sh", *(f".github/**/*.{kind}" for kind in ("sh", "yml", "yaml", "json")))
# A program that is started where its workflow or its script has put it, by what it is in this repository.
PUT = {
    "/etc/claude-code/": ".github/claude-review/",
    "$scratch/judge/${JUDGES[0]}": "scripts/rattle_record.py",
    "$here/": "scripts/",
    "$fetches/": "scripts/lib/",
    "$RUNNER_TEMP/silence/": "scripts/",
}
# The one program that a workflow gives to Python as a text: claude.yml keeps it from before its session.
KEPT = '/usr/bin/base64 --decode <<< "$PROGRAM" | /usr/bin/python3 -I -', "scripts/ci_session_failure.py"
# The name of Python where a command begins, and what it is given. In a comment, or in the text of a program, it is no
# command.
COMMAND = re.compile(r"""(?<![`\w.-])(?:/[\w/.]+/)?python3?[ \t]+(?=([^\n]*))""")
# The programs that a script fetches at a digest, into a folder that it has just made: those of no file of ours.
FETCHED = "$scratch/"
PLANTED = "raise SystemExit(f'planted {__name__}')\n"
# Those of every system: `subprocess` looks for `msvcrt`, which Linux has not. And the one that is installed.
# source: https://docs.python.org/3/library/sys.html#sys.stdlib_module_names
MODULES = (*sorted(sys.stdlib_module_names), "yaml")


def scripts_of(path):
    """Each text that a file has a shell run: itself, or the strings of its data, where a list can be one command."""

    def strings(value):
        if isinstance(value, list) and all(isinstance(it, str) for it in value):
            return [" ".join(value)]
        if isinstance(value, dict | list):
            return [one for it in (value.values() if isinstance(value, dict) else value) for one in strings(it)]
        return [value] if isinstance(value, str) else []

    return [path.read_text()] if path.suffix == ".sh" else strings(yaml.safe_load(path.read_text()))


def started_in(script):
    """How each program of a text for the shell is started: the options of Python, and the program."""
    code = "".join("\n" if line.lstrip().startswith("#") else line for line in script.splitlines(keepends=True))
    for command in COMMAND.finditer(code):
        options, rest = [], command[1]
        while found := re.match(r"(-[A-Za-z])(?:\s+|$)", rest):
            if found[1] in ("-c", "-m"):
                break
            options, rest = [*options, found[1]], rest[found.end() :]
        yield tuple(options), program_of(rest, code[command.start(1) + len(command[1]) - len(rest) :], code)


def program_of(rest, after, code):
    """What Python is told to run: a module, a text, or a file of this repository."""
    if module := re.match(r"-m (\w+)", rest):
        return ("-m", module[1])
    if text := re.match(r"-c '([^']*)'", after):
        return ("-c", text[1])
    if rest == "-" and KEPT[0] in code:
        return ("-c", (ROOT / KEPT[1]).read_text())
    if rest.startswith("-"):
        end = re.search(r"<<'(\w+)'", rest)[1]
        return ("-c", re.search(rf"\n(.*?)\n\s*{end}\b", after, re.S)[1])
    name = rest.split()[0].strip("\"';)")
    for there, here in PUT.items():
        name = name.replace(there, here)
    if name.startswith(FETCHED):
        return (name,)
    parts = name.split("/")
    [file, *_] = [one for at in range(len(parts)) if (ROOT / (one := "/".join(parts[at:]))).is_file()]
    return (file,)


class PlantedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        paths = {path for kind in STARTS for path in ROOT.glob(kind) if "node_modules" not in path.parts}
        cls.programs = {it for path in paths for one in scripts_of(path) for it in started_in(one)}
        cls.tree = Path(cls.enterClassContext(tempfile.TemporaryDirectory()))
        for folder in (".github", "rattle", "scripts"):
            shutil.copytree(
                ROOT / folder, cls.tree / folder, ignore=shutil.ignore_patterns("node_modules", "__pycache__")
            )
        for folder in {cls.tree, *(path.parent for path in cls.tree.rglob("*.py"))}:
            for file in {folder / f"{name}.py" for name in MODULES} - {*folder.iterdir()}:
                file.write_text(PLANTED)

    def started_among_planted(self, options, program):
        """What it says, with a file for each module of Python beside it and in the working directory. It is asked for
        its help, with no command to be found and nothing of the environment, so that it does nothing."""
        command = [sys.executable, *options, *program, "--help"]
        nothing = {"PATH": "", "HOME": str(self.tree), "PYTHONDONTWRITEBYTECODE": "1"}
        it = subprocess.run(
            command, cwd=self.tree, env=nothing, stdin=subprocess.DEVNULL, capture_output=True, text=True
        )
        return it.stdout + it.stderr

    def test_no_file_around_it_is_a_module_of_any(self):
        """Without `-I`, Python looks for each module in the folder of its program first, or in the working directory
        when it is given a text (`-`, `-c`) or a module (`-m`): a hashlib.py there is what `import hashlib` gives."""
        self.assertGreater(len(self.programs), 20)
        for options, program in sorted(self.programs):
            with self.subTest(program=program[-1].strip()[:60]):
                self.assertIn("-I", options)
                if program[0].startswith(FETCHED):
                    continue
                said = self.started_among_planted(options, program)
                self.assertNotRegex(said, "planted|ModuleNotFoundError")
                # Whatever it reads as it starts is there, so that it came to the last of its modules.
                self.assertNotIn(f"directory: '{self.tree}", said)
                # The same start without it takes one of them, so that the files are where Python would look.
                alone = [one for one in options if one != "-I"]
                self.assertIn("planted", self.started_among_planted(alone, program))

    def test_a_command_is_seen_wherever_a_line_has_it(self):
        script = """
            # python3 commented.py
            echo "python3: here" && python3 -B scripts/rattle_record.py ask; x="$(/usr/bin/python3 -I -m pip install)"
            python3 -B "$scratch/validate.py" . || python3 -I - "$1" <<'END'
            import json
            END
        """
        found = [
            (("-B",), ("scripts/rattle_record.py",)),
            (("-I",), ("-m", "pip")),
            (("-B",), ("$scratch/validate.py",)),
            (("-I",), ("-c", "            import json")),
        ]
        self.assertEqual(list(started_in(script)), found)

    def test_no_program_of_the_gate_that_judges_takes_a_module_by_a_bare_name(self):
        """Node looks for one in the node_modules of the checkout, which a pull request can bring. What runs in the
        sandbox (mutants.mjs, stryker.lane.mjs, vitest.config.mts) asks the tools of the checkout and judges nothing."""
        gate = {path for path in (ROOT / "scripts/gate").glob("*.mjs") if not path.name.endswith(".test.mjs")}
        judges = {path for path in gate if path.name not in ("mutants.mjs", "stryker.lane.mjs")}
        self.assertEqual(len(gate) - len(judges), 2)
        seen = []
        for path in (*judges, *(ROOT / "scripts").glob("check-*[a-z].mjs")):
            text = path.read_text()
            taken = re.findall(r"""^(?:import|export)\b(?:[^"'=(]*\bfrom)?\s*["']([^"']+)["']""", text, re.M)
            with self.subTest(path.name):
                seen += taken
                self.assertEqual([name for name in taken if not re.match(r"node:|\.\.?/", name)], [])
                self.assertNotRegex(text, r"\brequire\(|createRequire|\bimport\([\"']")
        self.assertLessEqual({"node:crypto", "./gate-lib.mjs"}, {*seen})


if __name__ == "__main__":
    unittest.main()
