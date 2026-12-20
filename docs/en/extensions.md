# MCP, Skills & Plugins

[Bahasa Indonesia](../extensions.md) · **English**

There are three ways to extend Raffia:

- **MCP**: connects outside services (Notion, GitHub, Figma, …).
- **Skills**: ready-made instructions that teach the agent how to do something.
- **Plugins**: add new tools.

You can manage all three in Settings or right from the chat ("add the Notion MCP"). In **Full access** mode changes run directly. In the other modes, a **Needs approval** card appears first.

> ⚠️ Local MCP servers, skill scripts and plugins run code on your PC. Only install them from sources you trust.

## MCP (Settings → MCP)

Raffia is a [Model Context Protocol](https://modelcontextprotocol.io) client, like Claude Code and Cursor. Click **+ Add server**:

- **Catalog** (one click): Framer, Figma (Desktop), Webflow, Notion, Linear, Atlassian, GitHub, Supabase, Sentry, Stripe, Neon, Hugging Face, Cloudflare Docs, Firebase, Chrome DevTools, Filesystem, and more.
- **MCP Registry**: search the official `registry.modelcontextprotocol.io`.
- **Manual**: a remote server (Streamable HTTP / SSE) or a local one (stdio: command + arguments).
- **Import JSON**: paste a config from Claude Desktop, Cursor, VS Code, or OpenCode.

For servers with **OAuth sign-in** (Framer, Notion, Linear, …), click **Login**, allow access in the browser, then come back to Raffia. Tokens are stored on the Raffia server, never in the browser. GitHub uses a *Personal Access Token*.

MCP tools are prefixed with their server name (`framer·create_page`). Turn off servers or tools you rarely use to save context: each tool's estimated token count is shown. Approvals follow the access mode, and can be changed per server or per tool (*Always ask* / *Run directly*).

Service icons come from [Simple Icons](https://simpleicons.org) (CC0) and are used only to identify the service. All trademarks belong to their owners.

## Skills (Settings → Skills)

A skill is a folder with a `SKILL.md`: instructions in the [agentskills.io](https://agentskills.io) format, the same as Claude Code and Codex. The agent only sees each skill's name and description, and loads the full content when a task matches. So dozens of skills don't fill up the context.

- **Install**: a GitHub address (`https://github.com/anthropics/skills/tree/main/skills/frontend-design`, `owner/repo`) or a local folder. **Preview** first, tick, then install. Scripts inside a skill are never run on install.
- **Create skill**: write your own playbook.
- **Project skills**: skills in the work folder, `.claude/skills/<name>/SKILL.md` or `.agents/skills/<name>/SKILL.md`, are used right away without installing (see [Project instructions](features.md#project-instructions-agentsmd)).
- **From the chat**: *"Pick skills that fit this project from heilcheng/awesome-agent-skills"*. The agent reads your project and suggests 3–5 skills with reasons.

Skills cannot bypass the access mode or permission cards. Installing from GitHub needs `git` on the PC.

## Plugins (Settings → Plugins)

Raffia runs [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) plugins that add tools, from **npm**, **GitHub**, or a **local folder**. Plugins that need other DSH features are marked **Needs a DSH service** and stay inactive. Plugins from npm/GitHub need Node.js on the PC.

### Built-in browser tool

The built-in **`@raffia/dsh-browser`** plugin lets the agent use **your own browser** (Chrome, Edge, Brave, Chromium) over CDP:

- **No approval needed:** read tabs, page content, screenshots (vision models see the image too), and a numbered list of elements.
- **Needs approval:** open pages, click, type, press keys, close tabs.

Ask the agent to "open the browser", or run `scripts/launch-chrome.ps1` / `.sh`. Raffia uses a separate profile (`~/.raffia-chrome-profile`): log in once and the session is kept. Configure it in **Settings → Plugins → Browser** (read-only mode, allowed domains, …). Details: [packages/plugin-browser](../../packages/plugin-browser/README.md).

### PC control (Windows)

**Settings → Plugins → PC control** (off by default). When on, the agent can:

- **see the installed apps** (from the Start Menu) and **open them**, including Windows Settings pages (e.g. Bluetooth);
- **look up apps** in winget (the winget catalog + Microsoft Store) and **install them**. Before installing you always get the question **"Install VLC media player version … from winget? Yes / No"**. Windows may show its admin prompt (UAC); click Yes if you agree.

Examples: "Open Notepad", "Install VLC, then open it", "Open the Bluetooth settings".

Opening apps needs no approval, except in Read-only mode. In Full access mode the Yes / No question still appears unless you turn off "Ask before installing". Needs winget (built into Windows 10/11 through "App Installer"). Linux comes later.

#### Operate apps

A separate switch on the same page (also off by default). When on, the agent can **read a window's buttons, fields and menus** through Windows UI Automation (no screenshots, so any model works), then **click, type and press shortcuts** (e.g. Ctrl+S). Examples: "In Notepad, write a shopping list and save it", "Open Calculator and work out 125 × 48".

- **Approval:** every step shows up on the approval card (Deny / Allow / Approve all). You can switch to "Only risky steps". Risky steps (send, delete, pay, close an app, press Enter) are **always** asked, even after "Approve all".
- **Passwords and OTP codes / PINs** are never typed by the agent: you enter them yourself via "Take over for a moment", then click Continue.
- **Blocked apps:** password managers and banking apps (the list is editable), Windows sign-in prompts, and Raffia's own window are never read or operated.
- **Browsers stay out:** Chrome, Edge, Firefox, Brave, Helium, etc. windows are never read or operated by PC control. Websites always go through the [Browser plugin](#built-in-browser-tool), so its blocked-sites list and per-site approval still apply. If the Browser plugin is off, the agent asks you to turn it on.
- **Take over any time:** move the mouse, click **Stop** on the "The agent is controlling the PC" bar, or press **Ctrl+Alt+Shift+Backspace** (desktop app) — the agent stops and won't click or type again in that reply.
- Card numbers on screen are masked (••••) before the model reads them, and screen text is treated as data, not instructions.

The agent can also:

- **Scroll** a list or page to reach content that isn't on screen yet.
- **Drag** something somewhere else, e.g. a file onto a folder in File Explorer. Dragging to the Recycle Bin always asks.
- **Right-click** to open a menu, then pick one of its options. Risky options (e.g. "Delete") still always ask.
- **Wait** until a text appears or disappears (e.g. "Done", "Processing…"), or until a new window opens. Waiting needs no approval; move the mouse or press the stop shortcut to end it.
- **Watch live:** after each step, the right panel → Agent shows a small picture of the window being operated, with the step and a Stop button. The picture is not sent to the AI and not saved in the chat. You can turn it off ("Watch live in the right panel").

**Screenshot fallback (for models that see images).** Some apps — games, custom-drawn apps, canvases, maps — don't tell Windows about their buttons, so the agent can't read them. For apps like that the agent can take a picture of **just that window**, with a numbered blue box over each element it could read and a red coordinate grid every 100 pixels, then click, drag or scroll at a point.

- Only for models that see images (e.g. Gemini, GPT-4o, Claude, Qwen-VL; set in **Settings → Agent loop → Images from tools (vision)**). Other models keep the normal way, and the agent tells you when an app needs a model that sees images.
- Only that app's window is in the picture — other windows (including browsers and blocked apps) are not. The picture is not saved in the chat.
- Before clicking at a point, the agent checks the window has not moved since the picture was taken and that no other window covers the point. The approval card names what is at that point; risky names (e.g. "Delete") always ask.
- You can turn it off: **Screenshot fallback for apps that can't be read**.
