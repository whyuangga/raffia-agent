# Berkontribusi ke Raffia Agent

Terima kasih sudah mau membantu! · *English summary at the bottom.*

## Menjalankan dari kode

Butuh **Node.js 22+** dan **git**.

```bash
git clone https://github.com/whyuangga/raffia-agent.git
cd raffia-agent
npm install
cp .env.example .env   # opsional: provider bisa juga ditambahkan lewat Settings → Models
npm run dev            # buka http://localhost:5173
```

| Perintah | Fungsi |
|---|---|
| `npm run dev` | server agent (port 3000) + web UI dengan hot reload (port 5173) |
| `npm run build` lalu `npm start` | satu server di port 3000 yang juga melayani web UI / PWA |
| `npm run desktop` | aplikasi desktop Electron tanpa installer (data di folder `Raffia-dev`) |
| `npm run desktop:dist` | installer untuk OS yang sedang dipakai, di `packages/desktop/release/` |
| `npm run mobile:apk` | APK debug (butuh Android SDK) |
| `npm run acp` | Raffia sebagai agen editor kode (Zed/JetBrains) untuk server yang sedang jalan |
| `npm run typecheck` · `npm test` | wajib lolos sebelum PR |

Server dari kode hanya bisa dibuka dari PC itu sendiri. Untuk mencoba dari HP, isi `RAFFIA_HOST=0.0.0.0` **dan** `RAFFIA_AUTH_TOKEN` di `.env`.

## Struktur

```
packages/agent           server Node + Express: agent loop, tools, SQLite, MCP, skills, ACP (src/acp)
packages/web             web UI React + Vite, juga PWA dan APK Android (Capacitor, folder android/)
packages/desktop         aplikasi desktop Electron: jendela, tray, server bawaan, auto-update, installer
packages/shared          tipe TypeScript bersama
packages/plugin-browser  plugin bawaan @raffia/dsh-browser (hasil build ikut di-commit di lib/)
docs/                    panduan pengguna
scripts/                 launch-chrome.* (browser dengan remote debugging), brand-assets.sh (ikon)
```

## Aturan kecil

- **Semua teks UI dua bahasa.** Tulis teks Indonesia langsung di kode, `t("Simpan")`, lalu tambahkan terjemahannya di `packages/web/src/i18n/en.ts`; TypeScript menolak teks yang belum diterjemahkan. Pesan server memakai `pick(lang, "…", "…")` atau katalog `packages/agent/src/i18n_en.ts`; tes `i18n_scan` menolak teks Indonesia baru yang belum diterjemahkan.
- Komentar kode dan pesan commit dalam bahasa Inggris.
- Satu PR untuk satu perubahan, dengan tes untuk perilaku baru.
- Jangan pernah meng-commit API key, token, `.env`, `raffia.db`, atau file backup.

## Rilis

Setiap merge ke `main` yang mengubah `packages/**` atau `package*.json` membangun installer Windows (`.exe`), Linux (`.AppImage`, `.deb`), dan APK Android, lalu menerbitkan GitHub Release baru. Hanya 5 rilis terbaru yang disimpan: rilis (dan tag) yang lebih lama dihapus otomatis. Versinya `<major>.<minor>` dari `package.json` ditambah nomor run CI. PR yang mengubah aplikasi hanya membangun artifact untuk dicek, tanpa rilis. PR yang hanya mengubah dokumen melewati build (pengecekan `windows` / `linux` / `android` tetap dianggap lolos).

## Melaporkan bug

Buka [Issue baru](https://github.com/whyuangga/raffia-agent/issues/new/choose). Sertakan versi Raffia, OS, dan langkah untuk mengulang. **Jangan tempel API key atau Access Token.** Untuk celah keamanan, lihat [SECURITY.md](SECURITY.md).

---

## English summary

Requires Node.js 22+. `npm install`, then `npm run dev` (UI at http://localhost:5173). Before opening a PR, `npm run typecheck` and `npm test` must pass. Every UI string is bilingual: write the Indonesian text in `t("…")` and add its English translation to `packages/web/src/i18n/en.ts`; server messages use `pick(lang, id, en)`. Code comments and commit messages are in English. Report bugs via [Issues](https://github.com/whyuangga/raffia-agent/issues/new/choose); never paste API keys or tokens.
