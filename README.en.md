<p align="center">
  <img src="docs/assets/raffia-banner.png" alt="Raffia Agent" width="720" />
</p>
<p align="center">A free, easy personal AI agent that runs on an ordinary PC.</p>
<p align="center">
  <a href="https://github.com/whyuangga/raffia-agent/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/whyuangga/raffia-agent?style=flat-square&color=AA4D15" /></a>
  <a href="https://github.com/whyuangga/raffia-agent/actions/workflows/desktop.yml"><img alt="Build" src="https://img.shields.io/github/actions/workflow/status/whyuangga/raffia-agent/desktop.yml?branch=main&style=flat-square" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
</p>
<p align="center"><a href="README.md">Bahasa Indonesia</a> · <b>English</b></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshot-en-dark.webp" />
  <img src="docs/assets/screenshot-en-light.webp" alt="Raffia Agent: a chat that reads a project and summarizes it" />
</picture>

---

Raffia chats, runs commands in your shell, reads and edits files, searches the web, and drives your browser. You bring the AI model, from free services to a local server.

### Download

| Platform | File |
|---|---|
| Windows 10/11 | `Raffia-Agent-Setup-<version>.exe` |
| Linux | `Raffia-Agent-<version>.AppImage` or `.deb` |
| Android (connects to your PC) | `Raffia-Agent-<version>.apk` |

Everything is on the **[Releases](https://github.com/whyuangga/raffia-agent/releases/latest)** page. Once installed, open **Settings → Models** and add a provider and API key. [Install guide →](docs/en/install.md)

### Features

- **Your choice of model**: OpenRouter, Gemini, Groq, DeepSeek, OpenAI, Ollama, or any OpenAI-compatible server.
- **Works on your PC**: shell, files, free web search, and your own browser, with three [access modes](docs/en/access-modes.md) (Read-only, Workspace, Full access).
- **[MCP, Skills & Plugins](docs/en/extensions.md)**: connect Notion, GitHub, Figma and more in one click.
- **[From your phone](docs/en/phone.md)**: scan a QR code and use the Raffia on your PC from Android, even away from home with Tailscale.
- **[In code editors](docs/en/editors.md)**: the AI agent in Zed and JetBrains over ACP.
- **Message queue, side questions (`/btw`), the `/goal` target, separate sessions (worktree), search across all sessions, several API keys per provider, Plan mode, the Kanvas for designing websites/apps/graphics, the Restore button, memory, scheduled tasks, voice input and backups**: see [Features & Settings](docs/en/features.md).
- **Indonesian** and **English** interface.

### Documentation

All guides are in **[docs/en/](docs/en/README.md)**.

### Contributing

Report bugs via [Issues](https://github.com/whyuangga/raffia-agent/issues/new/choose). To run from source and send changes, read [CONTRIBUTING.md](CONTRIBUTING.md).

---

[MIT](LICENSE) © Wahyu Angga Saputra
