# @raffia/dsh-browser

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (Cordis) plugin that gives the agent a
`browser` tool for **your own desktop browser**: Chrome, Edge, Brave, [Helium](https://helium.computer) or Chromium over
the Chrome DevTools Protocol (Playwright `connectOverCDP`). It never downloads its own Chromium.

It ships **pre-built and enabled by default** in [Raffia](../../README.md). It is not published to npm; to use it in
DeepSeek Harness, install it from this folder (it carries `dsh.bundle.patch` + `cordis.patch.yml`):

```bash
dsh plugin --profile web add ./packages/plugin-browser
```

## Actions

| Action | Approval | Arguments |
|---|---|---|
| `status` | — | |
| `list_tabs` | — | |
| `snapshot` | — | `tab?` → numbered list of visible interactive elements (see below) |
| `get_text` | — | `tab?`, `selector?` / `ref?`, `include_links?`, `part?` — long text comes in parts of `maxTextChars` (*bagian 1 dari 4*) |
| `screenshot` | — | `tab?`, `full_page?`, `marks?` → PNG in `screenshotDir` (+ inline JPEG for vision models in Raffia); `marks` = vision mode (below) |
| `hover` | — | `ref` / `selector` or `x` + `y` — opens menus that appear on hover (`(menu)` in the snapshot) |
| `recipe` | — | the browser steps that worked, grouped per reply, as material for a skill (see *Recipes*) |
| `scroll` | — | `direction?` (`down` / `up` / `top` / `bottom`) or `ref` |
| `wait` | — | `text?` (appears), `text_gone?` (disappears), `ref?` / `selector?` (visible), `timeout_s?` (default 30, max 300); or only `seconds` |
| `downloads` | — | `wait?`, `timeout_s?` → list of saved downloads |
| `handoff` | — | `reason`: hand the browser to the user for a moment (login, password, captcha, OTP); waits for **Lanjutkan** |
| `extract_table` | — | `ref?` / `selector?`, `table?`, `format?` (`xlsx` default / `csv`), `filename?` → saves a table or repeated card list into `<work folder>/downloads`; without a target it lists the tables first |
| `dialog` | ask for OK | `accept` (true = OK, false = Cancel), `text?` for prompts — answers a pop-up that froze the page |
| `launch` | ask | `url?`: start the browser with a dedicated profile if CDP is not up |
| `open_url` | ask | `url` (bare domains get `https://`), `new_tab?` — reuses the agent's work tab unless `new_tab` |
| `navigate` | ask | `url`, `tab?` |
| `click` | ask | `ref` or `selector` (or `x` + `y`), `double?`, `button?` (`right` = context menu), `tab?` |
| `type` | ask | `ref` or `selector`, `text`, `submit?`, `tab?` (on a `<select>` it picks the option by label/value) |
| `fill_form` | ask | `fields: [{ ref \| selector, value }]` (max 40; text, option label/value, or `true`/`false` for checkboxes), `submit?` |
| `drag` | ask | `ref` / `selector` (or `x` + `y`) → `to_ref` / `to_selector` (or `to_x` + `to_y`) |
| `back` / `forward` / `reload` | ask | `tab?` |
| `press` | ask | `key`, `ref?` / `selector?`, `tab?` |
| `close_tab` | ask | `tab?` — agent tabs; a user tab only with an explicit `tab` (the user asked) |
| `download` | ask | `ref` / `selector` (image, link, download button, canvas) or `url`, `filename?` |
| `upload` | ask | `files` (paths in the work folder, max 10), `ref?` / `selector?` (file input or a button that opens the file picker) |

`tab` is the index from `list_tabs`. If you leave it out, the plugin uses the tab the agent touched last, or else the visible one.
Selectors are Playwright selectors: CSS, `text=Sign in`, `role=button[name="Send"]`.

### Snapshot & refs

`snapshot` gives text-only models a way to "see" the page:

```
# Toko Raffia
http://127.0.0.1:3312/ · tab [1] · scroll 0/2599px
Judul: h1 Checkout

Elemen interaktif (9) — pakai ref=<nomor> untuk click / type / press:
[3] button "Beli sekarang"
[4] textbox "Nama lengkap"
[6] combobox dipilih="Jakarta" opsi: Jakarta | Bandung | Surabaya
[7] checkbox "Pakai kode promo"
[9] link "Footer repo" → https://github.com/whyuangga/raffia-agent (di luar layar)
```

Elements are tagged with `data-raffia-ref="N"`, and their names come from aria-label, a `<label>`, placeholder, or text.
Hidden elements and `aria-hidden` elements are skipped. A ref is valid until the next snapshot. If the page changed, the
tool says so and asks for a new snapshot. The approval prompt names the element, e.g. *button "Beli sekarang" [ref 3]*.

The snapshot also reaches inside open shadow roots and visible iframes (listed under *— di dalam kotak (iframe) host —*;
refs keep counting, and click/type on them work inside the frame). Divs and spans a site made clickable (a click handler
or a hand cursor) show as `item "…" (bisa diklik)`. `get_text` without a target reads the main part of the page
(`<main>` / `<article>`), falling back to the whole page when that part is thin, and appends the text of iframes.

### After each step

With `snapshotAfterAction` (default on), the result of `open_url`, `navigate`, `click`, `type`, `fill_form`, `press`,
`scroll`, `hover`, `drag`, `back`, `forward`, `reload` and `dialog` ends with a fresh short snapshot (*Halaman sekarang*,
max 60 elements) whose refs replace the old ones, so the agent does not need a separate `snapshot` call. Pass
`with_snapshot: false` to skip it for one call.

`fill_form` checks every field first: if one is a password or OTP field, or missing, nothing is filled. It reports
each field (✓ / ✗) and only presses Enter (`submit`) when all of them worked. The snapshot marks draggable elements
`(bisa diseret)`, drop zones `(tempat taruh)` and menu buttons `(menu)`.

### Vision mode

`screenshot` with `marks: true` draws, for that one picture only, a numbered box over every element of the snapshot
(the number is its ref, iframes included) and a dashed red grid with coordinates every 100 px. The result lists the
same refs as text. The agent then clicks with `ref`, or with `x` / `y` (CSS pixels from the top left of the visible
area) for things without a ref such as a canvas or a map. The overlay never takes clicks and is removed right after.

### Recipes

The controller remembers the browser steps that worked (up to 100, with element labels instead of ref numbers).
When the user asks to *save it as a recipe*, the agent calls `recipe`, turns the steps into a numbered Markdown
playbook with `{placeholders}` for values that change, and saves it with Raffia's `save_skill` tool
(`requires: [browser]`, asks for approval outside Full access). Passwords and OTP codes are never written down:
the recipe says to use `handoff` at that step.

### Pop-ups and cookie banners

- Plain `alert()` notices are OK'd automatically and reported with the next result.
- `confirm()`, `prompt()` and *"Leave site?"* (`beforeunload`) follow `dialogPolicy`: `ask` (default) freezes the page and
  the action that opened it returns at once saying so; every other action is refused until the agent runs `dialog`.
  `accept` / `dismiss` answer by themselves and report it. Pop-ups in the user's own tabs are left to the user.
- With `cookieBanners`, consent banners are closed after `open_url` / `navigate` / `snapshot` (reject / necessary-only
  preferred), and the result says which button was clicked.

### Tables → Excel / CSV

`extract_table` reads `<table>`s (colspan/rowspan aware), ARIA grids and repeated cards (product lists, search results;
one column per line plus a Link column). The `.xlsx` is written without dependencies: bold, frozen header row, numbers
as real numbers (`Rp 1.250.000` → 1250000; Indonesian pages use the decimal comma), phone numbers and codes stay text.
CSV gets a UTF-8 BOM so Excel shows accents correctly.

### Watch live (Raffia)

When the host is Raffia and `liveView` is on, every visible step returns a small JPEG of the agent's tab (≤480 px,
via CDP) with a caption such as *di chatgpt.com · klik “Kirim”*. Raffia shows it in the right panel with a Stop button;
it is never sent to the model or saved in the chat.

### Screenshots for vision models

When the host passes `exec.agent.id === "raffia"` and `screenshotToModel` is on, `screenshot` also returns a viewport JPEG.
It comes back as a DSH content block `{ type: 'image', data, mimeType }`. Raffia forwards it to vision-capable models only.
Other hosts get the file path, as before.

### Files: downloads and uploads

Over CDP, Playwright would keep downloads in a temporary folder that is deleted on disconnect, so the plugin saves
every download itself:

- From the agent's tabs → `downloadFolder` when set (Raffia: Settings → Browser → **Folder unduhan**), else
  `<work folder>/downloads/` (the chat's workspace in Raffia; `downloadDir` elsewhere).
- From the user's own tabs → `~/Downloads` (or `downloadFolder` with `userDownloadsToFolder`).
- A `downloadFolder` that cannot be created falls back to the usual folder; the `downloads` report says why.
- Names are cleaned (no folders, no Windows-reserved names); duplicates become `name (1).ext`.

`upload` only takes regular files inside the work folder (or `downloadFolder`): `../`, `file://`, symlinks and folders are refused. A button
that opens the "choose file" window is handled without the OS dialog (Playwright file chooser).

### Ambil alih sebentar (handoff)

Passwords and OTP / verification codes are always entered by the user. `type` refuses password fields and OTP fields
(`autocomplete=one-time-code`, names/labels like *otp*, *kode verifikasi*) and tells the agent to use `handoff`.
`handoff` brings the tab to the front and shows a question card (Raffia's `ask`) with **Lanjutkan** / **Batalkan**. The
tool timeout is paused while waiting. Scheduled runs have nobody to ask, so the agent is told to stop and report.
The agent is told never to open Gmail, SMS or an authenticator app to fetch a code.

### Safety

- **Blocked sites** (`blockHosts`, default: Indonesian internet banking): refused on `open_url` / `navigate` and on
  every read or action on such a page. A click that lands on one goes back.
- **Card numbers** (13–19 digits that pass the Luhn check) are shown as `••••` in `get_text` and `snapshot`.
  Password values were already hidden.

### Tabs

- `open_url` reuses the agent's work tab. If the user took that tab over (another site), a new tab is opened.
- Tabs opened from an agent tab (`target=_blank`, `window.open`) belong to the agent and become the current tab.
- When the reply ends (Raffia calls the tool's `onTurnEnd`), the agent's tabs are closed except the last one used,
  once no other chat is using the browser. Tabs with a running download stay open; the last tab of the browser is
  never closed. User tabs are never closed automatically.
- At most `maxAgentTabs` agent tabs; the oldest is closed beyond that.

### Keep working when minimized

When Raffia launches the browser it adds `--disable-background-timer-throttling`, `--disable-renderer-backgrounding`
and `--disable-backgrounding-occluded-windows`. Agent tabs also get CDP focus emulation, so pages behave as if focused.

### Raffia host extensions

Raffia passes `exec.agent.workspaceDir`, `exec.agent.ask`, `exec.agent.lang` and `exec.agent.turnId`, and calls the
tool definition's optional `onTurnEnd(turnId)`. Other DSH hosts leave them out: downloads then go to `downloadDir`,
`upload` is refused (no work folder), `handoff` asks the agent to stop, and tabs are only capped, not tidied.

### Concurrency

`isConcurrencySafe` is true for `status`, `list_tabs` and `get_text` without a ref. These can run in parallel with
other read-only tools. Everything else runs serially.

## Approval

The plugin registers a `tools/pre-execute` waterfall listener:

- Risky actions return `{ kind: 'ask', reason, displayReason }`. DSH shows its approval prompt and Raffia shows its
  "Butuh izin" card.
- Raffia extension: the decision also carries `remember` (site, `configKey: "trustedHosts"`). Raffia offers
  **Selalu izinkan di &lt;site&gt;**; when picked, the site is trusted right away and saved in the plugin config.
- Actions on a site in `trustedHosts` (subdomains included) return `allow`, except in Raffia's Read-only access mode.
- `dialog` with `accept: false` never asks.
- With `readOnly: true`, risky actions return `deny` instead.

## Config (`cordis.patch.yml`)

| Key | Default | |
|---|---|---|
| `cdpUrl` | `CDP_TARGET` or `http://127.0.0.1:9222` | CDP endpoint |
| `autoLaunch` | `false` | start the browser when nothing listens on `cdpUrl` |
| `readOnly` | `false` | only the reading actions (status, list_tabs, snapshot, get_text, screenshot, scroll, wait, downloads, handoff, extract_table, hover, recipe, dialog Cancel) |
| `browser` | `auto` | `auto` (Chrome → Edge → Brave → Helium) / `chrome` / `edge` / `brave` / `helium` |
| `browserPath` | auto-detect (`CHROME_BIN`, standard install paths) | always wins when set |
| `userDataDir` | `~/.raffia-<browser>-profile` | Chrome 136+ blocks remote debugging on the default profile |
| `downloadFolder` | `""` (work folder) | full path for the agent's downloads; `~` = home; a relative path is ignored |
| `userDownloadsToFolder` | `false` | downloads from the user's own tabs also go to `downloadFolder` |
| `downloadDir` | `~/.raffia/downloads` | only when the host gives no work folder and no `downloadFolder` is set |
| `blockHosts` | Indonesian internet banking | sites the agent may never open, read or act on; `[]` = none |
| `autoCloseTabs` | `true` | tidy the agent's tabs when the reply ends |
| `maxAgentTabs` | `5` | 1–20 |
| `keepActiveInBackground` | `true` | anti-throttling launch flags + focus emulation |
| `screenshotDir` | `~/.raffia/screenshots` | |
| `allowHosts` | `[]` (any) | restrict `open_url` / `navigate` to these hosts and their subdomains |
| `maxTextChars` | `8000` | size of one `get_text` part |
| `timeoutMs` | `20000` | navigation / action timeout |
| `maxSnapshotElements` | `150` | max numbered elements per `snapshot` (20–1000) |
| `screenshotToModel` | `true` | attach screenshots for vision models (Raffia) |
| `trustedHosts` | `[]` | sites where risky actions run without asking (filled by **Selalu izinkan di …**) |
| `dialogPolicy` | `ask` | `ask` / `accept` / `dismiss` for confirm, prompt and "Leave site?" pop-ups |
| `cookieBanners` | `true` | close cookie consent banners automatically |
| `liveView` | `true` | live picture of the agent's tab for Raffia's right panel |
| `snapshotAfterAction` | `true` | add a fresh short snapshot to the result of actions that change the page |

## Develop

```bash
npm -w @raffia/dsh-browser run build   # src/ → lib/
npm -w @raffia/agent run test          # tests/browser_plugin*.test.ts
# real-Chromium tests (start a browser with --remote-debugging-port=9222 first):
RAFFIA_TEST_CDP=http://127.0.0.1:9222 npx -w @raffia/agent vitest run tests/browser_plugin.test.ts tests/browser_plugin_more.test.ts tests/browser_plugin_batch2.test.ts tests/browser_plugin_batch3.test.ts
```

After rebuilding, click **Muat ulang** in Settings → Plugins (or restart Raffia).
