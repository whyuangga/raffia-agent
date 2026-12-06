# Features & Settings

[Bahasa Indonesia](../features.md) · **English**

Open **Settings** with the button at the bottom left of the sidebar.

| Tab | Contents |
|---|---|
| **General** | light/dark theme, accent (Primal / Abyssal / Chaos), language, animations (Full / Minimal), example tasks on Home, server address, updates |
| **Phone access** | see [Phone access](phone.md) |
| **Code editor** | see [Code editors](editors.md) |
| **Models** | AI providers and models |
| **Plugins** | plugins, plus the built-in settings: web search, shell, agent loop, voice input, browser |
| **MCP** · **Skills** | see [MCP, Skills & Plugins](extensions.md) |
| **Memory** · **Scheduled tasks** | see below |
| **Data** | backup and restore |

## Example tasks

Under the Home chat box are a few example tasks. Click one to fill the chat box (it is not sent right away), edit it if needed, then send. Hide them with the **×** button, and show them again in **Settings → General**.

## Models

- **Add provider**: pick a preset (OpenRouter, OpenAI, DeepSeek, Anthropic, Google Gemini, Groq, Mistral, xAI, Together AI, Ollama, LM Studio) or create a **custom provider** with an OpenAI-compatible address (vLLM, LiteLLM, FreeLLMAPI, …).
- **Test connection & fetch models** reads the model list. Tick the ones that should appear in the model picker.
- API keys are stored on the Raffia server and **never sent back to the browser**. You only see a hint like `sk-…abcd`.
- **Thinking level**: for models that can "think" first (OpenAI o-series and GPT-5, gpt-oss, Gemini 2.5 and later, and reasoning models on OpenRouter such as Claude, DeepSeek R1, Qwen3), open the model picker and choose **Automatic / Off / Low / Medium / High**. Higher means more careful answers, but slower and more tokens. The choice is remembered per model and shown small next to the model name. **Automatic** = the provider's default. **Off** only appears for models that can stop thinking. If the provider rejects the setting, Raffia asks again without it (the chat keeps going), tells you with a short message, and the choice goes back to Automatic.

## Web search

The `web_search` tool can use several providers. Free without a credit card:

| Provider | Notes |
|---|---|
| **DuckDuckGo** | default, no key |
| **Parallel** | no key (lower limits), or with an API key |
| **Keenable** | no key (limited per IP), or a free key with 100,000 requests/month |
| **Exa** | API key, $10/month free credit |
| **Tavily** | API key, free plan |
| **SearXNG** | your own instance's address |

Brave Search is supported too (its free credit needs a credit card). If a provider fails or hits a limit, Raffia tries another one and pauses that provider for a while. The **Provider status** card shows which are ready, this month's usage, and the remaining quota.

`web_fetch` reads web pages. For pages that block bots, need JavaScript, or are PDFs, there is a free fallback through Parallel (local and LAN addresses are never sent; it can be turned off).

## File changes & the Restore button

- Every file Raffia creates, edits, moves or deletes shows up in the chat as red/green lines (a diff).
- The **Restore** button under Raffia's reply puts back every file changed since that message. First it lists the files and flags any you changed again yourself.
- Tick **Also remove the chat from this message on** to start over: your message goes back into the text box.
- Pressed it by mistake? Click **Undo** in the bar above the text box: the files (and any removed chat) come back as they were before the restore. It works until you send a new message.
- A **forked** session keeps the restore points of the messages it copied.
- Changes made through the **shell** can't be undone automatically. Raffia warns you when shell commands ran since that message.

## Result files & website preview

- After Raffia creates or changes files, the main one shows up in the right panel, and all result files appear as small buttons under the reply. Click one to open it again.
- **Websites** (`.html` files) run live and refresh every time Raffia changes them. The `</>` button shows the code.
- Markdown, text, code, pictures, audio and video show right in the panel.
- **Excel, Word, PDF**: the PC app has an **Open in app** button; the browser and phone get a **Download** button.
- **Open in file manager** (PC app): the folder button at the top of the right panel, or a workspace's **⋯** menu in the sidebar. All sidebar workspaces share the same working folder.
- Turn it off in **Settings → General → Open result files automatically**. The file buttons under replies stay.
- Previewed websites run locked down: they can't use the Raffia server, and the data they store is gone on reload. Programs and scripts are never run from the panel.

## Choice cards

When your request is unclear and the choice changes the result (file format, style, audience), Raffia asks with a choice card: click an option, press **1–9**, or pick **Write my own…**. **Skip** lets Raffia pick the most sensible option itself. No answer within 10 minutes counts as skipped. In Zed, each question shows up as a permission prompt with the same options.

## Work steps

Raffia's steps are written in plain words: **Reading report.docx** while it runs, then **Read report.docx** when done. Hover a step to see its technical form. When there are many steps, the heading sums them up, for example "12 files read, 4 searches, 2 files changed". Click it to see every step. Replies that used tools or took a while end with **Worked for 2m 14s**. Time spent waiting for you (approvals or choice cards) is not counted.

After a long task (5 steps or more, or 1 minute or more), the reply ends with a **Summary** card: what was done, how long it took, and the changed files with lines added and removed. Click a file name to open it in the right panel. Once there is a reply, the chat box says **Add a follow-up…** so you can carry on right away.

## Plan mode

Click **Plan** in the chat box (or press **Shift+Tab**) to have Raffia draft a plan before changing anything. While it's on, Raffia may only read files, search, search the web and ask you questions. Writing, editing or deleting files and running commands are blocked by the app.

The result is a **Plan** card: a short summary, the files it will touch, things to watch out for, and a task list. You can edit, add or remove tasks, or just reply in the chat to change the plan. Click **Run** to start: Plan mode turns off, Raffia works within the current access mode, and the tasks are ticked off one by one. File changes can still be undone with **Restore**.

## @files and /commands

Type **@** in the chat box to pick a file or folder from the workspace. Type part of its name, then pick it with the arrow keys and Enter (or click it). When you send the message, the file's contents go along with it, so Raffia doesn't have to look it up first. For a folder, its list of contents goes along. Secret files such as `.env` and keys are never included. In your message bubble, `@file` is highlighted and opens in the right panel when clicked.

Another way: **drag a file or folder from the right panel into the chat box**, then write what to do, e.g. "delete @notes.md" or "tidy up @docs/". On a phone, open the file in the right panel and tap the **@** button (Mention in chat).

Type **/** at the start of the chat box for quick commands:

| Command | What it does |
|---|---|
| `/new` | Start a new session |
| `/plan` | Turn Plan mode on / off |
| `/compact` | Summarize the conversation to save context |
| `/continue` | Ask Raffia to carry on |
| `/btw question` | Ask a side question without interrupting Raffia |
| `/settings` | Open Settings |

The Indonesian names (`/baru`, `/rencana`, `/ringkas`, `/lanjutkan`, `/pengaturan`) work too.

### Side questions (/btw)

Type `/btw` and your question, e.g. `/btw how far along is it?` or `/btw which files did you change?`. It works while Raffia is still working too. The answer shows in a small card above the chat box:

- Raffia's work **isn't interrupted**: it doesn't stop, isn't steered, and nothing is queued.
- The AI sees the chat so far, but **only answers**: it doesn't run commands, open files, or change anything.
- The question and answer are **not saved in the chat**, so they don't take up context. Close the card with ✕ or Esc.
- It uses the model picked in the chat box. Its tokens count in the stats row under the chat box.
- Works on the PC and on the phone.

## Sessions by time

In the sidebar, the sessions in each workspace are grouped by when they were last used: **Today**, **Yesterday**, **This week**, **This month** and **Older**. The group labels only appear when the sessions span more than one period. Grouping can be turned off with the view button in the sidebar (**Group by time**). Sessions sorted by title A–Z aren't grouped.

**Rename & delete a session:** click **⋯** next to a session, or the **ⓘ** (session info) button at the top right while it's open. On a PC you can also double-click a session's title in the sidebar to rename it. Deleting always asks first. Only the chat history is deleted; files in the workspace stay. A session that's still running is stopped before it's deleted.

**Move to another workspace:** a session's **⋯** menu → **Move to**. The workspace it's in is marked ✓. After a move, an **Undo** button shows for a few seconds in case of a mis-click. Renaming and moving don't change the order of sessions. Deleting a workspace asks first too, and its sessions aren't deleted.

## The row under the chat box

Shows a summary of the session: messages and tool steps, the speed of the last answer (tok/s), the tokens used in total, and **Cache hit**, the share of the input served from the provider's cache (faster and usually cheaper). Hover the token count for details. If the provider doesn't report token counts, the numbers are estimated and marked with `~`, and Cache hit is hidden. The % ring at the right still shows the context use.

## Update button

The download icon at the top right of a session. A **dot** means a new version is out:
- **PC app:** the update downloads by itself in the background (a thin bar under the icon shows the progress). Once ready, click the icon to restart and install it.
- **Browser / phone:** click to download the new version.
- **No dot:** click to check for a new version.

## Long conversations

When a chat nearly fills the model's limit (the **%** ring under the chat box, 80% by default), Raffia summarizes the older messages with the same model and carries on. Only the model's memory is summarized: every message stays visible, with a **📝 Earlier conversation summarized** marker. Click the **%** ring, then **Summarize now** to summarize at any time. Change or turn it off in **Settings → Agent loop → Long conversations**, including your model's context window size.

## Long tasks

So it never loops forever, Raffia stops after a number of tool steps per message (20 by default). When it stops at that limit, a **Continue** button appears under the reply: one click and Raffia picks the task up with a fresh step budget. If the task turns out to be finished right at the limit, Raffia says so and only a small **Something missing? Continue** link appears, in case it judged wrong. Change the limit in **Settings → Plugins → Agent loop**.

## Voice input

Click the mic button in the chat box, speak, and click again: the text lands in the chat box. **Push-to-talk:** hold the mic button (or **Ctrl+Space** on a PC) while you speak, then let go: the text is sent right away.

It uses **Groq Whisper** (cloud, free plan of about 8 hours of audio per day). Enter a Groq API key once in **Settings → Plugins → Voice input**, from [console.groq.com/keys](https://console.groq.com/keys). Indonesian and English are detected automatically. **Custom vocabulary** helps it spell names and technical terms. Without a key, Raffia uses the browser's built-in speech recognition (Chrome/Edge only).

## Memory

Raffia remembers important facts and preferences (for example "I use Windows", "keep answers short") and includes them in later chats. You can view, edit, delete, or turn it off in **Settings → Memory**. Text that looks like a password, token or API key is refused automatically.

## Scheduled tasks

Ask in the chat, for example *"every morning at 7 summarize tech news"*, or set it up in **Settings → Scheduled tasks**: daily/weekly, an interval, or once. Each run becomes a new "⏰ …" chat plus a notification.

- Tasks only run while Raffia is running. A run missed by less than 12 hours runs once when Raffia opens.
- Nobody is there to answer permission cards, so they are declined automatically. Pick an access mode that is enough for the task.

## Backup & restore

In **Settings → Data**:

- **Download backup** creates one `.raffia-backup` file with your chats, providers, plugins, MCP servers, skills, memory, scheduled tasks and settings. Your project files are not included.
- API keys and tokens are **left out**, unless you tick *Include API keys & tokens*. Then the file is locked with a password (AES-256-GCM).
- **Restore from a file** shows what is in the backup first. Before replacing anything, Raffia makes a "Before restore" copy, so a restore can be undone.
- **Automatic backups**: daily, keeping the last 7, in the `backups/` folder inside the data folder.

## Language

The app comes in **Bahasa Indonesia** and **English**. **Settings → General → Language**: **Automatic** (the default; Indonesian when the system or phone is in Indonesian, otherwise English), or pick one yourself. The model always answers in the language you write in.
