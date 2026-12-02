# <img src="packages/web/public/assets/logo_rune_favicon_traced.svg" width="36" align="top" alt="Rune" /> Rune

Personal AI agent dengan Web UI & aplikasi mobile Android (PWA + Capacitor APK) bergaya DeepSeek, ditenagai oleh **custom provider** LLM kamu (OpenAI-compatible, tanpa default model) dan tool-use (shell, baca file, cari file, web fetch, browser desktop).

> *Filosofi:* code is modern magic — setiap baris kode adalah sebuah "rune".

## Fitur
- **Phase 1 — Engine & Web UI:**
  - Chat streaming (SSE) dengan pemilihan model bebas (OpenRouter / endpoint OpenAI-compatible apa pun, **tanpa default model**)
  - 5 tools: `shell`, `read_file`, `search_files`, `web_fetch`, `browser` (CDP ke Chrome/Edge/Brave desktop)
  - Sidebar collapsible dengan **folder** berisi sesi chat + penyimpanan **SQLite**
  - UI minimal: composer (`upload` · `trust workspace` · `input` · `model selector` · `send`), toggle tema Dark/Light (default Dark), dan 3 tema aksen (**Chaos** cyan-indigo default, **Abyssal** merah, **Primal** magenta)
- **Phase 2 — Mobile Android (PWA + Capacitor APK):**
  - **PWA Installable:** Web App Manifest + Service Worker + hosting satu port lewat `npm start`
  - **Native Android APK (`packages/web/android`):** project Capacitor Android siap build dengan dukungan koneksi LAN / Tailscale (`http://<IP-PC>:3000`) + `RUNE_AUTH_TOKEN` opsional

## Struktur
```
packages/shared         tipe bersama (TS)
packages/agent          backend Node + Express + SSE + agent loop + tools + SQLite
packages/web            frontend React + Vite + PWA + Capacitor
packages/web/android    project Android native (Capacitor APK)
scripts                 launch-chrome.* (CDP)
docs/project-spec.md
```

## Cara jalanin di Desktop (dev)
```bash
# 1. salin & isi .env
cp .env.example .env
# isi LLM_API_KEY, LLM_BASE_URL, dan (opsional) LLM_MODEL

# 2. (opsional) nyalakan browser desktop dengan remote debugging untuk tool browser
./scripts/launch-chrome.sh        # atau launch-chrome.ps1 di Windows

# 3. install & jalankan
npm install
npm run dev
# buka http://localhost:5173
```

## Cara pakai di HP Android (Phase 2)

### Opsi A — Install instan sebagai PWA (Tanpa Android Studio)
1. Di PC, build lalu jalankan server satu port:
   ```bash
   npm run build
   npm start
   ```
   Terminal akan menampilkan `Mobile / LAN URL: http://192.168.x.x:3000` (atau gunakan IP Tailscale PC kamu).
2. Buka alamat tersebut di **Chrome Android** → buka menu **Settings (`⚙`)** di pojok kiri bawah Rune → ketuk **Install Aplikasi Rune (PWA)** (atau menu Chrome → *Add to Home screen / Install app*).

### Opsi B — Build Native Android APK (Capacitor)
1. Pastikan Android SDK / Android Studio terpasang di PC kamu, lalu sinkronkan bundle web ke Android:
   ```bash
   npm run mobile:sync
   ```
2. Buka di Android Studio atau langsung build debug APK lewat Gradle:
   ```bash
   npm run mobile:open
   # atau langsung build file APK:
   npm run mobile:apk
   # hasil APK: packages/web/android/app/build/outputs/apk/debug/app-debug.apk
   ```
3. Saat APK dibuka pertama kali di HP, masukkan alamat server PC kamu (mis. `http://192.168.1.10:3000` atau IP Tailscale) dan `RUNE_AUTH_TOKEN` bila diaktifkan di `.env`.

## Keamanan
- Tool `shell`, `read_file`, dan `search_files` hanya jalan bila **Workspace** di-trust (toggle perisai di composer) dan memblokir pola perintah destruktif.
- Tool `browser`: aksi read-only (`list_tabs`, `get_text`, `screenshot`) langsung diizinkan; aksi berisiko (`open_url`, `navigate`, `click`, `type`) wajib konfirmasi pengguna di UI.
- Saat diakses lewat jaringan Wi-Fi bersama, set `RUNE_AUTH_TOKEN` di `.env` agar semua endpoint `/api/*` terlindungi Bearer token.
- API key hanya lewat `.env` (di-ignore, tidak pernah di-commit).

Lihat spesifikasi lengkap di [`docs/project-spec.md`](docs/project-spec.md).
