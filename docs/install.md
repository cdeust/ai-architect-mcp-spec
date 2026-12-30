# Install and run

## The verifier alone

It offers two tools, `validate_prd_section` and `validate_prd_document`, and makes zero model calls. It needs Node.js 20.19 or later and no install step: the [smoke test](../scripts/smoke-portable-hosts.mjs) starts it from a read-only folder that holds `index.js` and `package.json` alone.

- **Claude Code**. Run the [README install block](../README.md#install) as a whole. It registers the verifier for all your projects only if the clone succeeds. To reuse an existing clone, verify its origin and contents first, then run only the `claude mcp add` line from the folder that contains `ai-architect-mcp-spec`. Keep `--scope user` for all projects or omit it to limit registration to the current folder. Check the connection with `claude mcp list`.
- **Codex and Gemini CLI**: the checked-in manifests start it. [Codex manifest](../.codex-plugin/plugin.json) · [Gemini CLI manifest](../gemini-extension.json)
- **Any other stdio MCP host**: clone the repository and have the host start `node /absolute/path/to/ai-architect-mcp-spec/mcp-server/index.js --profile verifier`.

At its start it writes on stderr that `reliability.db` is unavailable. That store serves the judges of the full profile; the two tools do not read it.

Call `validate_prd_section` with `section_type` and `content`. To check cross-section traceability, pass `sections` as an array of objects with `type` and `content` to `validate_prd_document`, and the kind of the PRD as `prd_context`: a `proposal` or a `poc` has no testing section, so no test is asked of its criteria. [Request schemas](../packages/mcp-server/src/index.ts)

### Replay the example of the README

From the folder that holds the clone:

```bash
node ai-architect-mcp-spec/mcp-server/index.js --profile verifier < ai-architect-mcp-spec/docs/examples/password-reset.jsonl
```

[`password-reset.jsonl`](examples/password-reset.jsonl) holds the messages a host sends. The last line of the answer is the report; each problem is under `violations`, in its `message`. A [test](../scripts/portable-distribution.test.mjs) holds the README to it.

## The full profile in Claude Code

It adds the runs that write a specification and a plan.

```bash
claude plugin marketplace add cdeust/ai-architect-mcp-spec
claude plugin install ai-architect-mcp-spec@ai-architect-mcp-spec-marketplace
```

Start a fresh session, configure the companions required by the [host skill](../packages/skill/SKILL.md), then run `/generate-prd` with a feature description. The plugin uses Node and npm to start its bundled server. The host supplies the model and companion tools. [Plugin launcher](../.mcp.json) · [Generate PRD command](../packages/skill/commands/generate-prd.md)

### Supported platforms

The CI matrix runs these jobs. It probes the plugin launcher, `node bin/ensure-deps.mjs`, over stdio. On macOS and Windows, the environment command then runs `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm test`, `pnpm bundle`, the portable checks and `scripts/release/smoke-mcpb.sh`.

| Platform | CI runner | Jobs |
|---|---|---|
| Linux | `ubuntu-latest` | unit, regression, e2e, environment, install |
| macOS | `macos-latest` | environment (plugin launch, the test suite and the `.mcpb` smoke), install |
| Windows | `windows-latest` | environment (plugin launch, the test suite and the `.mcpb` smoke), install |

[Platform contract](../scripts/portable-distribution.test.mjs) · [CI commands](../ci.json) · [CI runs](https://github.com/cdeust/ai-architect-mcp-spec/actions/workflows/pipeline.yml)

### What the `.mcpb` carries

The bundle, attached to each [release](https://github.com/cdeust/ai-architect-mcp-spec/releases), carries the MCP server and its launch configuration. `check_health` reports `degraded` with `skillAvailable: false` and `evidenceDbHealthy: false` for the bundle. Use the Claude Code plugin for its packaged skill and commands. [Bundle manifest](../manifest.json) · [Bundle smoke test](../scripts/release/smoke-mcpb.sh)

## Companion ecosystem

These are the plugin commands printed by the current full-profile preflight. The codebase companion applies when you supply `codebase_path`. The portable verifier is standalone.

```bash
claude plugin marketplace add cdeust/ai-architect-mcp-codebase
claude plugin marketplace add cdeust/Cortex
claude plugin marketplace add cdeust/zetetic-team-subagents

claude plugin install ai-architect-mcp-codebase@ai-architect-mcp-codebase-marketplace
claude plugin install hypermnesia-mcp@cortex-plugins
claude plugin install zetetic-team-subagents@zetetic-marketplace
```

[Preflight contract](../packages/orchestration/src/__tests__/preflight-install-advice.test.ts)

## Reproduce the checks

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm test:portable
pnpm test:portable:runtime
```

The boundary scenarios drive MCP stdio with recorded fixture responses. The portable runtime smoke test checks the tool surface through the launchers declared in the host manifests. [Boundary scenarios](../packages/mcp-server/src/__tests__/define-boundary-stdio.test.ts) · [Portable smoke test](../scripts/smoke-portable-hosts.mjs)
