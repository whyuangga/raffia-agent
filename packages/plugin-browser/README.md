# @raffia/dsh-browser

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (Cordis) plugin that gives the agent a
`browser` tool for **your own desktop browser**: Chrome, Edge, Brave or Chromium over the Chrome DevTools
Protocol (Playwright `connectOverCDP`). It never downloads its own Chromium.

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
| `get_text` | — | `tab?`, `selector?` / `ref?`, `include_links?` |
| `screenshot` | — | `tab?`, `full_page?` → PNG in `screenshotDir` (+ inline JPEG for vision models in Raffia) |
| `scroll` | — | `direction?` (`down` / `up` / `top` / `bottom`) or `ref` |
| `launch` | ask | `url?`: start the browser with a dedicated profile if CDP is not up |
| `open_url` | ask | `url` (bare domains get `https://`) |
| `navigate` | ask | `url`, `tab?` |
| `click` | ask | `ref` or `selector`, `tab?` |
| `type` | ask | `ref` or `selector`, `text`, `submit?`, `tab?` (on a `<select>` it picks the option by label/value) |
| `press` | ask | `key`, `ref?` / `selector?`, `tab?` |
| `close_tab` | ask | `tab?` |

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

### Screenshots for vision models

When the host passes `exec.agent.id === "raffia"` and `screenshotToModel` is on, `screenshot` also returns a viewport JPEG.
It comes back as a DSH content block `{ type: 'image', data, mimeType }`. Raffia forwards it to vision-capable models only.
Other hosts get the file path, as before.

### Concurrency

`isConcurrencySafe` is true for `status`, `list_tabs` and `get_text` without a ref. These can run in parallel with
other read-only tools. Everything else runs serially.

## Approval

The plugin registers a `tools/pre-execute` waterfall listener:

- Risky actions return `{ kind: 'ask', reason, displayReason }`. DSH shows its approval prompt and Raffia shows its
  "Butuh izin" card.
- With `readOnly: true`, risky actions return `deny` instead.

## Config (`cordis.patch.yml`)

| Key | Default | |
|---|---|---|
| `cdpUrl` | `CDP_TARGET` or `http://127.0.0.1:9222` | CDP endpoint |
| `autoLaunch` | `false` | start the browser when nothing listens on `cdpUrl` |
| `readOnly` | `false` | only status / list_tabs / snapshot / get_text / screenshot / scroll |
| `browserPath` | auto-detect (`CHROME_BIN`, standard install paths) | |
| `userDataDir` | `~/.raffia-chrome-profile` | Chrome 136+ blocks remote debugging on the default profile |
| `screenshotDir` | `~/.raffia/screenshots` | |
| `allowHosts` | `[]` (any) | restrict `open_url` / `navigate` to these hosts and their subdomains |
| `maxTextChars` | `8000` | cap for `get_text` |
| `timeoutMs` | `20000` | navigation / action timeout |
| `maxSnapshotElements` | `150` | max numbered elements per `snapshot` (20–1000) |
| `screenshotToModel` | `true` | attach screenshots for vision models (Raffia) |

## Develop

```bash
npm -w @raffia/dsh-browser run build   # src/ → lib/
npm -w @raffia/agent run test          # tests/browser_plugin.test.ts
# real-Chromium snapshot/ref test (start a browser with --remote-debugging-port=9222 first):
RAFFIA_TEST_CDP=http://127.0.0.1:9222 npx -w @raffia/agent vitest run tests/browser_plugin.test.ts
```

After rebuilding, click **Muat ulang** in Settings → Plugins (or restart Raffia).
