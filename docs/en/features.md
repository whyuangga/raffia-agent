# Features & Settings

[Bahasa Indonesia](../features.md) · **English**

Open **Settings** with the button at the bottom left of the sidebar.

| Tab | Contents |
|---|---|
| **General** | light/dark theme, accent (Primal / Abyssal / Chaos), language, animations (Full / Minimal), example tasks on Home, server address, updates, **Performance** (desktop app: start-up time and memory use) |
| **Phone access** | see [Phone access](phone.md) |
| **Code editor** | see [Code editors](editors.md) |
| **Models** | AI providers and models |
| **Plugins** | plugins, plus the built-in settings: web search, shell, agent loop, voice input, browser |
| **MCP** · **Skills** | see [MCP, Skills & Plugins](extensions.md) |
| **Memory** · **Scheduled tasks** · **Usage** | see below |
| **Data** | backup and restore |

## Example tasks

Under the Home chat box are a few example tasks. Click one to fill the chat box (it is not sent right away), edit it if needed, then send. Hide them with the **×** button, and show them again in **Settings → General**.

## Models

- **Add provider**: pick a preset (OpenRouter, OpenAI, DeepSeek, Anthropic, Google Gemini, Groq, Mistral, xAI, Together AI, Ollama, LM Studio) or create a **custom provider** with an OpenAI-compatible address (vLLM, LiteLLM, FreeLLMAPI, …).
- **Test connection & fetch models** reads the model list. Tick the ones that should appear in the model picker.
- API keys are stored on the Raffia server and **never sent back to the browser**. You only see a hint like `sk-…abcd`.
- **Several API keys per provider**: in Settings → Models one provider can hold several keys (**Extra keys**), each with its own name (e.g. "Work account") and its own test. When one key hits its rate limit or is refused, Raffia moves to the next key **on the same model** and the chat carries on (a short "Switched to key …" message appears). Choose **in order** (switch only on trouble) or **round robin** (spread evenly). Keys can also be added from the chat.
- **Local models (auto-detected)**: in **Settings → Models**, Raffia automatically detects local model servers running on your PC (Ollama, LM Studio, llama.cpp / LocalAI, Jan, vLLM) with a one-click **Use now** button (or **Sync models** after downloading new models). Click **Scan home network** or enter another computer's IP on your Wi-Fi/LAN (e.g. `192.168.1.50`) to use models running on another PC at home. Models that do not support tool calls (such as embedding models or certain smaller checkpoints) are badged **No tools** so you know they are best suited for Q&A.
- **Thinking level**: for models that can "think" first (OpenAI o-series and GPT-5, gpt-oss, Gemini 2.5 and later, and reasoning models on OpenRouter such as Claude, DeepSeek R1, Qwen3), open the model picker and choose **Automatic / Off / Low / Medium / High**. Higher means more careful answers, but slower and more tokens. The choice is remembered per model and shown small next to the model name. **Automatic** = the provider's default. **Off** only appears for models that can stop thinking. If the provider rejects the setting, Raffia asks again without it (the chat keeps going), tells you with a short message, and the choice goes back to Automatic.

## Providers & settings from the chat

All of this can be asked for right in the chat, without opening Settings:

- **Add a provider:** "add provider X, base URL …, API key …". Raffia saves it, tests the connection right away and lists the available models. An API key may be typed in the chat as it is: once saved, Raffia masks it in the chat (only a hint like `sk-…abcd` is kept) and never writes it out in full again. Spare keys can be added from the chat too.
- **Edit or delete a provider**, switch the chat model and test a connection — also from the chat.
- **Change any setting:** "switch the language to English", "turn off auto-compact", "use model X", "step limit to 30". Raffia answers with what changed (old → new); say "undo" to put it back. The access mode still applies: outside **Full access**, Raffia asks for approval first.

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
- If a file Raffia just changed was also changed in another chat in the last 30 minutes, a small warning under the reply names the file and links to that chat. Check that the two chats don't overwrite each other's changes.

## Review changes (Files panel → Changed)

For work folders that use git. Open the right panel → **Files** → **Changed**.

- Every change since the last commit is shown per file, in red/green lines. The branch and the number of added/removed lines are shown on top.
- **OK** marks a part as checked. It stays folded until its content changes again.
- **Restore** on a part or a whole file brings it back to the last commit. Click twice to confirm.
- Click a line number to write a comment. **Send to Raffia** sends all comments as one message. While Raffia is working, the message goes into the chat box first.
- **Commit all** saves all changes (the commit message may be empty; one is made for you). **Push** and **Open PR** appear when the repo has a remote. Without the GitHub CLI (`gh`), **Open PR** asks Raffia to do it through the chat.
- **AI review** (or type `/review` in the chat): runs a dedicated read-only pass over all uncommitted changes looking strictly for real bugs, missed edge cases or security issues — without touching files or nitpicking style.
- When a step fails, **Ask Raffia for help** sends its error message to the chat.

## Built-in terminal

Right panel → **Terminal**. A real terminal with your chosen shell (Settings → Plugins → Shell), with several tabs (up to 8).

- Raffia can read and type in this terminal, for example to run a dev server or read a build error you ran yourself. Every command from Raffia follows the access mode, just like normal shell commands. When Raffia types several lines at once, each line is checked on its own. When Raffia types, the Terminal panel opens by itself.
- Logins that ask questions (for example `gh auth login`) can run here. Passwords and OTP codes are always typed by you.
- **Put the output in the chat box** copies the last 60 lines into the chat box (not sent yet, so you can add a question).
- The terminal's content stays after Raffia is reopened. The shell starts fresh when you open that terminal. When the shell stops (for example after `exit`), click **Start again**.
- **Agent commands** (switch on top) shows the background commands Raffia started with the shell tool.
- On phones a key row with Esc, Tab, Ctrl and the arrows appears.
- When the terminal component can't load on that PC, the terminal runs in **simple mode**: normal commands work, but full-screen programs and hidden input (passwords) don't yet.

## Result files & website preview

- After Raffia creates or changes files, the main one shows up in the right panel, and all result files appear as small buttons under the reply. Click one to open it again.
- **Websites** (`.html` files) run live and refresh every time Raffia changes them. The `</>` button shows the code.
- Markdown, text, code, pictures, audio and video show right in the panel.
- **Edit directly in the right panel**: when viewing a text, code, Markdown or HTML file (up to 200 KB), click the pencil icon (**Edit file**) to edit it right inside Raffia — with syntax highlighting, line numbers, auto-indent, **Find & replace** (`Ctrl+F` / `Ctrl+H`), and quick save (`Ctrl+S`). The editor chunk loads only when you click Edit, keeping the app light. If the AI is working or just modified that file on disk, Raffia warns you before saving so your edits and the AI's don't overwrite each other.
- **Excel, Word, PDF**: the PC app has an **Open in app** button; the browser and phone get a **Download** button.
- **Open in file manager** (PC app): the folder button at the top of the right panel, or a workspace's **⋯** menu in the sidebar. All sidebar workspaces share the same working folder.
- Turn it off in **Settings → General → Open result files automatically**. The file buttons under replies stay.
- Previewed websites run locked down: they can't use the Raffia server, and the data they store is gone on reload. Programs and scripts are never run from the panel.

## Choice cards

When your request is unclear and the choice changes the result (file format, style, audience), Raffia asks with a choice card: click an option, press **1–9**, or pick **Write my own…**. **Skip** lets Raffia pick the most sensible option itself. No answer within 10 minutes counts as skipped. In Zed, each question shows up as a permission prompt with the same options.

## Work steps

Raffia's steps are written in plain words: **Reading report.docx** while it runs, then **Read report.docx** when done. Hover a step to see its technical form. When there are many steps, the heading sums them up, for example "12 files read, 4 searches, 2 files changed". Click it to see every step. Replies that used tools or took a while end with **Worked for 2m 14s**. Time spent waiting for you (approvals or choice cards) is not counted.

After a long task (5 steps or more, or 1 minute or more), the reply ends with a **Summary** card: what was done, how long it took, and the changed files with lines added and removed. Click a file name to open it in the right panel. Once there is a reply, the chat box says **Add a follow-up…** so you can carry on right away.

## While Raffia works

- **Queue messages:** press **Enter** to write your next message while Raffia is still working. It goes to a queue above the chat box and is sent by itself as soon as Raffia finishes. Queued messages can be edited or deleted, up to 5 per session.
- **Steer now:** press **Ctrl+Enter** (or the arrow button on a queued message) so Raffia reads it at its next step without waiting, e.g. "use Python instead". It shows with a **sent while working** mark. Messages with attachments always wait their turn in the queue.
- **Stop** halts Raffia and holds the queue. Send it again any time with the **Send** button.
- **Side questions:** type `/btw question` to ask without interrupting Raffia (see [below](#side-questions-btw)).
- **Approve all:** when Raffia asks for permission (in an access mode that asks), a small bar above the chat box shows **Deny · Allow · Approve all**, plus **View changes** to see the diff. **Approve all** allows this request and every following one until Raffia finishes replying to that message; the next message asks again. While it's on, **Approved automatically until the agent finishes replying · N approved** shows with a **Cancel** button. Access modes and blocks don't change.

## Edit messages & search the chat

- **Edit a message:** click the pencil icon under your message. The bubble becomes an edit box (**Enter** sends, **Esc** cancels). The chat is cut before that message and the new one is sent in its place. If Raffia changed files since then, there's an **Also restore the N file(s)** option (ticked). Edited by mistake? The **Message edited · Undo** bar brings the old conversation and files back, until you send the next message.
- **Retry a reply with another model (`Retry…`):** not happy with one answer? Click **Retry…** under Raffia's reply and pick another model. Only that turn is re-run without changing the chat's active model, and the older answer is kept — switch between versions with **`‹ 1/2 · model-name ›`** above the reply.
- **Search in chat:** press **Ctrl+F** (or the magnifier in the top bar, on a phone). Every match in messages, replies and code is highlighted, with a count like **3/12**. **Enter** / **Shift+Enter** go to the next / previous match, **Esc** closes.
- **Search every session:** the magnifier in the sidebar searches your whole chat history (all sessions) and shows a list of snippets per session; click one to open the message. Raffia can search itself too with the `search_chats` tool: this session (including old messages that were summarized or let go from the model's memory) or every session, and read one message in full. Nothing is lost even after the model's memory was trimmed.

## Verification summary card & post-edit rules

Whenever Raffia finishes changing files, a **Checks** card appears under its reply summarizing any build/test commands run:

- **Passed**, **Failed** (with the exit code and **Show output** / **Ask to fix** buttons), or **Unchecked** when no build/test command ran yet.
- If files are modified again after a check passed (by the AI in a later step or by you), that check is automatically marked **Stale · files changed since** so it never misleads you. Click **Run check** right on the card to re-test.
- In **Settings → Plugins → Agent loop → Test check & post-edit rules**, you can also configure:
  - **The "Check now" button** under the latest reply (your project's test command is guessed automatically — npm/pnpm/yarn/bun test, pytest, cargo test, go test, etc. — and can be customized per workspace via the workspace **⋯** menu → **Test command**).
  - **Run the project's tests automatically whenever the AI finishes changing files** — the result goes straight into the Checks card.
  - **Auto-command after the AI changes files** — for example `npx prettier --write .` or `npm run lint -- --fix` so code stays tidy without reminding the AI every time (never runs in Read-only mode).

## Working modes: Agent, Plan, Design

The mode button in the chat box has three choices. **Shift+Tab** cycles Agent → Plan → Design. You can switch any time in the same chat.

- **Agent** (default): Raffia does what you ask right away.
- **Plan**: make a plan first (see below).
- **Design**: design websites, app screens or graphics on the **Kanvas** (see [Kanvas](#kanvas-design)).

## Plan mode

Pick **Plan** on the mode button (or press **Shift+Tab**) to have Raffia draft a plan before changing anything. While it's on, Raffia may only read files, search, search the web and ask you questions. Writing, editing or deleting files and running commands are blocked by the app.

The result is a **Plan** card: a short summary, the files it will touch, things to watch out for, and a task list. You can edit, add or remove tasks, or just reply in the chat to change the plan.

- **Comments on the plan:** hover the summary, a note or a task and click the comment icon. Want to comment on part of a sentence? Select that text first. Write as many comments as you need, then click **Send comments (n)**: they go out as one message and Raffia revises the plan (still in Plan mode, nothing changed yet). A task list you edited on the card is sent along.
- **Approve and continue** starts the work: the mode goes back to Agent, Raffia works within the current access mode, and the tasks are ticked off one by one. If Raffia stops while tasks are still unticked, it is asked once to carry on (or to explain why a task can't be done). File changes can still be undone with **Restore**.
- **Separate model for Plan mode:** in **Settings → Plugins → Agent loop → Plan mode**, you can pick a stronger model dedicated to drafting plans (shown as `Plan · model-name` on the mode button), while your regular faster/cheaper chat model executes the approved plan.

## Kanvas (design)

The Kanvas is a large design board next to the chat. Designs are real HTML/CSS/JS pages, so you can view them right away and turn them into a website later.

1. Pick **Design** on the mode button (or type `/design`). One small button appears next to it, set to **Automatic** at first: the AI chooses the type, tech, libraries and size from your request. When it is unsure (e.g. "a design for my coffee shop": website or Instagram post?), it offers a few options to tap. Want to decide yourself? Click that button: **Type** (Automatic, Website, App, Graphic), **Size** for graphics (Instagram post, story, YouTube thumbnail, A4, A3, banner, business card, slide or a custom size), **Tech** (Automatic, HTML, React), **Libraries** (Automatic, or pick GSAP, three.js, Lenis, Tailwind) and **Options** (1 or 3 directions). Everything can be changed any time and counts from the next message.
2. Describe what you want, e.g. "a landing page for a coffee shop" or "a dashboard for a point-of-sale app".
3. The Kanvas opens by itself and shows each direction (Direction A, B, C) as a board. Raffia checks the result with a screenshot when the model can see images. If it can't, Raffia says the visual check was skipped.

On the Kanvas:

- **Pan** by dragging or scrolling, **zoom** with Ctrl+scroll, a pinch on touch screens, or the − / + buttons at the top. The square button shows every board.
- **PC / Tablet / Phone** changes the board's screen width. Boards grow with their page.
- **Edit** shows the section lines and names (only on the Kanvas, not in the design), and lets you change boards directly:
  - **Click** a part of a board to pick it. The panel at the bottom changes the text colour, background, font, font size and alignment, duplicates it (Ctrl+D) or deletes it (Delete).
  - **Double-click** text to type right on the board (Enter = save, Esc = cancel).
  - **Ask AI** in that panel prepares a "change only this part" message in the chat box, so the AI leaves the rest alone.
  - The **⋯** button on a section name: height **Automatic / Full screen / Fixed (px)**, move up/down, duplicate, delete, ask the AI to change this section, or download a PNG. You can also **drag** a section by the dots before its name to reorder it.
  - **Undo** (Ctrl+Z) reverts the last change made by hand.
  - Parts made by scripts (e.g. React content) are changed through the AI.
- **Drag a board's bottom edge** down to add empty space. It shows striped, with a **Fill with AI** button.
- The **Area** tool (A): draw a box on a board, then **Ask the AI to fill this area**. Its position and size go along to the AI.
- **Add** (＋ in the top bar, Edit mode) puts new parts on a board. Colours and fonts follow the design:
  - **Free elements**: text, heading, button, image, image upload, box, circle, card. Pick one, then click on the board. Free elements can be **dragged** and resized by their bottom-right corner. **Guide lines** appear and elements snap to the centre or edges of the board, sections and other elements (hold **Alt** to turn it off). Arrow keys nudge 1 px (Shift = 10 px).
  - **Ready-made sections**: Navbar, Gallery, Form, Testimonials, Footer. A line shows where the section will go.
- The **Frame** tool (F): draw a box on the Kanvas to make a new empty board, then choose where it goes: a **new page** or a **new direction** on this page (or a new project). Its width snaps to the PC, tablet or phone size. Fill the new board with Add or through the chat.
- **Sticky note** (N): click the Kanvas to place a yellow note, then type straight into it. Drag a note by its top, resize it from the bottom-right corner, change its colour (5 colours), send it to the AI (✨ button, the board under it is mentioned too) or delete it. Esc = done typing.
- **Pen** (P): draw on or circle a part of a board, then click **Ask AI to change this part**. The position and size of the circled spot go to the AI, so it changes only that part. Click a pen line to select it, then Delete removes it.
- Notes and pen lines are saved per page in `desain/<project>/.kanvas/catatan.json` (not part of the design, never changed by the AI).
- **Moodboard**: a special sheet for collecting references. Pick **+ New moodboard** in the page picker (or **Or start from a moodboard** when there is no design yet). It holds:
  - **Pictures**: with the button, or drag / paste (Ctrl+V) pictures onto the Kanvas. They are saved in `desain/<project>/moodboard/`.
  - **Colour** swatches (click one to change its colour), text **Labels** and **Sticky notes**. Everything can be dragged and resized. The Pen works there too.
  - **Design from moodboard** switches the chat to **Design** mode and prepares the message. The AI looks at the moodboard first: the pictures (for models that can see images), colours, labels and notes.
  - Click the moodboard name to rename it. The bin button deletes the moodboard (click twice).
- **Open an existing project** (folder icon next to the Kanvas title, or **Or open an existing website**): pick a website in the work folder (React + Vite, Next.js, or plain HTML). Needs **Node.js**.
  - Raffia runs `npm run dev` in the background, and the board shows it. File changes show up right away (hot reload). Plain HTML is shown without a server.
  - The first time, `npm install` is **asked first** (it can take a few minutes and needs the internet), except in Full access mode. In Read-only mode, running the project is asked too, and files cannot be changed.
  - **Pick a part**, then click part of the page: Raffia shows its file and line (Vite projects), from temporary settings in the project's `.raffia` folder. The project's own files are not changed.
  - **Text**, **Text colour**, **Background** and **Font size** are written straight into the code (JSX; Tailwind classes when the project uses Tailwind, otherwise `style`). The ↶ button undoes the last change. Parts filled by code (such as a list from data) are changed with **Ask AI**.
  - Projects that need `.env`, another server (backend) or a login may show errors. Raffia explains them in plain words, and **Ask AI to fix it** prepares the message with the error log.
  - The project's server keeps running when you go back to the designs, and stops with **Stop**, after 10 idle minutes, or when Raffia closes. At most two projects run at once.
- **Tidy for phones** (top bar, at Tablet or Phone width): prepares a request in the chat box so the AI makes the selected board fit phones and tablets without changing the PC look.
- **Motion effect** (in the edit bar, when a part is selected): pick a ready-made animation such as Fade in, Rise from below, Slide in from the left/right, Zoom in, Grow on hover, Float or Parallax on scroll. **Scroll effect** (the ⋯ menu of a section): Pinned (the next section slides over it), Parallax, Page background changes colour, or Fade in on scroll. Scroll effects show fully in **View**, because the Kanvas shows the whole page at once.
- **Pause motion** (button in a board's title): stops animations, videos and 3D on that board, which makes editing calmer and lighter on the PC. Click again to play.
- **Over the edge**: a free element dragged past the edge of its section may show over the other sections from then on. Turn it off again with the Over the edge button in the edit bar.
- **Tweaks** (top bar): pick one of the design's colours, then its new colour. Every place that uses it changes, the board's CSS file included. **Continuous background** gives the whole page one background (one colour or a gradient), so it flows on without seams between sections. Everything can be undone (Ctrl+Z).
- **＋ Section** under a board prepares an "add a new section" request in the chat box.
- **▶ View** opens a board as a real, clickable page.
- **Download** (the ⬇ button above a board): pick the part (the whole board, the first screen only, one section, the selected part, or **every board on this page as a ZIP**), then the format:
  - **PNG** (optionally see-through) and **JPG**, sharpness 1x/2x/3x;
  - **PDF** for printing (the text stays sharp);
  - **SVG** for simple logos/icons (scales up without blurring).
  - **Frame**: the design inside a phone or laptop as a mockup (PNG/JPG).
  - **GIF** and **MP4** record the animation (3D effects included): the first screen of the board, or the whole graphic. Pick the **length** (3, 5 or 10 seconds), **size** (Small 480 px, Medium 720 px, Large 1080 px) and **speed** (0.5x, 1x, 2x). Tick **Scroll slowly down** to have the video travel down the page from top to bottom. A progress bar and a **Cancel** button are shown. The animation stays smooth even on a slow PC, because Raffia stops time in the page and moves it forward one frame at a time. GIF suits chats and social media; MP4 is sharper and smaller. Videos are made by the recorder built into Chrome/Edge, with no online service.
  - The PC/tablet/phone version follows the choice in the top bar. Your last choices are remembered. Pictures are made by Chrome, Edge or Brave on your PC.
- A section's ⋯ menu: **Download PNG of this section**, **Download this section as…**, and **Copy code** (that section's HTML + CSS, ready to paste into another website).
- **Make it a website** (top bar, website projects): pick the board for each page (⭐ Main first), **Plain HTML** or **React (Vite)**, and the folder (e.g. `website/kopi`). Raffia copies the design into that folder (pictures, CSS, libraries, and the menu links between pages are connected). With **Ask the AI to tidy the result** on, the chat switches to **Agent** mode and the AI tidies the folder: fits phones and tablets, page titles, alt texts. The design in the Kanvas stays as it is. If the folder already has files, Raffia asks before replacing them. A Vite project needs Node.js on your PC (`npm install`, then `npm run dev`).
- **Make it an app** (top bar, app projects): pick the screens, the **database** (Supabase recommended, SQLite, or none), **login** (email, Google, both, or none), **Stripe payments**, and **put it online on Vercel**. The chat switches to **Plan** mode and the AI writes a build plan. After you click **Run**, **Agent** mode builds it (React + Vite).
- Graphic projects have a **Download** button in the top bar for the selected board.
- The Kanvas button in the top bar opens and closes it, remembered per chat. Drag the divider to change the chat width; there is a full-screen button too.
- **On a phone** the Kanvas is for viewing: pan/zoom with two fingers, try ▶ View, and ask for changes in the chat (the **Chat** button goes back to it). Designs open in their phone version. Editing, downloading, and Make it a website/app are PC only.

Safety rule: in Design mode Raffia may only write in the `desain/<project>/` folder. Shell commands and other files are blocked by the app. Libraries are kept in `desain/_lib/`, downloaded once and then usable without internet. If you change a design in Agent mode, the change still shows up on the Kanvas right away.

## @files and /commands

Type **@** in the chat box to pick a file or folder from the workspace. Type part of its name, then pick it with the arrow keys and Enter (or click it). When you send the message, the file's contents go along with it, so Raffia doesn't have to look it up first. For a folder, its list of contents goes along. Secret files such as `.env` and keys are never included. In your message bubble, `@file` is highlighted and opens in the right panel when clicked.

Another way: **drag a file or folder from the right panel into the chat box**, then write what to do, e.g. "delete @notes.md" or "tidy up @docs/". On a phone, open the file in the right panel and tap the **@** button (Mention in chat).

Type **/** at the start of the chat box for quick commands:

| Command | What it does |
|---|---|
| `/new` | Start a new session |
| `/plan` | Turn Plan mode on / off |
| `/design` | Switch to Design mode and open the Kanvas |
| `/review` | Ask the AI to review uncommitted changes for bugs |
| `/compact` | Summarize the conversation to save context |
| `/continue` | Ask Raffia to carry on |
| `/btw question` | Ask a side question without interrupting Raffia |
| `/settings` | Open Settings |

The Indonesian names (`/baru`, `/rencana`, `/desain`, `/ringkas`, `/lanjutkan`, `/pengaturan`) work too.

### Side questions (/btw)

Type `/btw` and your question, e.g. `/btw how far along is it?` or `/btw which files did you change?`. It works while Raffia is still working too. The answer shows in a small card above the chat box:

- Raffia's work **isn't interrupted**: it doesn't stop, isn't steered, and nothing is queued.
- The AI sees the chat so far, including what Raffia is writing right now, but **only answers**: it doesn't run commands, open files, or change anything.
- The question and answer are **not saved in the chat**, so they don't take up context. Close the card with ✕ or Esc.
- It uses the model picked in the chat box. Its tokens count in the stats row under the chat box.
- Works on the PC and on the phone.

## Sessions by time

In the sidebar, the sessions in each workspace are grouped by when they were last used: **Today**, **Yesterday**, **This week**, **This month** and **Older**. The group labels only appear when the sessions span more than one period. Grouping can be turned off with the view button in the sidebar (**Group by time**). Sessions sorted by title A–Z aren't grouped.

**Pin:** the session **⋯** menu → **Pin** keeps an important session at the top of its workspace, outside the time groups, with a small pin icon. Workspaces can be pinned too (workspace **⋯** menu → **Pin workspace**) to move them to the top of the list. Pins are stored in Raffia, so they're the same on the PC and the phone. **Unpin** from the same menu.

**Rename & delete a session:** click **⋯** next to a session, or the **ⓘ** (session info) button at the top right while it's open. On a PC you can also double-click a session's title in the sidebar to rename it. Deleting always asks first. Only the chat history is deleted; files in the workspace stay. A session that's still running is stopped before it's deleted.

**Move to another workspace:** a session's **⋯** menu → **Move to**. The workspace it's in is marked ✓. After a move, an **Undo** button shows for a few seconds in case of a mis-click. Renaming and moving don't change the order of sessions. Deleting a workspace asks first too, and its sessions aren't deleted.

## Separate sessions (git worktree)

Open the **ⓘ** (session info) button at the top right → **Make it a separate session**. The session moves to its own copy of the project: a separate folder and a new `raffia/…` branch from the branch in use. Several tasks can run side by side on one project without overwriting each other's files.

- A **Separate session · branch** bar appears under the chat box (noting *no changes yet* while still clean), with buttons to merge or discard it.
- **Merge into main** (or your base branch): the session's changes are committed first, then merged into the base branch; the separate session closes and the working folder is back to normal. If files conflict, the merge is undone and the session stays open — ask Raffia to adjust the file, then try again.
- **Discard the separate session** deletes the copy along with its changes (always asks first). Deleting the session closes the copy too, but its branch and commits stay in git.
- Git is required: the working folder must be a git repository with a commit. A separate session shows a small fork icon in the sidebar.

## The row under the chat box

Shows a summary of the session: messages and tool steps, the speed of the last answer (tok/s), the tokens used in total, and **Cache hit**, the share of the input served from the provider's cache (faster and usually cheaper). Hover the token count for details. If the provider doesn't report token counts, the numbers are estimated and marked with `~`, and Cache hit is hidden. The % ring at the right still shows the context use.

## Update button

The download icon at the top right of a session. A **dot** means a new version is out:
- **PC app:** the update downloads by itself in the background (a thin bar under the icon shows the progress). Once ready, click the icon to restart and install it.
- **Browser / phone:** click to download the new version. In the phone app, **Settings → General → Install updates automatically** downloads it by itself in the background, then you just tap **Install** (see [Phone access](phone.md#updates-on-the-phone)).
- **No dot:** click to check for a new version.
- **Raffia is working?** Pressing **Restart now** doesn't cut its work off: Raffia waits until everything is done (chats, sessions from the phone or a code editor, Check now, scheduled tasks), then restarts by itself. While it waits, a banner shows with a **Cancel** button. Nothing installs silently: you still press Restart.
- **Quitting while Raffia works** (tray, menu, Ctrl+Q) always asks first: "An agent is still working. Quit anyway?"

## Long conversations

When a chat nearly fills the model's limit (the **%** ring under the chat box, 80% by default), Raffia summarizes the older messages with the same model and carries on. Only the model's memory is summarized: every message stays visible, with a **📝 Earlier conversation summarized** marker. Click the **%** ring, then **Summarize now** to summarize at any time. Change or turn it off in **Settings → Agent loop → Long conversations**, including your model's context window size.

A long older part is not sent all at once but in several parts (the line on screen shows *part 2 of 5*, and so on). If the provider rejects a part, Raffia tries again with smaller parts, and every finished part is saved right away. If summarizing still fails, the reason is shown and the older messages not yet summarized are let go from the model's memory so the conversation still fits, with a **✂️ Some older messages let go from the model's memory** marker (the history on screen stays complete). You can turn this off in the same place. When the provider reports real token counts, Raffia uses them to estimate the context use more accurately.

Three choices in **Settings → Agent loop → Long conversations**: **Summarize**, **Drop the old ones** (free, no model call), or **Summarize then drop** (default). Set the trigger percentage yourself (50–95) and **Recent messages kept intact** (how many of the last turns are never touched; empty = automatic). **Ask first before summarizing or dropping** makes Raffia offer a card with a **Summarize now** button first instead of doing it right away.

- **Pin a message:** the pin icon under your message keeps it from ever being summarized or dropped — it always reaches the model in full, also after a summary.
- **Remember everything** on the marker sends the whole history to the model again (its memory is full again).
- Each model's context size is known automatically: from the provider's model list, Raffia's built-in list, or learned from a provider error message — so switching to a smaller model is safe. You can force one number via **Context window model**.
- Summarized or dropped messages are still stored and can be found again (see [search the chat](#edit-messages--search-the-chat)).

## Long tasks

So it never loops forever, Raffia stops after a number of tool steps per message (20 by default). When it stops at that limit, a **Continue** button appears under the reply: one click and Raffia picks the task up with a fresh step budget. If the task turns out to be finished right at the limit, Raffia says so and only a small **Something missing? Continue** link appears, in case it judged wrong. Change the limit in **Settings → Plugins → Agent loop**.

## Target (/goal)

Type `/goal` followed by a goal, e.g. `/goal all tests pass` or `/goal fix the save button --tes`. Raffia keeps working until a **separate checker** (a tool-less model reading the work) agrees the goal is reached: every reply is checked; when it isn't there yet, a note of "what is still missing" is sent as the next round until it's done.

- `--test` (or `--tes`) at the end makes the checker run the project's test command every round; failing tests are never "done".
- The limits are in **Settings → Plugins → Agent loop → Target (/goal)**: max rounds (one round = one reply + one check) and a token limit.
- A target bar under the chat shows the running rounds and the check status. When the goal pauses (a limit was reached, Stop was pressed, or the checker failed), **Continue** picks it up from the saved progress with a fresh budget. The × button removes the goal (a reply being written still finishes).
- The goal is stored on its session, so it survives closing the app or opening another chat; continue any time.

## Subagents

For side tasks that take many steps (searching many files, comparing options, checking something), Raffia can hand the work to a **subagent**. A subagent works on its own in a separate conversation and only sends its short report back, so the main chat doesn't fill up. Several subagents can run at once.

- In the chat each subagent is one row: its task title, the number of steps, and what it is doing now. Click the row to see the task and its report.
- Set it up in **Settings → Plugins → Agent loop → Subagents**:
  - **Allow subagents** (on by default). Turned off, Raffia stops using subagents and running ones stop right away.
  - **Subagents may change files and run commands**: off by default, so subagents only read and search. Turned on, they follow the chat's access mode with the same approvals.
  - **Subagent model**: same as the chat, or pick a provider and model of their own (for example a cheaper one).
  - **Max steps per subagent** (25 by default).
- Tokens used by subagents count for that chat and in **Usage**.

## Voice input

Click the mic button in the chat box, speak, and click again: the text lands in the chat box. **Push-to-talk:** hold the mic button (or **Ctrl+Space** on a PC) while you speak, then let go: the text is sent right away.

It uses **Groq Whisper** (cloud, free plan of about 8 hours of audio per day). Enter a Groq API key once in **Settings → Plugins → Voice input**, from [console.groq.com/keys](https://console.groq.com/keys). Indonesian and English are detected automatically. **Custom vocabulary** helps it spell names and technical terms. Without a key, Raffia uses the browser's built-in speech recognition (Chrome/Edge only).

## Project instructions (AGENTS.md)

Put an **`AGENTS.md`** file in the work folder (the same format Codex, OpenCode and Cursor use) with your project's rules: how to build and test, code style, things not to touch. Raffia reads it for every message and follows it without you repeating it in each chat. `CLAUDE.md`, `.claude/CLAUDE.md`, `GEMINI.md` and `RAFFIA.md` are read too; files with the same content, or that only point at `AGENTS.md`, are used once.

- Changes to the file apply from the next message.
- The first time it is used in a chat, a small note says **Following the project instructions: AGENTS.md**.
- Very long files are cut so they don't fill the context (about 12,000 characters per file, 20,000 in total). Raffia is told where the cut is and can read the rest itself.
- What you ask directly in the chat still comes first.
- **Project skills & automatic import from Claude Code / Cursor** in `.claude/skills/<name>/SKILL.md`, `.cursor/skills/<name>/SKILL.md`, `.cursor/rules/*.mdc`, or `.agents/skills/<name>/SKILL.md` are recognised automatically. Skills and MCP servers already installed for Claude Code or Cursor on this PC also show up in **Settings → Skills** and **Settings → MCP** for one-click import into Raffia, alongside installing skills directly from GitHub links or local folders.
- **New skill suggestions & skill improvements (always with approval):** After finishing a long, multi-step task, Raffia can offer to save the workflow as a reusable skill (or you can click **Save as skill** under any multi-step reply). When an existing skill is used and a cleaner step is found, Raffia can suggest an update too — saving or modifying a skill always asks your permission first.

## Send images & screen recordings

Alongside text files and screenshots, you can attach or paste short **videos / screen recordings** (`.mp4`, `.webm`, `.mov`) straight into the chat box — for example a recording of a UI glitch or a sequence of clicks. Raffia automatically extracts key frames from the video so vision-capable models can see what happened step by step and answer from what's on screen.

## Side-by-side chats

Click **Split chat side by side** in the top bar (or press **Ctrl+\\**) to view **2 to 4 chat sessions at once** in a single window. Handy for working on two tasks in parallel or keeping an eye on a running job while chatting in another session — every pane updates live and has its own composer.

## Quick launcher & customizable shortcuts

- **Quick launcher from anywhere:** Press **Ctrl+Shift+Space** at any time in the desktop app (or from the tray menu) to open a compact floating launcher without leaving the app in front of you. Type a new task to start it right away, or click a running session to jump straight to it.
- **Customizable keyboard shortcuts:** Every shortcut in Raffia — new chat, search in chat, split chats, quick launcher, sidebar/right-panel toggles, work mode cycle, and push-to-talk — can be customized in **Settings → Shortcuts**, with automatic conflict detection and a one-click **Reset all to defaults** button.

## Work on another server over SSH

If your laptop is light on resources or you want tasks to run on a VPS or another machine, add the server in **Settings → SSH Server** and pick it in the top bar of a chat (or make it the default). Raffia runs commands directly in your remote project folder over SSH — and for long builds, training runs, or servers, background jobs keep running on the remote machine even if you close your laptop, with status and logs ready whenever you reconnect.

## Custom plugin panels

Raffia plugins aren't limited to giving the AI new tools — plugins can also register their own **custom panels and views** (such as live metrics, issue boards, or project dashboards) that appear as tabs in the right-hand panel and talk directly to the plugin.

## Notifications

While you're not looking at Raffia (another app in front, the window in the tray, or the phone app in the background), Raffia notifies you when it **finishes a reply**, **needs approval** or **asks something**. Click the notification to open that chat. There is no notification when you press Stop yourself, or when the next queued message goes out right away.

Permission is asked once, when you send your first message. Turn it off or allow it again in **Settings → General → Notifications** (stored per device).

## Memory

Raffia remembers important facts and preferences (for example "I use Windows", "keep answers short") and includes them in later chats. You can view, edit, delete, or turn it off in **Settings → Memory**. Text that looks like a password, token or API key is refused automatically.

## Scheduled tasks

Ask in the chat, for example *"every morning at 7 summarize tech news"*, or set it up in **Settings → Scheduled tasks**: daily/weekly, an interval, or once. Each run becomes a new "⏰ …" chat plus a notification (see [Notifications](#notifications)).

- **Scheduled task results inbox:** Every scheduled run lands in the **Scheduled task results inbox** inside **Settings → Scheduled tasks** so you can review findings in one place: click **Accept**, **Request revision** (with follow-up notes), or **Discard** (which also removes the unwanted scheduled chat). Runs that finish with no new findings are **auto-archived** so your review list stays clean.
- Tasks only run while Raffia is running. A run missed by less than 12 hours runs once when Raffia opens.
- Nobody is there to answer permission cards, so they are declined automatically. Pick an access mode that is enough for the task.

## Usage

**Settings → Usage** shows how many tokens were used in the last 7, 30 or 90 days: total input and output tokens, the number of model calls, the part served from cache, a chart per day and a table per model. All chats, subagents, long-conversation summaries and scheduled tasks are counted. Cost isn't shown because every provider prices differently. When a provider doesn't report token counts, the numbers are estimates (marked \*). Usage is recorded starting with this version.

## Backup & restore

In **Settings → Data**:

- **Download backup** creates one `.raffia-backup` file with your chats, providers, plugins, MCP servers, skills, memory, scheduled tasks and settings. Your project files are not included.
- API keys and tokens are **left out**, unless you tick *Include API keys & tokens*. Then the file is locked with a password (AES-256-GCM).
- **Restore from a file** shows what is in the backup first. Before replacing anything, Raffia makes a "Before restore" copy, so a restore can be undone.
- **Automatic backups**: daily, keeping the last 7, in the `backups/` folder inside the data folder.

## Language

The app comes in **Bahasa Indonesia** and **English**. **Settings → General → Language**: **Automatic** (the default; Indonesian when the system or phone is in Indonesian, otherwise English), or pick one yourself. The model always answers in the language you write in.
