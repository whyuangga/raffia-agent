# @rune/dsh-browser

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (Cordis) plugin that gives the agent a
`browser` tool for **your own desktop browser**: Chrome, Edge, Brave or Chromium over the Chrome DevTools
Protocol (Playwright `connectOverCDP`). It never downloads its own Chromium.

It ships **pre-built and enabled by default** in [Rune](../../README.md). It also installs as a normal DSH plugin:

```bash
dsh plugin --profile web add @rune/dsh-browser
```

## Actions

| Action | Approval | Arguments |
|---|---|---|
| `status` | — | |
| `list_tabs` | — | |
| `get_text` | — | `tab?`, `selector?`, `include_links?` |
| `screenshot` | — | `tab?`, `full_page?` → PNG in `screenshotDir` |
| `launch` | ask | `url?`: start the browser with a dedicated profile if CDP is not up |
| `open_url` | ask | `url` (bare domains get `https://`) |
| `navigate` | ask | `url`, `tab?` |
| `click` | ask | `selector`, `tab?` |
| `type` | ask | `selector`, `text`, `submit?`, `tab?` |
| `press` | ask | `key`, `selector?`, `tab?` |
| `close_tab` | ask | `tab?` |

`tab` is the index from `list_tabs`. If you leave it out, the plugin uses the tab the agent touched last, or else the visible one.
Selectors are Playwright selectors: CSS, `text=Sign in`, `role=button[name="Send"]`.

## Approval

The plugin registers a `tools/pre-execute` waterfall listener:

- Risky actions return `{ kind: 'ask', reason, displayReason }`. DSH shows its approval prompt and Rune shows its
  "Butuh izin" card.
- With `readOnly: true`, risky actions return `deny` instead.

## Config (`cordis.patch.yml`)

| Key | Default | |
|---|---|---|
| `cdpUrl` | `CDP_TARGET` or `http://127.0.0.1:9222` | CDP endpoint |
| `autoLaunch` | `false` | start the browser when nothing listens on `cdpUrl` |
| `readOnly` | `false` | only status / list_tabs / get_text / screenshot |
| `browserPath` | auto-detect (`CHROME_BIN`, standard install paths) | |
| `userDataDir` | `~/.rune-chrome-profile` | Chrome 136+ blocks remote debugging on the default profile |
| `screenshotDir` | `~/.rune/screenshots` | |
| `allowHosts` | `[]` (any) | restrict `open_url` / `navigate` to these hosts and their subdomains |
| `maxTextChars` | `8000` | cap for `get_text` |
| `timeoutMs` | `20000` | navigation / action timeout |

## Develop

```bash
npm -w @rune/dsh-browser run build   # src/ → lib/
npm -w @rune/agent run test          # tests/browser_plugin.test.ts
```

After rebuilding, click **Muat ulang** in Settings → Plugins (or restart Rune).
