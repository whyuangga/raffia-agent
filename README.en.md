<p align="center">
  <img src="docs/assets/raffia-banner.png" alt="raffia-agent — Personal AI agent" width="100%" />
</p>

<p align="center"><a href="README.md">Bahasa Indonesia</a> · <b>English</b></p>

# Raffia Agent

A personal AI agent with a web UI and an Android mobile app (PWA + Capacitor APK), powered by **your own LLM provider** (OpenAI-compatible, no default model) and tool use (shell, read files, search files, web fetch, desktop browser).

> *Philosophy:* writing code is weaving — piece by piece, logic is woven into one whole system. Like raffia fiber: a single strand is fragile, woven tight it becomes strong.

## Language

The app speaks **Indonesian and English**. **Settings → General → Language** offers **Automatic** (default), **Bahasa Indonesia**, or **English**:

- **Automatic** follows the language of the system or browser: Indonesian → Indonesian, any other language → English. In the desktop app and the Android APK that is the language of Windows / the phone.
- The choice is saved per device (`localStorage`) and applies right away, no reload needed.
- Messages from the server that show up on screen (errors, approval cards, provider status, scheduled-task errors) follow the same language: the web UI sends `Accept-Language` with every request.
- The desktop tray menu and dialogs follow the language chosen in the app (with Automatic: the Windows language).
- The model answers in whatever language you write to it, regardless of this setting.
- The Windows installer follows the Windows language (it has no Indonesian; Indonesian Windows gets English).
- Adding UI text: write the Indonesian text right in the code, `t("Simpan")`, then add its translation to `packages/web/src/i18n/en.ts` (TypeScript rejects text that has no translation yet; `npm -w @raffia/web run test` checks placeholders & plurals). Server messages: errors & approval reasons go in the `packages/agent/src/i18n_en.ts` catalog; tool results are written in both languages with `pick(lang, "…", "…")`. The `i18n_scan` test rejects new Indonesian server text that has no translation.

## Features
- **Phase 1 — Engine & Web UI:**
  - Streaming chat (SSE) with any model you like (OpenRouter / any OpenAI-compatible endpoint, **no default model**)
  - 5 core tools: `shell`, `read_file`, `search_files`, `web_search` (DuckDuckGo, Parallel & Keenable without a key; Tavily/Exa/Brave/SearXNG optional), `web_fetch` + the `browser` tool from the built-in plugin **`@raffia/dsh-browser`** (CDP to your desktop Chrome/Edge/Brave, numbered element snapshots + screenshots for vision models)
  - **Agent Skills** (`SKILL.md`, the [agentskills.io](https://agentskills.io) format — same as Claude Code/Codex/Hermes): install from GitHub / awesome lists / folders, write your own, or ask the agent to pick skills that fit your project right from the chat
  - **MCP client** (Settings → MCP): any number of MCP servers — remote (Streamable HTTP/SSE, OAuth sign-in) or local (stdio) — from a one-click catalog (Framer, GitHub, Notion, Figma, …), the official MCP Registry, or an imported Claude/Cursor/VS Code config. See [MCP](#mcp-settings--mcp)
  - **Cross-chat memory** (Settings → Memory): Raffia remembers important facts & preferences (`memory` tool) and includes them in later chats; you can view, edit, delete, or turn it off. Passwords/tokens/API keys are refused automatically
  - **Scheduled tasks** (Settings → Scheduled tasks, or from the chat: *"every morning at 7 summarize tech news"*): daily/weekly, interval, or one-off; each run becomes a new "⏰ …" chat + a notification
  - `web_fetch` with a **free Parallel fallback** for pages that block bots, need JavaScript, or are PDFs
  - A configurable agent loop: read-only tools run **in parallel**, a step limit with an automatic final answer, a timeout per tool, temperature/max tokens
  - Collapsible sidebar with **folders** of chat sessions + **SQLite** storage
  - An agent-workspace style UI: a floating DeepSeek Harness-style sidebar (logo + **raffia-agent** + collapse button; a **Workspaces** tree: *Default workspace* + your own workspaces with their sessions, with search · view options (sort, time, expand/collapse all) · new workspace; relative times & unread dots), a **"What should we do?"** hero with the composer + chips (server host · folder · access mode **Read-only / Workspace / Full access**)
  - Session view: compact tool steps (`See N steps`, duration per step), copy & **fork session** buttons, a *Working…* indicator, a context-usage ring (shell command history lives in the right panel → **Shells**)
  - Right panel: **Files** (read-only workspace browser + a `Changed` filter via `git status` + file preview), **Agents**, **Shells**; the **Share** button copies the session link (`#/s/<id>`)
  - On desktop, the **sidebar** and **right panel** can be resized by dragging their edge (double-click = reset, ←/→ also work when focused); widths are remembered in `localStorage`
  - Light (default) / Dark theme and 3 accents (**Primal** pink default, **Abyssal** red, **Chaos** blue) in Settings
  - **Distinct typography**: the **Pliant** typeface (titles in its wide Expanded cut), bundled in the app so it looks the same on desktop, APK and PWA
  - **Smooth animations**: messages slide in, streamed text flows in with a typing dot, the Raffia logo "breathes" while thinking, tool steps move and turn into a check, Home appears in sequence with a title that scrambles into runes then "decodes", the sidebar/right panel/Settings slide in and out, a live waveform while recording. Lightweight (CSS + a little JS); **Settings → General → Animations: Full / Minimal** (Minimal = the plain look), and automatically Minimal when the device asks for reduced motion
  - **Indonesian / English UI** (see [Language](#language))
  - **Voice input → text**: click the mic button in the chat box, speak, click again — the text lands in the chat box (it is not sent right away). Or **push-to-talk**: hold the mic button (or **Ctrl+Space** on a PC) while you speak and let go — the text is sent right away. It uses **Groq Whisper** (`whisper-large-v3-turbo`, cloud, free plan), so it works in the desktop app, the APK and the browser; Indonesian/English are detected automatically. Without a Groq key Raffia uses the browser's built-in speech recognition (Chrome/Edge only)
- **Phase 2 — Android mobile (PWA + Capacitor APK):**
  - **Installable PWA:** Web App Manifest + Service Worker + single-port hosting via `npm start`
  - **Native Android APK (`packages/web/android`):** a ready-to-build Capacitor Android project with LAN / Tailscale connections (`http://<PC-IP>:3000`) + optional `RAFFIA_AUTH_TOKEN`
- **Windows desktop app (`packages/desktop`, Electron):** `Raffia-Agent-Setup.exe` installer, the server runs in the background automatically, a system tray icon, phone access with a token, start with Windows

## Layout
```
packages/shared         shared types (TS)
packages/agent          Node backend + Express + SSE + agent loop + tools + SQLite
packages/web            React + Vite frontend + PWA + Capacitor
packages/web/android    native Android project (Capacitor APK)
packages/desktop        Electron desktop app (window + tray + bundled server) & Windows installer
packages/plugin-browser built-in DSH plugin @raffia/dsh-browser (browser tool via CDP, prebuilt in lib/)
scripts                 launch-chrome.* (CDP)
docs/project-spec.md
```

## Desktop app (Windows)

The easiest way: no Node.js, git, or terminal needed.

1. Open the **[Releases](https://github.com/whyuangga/raffia-agent/releases)** page → download **`Raffia-Agent-Setup-<version>.exe`** → run it.
2. If **"Windows protected your PC"** appears, click **More info → Run anyway**. It appears because the installer is not signed with a paid code-signing certificate; you only need to do this once.
3. Raffia opens like any other app (icons on the Desktop & Start Menu). Go to **Settings → Models** → add a provider + API key.

| | |
|---|---|
| Server | starts automatically in the background when Raffia opens (port `8787`, or the next free port) and stops on **Quit** |
| Closing the window | Raffia keeps running in the **system tray** (turn off **Closing the window keeps it in the tray** in the tray menu to change this) — right-click the icon → **Quit** to really close it |
| Work folder | `Documents\Raffia` by default (the shell's working folder & the Workspace-mode boundary) — change it via the tray → **Work folder** → **Change folder…** |
| Data | `%APPDATA%\Raffia Agent` — `raffia.db` (chats, providers, settings, memory, scheduled tasks), `plugins\`, `skills\`, `backups\` (automatic backups, see [Backup & restore](#backup--restore-settings--data)), `logs\server.log`, `desktop.json`. A `.env` in this folder is read too |
| Phone access | **off** by default (this PC only, `127.0.0.1`). Tray → **Phone access (LAN/Tailscale)** opens the server to the network with a random **Access Token**; **Phone connection info…** shows the address + token for the APK. Windows will ask for Firewall permission → *Allow* for Private networks |
| Start automatically | tray → **Start automatically with Windows** (starts hidden in the tray) |
| Plugins from npm/GitHub | need [Node.js](https://nodejs.org) installed (the built-in `@raffia/dsh-browser` plugin works without Node) |
| Updates | Raffia checks GitHub Releases every 6 hours and shows a **"Version x is available · Download"** banner (Settings → General → **Updates**: check now, automatic checks, a token for private repos). Installing is manual: run the new installer over the old version, your data stays safe |
| Language | the tray and dialogs follow the language chosen in the app; with Automatic, the Windows language |

**Building the installer yourself**
- **Automatic:** every merge/push to `main` that changes `packages/**`, `package.json`, or `package-lock.json` builds the installer and publishes a **new Release** (marked *Latest*). The version is `<major>.<minor>` from `package.json` + the workflow run number, e.g. `0.1.12` → `Raffia-Setup-0.1.12.exe`. Bump `version` in `package.json` (e.g. `0.2.0`) to jump to the next series.
- PRs that touch those files build the installer as an **artifact** only (to check, no release).
- Manual: the **Actions → Desktop (Windows) → Run workflow** tab. Or push a `v1.2.3` tag for an exact version.
- On a Windows PC: `npm install` then `npm run desktop:dist` → `packages/desktop/release/Raffia-Agent-Setup-<version>.exe`.
- Try the dev version without an installer: `npm run desktop` (the server runs with the system Node; data in `%APPDATA%\Raffia-dev`).

## Running on the desktop (dev)
```bash
# 1. copy & fill in .env
cp .env.example .env
# set LLM_API_KEY, LLM_BASE_URL, and (optionally) LLM_MODEL

# 2. (optional) start a desktop browser with remote debugging for the browser tool
./scripts/launch-chrome.sh        # or launch-chrome.ps1 on Windows
#    (or let the agent open it: the browser "launch" action, or enable autoLaunch in Settings → Plugins)

# 3. install & run
npm install
npm run dev
# open http://localhost:5173
```

## Settings

Open **Settings** (bottom left of the sidebar) → seven tabs:

- **General** — theme, accent (Primal / Abyssal / Chaos; the favicon & logo follow), **Language** (Automatic / Bahasa Indonesia / English), **Animations** (Full / Minimal), server URL + token, server info, **Updates** (installed version, check GitHub Releases, GitHub token for private repos).
- **Models** — add providers without editing `.env`:
  - **Add provider** → pick a preset (OpenRouter, OpenAI, DeepSeek, Groq, Together, Mistral, Ollama, LM Studio, …), enter the API key.
  - **Add a custom provider** → name + OpenAI-compatible base URL (oMLX, vLLM, LiteLLM, omni-route, etc.).
  - **Test connection & fetch models** calls `/models`; then tick the models that should appear in the composer's model picker.
  - API keys are stored in the agent server's SQLite and **never sent back to the browser** (only a hint like `sk-…abcd`).
  - The provider from `.env` (`LLM_BASE_URL`/`LLM_API_KEY`) still shows up as a read-only provider.
- **Plugins** — top: **Built-in plugin settings** (see below). Bottom: install [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) plugins from three sources:
  - **npm** — the *Browse* tab → npm (keyword `dsh-plugin`, catalog: [dsh-plugin.org](https://dsh-plugin.org)), or `package-name@version`.
  - **GitHub** — the *Browse* tab → GitHub ([topic `dsh-plugin`](https://github.com/topics/dsh-plugin)), or the *Custom* tab: `owner/repo`, `owner/repo#v1.2.0`, `owner/repo/packages/name` (monorepo), `https://github.com/owner/repo/tree/main/packages/x`. Raffia clones into `.raffia/plugins/sources/`, installs dependencies, and runs `build` if the repo has no build output. **Update** = fetch the latest commit.
  - **Local folder** — the *Custom* tab → a path on the agent machine (e.g. `~/dev/my-dsh-plugin`). The folder is symlinked (not copied), so after editing/building just click **Reload**. Packages missing from your folder (`@deepseek-ai/dsh-tools`, `schemastery`, `cordis`) come from Raffia's runtime. Raffia never changes or deletes your folder.
  - Raffia runs plugins in the Cordis runtime and provides the `tools` service, so plugins that register tools (`ctx.tools.register(defineTool(...))`) can be used by the agent right away.
  - Plugins that need other DSH services (UI, sessions, memory, `fs`, …) show up as **Needs a DSH service** and stay inactive.
  - Plugins are installed into `.raffia/plugins` (change via `RAFFIA_PLUGINS_DIR`); turn them all off with `RAFFIA_DISABLE_PLUGINS=1` (including the built-in browser plugin).
  - **From the chat:** the agent can search (`find_plugins`), install (`install_plugin`), turn on/off, reload/update, and uninstall plugins (`set_plugin`). In **Full access** it runs directly; in Read-only/Workspace a **Needs approval** card appears. New tools from a plugin can be used in the very next step.
  - ⚠️ Plugins run code with full access on the agent machine — only install from sources you trust.
- **MCP** — connect MCP servers (Framer, GitHub, Notion, Figma, …) from the catalog, the MCP Registry, manually, or by importing JSON; OAuth sign-in; manage tools & approvals. See [MCP](#mcp-settings--mcp).
- **Skills** — install/write/manage Agent Skills (`SKILL.md`). See [Agent Skills](#agent-skills-settings--skills).
- **Memory** — facts & preferences remembered across all chats: add, edit, delete, turn off. See [Memory & scheduled tasks](#memory--scheduled-tasks).
- **Scheduled tasks** — prompts Raffia runs on its own on a schedule; each run becomes a new chat.

### Built-in plugin settings

*Settings → Plugins → Built-in plugin settings* has five cards. Everything is stored in the server's SQLite (`settings` table) and applies to the next message without a restart.

| Card | Contents |
|---|---|
| 🌐 **Web search & fetch** | `web_search` provider: **DuckDuckGo** (default, free, no key), **Parallel** (free without a key through its Search MCP, lower limits; with an API key it uses the Search API in *fast* mode, $1/1,000 searches: the Build plan without a card gets sign-up credit and stops when it runs out, adding a card unlocks $5/month of free credit; if the credit runs out or the key has a problem, Raffia falls back to the free keyless mode automatically), **Keenable** (free without a key through its public route, limited per IP; a free key without a card gives 100,000 requests/month, with the remaining allowance read from search responses; if the allowance runs out or the key has a problem, Raffia goes back to the keyless route), **Tavily** (API key, free plan), **Exa** (API key, $10/month free credit without a card; *lite* mode at $4/1,000 searches, the cost of each search is added up on the status card; used-up credit = paused for 6 hours), **Brave Search** (API key, free credit needs a credit card), **SearXNG** (your own instance URL). Automatic fallback when a provider fails (DDG → Parallel → SearXNG → Tavily → Keenable → Exa → Brave, those that are set up); a provider that hits a limit/captcha is **paused** (10 minutes; a wrong key 30 minutes; other errors 1 minute) and tried last until the pause ends; the **Provider status** card shows ready/paused (+ a *Try again* button), this month's usage, the remaining quota (**Tavily** from `GET /usage`, **Brave** from headers), and for Parallel the number of searches made with the key + an estimated cost; number of results, region & language (Indonesia by default), SafeSearch, blocked domains (removed from results + refused by `web_fetch`), `web_fetch` timeout & text length, the **Parallel `web_fetch` fallback** (free, for pages that block bots / need JavaScript / PDFs; local & LAN addresses are never sent), and a **Test search** button. API keys are never sent back to the browser; `PARALLEL_API_KEY` / `KEENABLE_API_KEY` / `TAVILY_API_KEY` / `EXA_API_KEY` / `BRAVE_API_KEY` / `SEARXNG_URL` in `.env` are used as a fallback. |
| `>_` **Shell** | Timeout per command (default 60 s; child processes are stopped too), max output to the model (start + end are kept), **ask before every command**, extra blocked patterns (regex/text; the built-in list stays on), and the shell choice (`/bin/bash`, `zsh`, `powershell.exe`, …). |
| ✦ **Agent loop** | Max tool steps per answer (default 20) + when the limit is reached: **write a final answer** (the model summarizes without tools) or stop; **parallel read-only tools** (`read_file`, `search_files`, `web_search`, `web_fetch`, plugin read actions; max 4 at once) while shell & browser actions stay sequential; a timeout per tool (time spent waiting for approval is not counted); **vision**: send browser screenshots to the model (Automatic for models known to see images — GPT-4o/4.1/5, Claude, Gemini, Qwen-VL, Llama 4, Gemma 3, Pixtral, … — or Always/Never, plus extra model-name patterns) and max images per request; temperature & max answer tokens. |
| 🎤 **Voice input** | The composer's mic button: **click to start recording, click again to finish** → the audio goes to the Raffia server → **Groq Whisper** → the text is inserted in the chat box (not sent automatically). **Push-to-talk:** hold the mic button or **Ctrl+Space** while you speak, let go → the text is sent right away (turn off *Send when released* to only fill the chat box; per-device setting). Enter a **Groq API key** once ([console.groq.com/keys](https://console.groq.com/keys); `GROQ_API_KEY` in `.env` is used as a fallback; the key is never sent to the browser), pick the **Turbo** model (default, fast) or **Large v3** (most accurate), and the language (**Auto** = detect, or lock it to one language). **Custom vocabulary**: a list of names/projects/technical terms (e.g. *Raffia, FreeLLMAPI, Tailscale*) sent to Whisper as its `prompt` so they are spelled right (max ~600 characters). Groq free plan: ~2,000 recordings / 8 hours of audio per day, max 25 MB per recording (Raffia stops automatically after 10 minutes); when the limit is hit Groq refuses for a while and the message shows next to the mic. Without a key: the browser's built-in speech recognition (Chrome/Edge only — not in the desktop app or the APK). The microphone needs a secure context: the desktop app, the APK, `localhost`, or HTTPS (not `http://<LAN-IP>` in a phone browser). |
| 🌐 **Browser** | The `@raffia/dsh-browser` plugin configuration as a form: CDP URL, launch the browser automatically, browser path & profile folder, read-only mode, allowed domains, max elements per snapshot, screenshots to vision models, the on/off toggle & **Reload**. |

API: `GET`/`PATCH /api/settings/builtin`, `POST /api/settings/web-search/test`, `POST /api/transcribe` (body = raw audio, `Content-Type` = the audio type → `{ text }`).

### Built-in plugin: `@raffia/dsh-browser` (desktop browser via CDP)

Raffia ships one DSH plugin that is **already built** (`packages/plugin-browser/lib`) and active automatically — it shows up in *Settings → Plugins* with a **Built into Raffia** badge (cannot be uninstalled, can be turned off with the toggle). It adds a `browser` tool so the agent can use **your own browser** (Chrome/Edge/Brave/Chromium, including its logged-in sessions):

| Action | Approval | Notes |
|---|---|---|
| `status` · `list_tabs` · `get_text` · `screenshot` | free | read the tab list, page content (`selector`/`ref`, `include_links` options), a PNG screenshot into `~/.raffia/screenshots` (`full_page` option) — vision models also **see** the image |
| `snapshot` | free | a **numbered** list of visible interactive elements (`[3] button "Buy now"`, `[4] textbox "Email" value="…"`, `[6] combobox dipilih="Jakarta" opsi: …`) + title & scroll position — the main way a text model "sees" the page |
| `scroll` | free | `direction` down/up/top/bottom, or to a `ref` |
| `launch` · `open_url` · `navigate` · `click` · `type` · `press` · `close_tab` | **Needs approval** | open the browser/a tab, change pages, click, type / pick a dropdown option (`submit` option), keyboard keys, close a tab — `click`/`type`/`press` accept a `ref` from the snapshot; the approval card names the element (e.g. *button "Buy now" [ref 4]*) |

- To connect: run `scripts/launch-chrome.sh` / `.ps1`, ask the agent to "open the browser" (the `launch` action), or set `autoLaunch: true`. Raffia uses a dedicated profile `~/.raffia-chrome-profile` (Chrome 136+ refuses remote debugging on the default profile) — log in once, the session is kept.
- **Configuration** (the *Configure* button): `cdpUrl` (default `CDP_TARGET` / `http://127.0.0.1:9222`), `autoLaunch`, `readOnly`, `browserPath`, `userDataDir`, `screenshotDir`, `allowHosts` (limit domains for `open_url`/`navigate`), `maxTextChars`, `timeoutMs`, `maxSnapshotElements` (150), `screenshotToModel` (true). Easiest through the **Browser** card in *Built-in plugin settings*.
- Approvals use the real DSH contract: the plugin listens to `tools/pre-execute` and returns `{ kind: 'ask' }` for risky actions. Raffia runs that waterfall for **every** plugin tool and shows a **Needs approval** card — so other DSH plugins that use `ask`/`deny` are protected too. If a plugin provides its approval text in both languages (`displayReason: { id, en }`), the card follows the UI language.
- The same package works in DeepSeek Harness: `dsh plugin --profile web add @raffia/dsh-browser` (it has `dsh.bundle.patch` + `cordis.patch.yml`). Details: [`packages/plugin-browser/README.md`](packages/plugin-browser/README.md).
- After changing `packages/plugin-browser/src`, run `npm -w @raffia/dsh-browser run build` (automatic in `npm run dev` / `build`), then click **Reload**.

## Memory & scheduled tasks

- **Memory:** a list of short facts (max 200; the newest ±4,000 characters are sent to the model). The agent saves through the `memory` tool (add/update/delete/list) when you mention something lasting or say *"remember …"*; turn off *The agent may save on its own* if you only want it to save when asked. Stored in SQLite (`settings.memory`).
- **Scheduled tasks:** the PC's local time; they only run while Raffia is running, and a run missed by less than 12 hours is caught up once when Raffia opens. One run at a time, max 15 minutes per run. Each run = a new chat with the task's model, provider, and access mode; approval cards are refused automatically (nobody is there to answer), so pick a mode that is enough for the task. From the chat: `schedule_task` / `list_tasks` / `cancel_task` (Full access directly; other modes through an approval card). A scheduled task cannot create scheduled tasks.
- **New-version notice (desktop):** the server checks the GitHub Releases of `whyuangga/raffia-agent` every 6 hours and shows *"Version x is available · Download"*. While the repo is private, enter a fine-grained token (Contents: Read-only) in Settings → General → Updates, or set `GITHUB_TOKEN`, or log in with `gh auth login` on that PC. The repo can be changed (`RAFFIA_UPDATE_REPO`).

## Backup & restore (Settings → Data)

- **Download backup** → one `.raffia-backup` file with everything: chats & folders, model providers, plugins (list + settings), MCP servers, skills (SKILL.md folders), memory, scheduled tasks, built-in settings and the browser's display preferences (theme, accent, language). The working folder (your project files) is not included.
- **API keys & tokens are left out** unless you tick *Include API keys & tokens*. Then the file is **locked with a password** (scrypt + AES-256-GCM, at least 8 characters); without that password it cannot be opened.
- **Restore from a file**: the backup's contents are shown first (date, number of chats/providers/MCP servers/…) and only replaced after you confirm. Before replacing anything Raffia makes a **"Before restore"** copy, so a restore can be undone. The restore runs in one transaction: if it fails, your current data is unchanged.
- A backup without keys restored on the same PC keeps the keys already there, **only when the address matches** (a provider with the same base URL, an MCP server with the same URL/command) — a token is never handed to a different server.
- **Automatic backups** (default: daily, keep the last 7; weekly / 3–30 files possible) in Raffia's data folder: `%APPDATA%\Raffia Agent\backups` (desktop), `.raffia/backups` (dev), or `RAFFIA_BACKUP_DIR`. Local backups contain the keys without a password, just like `raffia.db` next to them. The first one is made a few minutes after Raffia starts (skipped while Raffia is still empty).
- npm/GitHub plugins that are not installed on the new PC are listed after the restore; reinstall them from Settings → Plugins.

## MCP (Settings → MCP)

Raffia is an **MCP client** ([Model Context Protocol](https://modelcontextprotocol.io)) like Claude Code, Cursor and Codex: connect as many MCP servers as you like and the agent can use their tools right away.

- **The + Add server button** opens a catalog, so there are no links to type:
  - **Catalog** (one click): Framer, Figma (Desktop), Webflow, Notion, Linear, Atlassian (Jira & Confluence), GitHub, Supabase, Sentry, Stripe, Neon, Hugging Face, Cloudflare Docs, Firebase, Chrome DevTools, Filesystem, Memory, Sequential Thinking, Everything — each with its service icon. Entries that need a token show a single field plus a "Get one" link.
  - **MCP Registry** — search the official `registry.modelcontextprotocol.io` (needs internet). Remote servers are used directly; npm/PyPI/OCI packages run locally through `npx` / `uvx` / `docker`. Reverse-DNS names (e.g. `com.notion/mcp`) are verified by the domain owner. Another registry with the same API: `RAFFIA_MCP_REGISTRY_URL`.
  - **Manual** — remote (**Streamable HTTP**, falling back to legacy **SSE** when needed) with headers/token, or local (**stdio**: command, arguments, env, working folder).
  - **Import JSON** — paste `mcpServers` from Claude Desktop / Cursor, `servers` from VS Code (JSONC), or `mcp` from OpenCode. **Export** produces the `mcpServers` format (secrets masked unless ticked).
- **OAuth sign-in:** for servers such as Framer, Notion, Linear — click **Login**, the browser opens, click *Allow*, come back to Raffia. Tokens are stored on the Raffia server (SQLite) and **never sent to the browser**; refresh tokens are used automatically. Callback address: `<Raffia address>/api/mcp/oauth/callback`.
  - Framer: the official server `https://mcp.framer.com/mcp` — the Framer editor does not need to be open; paste a project link in chat.
  - GitHub: the official remote server only accepts OAuth from registered apps, so use a **Personal Access Token**.
  - Figma: the online server only accepts clients approved by Figma; use **Figma (Desktop)** (the Figma Desktop app's local server, Dev Mode).
- **Tool names** are prefixed with the server: `mcp__framer__create_page` (shown as `framer·create_page`).
- **Save context:** turn servers or single tools off (*Tools & approvals*); each tool's estimated tokens are shown, and the composer's context ring includes the active MCP tools. Servers connect on first use and reconnect automatically.
- **Approvals** follow the 3 access modes: Read-only & Workspace → an approval card for tools that can change something (tools marked `readOnlyHint` run directly); Full access → run directly. Per server you can switch to *Always ask* / *Never ask*, and per tool to *Always ask* / *Run directly* (e.g. Framer `publish` always asks).
- **Status card** per server: Connected / Needs sign-in / Error (+ process log for local servers), tool count, **Test connection** button.
- **From chat:** *"add the Framer MCP"* → `find_mcp_servers` / `add_mcp_server` / `set_mcp_server` (enable, disable, reconnect, logout, remove). Full access runs directly; other modes go through an approval card. Servers that need sign-in return a sign-in link.
- Turn the whole feature off with `RAFFIA_DISABLE_MCP=1`.
- ⚠️ Local (stdio) servers run a command on the PC where Raffia runs — only add ones from sources you trust.
- Service icons come from [Simple Icons](https://simpleicons.org) (CC0) and are used unmodified only to identify the connected service; all trademarks belong to their respective owners and do not imply endorsement. Unrecognised Registry/imported servers use their initial.

## Agent Skills (Settings → Skills)

A skill = **ready-made instructions** in a folder with a `SKILL.md` (frontmatter `name` + `description`, then Markdown) plus optional supporting files (`reference.md`, `scripts/…`). Plugins add *abilities* (new tools); skills teach the agent *how* to use the abilities it already has.

- **Progressive loading:** the agent only sees `id: description` of active skills in the system prompt. When a task matches, it calls `use_skill` to load the full content (and `use_skill file=…` for supporting files) — so dozens of skills do not fill the context.
- **Priority:** Raffia's rules & the access mode → the user's instructions → skills. Skills cannot bypass approval cards. Scripts inside a skill are **never run on install**; the agent can only run them through the `shell` tool according to the access mode.
- **Install tab:** a GitHub URL (`https://github.com/anthropics/skills/tree/main/skills/frontend-design`), `owner/repo`, `owner/repo/path#ref`, or a local folder → **Preview** lists every `SKILL.md` found, the number of files & scripts, and the SKILL.md content → tick → **Install**. Catalog repos such as [`heilcheng/awesome-agent-skills`](https://github.com/heilcheng/awesome-agent-skills) (no SKILL.md) are shown as a filterable list of links you can preview one by one.
- **Installed tab:** on/off toggle, view SKILL.md, **Update** (GitHub: latest commit · local: copy again), **Uninstall**. Each skill's origin is labeled: *Built into Raffia*, *GitHub*, *Local*, *Made by you*. Skills with `requires: [tool_name]` whose tool is missing are marked **Needs tools** and hidden from the agent.
- **Create skill tab:** write your own playbook (id `user/<name>`), editable any time.
- **From the chat:** ask *"Pick skills that fit this project from heilcheng/awesome-agent-skills"*. The built-in skill `raffia/skill-finder` guides the agent: read the project (`read_file`/`search_files`) → `list_skills` → `preview_skills` (with keywords) → suggest 3–5 skills with reasons → `install_skill` after you agree. Skills can also be turned on/off/uninstalled from the chat (`set_skill`).
- **Approvals from the chat** (same as plugins, see *Settings → Plugins* above): **Full access** → runs directly without a card; **Read-only / Workspace** → a **Needs approval** card (for installs it lists the skills & the number of scripts).
- Storage: `.raffia/skills/<namespace>/<name>/` (change via `RAFFIA_SKILLS_DIR`; desktop app: `%APPDATA%\Raffia Agent\skills`). Namespace = the GitHub repo owner (`anthropics/pdf`), `local/…`, `user/…`, `raffia/…`, so the same name from different sources does not clash. Skill folders you copy there by hand are picked up too.
- GitHub is fetched with `git` (shallow + sparse checkout: only the chosen skill folders are downloaded), so the agent machine needs `git`.

## Using it on an Android phone (Phase 2)

### Option A — Instant install as a PWA (no Android Studio)
1. On the PC, build and run the single-port server:
   ```bash
   npm run build
   npm start
   ```
   The terminal shows `Mobile / LAN URL: http://192.168.x.x:3000` (or use your PC's Tailscale IP).
2. Open that address in **Chrome on Android** → open **Settings (`⚙`)** at the bottom left of Raffia → **General** → **Install** (or the Chrome menu → *Add to Home screen / Install app*).

### Option B — Build the native Android APK (Capacitor)
1. Make sure the Android SDK / Android Studio is installed on your PC, then sync the web bundle to Android:
   ```bash
   npm run mobile:sync
   ```
2. Open it in Android Studio or build a debug APK directly with Gradle:
   ```bash
   npm run mobile:open
   # or build the APK file directly:
   npm run mobile:apk
   # APK output: packages/web/android/app/build/outputs/apk/debug/app-debug.apk
   ```
3. When the APK opens for the first time, enter your PC's server address (e.g. `http://192.168.1.10:3000` or the Tailscale IP) and the `RAFFIA_AUTH_TOKEN` if it is enabled in `.env`.

## Security
- **Workspace access modes** (the same vocabulary as the DeepSeek Harness sandbox), chosen with the chip on Home or in the session composer; **Workspace** by default, saved per session:

  | Mode | `read_file` / `search_files` | `shell` (your own shell) |
  |---|---|---|
  | **Read-only** (`read-only`) | ✅ inside the workspace | read commands only (`ls`, `cat`, `grep`, `rg`, `find`, `git status/log/diff`, …) without redirects to files |
  | **Workspace** (`workspace-write`) | ✅ inside the workspace | may change files **inside the workspace** (+ `/tmp`); writing outside the folder, `sudo`, global installs (`npm -g`, `pip install` outside a venv, `apt`/`brew`) ask for approval |
  | **Full access** (`danger-full-access`) | ✅ inside the workspace | no folder limits |

  Commands outside the mode are **not refused outright**: Raffia shows a "Needs approval" card for a **one-time approval** (like DSH sandbox escalation). Destructive patterns (`rm -rf /`, `mkfs`, `curl … | sh`, …), extra blocked patterns, `confirmEach`, and the timeout in Settings → Shell apply in every mode.
- **Shell choice** (Settings → Plugins → Shell), no typing paths: **Auto** (default), PowerShell 7 (`pwsh`), Windows PowerShell, Command Prompt, Git Bash, Bash, Zsh, sh, System default, or Custom. The list is detected on the Raffia server machine, and there is a **Test shell** button.
  - **Auto** order: on Windows `pwsh` → `powershell.exe` → `cmd.exe`; on macOS/Linux `$SHELL` (bash/zsh/sh) → bash → sh.
  - PowerShell runs with `-NoProfile -NonInteractive -EncodedCommand`, so there are no quoting problems. The model is told the active shell so it writes the right syntax.
  - The access modes understand **bash, PowerShell, and cmd** syntax: cmdlets and aliases (`gci`, `Remove-Item`, `Out-File`, …), Windows paths (`C:\…`, `$env:USERPROFILE`, `%TEMP%`), and the registry (`HKCU:\`).
  - The built-in guard also blocks `Format-Volume`, `iwr … | iex`, `Remove-Item -Recurse C:\`, `diskpart`, `bcdedit`, `reg delete HKLM`, and the like.
- ⚠️ Access modes are **Raffia's rules** that read the command text (`packages/agent/src/access.ts`), **not an OS sandbox**. Scripts that get run (`python x.py`, `npm run …`) can still do anything your user can. For real isolation, run Raffia in a VM/container.
- The `browser` tool (built-in plugin): read-only actions (`status`, `list_tabs`, `get_text`, `screenshot`) are allowed directly; risky actions (`launch`, `open_url`, `navigate`, `click`, `type`, `press`, `close_tab`) require the user's approval in the UI (without a UI channel they only run in Workspace/Full access mode). `readOnly` mode turns risky actions off entirely; `allowHosts` limits domains.
- When accessed over a shared Wi-Fi network, set `RAFFIA_AUTH_TOKEN` in `.env` so every `/api/*` endpoint is protected by a Bearer token.
- API keys & tokens (providers, web search, GitHub for updates) are stored in `.env` (ignored, never committed) or in the server's SQLite through Settings; they are never sent back to the browser, only a hint.
- **Full access warning**: the first time you pick Full access a short confirmation appears, then never again. The mode's behavior does not change.
- **Memory** is sent to the model with every message; text that looks like a password/token/API key is refused. **Scheduled tasks** run unattended: approval cards are refused automatically, so a task can only do what its access mode allows.
- **The Parallel `web_fetch` fallback** sends public URLs that could not be read to Parallel's server; turn it off in Settings → Plugins → Web search & fetch if you don't want that.

See the full specification (in Indonesian) in [`docs/project-spec.md`](docs/project-spec.md).
