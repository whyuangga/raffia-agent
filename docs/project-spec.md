# Project Specification — Raffia (Personal AI Agent)

> Status: **Draft v2 / belum di-scaffold.** Dokumen ini adalah cetak biru (blueprint) project sebelum kode dibuat.

## 0. Naming

- **Nama tool:** **Raffia Agent**
  - *Filosofi:* menulis kode itu menganyam — logika demi logika dijalin jadi satu sistem utuh; seperti serat raffia, satu helai rapuh, dianyam rapat jadi kuat.
- **Repository (GitHub):** `raffia-agent`

## 1. Overview

Sebuah **AI agent pribadi** yang diakses lewat **Web UI chat bergaya DeepSeek** di browser.
Pengguna mengetik pesan → agent memanggil LLM (lewat **OpenRouter**, bisa pilih model) →
kalau perlu, agent **menjalankan tool** (shell, baca file, cari file, web fetch, **browser desktop**) →
jawaban **streaming** token-by-token.

**Bukan** product multi-user / production — murni untuk pemakaian sendiri, sehingga dibuat simpel & lokal.

### Goals ✅
- Chat streaming real-time (token-by-token)
- Pemilihan model LLM (OpenRouter)
- Tool-use: shell, read_file, search_files, web_fetch, **browser (CDP ke Chrome/Edge desktop)**
- Sidebar multi-chat + penyimpanan (SQLite)
- UI rapi ala DeepSeek, responsif (enak di desktop & HP)
- Satu bahasa (TypeScript) → gampang dirawat

### Non-goals ❌
- Multi-user / autentikasi login
- Deployment publik / scaling
- Export chat (di-skip)
- Voice input/output (di-skip)
- Native mobile app (Phase 2, opsional)

## 2. Tech Stack

Satu bahasa (TypeScript) di backend & frontend — sama seperti Claude CLI & Gemini CLI.

| Lapisan | Pilihan |
|---|---|
| Backend | Node.js + **TypeScript** (Express/Fastify) |
| LLM | **OpenRouter** (OpenAI-compatible SDK, `baseURL` → `https://openrouter.ai/api/v1`) |
| Browser tool | **Playwright `connectOverCDP`** → Chrome/Edge desktop (tanpa download Chromium) |
| DB | **SQLite** (`better-sqlite3`) untuk penyimpanan chat |
| Frontend | React + **TypeScript** + Vite |
| Shared | package `shared` (tipe bersama) |
| Streaming | **SSE** (`text/event-stream`) |
| Monorepo | npm workspaces |
| Dev | `npm run dev` menjalankan backend + frontend sekaligus |

## 3. Architecture & Data Flow

```
Browser (React)
   │  ketik pesan (atau pilih chat di sidebar)
   │  POST /api/chat  ───────────────┐
   ▼                                  │
packages/web  ── SSE stream ──►  render token bertahap
   ▲                                  │
   │                                  ▼
packages/agent (Node/TS)
   │  1. terima pesan + riwayat (dari SQLite)
   │  2. panggil OpenRouter (stream, + tools)
   │  3. dapat token → kirim ke client (event "token")
   │  4. kalau model minta tool → jalankan → kirim event "tool_call"/"tool_result"
   │     (browser: aksi berisiko butuh konfirmasi)
   │  5. ulang sampai model selesai (tidak ada tool call lagi)
   │  6. simpan pesan ke SQLite
   ▼
OpenRouter API (model pilihan)
```

### SSE Event Format

```
event: message_start
event: token          data: {"text": "Halo"}
event: tool_call      data: {"name": "browser", "args": {"action": "open_url", "url": "..."}, "callId": "..."}
event: tool_result    data: {"name": "browser", "output": "...", "callId": "...", "images": 1}
event: token          data: {"text": " ..."}
event: message_end
event: error          data: {"message": "..."}
```

`callId` menghubungkan `tool_result` ke `tool_call`-nya — tool read-only bisa jalan paralel, jadi beberapa
`tool_call` bisa datang sebelum hasilnya. `images` = jumlah gambar (screenshot) yang dikirim ke model vision.

## 4. Backend — `packages/agent/src`

| File | Tugas |
|---|---|
| `index.ts` | entry point, menjalankan server |
| `server.ts` | HTTP + endpoint `POST /api/chat` (SSE), `/api/conversations`, `/api/folders`, `/api/providers`, `/api/plugins`, `/api/mcp` (+ callback OAuth publik `/api/mcp/oauth/callback`), `/api/skills`, `/api/settings/*`, `/api/transcribe`, `/api/memory`, `/api/schedules`, `/api/update`, CORS, auth token, hosting web build |
| `agent.ts` | **loop agent**: prompt → LLM → tool → ulang |
| `llm.ts` | client OpenRouter + streaming |
| `tools.ts` | registry tool + dispatch |
| `shell.ts` | tool: jalankan perintah (shell milik pengguna) |
| `shells.ts` | template shell (Auto / pwsh / PowerShell / cmd / Git Bash / bash / zsh / sh / custom): deteksi, resolusi Auto, cara spawn, tes |
| `access.ts` | mode akses `read-only` / `workspace-write` / `danger-full-access`: parser perintah + kebijakan (izin sekali pakai di luar mode) |
| `fs_tools.ts` | tool: read_file, search_files |
| `web_fetch.ts` | tool: ambil isi URL (timeout, batas teks, domain diblokir dari settings) + cadangan `web_fetch` MCP gratis Parallel untuk halaman yang diblokir / butuh JS / PDF (bukan untuk alamat lokal/LAN) |
| `web_search.ts` | tool: cari di web — DuckDuckGo (default) / Parallel (MCP gratis atau Search API) / Keenable (publik gratis atau key) / Tavily / Exa / Brave / SearXNG + cadangan, jeda (cooldown) per provider, statistik pemakaian bulanan, cache 5 menit |
| `settings.ts` | pengaturan plugin bawaan (web, shell, agent loop, input suara) di tabel `settings` + normalisasi + deteksi model vision |
| `transcribe.ts` | input suara: audio rekaman → teks lewat Groq Whisper (`POST /api/transcribe`, multipart ke `api.groq.com/openai/v1/audio/transcriptions`), kamus istilah dikirim sebagai `prompt` Whisper, pesan error 401/429/413 yang jelas |
| `memory.ts` | memori antar-chat (`settings.memory`): tool `memory`, blok system prompt, tolak rahasia, maks 200 item |
| `scheduler.ts` | tugas terjadwal (`settings.schedules`): hitung jadwal harian/mingguan/interval/sekali, tick 30 dtk, antrean satu run, catch-up < 12 jam, tool `schedule_task` / `list_tasks` / `cancel_task` |
| `update.ts` | cek GitHub Releases untuk aplikasi desktop (`RAFFIA_APP_VERSION`), token dari Settings / env / `gh auth token`, cache 6 jam |
| `skills.ts` | Agent Skills (`SKILL.md`): pasang dari GitHub/folder, indeks di system prompt, tool skill |
| `mcp.ts` | klien MCP (`McpManager`, SDK `@modelcontextprotocol/sdk`): banyak server, transport Streamable HTTP / SSE / stdio, login OAuth (PKCE + dynamic client registration, token hanya di server), tool `mcp__<server>__<tool>`, izin per mode/server/tool, lazy connect + sambung ulang, import/export `mcpServers` |
| `mcp_catalog.ts` / `mcp_tools.ts` | katalog server bawaan + pencarian MCP Registry resmi; tool chat `find_mcp_servers` / `add_mcp_server` / `set_mcp_server` |
| `plugin_tools.ts` / `plugin_sources.ts` | tool chat untuk plugin + pemasangan dari npm/GitHub/folder |
| `providers.ts` | Settings → Models: provider OpenAI-compatible, tes koneksi, daftar model |
| `plugins.ts` | host plugin DSH (Cordis) — termasuk plugin bawaan `@raffia/dsh-browser` (`packages/plugin-browser`) |
| `db.ts` | SQLite: folders, conversations, messages, providers, plugins, settings (key-value: setelan, memori, jadwal, status pencarian, pembaruan) |
| `config.ts` | baca `.env` (API key, LLM_MODEL wajib, port, CDP port) |
| `types.ts` | tipe (atau import dari `shared`) |

## 5. Frontend — `packages/web/src`

| File | Tugas |
|---|---|
| `main.tsx` | mount React |
| `App.tsx` | state chat + sidebar, layout responsif |
| `api.ts` | `fetch` POST + baca SSE (`ReadableStream`) |
| `components/Sidebar.tsx` | sidebar bisa dibuka/tutup (toggle), folder berisi sesi chat, ikon pengaturan di bawah (berisi pemilih aksen) |
| `components/ModelSelector.tsx` | pilih model OpenRouter |
| `components/Chat.tsx` | daftar pesan |
| `components/Message.tsx` | bubble (user/assistant), render markdown + code |
| `components/Composer.tsx` | input + ikon upload file, pemilih mode akses (sesi), pemilih model, tombol send |
| `components/AccessMode.tsx` | pemilih mode akses + peringatan Full access sekali saja (`raffia.fullAccessAck`) |
| `components/Settings.tsx` + `settings/*` | modal Settings: General (+ Pembaruan), Models, Plugins (+ plugin bawaan), Skills, Memori, Tugas terjadwal |
| `i18n/index.ts` + `i18n/en.ts` | terjemahan UI gaya gettext: teks Indonesia = kunci (`t("Simpan")`), `en.ts` = English; `TKey` membuat teks tanpa terjemahan jadi error TypeScript. Bahasa: `raffia.lang` (kosong = Otomatis dari `navigator.languages`, selain Indonesia → English); `Accept-Language` dikirim ke server |
| Tipografi | **Pliant** (`@fontsource-variable/pliant`, OFL, sumbu berat + lebar, dibundel). Teks UI diberi `letter-spacing: 0.012em` + `word-spacing: 0.14em` (Pliant sengaja rapat); judul (`.hero-title`, `.sb-brand-text`, `.settings-title`, `.pane-head h2`) memakai lebar Expanded (`font-stretch: 125%`). Kode/monospace tetap jarak normal. Variabel `--font-sans` di `styles.css` |
| `motion.ts` + `motion.css` | lapisan animasi: `raffia.motion` (Penuh/Minimal) + "kurangi animasi" OS → `<html data-motion>`; semua animasi CSS di bawah `:root[data-motion="full"]`. `usePresence` (animasi keluar panel kanan & Settings), `useSmoothText` (teks streaming muncul bertahap), `scrambleFrame` + `components/ScrambleText.tsx` (judul Home teracak jadi huruf rune (runik) lalu "terdekode", font Noto Sans Runic dibundel ~7 KB; diputar ulang saat hover/tap) |
| `styles.css` | tema dark ala DeepSeek + responsif |

### Tampilan ala DeepSeek
- Kolom chat di tengah, lebar maksimal (~720px), **sidebar** di kiri (daftar chat)
- Bubble user (kanan) & assistant (kiri), **markdown** + **code block** (copy button, syntax highlight)
- **Streaming cursor** saat token masuk
- **Panel aktivitas tool** (collapsible) saat agent jalanin shell/file/browser
- **Dark theme** default, responsif (enak di HP)
- **Palet aksen (3 tema, bisa dipilih lewat picker):** Abyssal (merah `#D63638`/`#E03A3E`, gelap `#5C1113`), Primal (magenta `#F06292`/`#FF69B4`, gelap `#7A1C4B`), Chaos (cyan-indigo `#38BDF8`/`#4F86F7`, default). Aksen dipakai untuk tombol send, highlight folder aktif, link, & aksen code block.

## 6. Tools (Phase 1)

| Tool | Fungsi | Catatan keamanan |
|---|---|---|
| `shell` | jalankan perintah (timeout ~30s) | ⚠️ blokir pola destroy (`rm -rf /`, `mkfs`, dst) + mode akses (Read-only / Workspace / Full access, lihat README → Keamanan) |
| `read_file` | baca isi file | hanya dalam direktori kerja (sandbox path) |
| `search_files` | cari pola teks (grep sederhana) | batasi ukuran hasil |
| `web_search` | cari di web (DuckDuckGo, Parallel & Keenable tanpa key; Tavily/Exa/Brave/SearXNG opsional) | read-only, hasil dari domain diblokir dibuang |
| `web_fetch` | ambil isi URL jadi teks (markdown/plain), cadangan Parallel gratis | batasi ukuran, strip HTML berlebih, tolak domain diblokir & file biner, alamat lokal/LAN tidak dikirim ke Parallel |
| `memory` | simpan/ubah/hapus fakta tentang pengguna lintas chat | rahasia ditolak, bisa dimatikan |
| `schedule_task` / `list_tasks` / `cancel_task` | tugas otomatis, hasil jadi chat baru | Full access langsung, mode lain kartu izin; run terjadwal tidak bisa membuat jadwal & kartu izinnya otomatis ditolak |
| `browser` | kendalikan Chrome/Edge desktop via CDP | lihat §6b |
| `mcp__<server>__<tool>` | tool dari server MCP yang disambungkan (Settings → MCP) | Read-only/Workspace: kartu izin kecuali tool `readOnlyHint`; Full access langsung; bisa diganti per server (selalu tanya / jangan tanya) & per tool |
| `find_mcp_servers` / `add_mcp_server` / `set_mcp_server` | kelola server MCP dari chat | Full access langsung, mode lain kartu izin; server lokal (stdio) menjalankan perintah di PC |

### 6b. Browser tool (CDP ke browser desktop)

- **Target:** browser **berbasis Chromium** (Chrome, Edge, Brave, Chromium). Firefox/Gecko di luar scope Phase 1.
- **Koneksi:** Playwright `chromium.connectOverCDP('http://127.0.0.1:9222')` → menyambung ke
  Chrome/Edge **yang sudah jalan** (tidak download Chromium).
- **Setup satu kali:** jalankan browser dengan flag remote-debugging:
  `chrome --remote-debugging-port=9222` (disediakan `scripts/launch-chrome.sh` / `.ps1`).
- **Aksi:** `open_url`, `list_tabs`, `navigate`, `click`, `type`, `get_text`, `screenshot`, `snapshot`, `scroll`.
- **Snapshot + ref:** `snapshot` menandai elemen interaktif yang terlihat dengan `data-raffia-ref="N"` dan
  mengembalikan daftar bernomor; `click`/`type`/`press`/`get_text`/`scroll` menerima `ref=N`. Ref hangus saat
  snapshot berikutnya / halaman berubah (tool memberi tahu model untuk snapshot ulang).
- **Vision:** `screenshot` melampirkan JPEG viewport sebagai blok konten DSH `{type:'image'}`; Raffia meneruskannya
  ke model yang mendukung gambar (Settings → Plugins → Agent loop → vision), model teks hanya menerima path file.
- **Keamanan (penting):** karena ini browser asli dengan sesi login Anda, agent bisa melakukan
  apa pun yang Anda bisa. Maka:
  - Aksi berisiko (`open_url` ke URL baru, `click`, `type`/`submit`) **wajib konfirmasi** dulu.
  - Mode **read-only** (`list_tabs`, `get_text`, `screenshot`) diizinkan tanpa konfirmasi.
  - Bila browser tidak terhubung → tool mengembalikan pesan bantuan (bukan crash).
- **Implementasi:** plugin DSH bawaan `packages/plugin-browser` (`@raffia/dsh-browser`), sudah di-build dan
  dimuat otomatis oleh host plugin Raffia. Tambahan aksi: `status`, `launch` (buka browser dengan profil
  `~/.raffia-chrome-profile`), `press`, `close_tab`. Konfirmasi lewat hook DSH `tools/pre-execute` → `{ kind: 'ask' }`
  yang dipetakan Raffia ke kartu **Butuh izin**.

## 7. Shared Types — `packages/shared/src`

```ts
export interface ChatMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCall?: { name: string; args: unknown };
}

export interface ToolResult { output: string; }

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}
```

## 8. Configuration — `.env.example`

```
# Provider (custom / OpenAI-compatible) — TIDAK ada default model
LLM_API_KEY=sk-or-...
LLM_BASE_URL=https://openrouter.ai/api/v1
LLM_MODEL=                 # wajib diisi: mis. anthropic/claude-3.5-sonnet, deepseek/deepseek-chat, dst
CDP_TARGET=http://127.0.0.1:9222
PARALLEL_API_KEY=          # opsional, Parallel Search API (kredit pendaftaran tanpa kartu, +$5/bln dgn kartu; tanpa key = MCP gratis)
BRAVE_API_KEY=             # opsional, web_search via Brave (atau isi di Settings)
TAVILY_API_KEY=            # opsional, web_search via Tavily
KEENABLE_API_KEY=          # opsional, Keenable dengan key (100.000 permintaan/bln gratis; tanpa key = jalur publik gratis)
EXA_API_KEY=               # opsional, web_search via Exa (kredit gratis $10/bln tanpa kartu, mode lite)
SEARXNG_URL=               # opsional, instance SearXNG sendiri
GROQ_API_KEY=              # opsional, input suara (Groq Whisper) — atau isi di Settings → Plugins → Input suara
PORT=3000
WEB_PORT=5173
RAFFIA_HOST=0.0.0.0          # 127.0.0.1 = hanya PC ini
RAFFIA_WEB_DIST=             # opsional, folder web UI hasil build (dipakai aplikasi desktop)
GITHUB_TOKEN=              # opsional, pencarian plugin GitHub + cek versi baru selama repo privat
RAFFIA_UPDATE_REPO=          # opsional, repo sumber rilis (default whyuangga/raffia-agent)
RAFFIA_DISABLE_MCP=          # 1 = matikan klien MCP (Settings → MCP)
RAFFIA_MCP_REGISTRY_URL=     # opsional, registry MCP lain dengan API yang sama (default registry.modelcontextprotocol.io)
```

> **Tidak ada default model.** `LLM_MODEL` wajib diisi — bisa model OpenRouter mana pun,
> atau endpoint OpenAI-compatible lain dengan `LLM_BASE_URL` custom. Bila `LLM_MODEL` kosong,
> UI menampilkan prompt konfigurasi.

## 9. How to Run (dev)

```bash
# satu kali: jalankan Chrome dengan remote debugging
./scripts/launch-chrome.sh

# terminal lain: jalankan app
npm install
npm run dev          # backend (:3000) + frontend (:5173)
# buka http://localhost:5173
```

## 9b. Desktop app — `packages/desktop`

| File | Isi |
|---|---|
| `src/main.ts` | Electron main: single instance, jendela (posisi/ukuran diingat, link luar → browser), tray (buka, akses HP + token, folder kerja, jalan saat login, tutup ke tray, restart server, log, keluar), header `Authorization` otomatis untuk jendela saat token aktif |
| `src/server.ts` | `RaffiaServer`: start agent (utility process Electron saat terpasang, `node` sistem saat dev), tunggu log `Raffia agent listening`, log ke `logs/server.log`, stop dengan `taskkill /T` di Windows |
| `src/config.ts` | `desktop.json` (port 8787, lan, token, workspace, closeToTray, window), `findFreePort`, `lanUrls` |
| `src/server-entry.ts` | entry utility process → `import()` agent ESM |
| `scripts/stage.mjs` | rakit `app/`: `npm pack` shared/dsh-browser/agent → install produksi (better-sqlite3 ^13 = prebuild N-API, tanpa rebuild) + web dist + ikon perunggu |
| `electron-builder.yml` | NSIS x64, `asar: false`, `npmRebuild: false` |

Env yang diberikan ke agent: `PORT`, `RAFFIA_HOST` (`127.0.0.1` / `0.0.0.0` saat akses HP), `RAFFIA_AUTH_TOKEN`, `RAFFIA_WORKSPACE`, `RAFFIA_DB_PATH`, `RAFFIA_PLUGINS_DIR`, `RAFFIA_SKILLS_DIR`, `RAFFIA_WEB_DIST`, `RAFFIA_DESKTOP=1`, `RAFFIA_APP_VERSION` (versi terpasang, untuk pemberitahuan versi baru).
CI: `.github/workflows/desktop.yml` (windows-latest) build + smoke test server dari `Raffia.exe` (`ELECTRON_RUN_AS_NODE`). Push ke `main` → Release otomatis `v<major>.<minor>.<run number>` (versi disuntik lewat `RAFFIA_APP_VERSION` di `stage.mjs`); PR → artifact; tag `v*` → versi persis.

## 10. Testing

- `packages/agent/tests/`: unit test tool (`shell`, `fs_tools`, `web_fetch` + cadangan Parallel, `browser` mock CDP),
  test loop agent dengan **LLM di-mock**, test `db.ts` (SQLite in-memory), pencarian web (provider, jeda, kuota),
  skills, plugin, akses, shell, serta `automation.test.ts` (memori, jadwal, scheduler, run terjadwal end-to-end, cek versi).
- `packages/agent/tests/i18n.test.ts`: katalog pesan server (`i18n.ts` + `i18n_en.ts`) — placeholder sinkron, alasan izin/error modul asli diterjemahkan, respons HTTP ikut `Accept-Language`, hasil tool (shell, file, web, memori, skill, plugin, jadwal) ikut bahasa chat.
- `packages/agent/tests/transcribe.test.ts`: input suara — normalisasi setting, Groq key sebagai rahasia (+ cadangan `.env`), request multipart ke Groq (model, bahasa, kamus istilah → `prompt`, nama file per tipe audio), pesan error, route `POST /api/transcribe` + `voice` di `/api/config`.
- `packages/agent/tests/mcp.test.ts`: klien MCP — nama tool, aturan izin, rahasia, konversi hasil, import Claude/VS Code/OpenCode, katalog & MCP Registry, server HTTP (Streamable HTTP + OAuth palsu: DCR, PKCE, callback) dan stdio sungguhan, route REST.
- `packages/agent/tests/i18n_scan.test.ts`: memindai semua teks Indonesia di `packages/agent/src` — harus dua bahasa (`pick`), ada di katalog, atau tercatat sebagai teks khusus model.
- `packages/web/tests/motion.test.ts`: level animasi (default Penuh, tersimpan di `raffia.motion`, "kurangi animasi" OS memaksa Minimal) dan jaminan semua aturan animasi di `motion.css` ada di bawah `:root[data-motion="full"]` (Minimal = UI asli).
- `packages/web/tests/format.test.ts`: label tool MCP (`mcp__<server>__<tool>` → `server·tool`).
- `packages/web/tests/mcpBrand.test.ts`: ikon layanan MCP (Simple Icons, CC0) — preset katalog, pengenalan dari domain / namespace registry / scope npm, tidak menebak dari subdomain atau kata lepas, warna glyph terbaca.
- `packages/web/tests/i18n.test.ts`: kelengkapan `en.ts` (placeholder, plural `one|other`, semua `t/tk/tx/tMaybe` di source, hint preset & shell). Juga dijalankan di CI.
- Pakai **vitest** / `node:test`.

## 11. Phase 1 vs Phase 2

**Sudah ditambahkan setelah Phase 1:** Agent Skills, plugin DSH dari npm/GitHub/folder, pencarian web multi-provider (+ Parallel), memori antar-chat, tugas terjadwal, aplikasi desktop Windows + pemberitahuan versi baru.

**Phase 1 (di-scaffold pertama):**
- Streaming chat + selector model
- 5 tools: `shell`, `read_file`, `search_files`, `web_fetch`, `browser` (CDP)
- Sidebar multi-chat + penyimpanan SQLite
- UI responsif ala DeepSeek
- Tests dasar

**Phase 2 (opsional, nyusul):**
- Native mobile app (APK/iOS)

**Di-skip:** export chat, voice.

## 12. Repository Structure

```
raffia-agent/
├── package.json              # root: npm workspaces + script menjalankan keduanya
├── pnpm-workspace.yaml       # daftar packages (bila pakai pnpm)
├── tsconfig.base.json        # config TS bersama
├── .gitignore                # abaikan node_modules, dist, .env
├── .env.example              # LLM_*, CDP_TARGET, PORT, RAFFIA_*, GITHUB_TOKEN, key pencarian web
├── README.md                 # cara jalanin & struktur
├── scripts/
│   ├── launch-chrome.sh      # jalankan Chrome dgn --remote-debugging-port=9222
│   └── launch-chrome.ps1
│
├── docs/
│   └── project-spec.md       # dokumen ini
│
├── packages/
│   ├── shared/               # TIPE bersama (frontend & backend)
│   │   └── src/index.ts
│   │
│   ├── agent/                # BACKEND (Node + TypeScript)
│   │   └── src/
│   │       ├── index.ts
│   │       ├── server.ts     # HTTP + SSE + conversations API
│   │       ├── agent.ts      # loop agent
│   │       ├── llm.ts        # OpenRouter client + streaming
│   │       ├── tools.ts      # registry/dispatch
│   │       ├── shell.ts
│   │       ├── fs_tools.ts
│   │       ├── web_fetch.ts
│   │       ├── browser.ts    # CDP ke Chrome/Edge desktop
│   │       ├── db.ts         # SQLite (better-sqlite3)
│   │       └── config.ts
│   │
│   └── web/                  # FRONTEND (React + TypeScript + Vite)
│       ├── vite.config.ts    # proxy /api → backend
│       ├── index.html
│       └── src/
│           ├── main.tsx
│           ├── App.tsx
│           ├── api.ts
│           ├── styles.css
│           └── components/
│               ├── Sidebar.tsx
│               ├── ModelSelector.tsx
│               ├── Chat.tsx
│               ├── Message.tsx
│               └── Composer.tsx
│
└── tests/                    # test backend (vitest/node:test)
```

## 13. File yang akan dibuat saat scaffolding

```
package.json, pnpm-workspace.yaml, tsconfig.base.json, .gitignore,
.env.example, README.md
scripts/launch-chrome.sh, scripts/launch-chrome.ps1
docs/project-spec.md
packages/shared/src/index.ts
packages/agent/{package.json, tsconfig.json,
                src/{index,server,agent,llm,tools,shell,fs_tools,web_fetch,browser,db,config}.ts,
                tests/}
packages/web/{package.json, tsconfig.json, vite.config.ts, index.html,
              src/{main.tsx, App.tsx, api.ts, styles.css},
              src/components/{Sidebar,ModelSelector,Chat,Message,Composer}.tsx}
```
