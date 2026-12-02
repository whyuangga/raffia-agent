import type { ToolResult } from "@rune/shared";
import type { ToolSchema } from "./llm.js";

/** A model-facing tool contributed at runtime (e.g. by a DSH plugin). */
export interface ExternalTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Owner label, e.g. the plugin package name */
  owner: string;
  run(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult>;
}

const tools = new Map<string, ExternalTool>();

export const externalTools = {
  register(tool: ExternalTool): () => void {
    tools.set(tool.name, tool);
    return () => {
      if (tools.get(tool.name) === tool) tools.delete(tool.name);
    };
  },
  get(name: string): ExternalTool | undefined {
    return tools.get(name);
  },
  has(name: string): boolean {
    return tools.has(name);
  },
  list(): ExternalTool[] {
    return [...tools.values()];
  },
  schemas(): ToolSchema[] {
    return [...tools.values()].map((t) => ({
      type: "function" as const,
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  },
  clear(): void {
    tools.clear();
  },
};
