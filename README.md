<p align="center">
  <img src="docs/assets/rune-banner.png" alt="rune-agent — Personal AI agent" width="100%" />
</p>

# Rune

Personal AI agent dengan Web UI & aplikasi mobile Android (PWA + Capacitor APK), ditenagai oleh **custom provider** LLM kamu (OpenAI-compatible, tanpa default model) dan tool-use (shell, baca file, cari file, web fetch, browser desktop).

> *Filosofi:* code is modern magic — setiap baris kode adalah sebuah "rune".

## Fitur
- **Phase 1 — Engine & Web UI:**
  - Chat streaming (SSE) dengan pemilihan model bebas (OpenRouter / endpoint OpenAI-compatible apa pun, **tanpa default model**)
  - 4 tool inti: `shell`, `read_file`, `search_files`, `web_fetch` + tool `browser` dari plugin bawaan **`@rune/dsh-browser`** (CDP ke Chrome/Edge/Brave desktop kamu)
  - Sidebar collapsible dengan **folder** berisi sesi chat + penyimpanan **SQLite**
  - UI bergaya agent workspace: sidebar mengambang (New session · folder · search · Recent dengan waktu relatif & indikator unread), hero **"What should we do?"** dengan composer + chip (host server · folder · Trusted/Untrusted · Advanced)
  - Tampilan sesi: langkah tool ringkas (`See N steps`, durasi per langkah), tombol copy & **fork sesi**, indikator *Working…*, ring pemakaian konteks, toggle **Chat / Terminal** (riwayat perintah shell)
  - Panel kanan: **Files** (browser workspace read-only + filter `Changed` via `git status` + preview file), **Agents**, **Shells**; tombol **Share** menyalin link sesi (`#/s/<id>`)
  - Tema Light (default) / Dark dan 3 aksen (**Primal** pink default, **Abyssal** merah, **Chaos** biru) di menu Settings
- **Phase 2 — Mobile Android (PWA + Capacitor APK):**
  - **PWA Installable:** Web App Manifest + Service Worker + hosting satu port lewat `npm start`
  - **Native Android APK (`packages/web/android`):** project Capacitor Android siap build dengan dukungan koneksi LAN / Tailscale (`http://<IP-PC>:3000`) + `RUNE_AUTH_TOKEN` opsional

## Struktur
```
packages/shared         tipe bersama (TS)
packages/agent          backend Node + Express + SSE + agent loop + tools + SQLite
packages/web            frontend React + Vite + PWA + Capacitor
packages/web/android    project Android native (Capacitor APK)
packages/plugin-browser plugin DSH bawaan @rune/dsh-browser (tool browser via CDP, sudah di-build di lib/)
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
#    (atau biarkan agent membukanya: aksi browser "launch", atau aktifkan autoLaunch di Settings → Plugins)

# 3. install & jalankan
npm install
npm run dev
# buka http://localhost:5173
```

## Settings: Models & Plugins

Buka **Settings** (kiri bawah sidebar) → tiga tab:

- **General** — tema, aksen (Primal / Abyssal / Chaos; favicon & logo ikut berubah), URL server + token, info server.
- **Models** — tambah provider tanpa edit `.env`:
  - **Add provider** → pilih preset (OpenRouter, OpenAI, DeepSeek, Groq, Together, Mistral, Ollama, LM Studio, …), isi API key.
  - **Add a custom provider** → nama + base URL OpenAI-compatible (oMLX, vLLM, LiteLLM, omni-route, dll.).
  - **Tes koneksi & ambil model** memanggil `/models`, lalu centang model yang mau muncul di pemilih model composer.
  - API key disimpan di SQLite server agent dan **tidak pernah dikirim balik ke browser** (hanya hint `sk-…abcd`).
  - Provider dari `.env` (`LLM_BASE_URL`/`LLM_API_KEY`) tetap muncul sebagai provider read-only.
- **Plugins** — pasang plugin [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) dari tiga sumber:
  - **npm** — tab *Jelajahi* → npm (keyword `dsh-plugin`, katalog: [dsh-plugin.org](https://dsh-plugin.org)), atau `nama-paket@versi`.
  - **GitHub** — tab *Jelajahi* → GitHub ([topic `dsh-plugin`](https://github.com/topics/dsh-plugin)), atau tab *Custom*: `owner/repo`, `owner/repo#v1.2.0`, `owner/repo/packages/nama` (monorepo), `https://github.com/owner/repo/tree/main/packages/x`. Rune meng-clone ke `.rune/plugins/sources/`, memasang dependency, dan menjalankan `build` kalau repo belum menyertakan hasil build. **Perbarui** = ambil commit terbaru.
  - **Folder lokal** — tab *Custom* → path di mesin agent (mis. `~/dev/dsh-plugin-saya`). Folder di-symlink (tidak disalin), jadi setelah edit/build cukup klik **Muat ulang**. Paket yang tidak ada di folder kamu (`@deepseek-ai/dsh-tools`, `schemastery`, `cordis`) diambil dari runtime Rune. Rune tidak pernah mengubah/menghapus folder kamu.
  - Rune menjalankan plugin di runtime Cordis dan menyediakan service `tools`, jadi plugin yang mendaftarkan tool (`ctx.tools.register(defineTool(...))`) langsung bisa dipakai agent.
  - Plugin yang butuh service DSH lain (UI, sesi, memori, `fs`, …) akan tampil sebagai **Butuh service DSH** dan tidak aktif.
  - Plugin diinstal ke `.rune/plugins` (ubah via `RUNE_PLUGINS_DIR`); matikan total dengan `RUNE_DISABLE_PLUGINS=1` (termasuk plugin bawaan browser).
  - ⚠️ Plugin menjalankan kode dengan akses penuh di mesin agent — pasang hanya dari sumber yang kamu percaya.

### Plugin bawaan: `@rune/dsh-browser` (browser desktop via CDP)

Rune menyertakan satu plugin DSH yang **sudah di-build** (`packages/plugin-browser/lib`) dan aktif otomatis — tampil di *Settings → Plugins* dengan badge **Bawaan Rune** (tidak bisa dicopot, bisa dimatikan lewat toggle). Plugin ini menambahkan tool `browser` supaya agent bisa memakai **browser kamu sendiri** (Chrome/Edge/Brave/Chromium, termasuk sesi login-nya):

| Aksi | Izin | Keterangan |
|---|---|---|
| `status` · `list_tabs` · `get_text` · `screenshot` | bebas | baca daftar tab, isi halaman (opsi `selector`, `include_links`), screenshot PNG ke `~/.rune/screenshots` (opsi `full_page`) |
| `launch` · `open_url` · `navigate` · `click` · `type` · `press` · `close_tab` | **Butuh izin** | membuka browser/tab, pindah halaman, klik, ketik (opsi `submit`), tombol keyboard, tutup tab |

- Cara menyambung: jalankan `scripts/launch-chrome.sh` / `.ps1`, minta agent "buka browser" (aksi `launch`), atau set `autoLaunch: true`. Rune memakai profil khusus `~/.rune-chrome-profile` (Chrome 136+ menolak remote debugging di profil default) — login sekali, sesi tersimpan.
- **Konfigurasi** (tombol *Konfigurasi*): `cdpUrl` (default `CDP_TARGET` / `http://127.0.0.1:9222`), `autoLaunch`, `readOnly`, `browserPath`, `userDataDir`, `screenshotDir`, `allowHosts` (batasi domain untuk `open_url`/`navigate`), `maxTextChars`, `timeoutMs`.
- Izin memakai kontrak DSH asli: plugin mendengarkan `tools/pre-execute` dan mengembalikan `{ kind: 'ask' }` untuk aksi berisiko. Rune kini menjalankan waterfall itu untuk **semua** plugin tool dan menampilkan kartu **Butuh izin** — jadi plugin DSH lain yang memakai `ask`/`deny` juga ikut terlindungi.
- Paket yang sama bisa dipakai di DeepSeek Harness: `dsh plugin --profile web add @rune/dsh-browser` (punya `dsh.bundle.patch` + `cordis.patch.yml`). Detail: [`packages/plugin-browser/README.md`](packages/plugin-browser/README.md).
- Setelah mengubah `packages/plugin-browser/src`, jalankan `npm -w @rune/dsh-browser run build` (otomatis di `npm run dev` / `build`) lalu klik **Muat ulang**.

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
- Tool `browser` (plugin bawaan): aksi read-only (`status`, `list_tabs`, `get_text`, `screenshot`) langsung diizinkan; aksi berisiko (`launch`, `open_url`, `navigate`, `click`, `type`, `press`, `close_tab`) wajib konfirmasi pengguna di UI (tanpa kanal UI, hanya jalan bila Workspace di-trust). Mode `readOnly` mematikan aksi berisiko sepenuhnya; `allowHosts` membatasi domain.
- Saat diakses lewat jaringan Wi-Fi bersama, set `RUNE_AUTH_TOKEN` di `.env` agar semua endpoint `/api/*` terlindungi Bearer token.
- API key hanya lewat `.env` (di-ignore, tidak pernah di-commit).

Lihat spesifikasi lengkap di [`docs/project-spec.md`](docs/project-spec.md).
