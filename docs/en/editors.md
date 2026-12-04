# Code editors: Zed and JetBrains

[Bahasa Indonesia](../editors.md) · **English**

Raffia can be the AI agent in editors that support the [Agent Client Protocol (ACP)](https://agentclientprotocol.com): **Zed** and **JetBrains** IDEs (IntelliJ, PyCharm, WebStorm, … with the AI Assistant plugin). The editor runs the `Raffia acp` command, which connects to the Raffia on your PC. It uses the same models, MCP servers, skills, memory and access modes as the app.

## Setup

Easiest: open **Settings → Code editor** in the desktop app and copy the configuration. The app's location is already filled in.

**Zed**: Agent Panel → Settings → **External Agents** → **Add Agent → Add Custom Agent**, then paste. Or write it straight into `settings.json` (`%APPDATA%\Zed\settings.json` / `~/.config/zed/settings.json`):

```json
{
  "agent_servers": {
    "Raffia Agent": {
      "type": "custom",
      "command": "C:\\Users\\you\\AppData\\Local\\Programs\\Raffia Agent\\Raffia.exe",
      "args": ["acp"],
      "env": {}
    }
  }
}
```

**JetBrains**: AI Chat → agent picker → **Add Custom Agent**, or create `~/.jetbrains/acp.json` (Windows: `%USERPROFILE%\.jetbrains\acp.json`) with the same content, minus the `"type"` line. Restart AI Chat, then pick **Raffia Agent**.

| Installed as | `command` and `args` |
|---|---|
| Windows | `…\Raffia.exe` · `["acp"]` |
| Linux AppImage | `/path/Raffia-Agent-<version>.AppImage` · `["acp", "--no-sandbox"]` |
| Linux `.deb` | `raffia` · `["acp"]` |
| From source | `npm run acp`, or `node packages/agent/dist/acp_cli.js` |

## How it works

- **Raffia not running?** It starts automatically, hidden in the tray. On the first start, allow up to about 60 seconds.
- The **project folder** open in the editor becomes the session's working folder: the shell, files, and the Workspace-mode boundary.
- **Permission cards** (Allow / Deny) appear in the editor and stay valid for 60 seconds, just like in the app.
- Pick the **access mode** and **model** from the editor's menus. The last choice is remembered.
- **Sessions** from the editor show up in Raffia's sidebar with a `</>` icon. You can continue them in the app, or reopen them from the editor's history.
- MCP servers configured in the editor are **not** used. Raffia uses its own (Settings → MCP).

## Troubleshooting

- Make sure there is a model in **Settings → Models**.
- Moved or renamed the AppImage? Copy the configuration again.
- Raffia server at another address? Set `RAFFIA_URL` (e.g. `http://127.0.0.1:3000`) in `env`, plus `RAFFIA_AUTH_TOKEN` if you use a token.
- Raffia's log: tray → **Open server log**. Messages from `Raffia acp` itself are in the editor's log (Zed: the `dev: open acp logs` command).
