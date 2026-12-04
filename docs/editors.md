# Editor kode: Zed dan JetBrains

**Bahasa Indonesia** · [English](en/editors.md)

Raffia bisa menjadi agen AI di editor yang mendukung [Agent Client Protocol (ACP)](https://agentclientprotocol.com): **Zed** dan IDE **JetBrains** (IntelliJ, PyCharm, WebStorm, … dengan plugin AI Assistant). Editor menjalankan perintah `Raffia acp`, yang tersambung ke Raffia di PC. Model, MCP, skill, memori, dan mode aksesnya sama dengan di aplikasi.

## Memasang

Cara termudah: buka **Settings → Editor kode** di aplikasi desktop, lalu salin konfigurasinya. Lokasi aplikasi sudah terisi.

**Zed**: Agent Panel → Settings → **External Agents** → **Add Agent → Add Custom Agent**, lalu tempel. Atau tulis langsung di `settings.json` (`%APPDATA%\Zed\settings.json` / `~/.config/zed/settings.json`):

```json
{
  "agent_servers": {
    "Raffia Agent": {
      "type": "custom",
      "command": "C:\\Users\\kamu\\AppData\\Local\\Programs\\Raffia Agent\\Raffia.exe",
      "args": ["acp"],
      "env": {}
    }
  }
}
```

**JetBrains**: AI Chat → pilih agen → **Add Custom Agent**, atau buat `~/.jetbrains/acp.json` (Windows: `%USERPROFILE%\.jetbrains\acp.json`) dengan isi yang sama tanpa baris `"type"`. Mulai ulang AI Chat, lalu pilih **Raffia Agent**.

| Dipasang lewat | `command` dan `args` |
|---|---|
| Windows | `…\Raffia.exe` · `["acp"]` |
| Linux AppImage | `/path/Raffia-Agent-<versi>.AppImage` · `["acp", "--no-sandbox"]` |
| Linux `.deb` | `raffia` · `["acp"]` |
| Kode sumber | `npm run acp`, atau `node packages/agent/dist/acp_cli.js` |

## Cara kerjanya

- **Raffia belum jalan?** Dinyalakan otomatis, tersembunyi di tray. Pada start pertama, tunggu sampai sekitar 60 detik.
- **Folder proyek** yang terbuka di editor menjadi folder kerja sesi itu: shell, file, dan batas mode Workspace.
- **Kartu izin** (Izinkan / Tolak) muncul di editor dan berlaku 60 detik, sama seperti di aplikasi.
- **Mode akses** dan **model** dipilih dari menu editor. Pilihan terakhir diingat.
- **Sesi** dari editor muncul di sidebar Raffia dengan ikon `</>`, dan bisa dilanjutkan di aplikasi atau dibuka lagi dari riwayat editor.
- Server MCP yang diatur di editor **tidak** dipakai. Raffia memakai MCP miliknya sendiri (Settings → MCP).

## Kalau tidak jalan

- Pastikan sudah ada model di **Settings → Models**.
- AppImage dipindah atau diganti nama? Salin ulang konfigurasinya.
- Server Raffia di alamat lain? Isi `env` dengan `RAFFIA_URL` (mis. `http://127.0.0.1:3000`) dan `RAFFIA_AUTH_TOKEN` kalau memakai token.
- Log Raffia: tray → **Buka log server**. Pesan dari `Raffia acp` sendiri ada di log editor (Zed: perintah `dev: open acp logs`).
