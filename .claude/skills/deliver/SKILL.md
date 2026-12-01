---
name: deliver
description: Deliver a change of this repository (commit, push, pull request). Use before any git push or pull request, and whenever the user asks to ship, deliver, push or open a pull request.
---

# Deliver a change

The hosted CI is the gate (owner decision, 1 December 2026): every pushed head is judged on hosted runners, its tests, mutation testing of the lines it touches, and the Claude review of that head. Nothing is required to pass on the machine of the session before a push. `pnpm gate` runs the same gate locally; it is a tool to diagnose a hosted failure, not a step of delivery.

What the gate runs is in `delivery-gate.json` and `scripts/gate/profiles/`. CONTRIBUTING.md, "The delivery gate" and "Continuous integration", says what each part holds against.

## Steps

1. **Commit** the work on its branch, in a worktree under `.claude/worktrees/` (conventional commit, files staged one by one).
2. **Push and open the pull request.** Follow [CI contract rule 10](../../../docs/agent-guidance.md#ci-contract-for-agents-and-routines) for when to fetch and push. The body says what the change proves and which hosted checks prove it. `gate.yml` runs the gate on hosted Linux and macOS (`gate-linux`, `gate-macos`); the resolver merges once both are green and the Claude review of the same head approves (CONTRIBUTING.md, "Continuous integration").
3. **Read the hosted result.** A check fails: read its log, fix the cause, commit, push. A mutant is undetected: write the test that kills it; only when no test can tell the mutant from the original, mark it on the line above: `// Stryker disable next-line <Mutator>: equivalent: <the invariant that makes it so>`. Never weaken or delete a test to pass. To diagnose a hosted failure that its log does not explain, run `pnpm gate` (or the one failing command) locally.

## What stays refused

The guard (`PreToolUse` hook of `.claude/settings.json`) refuses a forced push, a merge by hand and a write to the repository through the API. Do not go around it, and do not edit `.claude/settings.json` to do so.
