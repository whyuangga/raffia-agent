# Keamanan · Security

## Melaporkan celah keamanan

**Jangan** laporkan celah keamanan lewat Issue publik. Pakai **[Report a vulnerability](https://github.com/whyuangga/raffia-agent/security/advisories/new)** (GitHub private vulnerability reporting). Laporan dibalas secepatnya, dan perbaikannya dirilis sebelum detailnya dibuka.

Yang dihitung sebagai celah, misalnya: akses ke server Raffia tanpa token saat akses dari HP menyala, API key atau token yang bocor ke browser atau log, atau perintah yang lolos dari mode akses tanpa kartu izin.

## Batas keamanan yang perlu diketahui

- **Mode akses (Read-only / Workspace / Full access) adalah aturan Raffia, bukan sandbox OS.** Raffia membaca teks perintah sebelum menjalankannya. Script yang dijalankan (`python x.py`, `npm run …`) tetap bisa melakukan apa pun yang bisa dilakukan akun kamu. Untuk isolasi sungguhan, jalankan Raffia di VM atau container.
- **Plugin, server MCP lokal, dan script skill** menjalankan kode di PC kamu. Pasang hanya dari sumber yang kamu percaya.
- Server hanya bisa dibuka dari PC itu sendiri secara default. **Akses dari HP** membukanya ke jaringan dengan Access Token acak. Kalau menjalankan dari kode dengan `RAFFIA_HOST=0.0.0.0`, selalu isi `RAFFIA_AUTH_TOKEN`.
- API key dan token disimpan di database lokal (`raffia.db`) atau `.env` dan tidak pernah dikirim balik ke browser.

---

## Reporting a vulnerability

Please **do not** open a public issue. Use **[Report a vulnerability](https://github.com/whyuangga/raffia-agent/security/advisories/new)** instead. Access modes are an application policy that reads command text, not an OS sandbox; plugins, local MCP servers and skill scripts run code with your user's permissions.
