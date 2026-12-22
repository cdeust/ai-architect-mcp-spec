/**
 * What a tool whose responses are held to MAX_RESPONSE_CHARS declares of
 * itself in tools/list (`_meta`). Claude Code writes a text result longer
 * than 50,000 characters to a file, and gives the model its path, unless the
 * tool declares a larger limit under this key.
 * source: https://code.claude.com/docs/en/mcp, "Raise the limit for a
 * specific tool", read 2026-12-22 (hard ceiling 500,000).
 */
import { MAX_RESPONSE_CHARS } from "@prd-gen/orchestration";
export const BOUNDED_RESULT = { "anthropic/maxResultSizeChars": MAX_RESPONSE_CHARS };
//# sourceMappingURL=bounded-result.js.map