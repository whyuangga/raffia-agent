/**
 * Settings → Editor: the configuration a code editor needs to run Raffia as its ACP agent (`Raffia acp`).
 * Zed: settings.json → agent_servers (type "custom"); JetBrains AI Assistant: ~/.jetbrains/acp.json.
 */
export const ACP_AGENT_NAME = "Raffia Agent";

export interface AcpCommand {
  command: string;
  args: string[];
}

/** Paste into Zed's settings.json (merged with the existing settings). */
export function zedSnippet(cmd: AcpCommand): string {
  return JSON.stringify({ agent_servers: { [ACP_AGENT_NAME]: { type: "custom", command: cmd.command, args: cmd.args, env: {} } } }, null, 2);
}

/** Contents of ~/.jetbrains/acp.json (or the agent entry to add to it). */
export function jetbrainsSnippet(cmd: AcpCommand): string {
  return JSON.stringify({ agent_servers: { [ACP_AGENT_NAME]: { command: cmd.command, args: cmd.args, env: {} } } }, null, 2);
}

export function jetbrainsConfigPath(platform: string): string {
  return platform === "win32" ? "%USERPROFILE%\\.jetbrains\\acp.json" : "~/.jetbrains/acp.json";
}

export function zedSettingsPath(platform: string): string {
  return platform === "win32" ? "%APPDATA%\\Zed\\settings.json" : "~/.config/zed/settings.json";
}
