# Memasang Raffia

**Bahasa Indonesia** · [English](en/install.md)

Semua file ada di halaman **[Releases](https://github.com/whyuangga/raffia-agent/releases/latest)**. Tidak perlu Node.js, git, atau terminal.

## Windows

1. Unduh **`Raffia-Agent-Setup-<versi>.exe`**, lalu jalankan.
2. Kalau muncul **"Windows protected your PC"**, klik **More info → Run anyway**. Peringatan ini muncul karena installer belum ditandatangani sertifikat berbayar, dan cukup sekali.
3. Raffia terbuka seperti aplikasi biasa, dengan ikon di Desktop dan Start Menu.

## Linux

- **AppImage** (semua distro): unduh **`Raffia-Agent-<versi>.AppImage`**, izinkan dijalankan (`chmod +x Raffia-Agent-*.AppImage` atau *Properties → Allow executing*), lalu klik dua kali. Bisa memperbarui dirinya sendiri. Ubuntu 22.04 ke atas butuh `libfuse2` dulu: `sudo apt install libfuse2` (Ubuntu 24.04: `libfuse2t64`).
- **Debian / Ubuntu**: unduh **`Raffia-Agent-<versi>.deb`**, lalu `sudo apt install ./Raffia-Agent-<versi>.deb`. Raffia muncul di menu aplikasi dan bisa dijalankan dengan perintah `raffia`.

Di GNOME, ikon tray butuh ekstensi *AppIndicator* (sudah terpasang di Ubuntu).

## Android

Unduh **`Raffia-Agent-<versi>.apk`** di HP dan pasang (izinkan *Instal aplikasi tidak dikenal*). APK ini menyambung ke Raffia yang berjalan di PC. Lihat [Akses dari HP](phone.md).

## Langkah pertama

1. Buka **Settings** (kiri bawah) → **Models** → **Tambah provider**.
2. Pilih preset (OpenRouter, Gemini, Groq, DeepSeek, OpenAI, Ollama, …) atau **custom provider** dengan alamat yang kompatibel OpenAI, lalu isi API key.
3. Klik **Tes koneksi & ambil model**, centang model yang mau dipakai, lalu **Simpan**.
4. Kembali ke Home, pilih model di kanan bawah kotak chat, dan mulai mengetik.

Raffia tidak punya model bawaan. Banyak provider punya paket gratis (Gemini, Groq, OpenRouter), dan kamu juga bisa memakai server lokal seperti Ollama atau LM Studio.

## Sehari-hari

| | |
|---|---|
| Server | jalan otomatis di belakang saat Raffia dibuka, dan berhenti saat **Keluar**. Kalau Raffia tertutup paksa (crash, atau dimatikan dari Task Manager), server ikut berhenti beserta perintah yang sedang jalan, jadi tidak ada proses yang tertinggal |
| Tutup jendela | Raffia tetap jalan di **tray**. Klik kanan ikonnya → **Keluar** untuk benar-benar menutup. Matikan **Tutup jendela = tetap jalan di tray** di menu tray untuk mengubahnya |
| Folder kerja | default `Documents/Raffia`: folder kerja shell dan batas mode Workspace. Ganti lewat tray → **Folder kerja → Ganti folder…** |
| Jalan otomatis | tray → **Jalan otomatis saat Windows nyala** / **saat login** (mulai tersembunyi di tray) |
| Plugin dari npm/GitHub | butuh [Node.js](https://nodejs.org) terpasang. Plugin browser bawaan jalan tanpa Node |
| Bahasa | aplikasi, menu tray, dan dialog mengikuti **Settings → General → Bahasa** (Otomatis = bahasa sistem) |

## Pembaruan

Raffia mengecek rilis baru secara berkala.
- **Windows dan AppImage**: versi baru diunduh di latar belakang, lalu muncul tawaran **Restart sekarang / Nanti**. Kalau dibiarkan, versi baru dipasang saat Raffia ditutup.
- **`.deb`**: muncul banner **"Versi x tersedia · Unduh"**. Pasang file `.deb` baru di atas yang lama.

Atur di **Settings → General → Pembaruan**. Data kamu tetap aman saat memperbarui.

## Lokasi data

| OS | Folder |
|---|---|
| Windows | `%APPDATA%\Raffia Agent` |
| Linux | `~/.config/Raffia Agent` |

Isinya: `raffia.db` (chat, provider, setelan, memori, tugas terjadwal), `plugins/`, `skills/`, `backups/`, `logs/server.log`. Buka cepat lewat tray → **Buka folder data**. Menghapus aplikasi tidak menghapus folder ini.
