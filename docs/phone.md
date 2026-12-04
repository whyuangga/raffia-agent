# Akses dari HP

**Bahasa Indonesia** · [English](en/phone.md)

Raffia di HP adalah "remote" untuk Raffia yang berjalan di PC kamu. Model, chat, dan file tetap di PC.

## APK + pindai QR (cara termudah)

1. Pasang **`Raffia-Agent-<versi>.apk`** dari [Releases](https://github.com/whyuangga/raffia-agent/releases/latest) di HP.
2. Di PC: **Settings → Akses dari HP → Nyalakan**. Pilih alamat, lalu **Tampilkan QR code**. Windows mungkin minta izin Firewall: pilih *Allow* untuk Private.
3. Di HP: buka Raffia → **Pindai QR** (di layar awal, atau Settings → General). Alamat dan token terisi lalu langsung dites.

Tidak ada kamera? Klik **Salin tautan** di PC, lalu tempel di layar pindai. QR juga bisa dipindai dengan kamera HP biasa: Raffia terbuka di browser HP dan tokennya tersimpan otomatis.

Akses dari HP **mati secara default**. Saat dinyalakan, server dibuka ke jaringan dengan **Access Token** acak. Token bisa diganti kapan saja (tray → **Ganti Access Token…**).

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

Lalu jalankan ulang, dan buka **Settings → Akses dari HP** di browser PC untuk QR-nya. Untuk membangun APK sendiri: `npm run mobile:apk` (butuh Android SDK).
