import type { AccessMode, ConfirmRemember, ToolResult, UiLang } from "@raffia/shared";
import type { ToolSchema } from "./llm.js";
import type { AskFn } from "./ask.js";

export interface ExternalToolContext {
  signal?: AbortSignal;
  /** Workspace access mode of the current chat */
  mode: AccessMode;
  /** mode !== "read-only" (kept for older plugin hosts / gates) */
  trusted: boolean;
  /** Ask the user to approve a step (Raffia's "Butuh izin" card); `extra.remember` adds "Selalu izinkan di <site>" */
  confirm?: (tool: string, action: string, args: Record<string, unknown>, reason?: string, extra?: { remember?: ConfirmRemember }) => Promise<boolean>;
  /** UI language of the chat, for Raffia's own messages */
  lang?: UiLang;
  /** The chat's work folder (files the tool saves or reads belong here) */
  workspaceDir?: string;
  /** Ask the user multiple-choice questions (absent when nobody is watching, e.g. scheduled runs) */
  ask?: AskFn;
  /** Id of the agent reply this call belongs to; `onTurnEnd` gets it when the reply is finished */
  turnId?: string;
}

/** A model-facing tool contributed at runtime (e.g. by a DSH plugin). */
export interface ExternalTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Owner label, e.g. the plugin package name */
  owner: string;
  run(args: Record<string, unknown>, ctx: ExternalToolContext): Promise<ToolResult>;
  /** DSH `isConcurrencySafe(args)`: true when this call may run in parallel with others */
  isConcurrencySafe?(args: Record<string, unknown>): boolean;
  /** Called when an agent reply that may have used this tool has finished (cleanup, e.g. closing browser tabs) */
  onTurnEnd?(turnId: string): void | Promise<void>;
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
  /** An agent reply finished: let the tools clean up (errors are ignored; never blocks the reply). */
  endTurn(turnId: string): void {
    for (const t of tools.values()) {
      if (!t.onTurnEnd) continue;
      try {
        void Promise.resolve(t.onTurnEnd(turnId)).catch(() => undefined);
      } catch {
        /* a plugin's cleanup must not break the chat */
      }
    }
  },
};
