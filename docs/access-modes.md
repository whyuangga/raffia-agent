# Mode akses & keamanan

**Bahasa Indonesia** · [English](en/access-modes.md)

Raffia menjalankan perintah di **shell kamu sendiri** (PowerShell, cmd, bash, zsh, …). Mode akses menentukan apa yang boleh dilakukan tanpa bertanya. Pilih lewat chip di bawah kotak chat. Default-nya **Workspace**, dan pilihannya disimpan per sesi.

| Mode | Baca file | Shell |
|---|---|---|
| **Read-only** | di dalam folder kerja | hanya perintah baca (`ls`, `cat`, `grep`, `git status`, …) |
| **Workspace** | di dalam folder kerja | boleh mengubah file **di dalam folder kerja**. Menulis di luar folder, `sudo`, dan install global (`npm -g`, `apt`, …) minta izin dulu |
| **Full access** | di dalam folder kerja | tanpa batas folder |

Perintah di luar mode **tidak langsung ditolak**: muncul kartu **Butuh izin** untuk persetujuan sekali jalan. Perintah yang merusak (`rm -rf /`, `mkfs`, `curl … | sh`, `Format-Volume`, `diskpart`, …) selalu diblokir, di mode apa pun.

## Pilihan shell

**Settings → Plugins → Shell**: **Otomatis** (Windows: PowerShell 7 → Windows PowerShell → cmd; Linux: `$SHELL` → bash → sh), atau pilih PowerShell, Command Prompt, Git Bash, Bash, Zsh, atau custom. Ada tombol **Tes shell**. Di sini juga bisa diatur batas waktu per perintah, *tanya sebelum setiap perintah*, dan pola tambahan yang diblokir.

## Batas keamanan

- Mode akses adalah **aturan Raffia** yang membaca teks perintah, **bukan sandbox OS**. Script yang dijalankan (`python x.py`, `npm run …`) tetap bisa melakukan apa pun yang bisa dilakukan akun kamu. Untuk isolasi sungguhan, jalankan Raffia di VM atau container.
- **Tugas terjadwal** berjalan tanpa ada yang mengawasi, jadi kartu izin ditolak otomatis.
- **Memori** ikut dikirim ke model di setiap pesan. Teks yang mirip password atau token ditolak.
- API key dan token disimpan di PC (`raffia.db` atau `.env`) dan tidak pernah dikirim balik ke browser.
- Server hanya bisa dibuka dari PC itu sendiri, kecuali **Akses dari HP** dinyalakan (dengan Access Token). Lihat [Akses dari HP](phone.md).

Menemukan celah keamanan? Laporkan secara pribadi, lihat [SECURITY.md](../SECURITY.md).
