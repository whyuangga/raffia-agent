<p align="center">
  <img src="docs/assets/raffia-banner.png" alt="raffia-agent — Personal AI agent" width="100%" />
</p>

<p align="center"><b>Bahasa Indonesia</b> · <a href="README.en.md">English</a></p>

# Raffia Agent

Personal AI agent dengan Web UI & aplikasi mobile Android (PWA + Capacitor APK), ditenagai oleh **custom provider** LLM kamu (OpenAI-compatible, tanpa default model) dan tool-use (shell, baca file, cari file, web fetch, browser desktop).

> *Filosofi:* menulis kode itu menganyam — logika demi logika dijalin jadi satu sistem utuh. Seperti serat raffia: satu helai rapuh, dianyam rapat jadi kuat.

## Bahasa

Aplikasi tersedia dalam **Bahasa Indonesia dan English**. **Settings → General → Bahasa · Language** berisi **Otomatis** (default), **Bahasa Indonesia**, atau **English**:

- **Otomatis** mengikuti bahasa sistem atau browser: Indonesia → Bahasa Indonesia, bahasa lain → English. Di aplikasi desktop dan APK Android artinya bahasa Windows / HP.
- Pilihan disimpan per perangkat (`localStorage`) dan langsung berlaku tanpa muat ulang.
- Pesan dari server yang tampil di layar (error, kartu izin, status provider, error tugas terjadwal) ikut bahasa yang sama: web UI mengirim `Accept-Language` di setiap permintaan.
- Menu tray dan dialog aplikasi desktop ikut bahasa yang dipilih di aplikasi (kalau Otomatis: bahasa Windows).
- Model menjawab dalam bahasa yang kamu pakai saat menulis, apa pun setelan ini.
- Installer Windows mengikuti bahasa Windows (tidak ada Bahasa Indonesia; Windows berbahasa Indonesia mendapat English).
- Menambah teks UI: tulis teks Indonesia langsung di kode, `t("Simpan")`, lalu tambahkan terjemahannya di `packages/web/src/i18n/en.ts` (TypeScript menolak teks yang belum diterjemahkan; `npm -w @raffia/web run test` mengecek placeholder & plural). Pesan server: error & alasan izin di katalog `packages/agent/src/i18n_en.ts`; hasil tool ditulis dua bahasa dengan `pick(lang, "…", "…")`. Tes `i18n_scan` menolak teks Indonesia baru di server yang belum diterjemahkan.

## Fitur
- **Phase 1 — Engine & Web UI:**
  - Chat streaming (SSE) dengan pemilihan model bebas (OpenRouter / endpoint OpenAI-compatible apa pun, **tanpa default model**)
  - 5 tool inti: `shell`, `read_file`, `search_files`, `web_search` (DuckDuckGo, Parallel & Keenable tanpa key; Tavily/Exa/Brave/SearXNG opsional), `web_fetch` + tool `browser` dari plugin bawaan **`@raffia/dsh-browser`** (CDP ke Chrome/Edge/Brave desktop kamu, snapshot elemen bernomor + screenshot ke model vision)
  - **Agent Skills** (`SKILL.md`, format [agentskills.io](https://agentskills.io) — sama dengan Claude Code/Codex/Hermes): pasang dari GitHub / awesome list / folder, tulis sendiri, atau minta agent memilihkan skill yang cocok untuk projekmu langsung dari chat
  - **Klien MCP** (Settings → MCP): server MCP sebanyak apa pun — remote (Streamable HTTP/SSE, login OAuth) atau lokal (stdio) — dari katalog sekali klik (Framer, GitHub, Notion, Figma, …), MCP Registry resmi, atau import config Claude/Cursor/VS Code. Lihat [MCP](#mcp-settings--mcp)
  - **Memori antar-chat** (Settings → Memori): Raffia mengingat fakta & preferensi penting (tool `memory`), disisipkan ke chat berikutnya; bisa dilihat, diubah, dihapus, atau dimatikan. Password/token/API key otomatis ditolak
  - **Tugas terjadwal** (Settings → Tugas terjadwal, atau dari chat: *"tiap pagi jam 7 ringkas berita teknologi"*): harian/mingguan, interval, atau sekali jalan; hasil tiap run jadi chat baru "⏰ …" + notifikasi
  - `web_fetch` dengan cadangan **Parallel gratis** untuk halaman yang menolak bot, butuh JavaScript, atau berupa PDF
  - Agent loop yang bisa diatur: tool read-only jalan **paralel**, batas langkah dengan jawaban akhir otomatis, batas waktu per tool, temperature/max token
  - Sidebar collapsible dengan **folder** berisi sesi chat + penyimpanan **SQLite**
  - UI bergaya agent workspace: sidebar mengambang ala DeepSeek Harness (logo + **raffia-agent** + tombol ciutkan; daftar **Workspaces** berbentuk pohon: *Default workspace* + workspace buatan sendiri berisi sesi, dengan cari · opsi tampilan (urutan, waktu, buka/ciutkan semua) · workspace baru; waktu relatif & indikator unread), hero **"What should we do?"** dengan composer + chip (host server · folder · mode akses **Read-only / Workspace / Full access**)
  - Tampilan sesi: langkah tool ringkas (`See N steps`, durasi per langkah), tombol copy & **fork sesi**, indikator *Working…*, ring pemakaian konteks (riwayat perintah shell ada di panel kanan → **Shells**)
  - Panel kanan: **Files** (browser workspace read-only + filter `Changed` via `git status` + preview file), **Agents**, **Shells**; tombol **Share** menyalin link sesi (`#/s/<id>`)
  - Di desktop, lebar **sidebar** dan **panel kanan** bisa diubah dengan menyeret tepinya (klik dua kali = reset, bisa juga ←/→ saat fokus); lebarnya diingat di `localStorage`
  - Tema Light (default) / Dark dan 3 aksen (**Primal** pink default, **Abyssal** merah, **Chaos** biru) di menu Settings
  - **Tipografi khas**: font **Pliant** (judul versi lebar/Expanded), dibundel di aplikasi sehingga tampil sama di desktop, APK, dan PWA
  - **Animasi halus**: pesan masuk meluncur, teks streaming muncul mulus dengan titik ketik, logo Raffia "bernapas" saat berpikir, langkah tool bergerak lalu jadi centang, Home muncul berurutan dengan judul yang teracak jadi huruf rune (runik) lalu "terdekode" (scramble), sidebar/panel kanan/Settings bergeser masuk-keluar, gelombang suara saat merekam. Ringan (CSS + sedikit JS); **Settings → General → Animasi: Penuh / Minimal** (Minimal = tampilan polos), dan otomatis Minimal kalau perangkat meminta "kurangi animasi"
  - **UI Bahasa Indonesia / English** (lihat [Bahasa](#bahasa))
  - **Input suara → teks**: klik tombol mic di kotak chat, bicara, klik lagi — hasilnya masuk ke kotak chat (tidak langsung terkirim). Atau **push-to-talk**: tahan tombol mic (atau **Ctrl+Space** di PC) sambil bicara, lalu lepas — teksnya langsung terkirim. Memakai **Groq Whisper** (`whisper-large-v3-turbo`, cloud, paket gratis) sehingga jalan di aplikasi desktop, APK, dan browser; bahasa Indonesia/Inggris dideteksi otomatis. Tanpa key Groq, Raffia memakai pengenal suara bawaan browser (Chrome/Edge saja)
- **Phase 2 — Mobile Android (PWA + Capacitor APK):**
  - **PWA Installable:** Web App Manifest + Service Worker + hosting satu port lewat `npm start`
  - **Native Android APK (`packages/web/android`):** project Capacitor Android siap build dengan dukungan koneksi LAN / Tailscale (`http://<IP-PC>:3000`) + `RAFFIA_AUTH_TOKEN` opsional
- **Aplikasi desktop Windows (`packages/desktop`, Electron):** installer `Raffia-Agent-Setup.exe`, server jalan otomatis di belakang, ikon di system tray, akses dari HP dengan token, jalan otomatis saat Windows nyala

## Struktur
```
packages/shared         tipe bersama (TS)
packages/agent          backend Node + Express + SSE + agent loop + tools + SQLite
packages/web            frontend React + Vite + PWA + Capacitor
packages/web/android    project Android native (Capacitor APK)
packages/desktop        aplikasi desktop Electron (jendela + tray + server bawaan) & installer Windows
packages/plugin-browser plugin DSH bawaan @raffia/dsh-browser (tool browser via CDP, sudah di-build di lib/)
scripts                 launch-chrome.* (CDP)
docs/project-spec.md
```

## Aplikasi desktop (Windows)

Cara paling gampang: tanpa Node.js, git, atau terminal.

1. Buka halaman **[Releases](https://github.com/whyuangga/raffia-agent/releases)** → download **`Raffia-Agent-Setup-<versi>.exe`** → jalankan.
2. Kalau muncul **"Windows protected your PC"**, klik **More info → Run anyway**. Ini muncul karena installer belum ditandatangani sertifikat code-signing berbayar; cukup sekali.
3. Raffia terbuka seperti aplikasi biasa (ikon di Desktop & Start Menu). Masuk **Settings → Models** → tambahkan provider + API key.

| | |
|---|---|
| Server | jalan otomatis di belakang saat Raffia dibuka (port `8787`, atau port kosong berikutnya) dan ikut berhenti saat **Keluar** |
| Tutup jendela | Raffia tetap jalan di **system tray** (matikan opsi **Tutup jendela = tetap jalan di tray** di menu tray untuk mengubahnya) — klik kanan ikon → **Keluar** untuk benar-benar menutup |
| Folder kerja | default `Documents\Raffia` (folder kerja shell & batas mode Workspace) — ganti lewat tray → **Folder kerja** → **Ganti folder…** |
| Data | `%APPDATA%\Raffia Agent` — `raffia.db` (chat, provider, setelan, memori, tugas terjadwal), `plugins\`, `skills\`, `backups\` (backup otomatis, lihat [Backup & restore](#backup--restore-settings--data)), `logs\server.log`, `desktop.json`. `.env` di folder ini juga dibaca |
| Akses dari HP | default **mati** (hanya PC ini, `127.0.0.1`). **Settings → Akses dari HP → Nyalakan** (atau tray → **Akses dari HP (LAN/Tailscale)**) membuka server ke jaringan dengan **Access Token** acak. Halaman itu menampilkan status **Tailscale** (terpasang/tersambung, alamat 100.x + nama MagicDNS), daftar alamat PC, dan **QR code** (alamat + token) yang dipindai dari APK (**Pindai QR**). Windows akan minta izin Firewall → *Allow* untuk Private |
| Editor kode | **Settings → Editor kode** menampilkan konfigurasi siap-salin untuk **Zed** dan **JetBrains**; editor menjalankan `Raffia.exe acp`. Lihat [Editor kode](#editor-kode-zed--jetbrains-lewat-acp) |
| Jalan otomatis | tray → **Jalan otomatis saat Windows nyala** (mulai tersembunyi di tray) |
| Plugin dari npm/GitHub | butuh [Node.js](https://nodejs.org) terpasang (plugin bawaan `@raffia/dsh-browser` jalan tanpa Node) |
| Update | Raffia mengecek GitHub Releases tiap 6 jam dan menampilkan banner **"Versi x tersedia · Unduh"** (Settings → General → **Pembaruan**: cek sekarang, cek otomatis, token untuk repo privat). Pasangnya manual: jalankan installer baru di atas versi lama, data tetap aman |
| Bahasa | tray & dialog ikut bahasa yang dipilih di aplikasi; kalau Otomatis, bahasa Windows |

**Membuat installer sendiri**
- **Otomatis:** setiap merge/push ke `main` yang mengubah `packages/**`, `package.json`, atau `package-lock.json` membangun installer dan menerbitkan **Release baru** (ditandai *Latest*). Versinya `<major>.<minor>` dari `package.json` + nomor run workflow, mis. `0.1.12` → `Raffia-Setup-0.1.12.exe`. Naikkan `version` di `package.json` (mis. `0.2.0`) untuk lompat ke seri berikutnya.
- PR yang menyentuh file tersebut membangun installer sebagai **artifact** saja (untuk dicek, tanpa rilis).
- Manual: tab **Actions → Desktop (Windows) → Run workflow**. Atau push tag `v1.2.3` untuk versi persis.
- Di PC Windows: `npm install` lalu `npm run desktop:dist` → `packages/desktop/release/Raffia-Agent-Setup-<versi>.exe`.
- Coba versi dev tanpa installer: `npm run desktop` (server dijalankan dengan Node sistem; data di `%APPDATA%\Raffia-dev`).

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

## Settings

Buka **Settings** (kiri bawah sidebar) → tujuh tab:

- **General** — tema, aksen (Primal / Abyssal / Chaos; favicon & logo ikut berubah), **Bahasa · Language** (Otomatis / Bahasa Indonesia / English), **Animasi** (Penuh / Minimal), URL server + token, info server, **Pembaruan** (versi terpasang, cek GitHub Releases, token GitHub untuk repo privat).
- **Models** — tambah provider tanpa edit `.env`:
  - **Add provider** → pilih preset (OpenRouter, OpenAI, DeepSeek, Groq, Together, Mistral, Ollama, LM Studio, …), isi API key.
  - **Add a custom provider** → nama + base URL OpenAI-compatible (oMLX, vLLM, LiteLLM, omni-route, dll.).
  - **Tes koneksi & ambil model** memanggil `/models`, lalu centang model yang mau muncul di pemilih model composer.
  - API key disimpan di SQLite server agent dan **tidak pernah dikirim balik ke browser** (hanya hint `sk-…abcd`).
  - Provider dari `.env` (`LLM_BASE_URL`/`LLM_API_KEY`) tetap muncul sebagai provider read-only.
- **Plugins** — bagian atas: **Pengaturan plugin bawaan** (lihat di bawah). Bagian bawah: pasang plugin [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) dari tiga sumber:
  - **npm** — tab *Jelajahi* → npm (keyword `dsh-plugin`, katalog: [dsh-plugin.org](https://dsh-plugin.org)), atau `nama-paket@versi`.
  - **GitHub** — tab *Jelajahi* → GitHub ([topic `dsh-plugin`](https://github.com/topics/dsh-plugin)), atau tab *Custom*: `owner/repo`, `owner/repo#v1.2.0`, `owner/repo/packages/nama` (monorepo), `https://github.com/owner/repo/tree/main/packages/x`. Raffia meng-clone ke `.raffia/plugins/sources/`, memasang dependency, dan menjalankan `build` kalau repo belum menyertakan hasil build. **Perbarui** = ambil commit terbaru.
  - **Folder lokal** — tab *Custom* → path di mesin agent (mis. `~/dev/dsh-plugin-saya`). Folder di-symlink (tidak disalin), jadi setelah edit/build cukup klik **Muat ulang**. Paket yang tidak ada di folder kamu (`@deepseek-ai/dsh-tools`, `schemastery`, `cordis`) diambil dari runtime Raffia. Raffia tidak pernah mengubah/menghapus folder kamu.
  - Raffia menjalankan plugin di runtime Cordis dan menyediakan service `tools`, jadi plugin yang mendaftarkan tool (`ctx.tools.register(defineTool(...))`) langsung bisa dipakai agent.
  - Plugin yang butuh service DSH lain (UI, sesi, memori, `fs`, …) akan tampil sebagai **Butuh service DSH** dan tidak aktif.
  - Plugin diinstal ke `.raffia/plugins` (ubah via `RAFFIA_PLUGINS_DIR`); matikan total dengan `RAFFIA_DISABLE_PLUGINS=1` (termasuk plugin bawaan browser).
  - **Lewat chat:** agent bisa mencari (`find_plugins`), memasang (`install_plugin`), menyalakan/mematikan, memuat ulang/memperbarui, dan mencopot plugin (`set_plugin`). Di **Full access** langsung dijalankan; di Read-only/Workspace muncul kartu **Butuh izin**. Tool baru dari plugin bisa langsung dipakai di langkah berikutnya.
  - ⚠️ Plugin menjalankan kode dengan akses penuh di mesin agent — pasang hanya dari sumber yang kamu percaya.
- **MCP** — sambungkan server MCP (Framer, GitHub, Notion, Figma, …) dari katalog, MCP Registry, manual, atau import JSON; login OAuth; atur tool & izin. Lihat [MCP](#mcp-settings--mcp).
- **Skills** — pasang/tulis/atur Agent Skills (`SKILL.md`). Lihat [Agent Skills](#agent-skills-settings--skills).
- **Memori** — fakta & preferensi yang diingat di semua chat: tambah, ubah, hapus, matikan. Lihat [Memori & tugas terjadwal](#memori--tugas-terjadwal).
- **Tugas terjadwal** — perintah yang dijalankan Raffia sendiri sesuai jadwal; hasil tiap run jadi chat baru.

### Pengaturan plugin bawaan

*Settings → Plugins → Pengaturan plugin bawaan* berisi lima kartu. Semua disimpan di SQLite server (tabel `settings`) dan berlaku untuk pesan berikutnya tanpa restart.

| Kartu | Isi |
|---|---|
| 🌐 **Pencarian & ambil web** | Provider `web_search`: **DuckDuckGo** (default, gratis, tanpa key), **Parallel** (gratis tanpa key lewat Search MCP-nya, batas lebih rendah; dengan API key memakai Search API mode *fast*, $1/1.000 pencarian: paket Build tanpa kartu dapat kredit pendaftaran dan berhenti saat habis, menambah kartu membuka kredit gratis $5/bulan; kalau kredit habis atau key bermasalah Raffia otomatis kembali ke mode gratis tanpa key), **Keenable** (gratis tanpa key lewat jalur publiknya, dibatasi per IP; key gratis tanpa kartu memberi 100.000 permintaan/bulan, sisa jatahnya terbaca dari jawaban pencarian; kalau jatah habis atau key bermasalah Raffia kembali ke jalur tanpa key), **Tavily** (API key, paket gratis), **Exa** (API key, kredit gratis $10/bulan tanpa kartu; mode *lite* $4/1.000 pencarian, biaya tiap pencarian dijumlahkan di kartu status; kredit habis = dijeda 6 jam), **Brave Search** (API key, kredit gratis butuh kartu kredit), **SearXNG** (URL instance sendiri). Cadangan otomatis kalau provider gagal (DDG → Parallel → SearXNG → Tavily → Keenable → Exa → Brave yang sudah dikonfigurasi); provider yang kena limit/captcha **dijeda** (10 menit; key salah 30 menit; error lain 1 menit) dan dicoba paling akhir sampai jedanya habis; kartu **Status provider** menampilkan siap/dijeda (+ tombol *Coba lagi*), jumlah pemakaian bulan ini, sisa kuota (**Tavily** dari `GET /usage`, **Brave** dari header), dan untuk Parallel jumlah pencarian lewat key + perkiraan biaya; jumlah hasil, wilayah & bahasa (default Indonesia), SafeSearch, domain yang diblokir (dibuang dari hasil + ditolak `web_fetch`), batas waktu & panjang teks `web_fetch`, **cadangan `web_fetch` lewat Parallel** (gratis, untuk halaman yang menolak bot / butuh JavaScript / PDF; alamat lokal & LAN tidak pernah dikirim), dan tombol **Tes pencarian**. API key tidak pernah dikirim balik ke browser; `PARALLEL_API_KEY` / `KEENABLE_API_KEY` / `TAVILY_API_KEY` / `EXA_API_KEY` / `BRAVE_API_KEY` / `SEARXNG_URL` di `.env` dipakai sebagai cadangan. |
| `>_` **Shell** | Batas waktu per perintah (default 60 dtk; proses turunan ikut dihentikan), maks output ke model (awal + akhir disimpan), **tanya dulu sebelum setiap perintah**, pola tambahan yang diblokir (regex/teks; daftar bawaan tetap aktif), dan pilihan shell (`/bin/bash`, `zsh`, `powershell.exe`, …). |
| ✦ **Agent loop** | Maks langkah tool per jawaban (default 20) + saat batas tercapai: **tulis jawaban akhir** (model merangkum tanpa tool) atau berhenti; **tool read-only paralel** (`read_file`, `search_files`, `web_search`, `web_fetch`, aksi baca plugin; maks 4 bersamaan) sementara shell & aksi browser tetap berurutan; batas waktu per tool (waktu menunggu izin tidak dihitung); **vision**: kirim screenshot browser ke model (Otomatis untuk model yang dikenali bisa melihat gambar — GPT-4o/4.1/5, Claude, Gemini, Qwen-VL, Llama 4, Gemma 3, Pixtral, … — atau Selalu/Jangan, plus pola nama model tambahan) dan maks gambar per permintaan; temperature & maks token jawaban. |
| 🎤 **Input suara** | Tombol mic di composer: **klik untuk mulai merekam, klik lagi untuk selesai** → audio dikirim ke server Raffia → **Groq Whisper** → teks disisipkan di kotak chat (tidak terkirim otomatis). **Push-to-talk:** tahan tombol mic atau **Ctrl+Space** sambil bicara, lepas → teks langsung terkirim (matikan *Kirim otomatis saat dilepas* untuk hanya mengisi kotak chat; setelan per perangkat). Isi **Groq API key** sekali ([console.groq.com/keys](https://console.groq.com/keys); `GROQ_API_KEY` di `.env` dipakai sebagai cadangan; key tidak pernah dikirim ke browser), pilih model **Turbo** (default, cepat) atau **Large v3** (paling akurat), dan bahasa (**Otomatis** = deteksi sendiri, atau kunci ke satu bahasa). **Kamus istilah**: daftar nama/project/istilah teknis (mis. *Raffia, FreeLLMAPI, Tailscale*) yang dikirim ke Whisper sebagai `prompt` supaya ejaannya benar (maks ±600 karakter). Paket gratis Groq: ±2.000 rekaman / 8 jam audio per hari, maks 25 MB per rekaman (Raffia berhenti otomatis setelah 10 menit); kalau batas tercapai Groq menolak sementara dan pesannya tampil di samping mic. Tanpa key: pengenal suara bawaan browser (hanya Chrome/Edge — tidak di aplikasi desktop maupun APK). Mikrofon butuh konteks aman: aplikasi desktop, APK, `localhost`, atau HTTPS (bukan `http://<IP-LAN>` di browser HP). |
| 🌐 **Browser** | Konfigurasi plugin `@raffia/dsh-browser` dalam bentuk form: CDP URL, buka browser otomatis, path browser & folder profil, mode read-only, domain yang boleh dibuka, maks elemen per snapshot, screenshot ke model vision, toggle aktif & **Muat ulang**. |

API: `GET`/`PATCH /api/settings/builtin`, `POST /api/settings/web-search/test`, `POST /api/transcribe` (body = audio mentah, `Content-Type` = tipe audio → `{ text }`).

### Plugin bawaan: `@raffia/dsh-browser` (browser desktop via CDP)

Raffia menyertakan satu plugin DSH yang **sudah di-build** (`packages/plugin-browser/lib`) dan aktif otomatis — tampil di *Settings → Plugins* dengan badge **Bawaan Raffia** (tidak bisa dicopot, bisa dimatikan lewat toggle). Plugin ini menambahkan tool `browser` supaya agent bisa memakai **browser kamu sendiri** (Chrome/Edge/Brave/Chromium, termasuk sesi login-nya):

| Aksi | Izin | Keterangan |
|---|---|---|
| `status` · `list_tabs` · `get_text` · `screenshot` | bebas | baca daftar tab, isi halaman (opsi `selector`/`ref`, `include_links`), screenshot PNG ke `~/.raffia/screenshots` (opsi `full_page`) — model vision ikut **melihat** gambarnya |
| `snapshot` | bebas | daftar elemen interaktif yang terlihat, **bernomor** (`[3] button "Beli sekarang"`, `[4] textbox "Email" value="…"`, `[6] combobox dipilih="Jakarta" opsi: …`) + judul & posisi scroll — cara utama model teks "melihat" halaman |
| `scroll` | bebas | `direction` down/up/top/bottom, atau ke `ref` |
| `launch` · `open_url` · `navigate` · `click` · `type` · `press` · `close_tab` | **Butuh izin** | membuka browser/tab, pindah halaman, klik, ketik / pilih opsi dropdown (opsi `submit`), tombol keyboard, tutup tab — `click`/`type`/`press` menerima `ref` dari snapshot; kartu izin menyebut elemennya (mis. *button "Beli sekarang" [ref 4]*) |

- Cara menyambung: jalankan `scripts/launch-chrome.sh` / `.ps1`, minta agent "buka browser" (aksi `launch`), atau set `autoLaunch: true`. Raffia memakai profil khusus `~/.raffia-chrome-profile` (Chrome 136+ menolak remote debugging di profil default) — login sekali, sesi tersimpan.
- **Konfigurasi** (tombol *Konfigurasi*): `cdpUrl` (default `CDP_TARGET` / `http://127.0.0.1:9222`), `autoLaunch`, `readOnly`, `browserPath`, `userDataDir`, `screenshotDir`, `allowHosts` (batasi domain untuk `open_url`/`navigate`), `maxTextChars`, `timeoutMs`, `maxSnapshotElements` (150), `screenshotToModel` (true). Paling mudah lewat kartu **Browser** di *Pengaturan plugin bawaan*.
- Izin memakai kontrak DSH asli: plugin mendengarkan `tools/pre-execute` dan mengembalikan `{ kind: 'ask' }` untuk aksi berisiko. Raffia kini menjalankan waterfall itu untuk **semua** plugin tool dan menampilkan kartu **Butuh izin** — jadi plugin DSH lain yang memakai `ask`/`deny` juga ikut terlindungi.
- Paket yang sama bisa dipakai di DeepSeek Harness: `dsh plugin --profile web add @raffia/dsh-browser` (punya `dsh.bundle.patch` + `cordis.patch.yml`). Detail: [`packages/plugin-browser/README.md`](packages/plugin-browser/README.md).
- Setelah mengubah `packages/plugin-browser/src`, jalankan `npm -w @raffia/dsh-browser run build` (otomatis di `npm run dev` / `build`) lalu klik **Muat ulang**.

## Memori & tugas terjadwal

- **Memori:** daftar fakta singkat (maks 200, ±4.000 karakter terbaru dikirim ke model). Agent menyimpan lewat tool `memory` (add/update/delete/list) saat kamu menyebut hal yang tahan lama atau bilang *"ingat …"*; matikan *Agent boleh menyimpan sendiri* kalau hanya mau menyimpan atas perintah. Tersimpan di SQLite (`settings.memory`).
- **Tugas terjadwal:** jam lokal PC; hanya jalan saat Raffia menyala, run yang terlewat < 12 jam dikejar sekali saat Raffia dibuka. Satu run sekaligus, maks 15 menit per run. Tiap run = chat baru dengan model, provider, dan mode akses tugas itu; kartu izin otomatis ditolak (tidak ada yang menjawab), jadi pilih mode yang cukup untuk tugasnya. Dari chat: `schedule_task` / `list_tasks` / `cancel_task` (Full access langsung; mode lain lewat kartu izin). Tugas terjadwal tidak bisa membuat tugas terjadwal.
- **Pemberitahuan versi baru (desktop):** server mengecek GitHub Releases `whyuangga/raffia-agent` tiap 6 jam dan menampilkan *"Versi x tersedia · Unduh"*. Selama repo privat, isi token fine-grained (Contents: Read-only) di Settings → General → Pembaruan, atau set `GITHUB_TOKEN`, atau login `gh auth login` di PC itu. Repo bisa diganti (`RAFFIA_UPDATE_REPO`).

## Backup & restore (Settings → Data)

- **Unduh backup** → satu file `.raffia-backup` berisi semuanya: chat & folder, provider model, plugin (daftar + setelan), server MCP, skill (folder SKILL.md), memori, tugas terjadwal, setelan bawaan, dan preferensi tampilan browser (tema, aksen, bahasa). Folder kerja (file projek kamu) tidak ikut.
- **API key & token tidak ikut** kecuali dicentang *Sertakan API key & token*. Kalau dicentang, file **dikunci password** (scrypt + AES-256-GCM, minimal 8 karakter); tanpa password itu file tidak bisa dibuka.
- **Pulihkan dari file**: isi backup ditampilkan dulu (tanggal, jumlah chat/provider/server MCP/…), baru diganti setelah dikonfirmasi. Sebelum mengganti, Raffia membuat cadangan **"Sebelum restore"**, jadi restore bisa dibatalkan. Restore terjadi dalam satu transaksi: kalau gagal, data lama tidak berubah.
- Backup tanpa key yang dipulihkan di PC yang sama memakai lagi key yang sudah ada, **hanya kalau alamatnya sama** (provider dengan base URL yang sama, server MCP dengan URL/command yang sama) — token tidak pernah diberikan ke server lain.
- **Backup otomatis** (default: harian, simpan 7 terakhir; bisa mingguan / 3–30 file) di folder data Raffia: `%APPDATA%\Raffia Agent\backups` (desktop), `.raffia/backups` (dev), atau `RAFFIA_BACKUP_DIR`. Backup lokal berisi key tanpa password, sama seperti `raffia.db` di sebelahnya. Backup pertama dibuat beberapa menit setelah Raffia menyala (dilewati kalau Raffia masih kosong).
- Plugin npm/GitHub yang belum terpasang di PC baru ditampilkan setelah restore; pasang ulang dari Settings → Plugins.

## MCP (Settings → MCP)

Raffia adalah **klien MCP** ([Model Context Protocol](https://modelcontextprotocol.io)) seperti Claude Code, Cursor, dan Codex: sambungkan server MCP sebanyak apa pun, tool-nya langsung bisa dipakai agent.

- **Tombol + Tambah server** membuka katalog, jadi tidak perlu mengetik link:
  - **Katalog** (sekali klik): Framer, Figma (Desktop), Webflow, Notion, Linear, Atlassian (Jira & Confluence), GitHub, Supabase, Sentry, Stripe, Neon, Hugging Face, Cloudflare Docs, Firebase, Chrome DevTools, Filesystem, Memory, Sequential Thinking, Everything — semuanya dengan ikon layanannya. Yang butuh token menampilkan satu kolom isian + link "Dapatkan".
  - **MCP Registry** — cari di registry resmi `registry.modelcontextprotocol.io` (butuh internet). Server remote dipakai langsung; paket npm/PyPI/OCI dijalankan lokal lewat `npx` / `uvx` / `docker`. Nama reverse-DNS (mis. `com.notion/mcp`) sudah diverifikasi pemilik domainnya. Registry lain dengan API yang sama: `RAFFIA_MCP_REGISTRY_URL`.
  - **Manual** — remote (**Streamable HTTP**, otomatis turun ke **SSE** lama bila perlu) dengan header/token, atau lokal (**stdio**: command, argumen, env, folder kerja).
  - **Import JSON** — tempel `mcpServers` dari Claude Desktop / Cursor, `servers` dari VS Code (JSONC), atau `mcp` dari OpenCode. **Export** menghasilkan format `mcpServers` (rahasia disamarkan kecuali dicentang).
- **Login OAuth:** untuk server seperti Framer, Notion, Linear — klik **Login**, browser terbuka, klik *Allow*, kembali ke Raffia. Token disimpan di server Raffia (SQLite) dan **tidak pernah dikirim ke browser**; refresh token dipakai otomatis. Alamat callback: `<alamat Raffia>/api/mcp/oauth/callback`.
  - Framer: server resmi `https://mcp.framer.com/mcp` — editor Framer tidak perlu terbuka, tempel link project di chat.
  - GitHub: server remote resmi hanya menerima OAuth dari aplikasi terdaftar, jadi pakai **Personal Access Token**.
  - Figma: server online hanya menerima klien yang disetujui Figma; pakai **Figma (Desktop)** (server lokal aplikasi Figma Desktop, Dev Mode).
- **Nama tool** diberi awalan server: `mcp__framer__create_page` (tampil sebagai `framer·create_page`).
- **Hemat context:** matikan server atau tool satu per satu (*Tool & izin*); perkiraan token tiap tool terlihat, dan ring context di composer ikut menghitung tool MCP yang aktif. Server baru tersambung saat pertama dipakai dan tersambung ulang otomatis bila putus.
- **Izin** mengikuti 3 mode akses: Read-only & Workspace → kartu **Butuh izin** untuk tool yang bisa mengubah sesuatu (tool bertanda `readOnlyHint` langsung jalan); Full access → langsung. Per server bisa diganti *Selalu tanya* / *Jangan tanya*, dan per tool *Selalu tanya* / *Langsung jalan* (mis. `publish` Framer selalu tanya).
- **Kartu status** tiap server: Tersambung / Perlu login / Error (+ log proses untuk server lokal), jumlah tool, tombol **Tes koneksi**.
- **Lewat chat:** *"tambahkan MCP Framer"* → `find_mcp_servers` / `add_mcp_server` / `set_mcp_server` (aktif, nonaktif, sambung ulang, logout, hapus). Full access langsung; mode lain lewat kartu izin. Server yang butuh login mengembalikan link login.
- Matikan seluruh fitur dengan `RAFFIA_DISABLE_MCP=1`.
- ⚠️ Server lokal (stdio) menjalankan perintah di PC tempat Raffia berjalan — tambahkan hanya dari sumber yang kamu percaya.
- Ikon layanan diambil dari [Simple Icons](https://simpleicons.org) (CC0) dan dipakai apa adanya hanya untuk menandai layanan yang disambungkan; semua merek milik pemiliknya masing-masing dan tidak berarti didukung oleh mereka. Server dari Registry/import yang tidak dikenali memakai huruf awal.

## Agent Skills (Settings → Skills)

Skill = **instruksi siap pakai** dalam folder berisi `SKILL.md` (frontmatter `name` + `description`, lalu Markdown) plus file pendukung opsional (`reference.md`, `scripts/…`). Plugin menambah *kemampuan* (tool baru); skill mengajari agent *cara* memakai kemampuan yang sudah ada.

- **Pemuatan bertahap:** agent hanya melihat `id: deskripsi` skill aktif di system prompt. Saat tugas cocok, agent memanggil `use_skill` untuk memuat isi lengkapnya (dan `use_skill file=…` untuk file pendukung) — jadi puluhan skill tidak memenuhi konteks.
- **Prioritas:** aturan Raffia & mode akses → instruksi pengguna → skill. Skill tidak bisa melewati kartu izin. Script di dalam skill **tidak pernah dijalankan saat dipasang**; agent hanya bisa menjalankannya lewat tool `shell` sesuai mode akses.
- **Tab Pasang:** URL GitHub (`https://github.com/anthropics/skills/tree/main/skills/frontend-design`), `owner/repo`, `owner/repo/path#ref`, atau folder lokal → **Pratinjau** menampilkan semua `SKILL.md` yang ditemukan, jumlah file & script, dan isi SKILL.md → centang → **Pasang**. Repo katalog seperti [`heilcheng/awesome-agent-skills`](https://github.com/heilcheng/awesome-agent-skills) (tanpa SKILL.md) ditampilkan sebagai daftar link yang bisa disaring dan dipratinjau satu per satu.
- **Tab Terpasang:** toggle aktif/nonaktif, lihat SKILL.md, **Perbarui** (GitHub: commit terbaru · lokal: salin ulang), **Copot**. Asal tiap skill ditandai: *Bawaan Raffia*, *GitHub*, *Lokal*, *Buatan sendiri*. Skill dengan `requires: [nama_tool]` yang tool-nya tidak ada ditandai **Butuh tool** dan disembunyikan dari agent.
- **Tab Buat skill:** tulis playbook sendiri (id `user/<nama>`), bisa diedit kapan saja.
- **Dari chat:** minta *"Pilihkan skill yang cocok untuk projek ini dari heilcheng/awesome-agent-skills"*. Skill bawaan `raffia/skill-finder` memandu agent: baca projek (`read_file`/`search_files`) → `list_skills` → `preview_skills` (dengan kata kunci) → usulkan 3–5 skill beserta alasannya → `install_skill` setelah kamu setuju. Skill juga bisa dinyalakan/dimatikan/dicopot dari chat (`set_skill`).
- **Izin lewat chat** (sama untuk plugin, lihat *Settings → Plugins* di atas): mode **Full access** → langsung dijalankan tanpa kartu; mode **Read-only / Workspace** → kartu **Butuh izin** (untuk pemasangan berisi daftar skill & jumlah script).
- Penyimpanan: `.raffia/skills/<namespace>/<nama>/` (ubah via `RAFFIA_SKILLS_DIR`; aplikasi desktop: `%APPDATA%\Raffia Agent\skills`). Namespace = pemilik repo GitHub (`anthropics/pdf`), `local/…`, `user/…`, `raffia/…`, jadi nama yang sama dari sumber berbeda tidak bentrok. Folder skill yang kamu salin manual ke sana juga terbaca.
- GitHub diambil dengan `git` (shallow + sparse checkout: hanya folder skill yang dipilih yang diunduh), jadi butuh `git` di mesin agent.

## Editor kode (Zed / JetBrains lewat ACP)

Raffia bisa dipakai langsung dari editor kode yang mendukung [Agent Client Protocol](https://agentclientprotocol.com): **Zed** dan IDE **JetBrains** (IntelliJ, PyCharm, WebStorm, … dengan plugin AI Assistant). Editor menjalankan perintah `Raffia acp`, yang menyambung ke Raffia yang sedang berjalan. Model, MCP, skill, memori, dan mode akses sama persis dengan di aplikasi.

**Cara termudah:** buka **Settings → Editor kode** di aplikasi desktop → salin konfigurasinya (path `Raffia.exe`/AppImage sudah terisi).

| Editor | Langkah |
|---|---|
| Zed | Agent Panel → Settings → **External Agents** → **Add Agent → Add Custom Agent**, lalu tempel konfigurasi. Atau tulis langsung di `settings.json` (`%APPDATA%\Zed\settings.json` / `~/.config/zed/settings.json`) |
| JetBrains | AI Chat → pilih agen → **Add Custom Agent**, atau buat `~/.jetbrains/acp.json` (`%USERPROFILE%\.jetbrains\acp.json`). Mulai ulang AI Chat lalu pilih **Raffia Agent** |

```jsonc
// Zed — settings.json
{ "agent_servers": { "Raffia Agent": { "type": "custom", "command": "C:\\Users\\kamu\\AppData\\Local\\Programs\\Raffia Agent\\Raffia.exe", "args": ["acp"], "env": {} } } }

// JetBrains — ~/.jetbrains/acp.json
{ "agent_servers": { "Raffia Agent": { "command": "C:\\Users\\kamu\\AppData\\Local\\Programs\\Raffia Agent\\Raffia.exe", "args": ["acp"], "env": {} } } }
```

Perintahnya: Windows `Raffia.exe acp` · Linux AppImage `/path/Raffia-Agent-<versi>.AppImage acp --no-sandbox` (sama seperti menu aplikasi AppImage) · Linux `.deb` `raffia acp` · dari clone repo `npm run acp` (atau `node packages/agent/dist/acp_cli.js`).

- **Raffia belum jalan?** Dinyalakan otomatis, tersembunyi di tray (tunggu hingga ±60 detik pada start pertama).
- **Folder proyek** yang terbuka di editor menjadi folder kerja sesi itu (shell, file, dan batas mode Workspace).
- **Kartu izin** muncul di editor (**Izinkan** / **Tolak**), berlaku 60 detik seperti di aplikasi.
- **Mode akses** (Read-only, Workspace, Full access) dan **model** bisa dipilih dari menu editor; pilihan terakhir diingat.
- **Sesi** dari editor muncul di sidebar Raffia (ikon `</>`), bisa dilanjutkan di aplikasi, dan bisa dibuka lagi dari riwayat thread editor.
- Server MCP yang diatur di editor **tidak** dipakai; Raffia memakai MCP miliknya sendiri (Settings → MCP).
- Server Raffia di alamat lain: isi `env` dengan `RAFFIA_URL` (mis. `http://127.0.0.1:8787`) dan `RAFFIA_AUTH_TOKEN` bila memakai token.
- Bermasalah? Lihat log di tray → **Buka log server**. Pesan dari `Raffia acp` sendiri ditulis ke log editor (Zed: `dev: open acp logs`).

## Cara pakai di HP Android (Phase 2)

### Cara termudah — APK dari rilis + Pindai QR
1. Download **Raffia-Agent-<versi>.apk** dari GitHub Release terbaru (dibuat otomatis oleh CI bersama installer desktop), pasang di HP (izinkan *Instal aplikasi tidak dikenal*).
2. Di PC: **Settings → Akses dari HP** → **Nyalakan** → pilih alamat → **Tampilkan QR code**.
3. Di HP: buka Raffia → **Pindai QR** (layar awal, atau Settings → General). Alamat + token terisi dan langsung dites. Tanpa kamera: **Salin tautan** di PC, lalu tempel di layar pindai.
4. **Tailscale** (gratis, pemakaian pribadi): pasang di PC dan HP, login dengan akun yang sama → pilih alamat *Tailscale* di langkah 2 → HP bisa terhubung dari mana saja (data seluler juga). Raffia mendeteksi Tailscale lewat CLI `tailscale status --json` (juga di `C:\Program Files\Tailscale` walau tidak ada di PATH; ganti dengan `RAFFIA_TAILSCALE_BIN`) atau adapter jaringan bernama Tailscale. Panduan langkah demi langkah ada di halaman yang sama.
5. QR code juga bisa dipindai dengan kamera HP biasa: Raffia terbuka di browser HP dan token tersimpan otomatis (token ada di bagian `#` alamat, tidak terkirim ke server/log). Input suara tetap butuh APK atau HTTPS.

**Kunci tanda tangan APK:** CI menandatangani APK dengan secret `ANDROID_KEYSTORE_B64` (file `.p12` dalam base64) + `ANDROID_KEYSTORE_PASSWORD` (alias `raffia`). Tanpa secret itu APK ditandatangani kunci debug sementara — tetap bisa dipasang, tapi tiap versi baru harus uninstall dulu.

### Opsi A — Install instan sebagai PWA (Tanpa Android Studio)
1. Di PC, build lalu jalankan server satu port:
   ```bash
   npm run build
   npm start
   ```
   Terminal akan menampilkan `Mobile / LAN URL: http://192.168.x.x:3000` (atau gunakan IP Tailscale PC kamu).
2. Buka alamat tersebut di **Chrome Android** → buka menu **Settings (`⚙`)** di pojok kiri bawah Raffia → ketuk **Install Aplikasi Raffia (PWA)** (atau menu Chrome → *Add to Home screen / Install app*).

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
3. Saat APK dibuka pertama kali di HP, masukkan alamat server PC kamu (mis. `http://192.168.1.10:3000` atau IP Tailscale) dan `RAFFIA_AUTH_TOKEN` bila diaktifkan di `.env`.
4. Input suara: APK meminta izin **mikrofon** saat tombol mic pertama kali ditekan (`RECORD_AUDIO` sudah ada di `AndroidManifest.xml`). Transkripsi memakai Groq key yang diisi di Settings server PC.

## Keamanan
- **Mode akses workspace** (kosakata sama dengan sandbox DeepSeek Harness), dipilih lewat chip di Home atau di composer sesi; default **Workspace**, tersimpan per sesi:

  | Mode | `read_file` / `search_files` | `shell` (shell milikmu sendiri) |
  |---|---|---|
  | **Read-only** (`read-only`) | ✅ di dalam workspace | hanya perintah baca (`ls`, `cat`, `grep`, `rg`, `find`, `git status/log/diff`, …) tanpa redirect ke file |
  | **Workspace** (`workspace-write`) | ✅ di dalam workspace | boleh mengubah file **di dalam workspace** (+ `/tmp`); menulis di luar folder, `sudo`, install global (`npm -g`, `pip install` di luar venv, `apt`/`brew`) minta izin |
  | **Full access** (`danger-full-access`) | ✅ di dalam workspace | tanpa batas folder |

  Perintah di luar mode **tidak langsung ditolak**: Raffia menampilkan kartu "Butuh izin" untuk **izin sekali pakai** (seperti eskalasi sandbox DSH). Pola destruktif (`rm -rf /`, `mkfs`, `curl … | sh`, …), pola blokir tambahan, `confirmEach`, dan timeout di Settings → Shell tetap berlaku di semua mode.
- **Pilihan shell** (Settings → Plugins → Shell), tanpa mengetik path: **Auto** (default), PowerShell 7 (`pwsh`), Windows PowerShell, Command Prompt, Git Bash, Bash, Zsh, sh, Bawaan sistem, atau Custom. Daftarnya dideteksi di mesin server Raffia, dan ada tombol **Tes shell**.
  - Urutan **Auto**: di Windows `pwsh` → `powershell.exe` → `cmd.exe`; di macOS/Linux `$SHELL` (bash/zsh/sh) → bash → sh.
  - PowerShell dijalankan dengan `-NoProfile -NonInteractive -EncodedCommand`, jadi tidak ada masalah tanda kutip. Model diberi tahu shell aktif supaya menulis sintaks yang benar.
  - Mode akses memahami sintaks **bash, PowerShell, dan cmd**: cmdlet dan alias (`gci`, `Remove-Item`, `Out-File`, …), path Windows (`C:\…`, `$env:USERPROFILE`, `%TEMP%`), dan registry (`HKCU:\`).
  - Guard bawaan juga memblokir `Format-Volume`, `iwr … | iex`, `Remove-Item -Recurse C:\`, `diskpart`, `bcdedit`, `reg delete HKLM`, dan sejenisnya.
- ⚠️ Mode akses adalah **aturan Raffia** yang membaca teks perintah (`packages/agent/src/access.ts`), **bukan sandbox OS**. Script yang dijalankan (`python x.py`, `npm run …`) tetap bisa melakukan apa pun yang bisa dilakukan user-mu. Untuk isolasi sungguhan jalankan Raffia di VM/container.
- Tool `browser` (plugin bawaan): aksi read-only (`status`, `list_tabs`, `get_text`, `screenshot`) langsung diizinkan; aksi berisiko (`launch`, `open_url`, `navigate`, `click`, `type`, `press`, `close_tab`) wajib konfirmasi pengguna di UI (tanpa kanal UI, hanya jalan di mode Workspace/Full access). Mode `readOnly` mematikan aksi berisiko sepenuhnya; `allowHosts` membatasi domain.
- Saat diakses lewat jaringan Wi-Fi bersama, set `RAFFIA_AUTH_TOKEN` di `.env` agar semua endpoint `/api/*` terlindungi Bearer token.
- API key & token (provider, pencarian web, GitHub untuk pembaruan) disimpan di `.env` (di-ignore, tidak pernah di-commit) atau di SQLite server lewat Settings; tidak pernah dikirim balik ke browser, hanya hint.
- **Peringatan Full access**: pertama kali memilih Full access muncul konfirmasi singkat, setelah itu tidak lagi. Perilaku mode tidak berubah.
- **Memori** ikut dikirim ke model di setiap pesan; teks yang terlihat seperti password/token/API key ditolak. **Tugas terjadwal** jalan tanpa pengawasan: kartu izin otomatis ditolak, jadi tugas hanya bisa melakukan apa yang diizinkan mode aksesnya.
- **Cadangan `web_fetch` Parallel** mengirim URL publik yang gagal dibaca ke server Parallel; matikan di Settings → Plugins → Pencarian & ambil web bila tidak diinginkan.

Lihat spesifikasi lengkap di [`docs/project-spec.md`](docs/project-spec.md).
