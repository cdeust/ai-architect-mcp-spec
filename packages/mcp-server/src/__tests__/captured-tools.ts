import type { z } from "zod";

export interface CapturedResponse {
  readonly content: Array<{ type: string; text: string }>;
  readonly isError?: boolean;
}

export interface CapturedTool {
  readonly description: string;
  readonly inputSchema: z.ZodRawShape;
  readonly handler: (args: Record<string, unknown>) => Promise<CapturedResponse>;
}

/**
 * The pipeline tools as production registers them, called without a transport.
 * The module is imported here, not above: it reads its environment once, when
 * it loads, so a test sets that environment first.
 */
export async function capturePipelineTools(): Promise<Map<string, CapturedTool>> {
  const { registerPipelineTools } = await import("../pipeline-tools.js");
  const tools = new Map<string, CapturedTool>();
  const server = {
    registerTool(name: string, config: Omit<CapturedTool, "handler">, handler: CapturedTool["handler"]) {
      tools.set(name, { ...config, handler });
    },
  };
  registerPipelineTools(server as unknown as Parameters<typeof registerPipelineTools>[0]);
  return tools;
}
