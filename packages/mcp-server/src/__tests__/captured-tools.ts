import type { z } from "zod";
import { registerPipelineTools } from "../pipeline-tools.js";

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
 * They load with the test file, before any case: the graph under them takes
 * seconds to transform on a loaded machine, and no case or hook times that.
 * What they read of the environment they read at each call, so a case sets it
 * itself (vi.stubEnv).
 */
export function capturePipelineTools(): Map<string, CapturedTool> {
  const tools = new Map<string, CapturedTool>();
  const server = {
    registerTool(name: string, config: Omit<CapturedTool, "handler">, handler: CapturedTool["handler"]) {
      tools.set(name, { ...config, handler });
    },
  };
  registerPipelineTools(server as unknown as Parameters<typeof registerPipelineTools>[0]);
  return tools;
}
