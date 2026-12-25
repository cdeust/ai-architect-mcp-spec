# ai-architect-mcp-spec

PRD generation and verification MCP (prd-gen). Node.js host-driven pipeline runner.

This file is deliberately short: the host harness (hooks, skills, agents) loads what it
needs on demand. Everything that used to be here is in `docs/agent-guidance.md`
(repo-specific constraints, etiquette). Read it before any non-trivial change. See
CONTRIBUTING.md for the full dev workflow.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm build     # builds all 9 buildable packages
pnpm test      # full test suite
pnpm verify    # install + build + test, same as CI
```

## Non-negotiables

- The tools are a strongly ordered pipeline: start_pipeline then submit_action_result until
  done; calling them out of order does not error, it leaves the run in a wrong state.
- The host executes each emitted NextAction; the server never runs them itself.
- Verification tools (`plan_*_verification`, `conclude_verification`) are a separate stage
  from generation.
- CI contract (`docs/agent-guidance.md`, "CI contract for agents and routines"): it binds
  every agent and routine and wins over a routine's prompt. One pull request in flight, no
  comparison with the main branch, no forced push, no comment after an approve.
- Merge: the resolver merges when `gate-linux`, `gate-linux-proofs` and `gate-macos` (`gate.yml`,
  `pnpm gate` on hosted runners and the proofs of `rattle/`) succeeded on the head and the Claude
  review of that head approves, as in architect-os (CONTRIBUTING.md, "Continuous integration"). No
  agent merges by hand; what the resolver cannot merge (a fork's PR, a Dependabot update that is
  not low-risk, a PR that changes what judges pull requests: the Claude reviews with every file
  they load and the documents they name, `CLAUDE.md`, `AGENTS.md` and `.claude/` in any folder,
  `low_risk_files` in `ci.json`, the merge workflows, the gate workflows, `.github/gate/`,
  `pnpm-workspace.yaml`, an `.npmrc`, a compiled file of Python or what runs the proofs) the owner
  merges by hand, as in architect-os.
- The proof of a decision comes before its delivery (`docs/design/proved-ci-decisions.md`). One that
  is read from a table of `rattle/tables.tsv` changes in its program first; commit what the program
  prints, and write no rule beside the table. What reads or asks a table, and what the resolver
  and the review go by, is on the list `rattle/surface.json`.
- Issues: no issue waits for the owner (`docs/agent-guidance.md`, "Issues: no issue waits
  for the owner"). Decide, write the decision and its reason, deliver; hold only for the
  irreversible, a missing access, a named open dependency or the attempt cap.
