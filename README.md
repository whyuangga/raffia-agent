# Rune

Personal AI agent dengan Web UI chat bergaya DeepSeek, ditenagai oleh **custom provider** LLM kamu
(OpenAI-compatible, tanpa default model) dan tool-use (shell, baca file, cari file, web fetch, browser desktop).

> *Filosofi:* code is modern magic — setiap baris kode adalah sebuah "rune".

## Fitur
- Chat streaming (SSE) dengan pemilihan model bebas (OpenRouter / endpoint OpenAI-compatible apa pun)
- 5 tools: `shell`, `read_file`, `search_files`, `web_fetch`, `browser` (CDP ke Chrome/Edge desktop)
- Sidebar multi-chat dengan **folder**, penyimpanan SQLite
- UI minimal ala DeepSeek: sidebar collapsible, composer (upload / trust / model / send), toggle tema, picker aksen
- 3 tema aksen: **Abyssal** (merah), **Primal** (magenta), **Chaos** (cyan-indigo, default)

## Struktur
```
packages/shared   tipe bersama (TS)
packages/agent    backend Node + Express + SSE + agent loop + tools + SQLite
packages/web      frontend React + Vite
scripts           launch-chrome.* (CDP)
docs/project-spec.md
```

## Cara jalanin (dev)
```bash
# 1. salin & isi .env
cp .env.example .env
# isi LLM_API_KEY dan (opsional) LLM_MODEL

# 2. nyalakan browser desktop dengan remote debugging (untuk tool browser)
./scripts/launch-chrome.sh        # atau launch-chrome.ps1 di Windows

# 3. install & jalankan
npm install
npm run dev
# buka http://localhost:5173
```

## Keamanan
- Tool `shell` hanya jalan bila workspace **di-trust** (toggle di composer) dan memblokir pola destroy.
- Tool `browser` (risky: open_url / click / type) juga butuh trust; menyambung ke browser **asli** kamu.
- API key hanya lewat `.env` (di-ignore, tidak di-commit).

Lihat spesifikasi lengkap di [`docs/project-spec.md`](docs/project-spec.md).
