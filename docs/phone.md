# Akses dari HP

**Bahasa Indonesia** · [English](en/phone.md)

Raffia di HP adalah "remote" untuk Raffia yang berjalan di PC kamu. Model, chat, dan file tetap di PC.

## APK + pindai QR (cara termudah)

1. Pasang **`Raffia-Agent-<versi>.apk`** dari [Releases](https://github.com/whyuangga/raffia-agent/releases/latest) di HP.
2. Di PC: **Settings → Akses dari HP → Nyalakan**. Pilih alamat, lalu **Tampilkan QR code**. Windows mungkin minta izin Firewall: pilih *Allow* untuk Private.
3. Di HP: buka Raffia → **Pindai QR** (di layar awal, atau Settings → General). Alamat dan token terisi lalu langsung dites.

Tidak ada kamera? Klik **Salin tautan** di PC, lalu tempel di layar pindai. QR juga bisa dipindai dengan kamera HP biasa: Raffia terbuka di browser HP dan tokennya tersimpan otomatis.

Akses dari HP **mati secara default**. Saat dinyalakan, server dibuka ke jaringan dengan **Access Token** acak. Token bisa diganti kapan saja (tray → **Ganti Access Token…**).

## Tombol Kembali

Geser kembali (atau tombol Kembali) di aplikasi HP menutup yang paling atas dulu, satu per satu: menu atau dialog, kartu `/btw`, pencarian atau kotak edit, halaman di dalam Settings, Settings, panel kanan, lalu sidebar. Kalau sudah tidak ada yang terbuka, muncul pesan **"Tekan kembali sekali lagi untuk keluar"**; tekan Kembali lagi dalam 2 detik untuk keluar. Ini juga berlaku di PWA yang dipasang ke layar utama.

## Notifikasi

Saat aplikasi HP di latar belakang, Raffia memberi notifikasi ketika selesai menjawab, butuh persetujuan, atau bertanya. Ketuk notifikasinya untuk membuka chat itu. Android 13 ke atas meminta izin sekali. Notifikasi hanya muncul selama aplikasinya masih berjalan di latar belakang (kalau Android menutupnya, notifikasi tidak datang). Matikan di **Settings → General → Notifikasi**.

## Update di HP

Aplikasi HP mengecek GitHub Releases sendiri, tanpa perlu tersambung ke PC. Saat ada versi baru, banner menawarkan **Unduh & pasang**.

**Settings → General → Pembaruan → Pasang pembaruan otomatis** (mati secara default): versi baru diunduh sendiri di latar belakang (sekitar 5 MB), lalu banner menampilkan tombol **Pasang**. Android selalu meminta kamu menekan **Pasang** sendiri, jadi tidak ada pemasangan diam-diam.

## Dari mana saja dengan Tailscale

Tanpa Tailscale, HP harus berada di Wi-Fi yang sama dengan PC. Dengan [Tailscale](https://tailscale.com) (gratis untuk pemakaian pribadi), HP bisa tersambung dari mana saja, termasuk lewat data seluler:

1. Pasang Tailscale di PC dan HP, lalu login dengan akun yang sama.
2. Di **Settings → Akses dari HP**, pilih alamat bertanda *Tailscale* (100.x atau nama MagicDNS) sebelum menampilkan QR.

Halaman itu menunjukkan apakah Tailscale terpasang dan tersambung, lengkap dengan panduan langkah demi langkah.

## Tanpa APK: PWA

Pindai QR dengan kamera HP, lalu di Chrome pilih menu ⋮ → **Add to Home screen**. Lewat alamat `http://`, Raffia berjalan seperti website biasa: input suara dan mode aplikasi penuh (*Install app*) butuh APK atau HTTPS.

## Dari kode sumber

Server dari kode (`npm start`) hanya bisa dibuka dari PC itu sendiri. Untuk HP, isi di `.env`:

```env
RAFFIA_HOST=0.0.0.0
RAFFIA_AUTH_TOKEN=token-acak-yang-panjang
```

Lalu jalankan ulang, dan buka **Settings → Akses dari HP** di browser PC untuk QR-nya.

Tanpa token, server hanya melayani halaman Raffia sendiri, aplikasi Raffia, dan halaman dari `localhost` (misalnya server dev kamu). Website lain yang terbuka di browser tidak bisa memakai Raffia. Perlu mengizinkan alamat lain? Isi `RAFFIA_ALLOWED_ORIGINS` (dipisah koma, mis. `https://alat-saya.test`). Dengan token, token itulah yang menentukan. Untuk membangun APK sendiri: `npm run mobile:apk` (butuh Android SDK).
