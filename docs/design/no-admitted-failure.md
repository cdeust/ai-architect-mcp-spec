# No failure is admitted, the ones "of the container" included

- **Date:** 2026-12-23
- **Decided by:** cdeust: no failure is admitted any more, a "known" one or a "container-only"
  one included. Each is corrected at its cause. No test is skipped, weakened or removed, and no
  number is raised to let one pass.
- **Applies to:** every test of this repository, on any machine and under any account.

## Context

Until this date the two suites ended with failures that were reported and left: "the container
runs as root", "the machine is loaded". On 23 December 2026, on 4 processors shared with other
work (load 15 to 18), as uid 0:

| Suite | Result |
|---|---|
| Vitest, first run | 5,621 tests, 7 failures |
| Vitest, second run | 5,621 tests, 6 failures |
| Python (`scripts/tests`) | 366 tests, 1 failure |

A failure that is left hides the next one, and each of these said something true: about a test
that read its host instead of the code, or about a program slower than its work.

## What was admitted, its cause and its fix

| Failure | Cause, as measured | Fix |
|---|---|---|
| `real-run-timeout.test.ts`, 4 cases | The cases asked `kill(pid, 0)` for one second whether an orphan was gone. The init of the host collects an orphan when it does, and until then a dead process still has its number. The deadline of 1,500 ms was also a real one, which ran against the start of the stand-in | The case holds the timer of the deadline and fires it once the stand-in has done what the deadline interrupts. The end of the processes is the end of the stream they share, which the system closes with the last of them |
| `real-run-cli.test.ts`, "journals a failed workspace removal" | The case made a folder of mode 000 and expected its removal to be refused. Modes do not bind uid 0 | The refusal comes through the port that removes (`rm`), for the first workspace only, whatever the account. What the row, the record and the summary say of it is now compared whole |
| `test_ci_gate_lanes.py`, the gate that a pull request edits | `os.access(path, os.W_OK)` answers yes to uid 0 whatever the mode. `judge.sh` is right: the gate is written read-only, then given to root, and the job is not root | The test reads the modes `judge.sh` wrote. Without its `chmod` line the test fails, under any account |
| `reviewed-plan.test.ts`, 40 revisions: 5,429 ms | **The program.** Each call of `reviewPlan` checks every saved revision again, and for each one read the whole ledger three times and replayed the rounds before it: the square of the revisions for a call, their cube for a review | `sentRounds` (`progress.ts`) answers for every round in one pass, a ledger is read once for each array a state holds (`plan-routing.ts`), and the digest a verdict names is not computed a second time. A test counts what is read: four times the revisions, at most four times the reads. The former code fails it (9,669 reads for a bound of 3,660) |
| `diagrams/command.test.mjs`: 5,121 ms | **The program**, started three times by the case. `validateSlice` parsed the text of a test file again for each capability that names it and for each marker | A text is parsed once in each language (`slice-model.mjs`): 265 ms of processor time became 17. A test counts the parses. Each process has its guard, and the case no clock |
| `run-semaphore-default-cap.test.ts`: 5,236 ms | The case imported the tools itself, so that Vitest's clock timed the TypeScript transform of three packages. The reason given, a variable read when the module loads, was no longer true: it is read at each call | The tools load with the test file, before any case (`captured-tools.ts`). The five other files that use them no longer load them in a hook, and the 60 s given to every hook of the package are gone |

`define-boundary-stdio` and `tool-profiles-stdio` were on the list of what fails at 5 s under load.
They have had no clock of their own since pull request 457 (2026-12-12): each answer of the server
has its guard, which names the method. Neither failed in the runs above, nor in those below.

## Decision

**A test has no clock where a clock can only time the host.** Vitest ends no synchronous code:
its limit is read after the fact, and says how fast the machine was. For each case, in order:

1. **The cost goes first.** What a case waits for is measured. A program that does the same work
   again is corrected, and a test counts the work, not the time.
2. **A case that starts processes** bounds each of them with a guard that names it, and has no
   clock of its own. The guard is a hang guard, the same for a process that takes 10 ms or 2 s:
   it says that the process will not answer, not that it is slow.
3. **A case that computes much in this process** waits for nothing outside it, and has no clock.
4. **A module loads with the test file**, not inside a case, unless the case needs a state of its
   own from it.
5. **A light case that waits on a promise keeps Vitest's default**, which names a hang. That is why
   the default is not switched off for the whole repository.

A test creates the condition it needs so that it binds every account, or reads what the program
wrote. It asks its own account nothing.

The files that had a whole-case limit, or none over their processes, follow the same rule even
though they did not fail: eight tests of the built server, the oracles that start the TypeScript
compiler, the release scripts, the held process groups, two servers on one database and the
diagrams. Three files and thirteen other tests that compute much have no clock.

### What was rejected

- **A larger limit.** It moves the load at which the test fails, and hides the next cost: the
  cube above would have passed at 30 s.
- **Another account for the tests.** The defect was in what two of them asked.
- **Vitest's limit switched off everywhere.** A promise that never settles would then end a job at
  its limit of an hour, without the name of the test.
- **A longer wait before a server is killed** (`stop-stdio-server.ts`, 2 s). It is what the MCP SDK
  gives a server between SIGTERM and SIGKILL, so a server that needs more is a defect. Measured on
  the built server with four busy processes beside it, at load 18, 12 stops: 121 ms in the
  middle, 204 ms at most.

## Result

On the same machine, as uid 0, on 23 December 2026:

| Run | Load | Result |
|---|---|---|
| Vitest, as it is run by default | 20 to 23 | 5,624 tests, no failure |
| Vitest, four busy processes beside it | 24 to 32 | 5,624 tests, no failure |
| Python (`scripts/tests`), by default | 20 | 366 tests, no failure |
| Python, four busy processes beside it | 23 | 366 tests, no failure |

The three cases that had passed 5 s, in ms:

| Case | Before, load 15 to 18 | After, load 20 to 23 | After, four busy processes |
|---|---|---|---|
| 40 revisions of a Plan | 5,429 | 1,187 | 3,668 |
| The diagrams' command, started three times | 5,121 | 5,335 | 8,480 |
| 100 runs in progress | 5,236 | 610 | 728 |

The second is still longer than 5 s under load: it starts three processes, each with its guard,
and starting them is what it tests. What it lost is the parsing, half of its processor time.

- Each corrected test fails on what it is there to refuse: a deadline that kills nobody, or the
  leader alone; a line of the row left out; `judge.sh` without its `chmod`; the former
  `reviewPlan`; the former `validateSlice`; another process that never takes the lock.
- The changed lines of `packages/orchestration` hold 99 mutants, 103 after the last edit. None survives.
- Three tests were added. None was removed or skipped, and no failure went away by a larger number.
  One guard did grow, on a test that did not fail: a process of `held-group.test.ts` had 4 s, chosen
  to end before Vitest's 5 s. That clock is gone, and the process has the 30 s of the others.

## What this does not show

- A guard of a process is still a time. On a machine where a process needs 30 s to answer, a test
  fails and names it.
- Light cases keep Vitest's 5 s. The longest took 2.5 s with four busy processes, at load 30 on 4
  processors, 0.6 s to 1.4 s without them. On a machine twice as loaded one of them could be
  timed again: rule 3 is then the answer, not a number.
