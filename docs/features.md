# Fitur & Settings

**Bahasa Indonesia** · [English](en/features.md)

Buka **Settings** lewat tombol di kiri bawah sidebar.

| Tab | Isi |
|---|---|
| **General** | tema terang/gelap, aksen (Primal / Abyssal / Chaos), bahasa, animasi (Penuh / Minimal), contoh tugas di Home, alamat server, pembaruan, **Kinerja** (aplikasi PC: lama terbuka dan pemakaian memori) |
| **Akses dari HP** | lihat [Akses dari HP](phone.md) |
| **Editor kode** | lihat [Editor kode](editors.md) |
| **Models** | provider dan model AI |
| **Plugins** | plugin, plus setelan bawaan: pencarian web, shell, agent loop, input suara, browser |
| **MCP** · **Skills** | lihat [MCP, Skills & Plugin](extensions.md) |
| **Memori** · **Tugas terjadwal** · **Pemakaian** | lihat di bawah |
| **Data** | backup dan pulihkan |

## Contoh tugas

Di bawah kotak chat Home ada beberapa contoh tugas. Klik salah satu untuk mengisi kotak chat (tidak langsung terkirim), ubah kalau perlu, lalu kirim. Sembunyikan dengan tombol **×**, dan tampilkan lagi di **Settings → General**.

## Models

- **Tambah provider**: pilih preset (OpenRouter, OpenAI, DeepSeek, Anthropic, Google Gemini, Groq, Mistral, xAI, Together AI, Ollama, LM Studio) atau buat **custom provider** dengan alamat yang kompatibel OpenAI (vLLM, LiteLLM, FreeLLMAPI, …).
- **Tes koneksi & ambil model** membaca daftar model. Centang yang mau muncul di pemilih model.
- API key disimpan di server Raffia dan **tidak pernah dikirim balik ke browser**. Yang tampil hanya petunjuk seperti `sk-…abcd`.
- **Beberapa API key per provider**: di Settings → Models satu provider boleh punya banyak key (**Key tambahan**), masing-masing diberi nama (mis. "Akun kantor") dan bisa dites sendiri. Kalau satu key kena batas pemakaian atau ditolak, Raffia pindah ke key berikutnya **di model yang sama** lalu chat tetap jalan (muncul pesan singkat "Pindah ke key …"). Cara pakainya pilih **berurutan** (pindah hanya saat bermasalah) atau **bergiliran** (dibagi rata). Key juga bisa ditambah lewat chat.
- **Model lokal (otomatis)**: di **Settings → Models**, Raffia langsung mendeteksi server lokal yang sedang jalan di PC kamu (Ollama, LM Studio, llama.cpp / LocalAI, Jan, vLLM) dan menampilkan tombol **Pakai langsung** (atau **Perbarui daftar model** kalau kamu baru mengunduh model baru). Klik **Pindai jaringan rumah** atau ketik IP komputer lain di rumah (mis. `192.168.1.50`) untuk memakai model dari PC lain di Wi-Fi/LAN yang sama. Model yang tidak mendukung pemakaian alat (seperti model embedding atau model kecil tertentu) diberi tanda **Tanpa alat** supaya kamu tahu model itu cocok untuk tanya jawab biasa.
- **Tingkat berpikir**: untuk model yang bisa "berpikir" dulu (OpenAI o-series dan GPT-5, gpt-oss, Gemini 2.5 ke atas, dan model reasoning di OpenRouter seperti Claude, DeepSeek R1, Qwen3), buka pemilih model lalu pilih **Otomatis / Mati / Rendah / Menengah / Tinggi**. Makin tinggi, jawaban makin teliti tapi lebih lama dan lebih banyak token. Pilihannya diingat per model, dan tampil kecil di samping nama model. **Otomatis** = bawaan provider. **Mati** hanya muncul untuk model yang bisa berhenti berpikir. Kalau provider menolak pengaturan ini, Raffia mengirim ulang tanpa pengaturan itu (chat tetap jalan), memberi tahu lewat pesan singkat, dan pilihannya kembali ke Otomatis.

## Provider & pengaturan lewat chat

Semua ini bisa diminta langsung di chat, tidak perlu membuka Settings:

- **Tambah provider:** "tambahkan provider X, base URL …, API key …". Raffia menyimpannya, langsung mengetes sambungan, dan menampilkan daftar model yang tersedia. API key boleh ditulis apa adanya di chat: setelah tersimpan, Raffia menyamarkannya di chat (yang tersimpan hanya petunjuk `sk-…abcd`) dan tidak pernah menuliskannya ulang. Key cadangan juga bisa ditambah lewat chat.
- **Edit atau hapus provider**, ganti model chat, dan tes koneksi juga bisa lewat chat.
- **Ganti pengaturan apa pun:** "ganti bahasa ke Inggris", "matikan percakapan otomatis", "pakai model X", "batas langkah jadi 30". Raffia menjawab dengan apa yang berubah (lama → baru); kalau mau, bilang "batalkan" untuk mengembalikannya. Mode akses tetap berlaku: di mode selain **Full access**, Raffia minta izin dulu sebelum mengubah.

## Pencarian web

Tool `web_search` bisa memakai beberapa provider. Yang gratis tanpa kartu kredit:

| Provider | Catatan |
|---|---|
| **DuckDuckGo** | default, tanpa key |
| **Parallel** | tanpa key (batas lebih rendah), atau dengan API key |
| **Keenable** | tanpa key (dibatasi per IP), atau key gratis 100.000 permintaan/bulan |
| **Exa** | API key, kredit gratis $10/bulan |
| **Tavily** | API key, paket gratis |
| **SearXNG** | alamat instance kamu sendiri |

Brave Search juga didukung (kredit gratisnya butuh kartu kredit). Kalau satu provider gagal atau kena batas, Raffia otomatis mencoba yang lain dan menjeda provider itu sebentar. Kartu **Status provider** menampilkan mana yang siap, pemakaian bulan ini, dan sisa kuota.

`web_fetch` membaca halaman web. Untuk halaman yang menolak bot, butuh JavaScript, atau berupa PDF, ada cadangan gratis lewat Parallel (alamat lokal dan LAN tidak pernah dikirim; bisa dimatikan).

## Perubahan file & tombol Kembalikan

- Setiap file yang dibuat, diedit, dipindah, atau dihapus Raffia tampil di chat sebagai baris merah/hijau (diff).
- Tombol **Kembalikan** di bawah jawaban Raffia mengembalikan semua file yang diubah sejak pesan itu. Sebelum jalan, Raffia menampilkan daftar filenya dan memberi tanda kalau ada file yang sudah kamu ubah lagi.
- Centang **Hapus juga percakapan mulai dari pesan ini** kalau mau mengulang: pesanmu kembali ke kotak ketik.
- Salah tekan? Klik **Urungkan** di bar atas kotak ketik: file (dan percakapan yang terhapus) kembali seperti sebelum dikembalikan. Bisa sampai kamu mengirim pesan baru.
- Sesi hasil **fork** ikut membawa titik pemulihan dari pesan yang ikut di-fork.
- Perubahan lewat **shell** tidak bisa dikembalikan otomatis. Raffia memberi peringatan kalau ada perintah shell sejak pesan itu.
- Kalau file yang baru diubah juga diubah di chat lain dalam 30 menit terakhir, di bawah jawaban muncul peringatan kecil berisi nama file dan tautan ke chat itu. Periksa supaya perubahan kedua chat tidak saling menimpa.

## Tinjau perubahan (panel File → Berubah)

Untuk folder kerja yang memakai git. Buka panel kanan → **File** → **Berubah**.

- Semua perubahan sejak commit terakhir tampil per file, baris merah/hijau. Di atasnya terlihat branch dan jumlah baris yang ditambah/dihapus.
- **Oke** menandai satu bagian sudah kamu periksa. Bagian itu dilipat sampai isinya berubah lagi.
- **Kembalikan** di satu bagian atau di satu file mengembalikannya ke commit terakhir. Klik dua kali untuk memastikan.
- Klik nomor baris untuk menulis komentar. **Kirim ke Raffia** mengirim semua komentar sebagai satu pesan. Kalau Raffia sedang bekerja, pesannya masuk ke kotak chat dulu.
- **Commit semua** menyimpan semua perubahan (pesan commit boleh kosong, dibuat otomatis). **Push** dan **Buat PR** muncul kalau repo punya remote. Tanpa GitHub CLI (`gh`), **Buat PR** meminta Raffia membuatkannya lewat chat.
- **Periksa ulang (AI)** (atau ketik `/periksa` di chat): meminta AI memeriksa semua perubahan yang belum di-commit hanya untuk mencari bug nyata, kasus pinggiran yang terlewat, atau masalah keamanan — tanpa mengubah file dan tanpa mengomentari gaya penulisan sepele.
- Kalau ada langkah yang gagal, tombol **Minta Raffia membantu** mengirim pesan errornya ke chat.

## Terminal bawaan

Panel kanan → **Terminal**. Terminal sungguhan dengan shell pilihanmu (Settings → Plugins → Shell), bisa beberapa tab sekaligus (maksimal 8).

- Raffia bisa membaca dan mengetik di terminal ini, misalnya menjalankan server dev atau membaca error build yang kamu jalankan sendiri. Setiap perintah dari Raffia mengikuti mode akses, sama seperti perintah shell biasa. Kalau Raffia mengetik beberapa baris sekaligus, tiap baris diperiksa sendiri-sendiri. Saat Raffia mengetik, panel Terminal terbuka sendiri.
- Login yang butuh jawaban (misalnya `gh auth login`) bisa dijalankan di sini. Kata sandi dan kode OTP selalu kamu ketik sendiri.
- **Kirim keluaran ke kotak chat** menyalin 60 baris terakhir ke kotak chat (belum terkirim, jadi kamu bisa menambah pertanyaan).
- Isi terminal tetap ada setelah Raffia dibuka lagi. Shell-nya mulai baru saat terminal itu dibuka. Kalau shell berhenti (misalnya setelah `exit`), klik **Mulai lagi**.
- **Perintah agent** (tombol di atas) menampilkan perintah latar yang dijalankan Raffia lewat tool shell.
- Di HP muncul baris tombol Esc, Tab, Ctrl, dan panah.
- Kalau komponen terminal tidak bisa dimuat di PC itu, terminal jalan di **mode sederhana**: perintah biasa tetap bisa, tapi program layar penuh dan input tersembunyi (kata sandi) belum.

## File hasil & pratinjau website

- Setelah Raffia membuat atau mengubah file, file utamanya langsung tampil di panel kanan, dan semua file hasilnya muncul sebagai tombol kecil di bawah jawaban. Klik untuk membukanya lagi.
- **Website** (file `.html`) tampil hidup dan ikut diperbarui setiap kali Raffia mengubahnya. Tombol `</>` menampilkan kodenya.
- Markdown, teks, kode, gambar, audio, dan video tampil langsung di panel.
- **Edit langsung di panel kanan**: saat membuka file teks, kode, Markdown, atau HTML (sampai 200 KB), klik ikon pensil (**Edit file**) untuk mengeditnya langsung di dalam Raffia — lengkap dengan warna sintaks, nomor baris, inden otomatis, **Cari & ganti** (`Ctrl+F` / `Ctrl+H`), dan simpan cepat (`Ctrl+S`). Komponen editor baru dimuat saat kamu menekan Edit, jadi aplikasi tetap ringan. Kalau AI sedang bekerja atau baru saja mengubah file itu di disk, Raffia memberi peringatan dulu supaya ketikanmu dan perubahan AI tidak saling menimpa.
- **Excel, Word, PDF**: di aplikasi PC ada tombol **Buka di aplikasi**; di browser dan HP ada tombol **Unduh**.
- **Buka di file manager** (aplikasi PC): lewat tombol folder di atas panel kanan atau menu **⋯** workspace di sidebar. Semua workspace di sidebar memakai folder kerja yang sama.
- Matikan di **Settings → General → Buka file hasil otomatis**. Tombol file di bawah jawaban tetap ada.
- Website di pratinjau berjalan terkunci: tidak bisa memakai server Raffia, dan data yang disimpannya hilang saat dimuat ulang. Program dan skrip tidak pernah dijalankan dari panel.

## Kartu pilihan

Kalau permintaanmu kurang jelas dan pilihannya mengubah hasil (format file, gaya, sasaran), Raffia bertanya lewat kartu pilihan: klik salah satu, tekan angka **1–9**, atau pilih **Tulis sendiri…**. **Lewati** membuat Raffia memilih sendiri yang paling masuk akal. Tidak dijawab 10 menit = dilewati. Di Zed, tiap pertanyaan muncul sebagai kotak izin dengan pilihan yang sama.

## Langkah kerja

Langkah Raffia ditulis dengan kata biasa: **Membaca laporan.docx** saat berjalan, lalu **Dibaca laporan.docx** setelah selesai. Bentuk teknisnya muncul kalau kursor diarahkan ke langkah itu. Kalau langkahnya banyak, judulnya merangkum semuanya, misalnya "12 file dibaca, 4 pencarian, 2 file diubah". Klik judul itu untuk melihat semua langkah. Di bawah jawaban yang memakai tool atau yang lama dikerjakan, muncul **Bekerja selama 2 mnt 14 dtk**. Waktu menunggu jawabanmu (persetujuan atau kartu pilihan) tidak dihitung.

Setelah tugas panjang (5 langkah atau lebih, atau 1 menit atau lebih), di bawah jawaban muncul kartu **Ringkasan**: apa saja yang dikerjakan, lama kerjanya, dan daftar file yang berubah beserta jumlah baris yang ditambah dan dihapus. Klik nama file untuk membukanya di panel kanan. Setelah ada jawaban, kotak chat menampilkan **Tambah lanjutan…** supaya kamu bisa langsung meneruskan tugasnya.

## Saat Raffia bekerja

- **Antre pesan:** tekan **Enter** untuk menulis pesan berikutnya selagi Raffia masih bekerja. Pesan itu masuk antrean di atas kotak chat dan terkirim sendiri begitu Raffia selesai. Antrean bisa diedit atau dihapus, maksimal 5 pesan per sesi.
- **Arahkan sekarang:** tekan **Ctrl+Enter** (atau tombol panah di baris antrean) supaya Raffia membaca pesanmu di langkah berikutnya tanpa menunggu selesai, misalnya "pakai Python saja". Pesan itu tampil dengan tanda **diselipkan saat bekerja**. Pesan berlampiran selalu menunggu giliran di antrean.
- **Stop** menghentikan Raffia dan menahan antrean. Kirim lagi kapan saja dengan tombol **Kirim**.
- **Tanya sambilan:** ketik `/btw pertanyaan` untuk bertanya tanpa mengganggu Raffia (lihat [di bawah](#tanya-sambilan-btw)).
- **Setujui semua:** kalau Raffia minta izin (di mode akses yang meminta izin), bar kecil di atas kotak chat menampilkan **Tolak · Izinkan · Setujui semua**, plus **Lihat perubahan** untuk melihat diff. **Setujui semua** mengizinkan permintaan ini dan semua permintaan berikutnya sampai Raffia selesai menjawab pesan itu; pesan berikutnya ditanya lagi. Selama aktif tampil **Disetujui otomatis sampai agent selesai menjawab · N izin** dengan tombol **Batalkan**. Mode akses dan blokir tidak berubah.

## Edit pesan & cari di chat

- **Edit pesan:** klik ikon pensil di bawah pesanmu. Gelembungnya jadi kotak edit (**Enter** kirim, **Esc** batal). Chat dipotong sebelum pesan itu, lalu pesan barunya dikirim di tempatnya. Kalau Raffia sudah mengubah file sejak itu, ada pilihan **Kembalikan juga N file** (tercentang). Salah edit? Bar **Pesan diedit · Urungkan** mengembalikan percakapan dan file lama, sampai kamu mengirim pesan berikutnya.
- **Ulangi jawaban dengan model lain (`Ulangi…`):** kurang puas dengan satu jawaban? Klik **Ulangi…** di bawah jawaban Raffia lalu pilih model lain. Hanya giliran itu yang diulang tanpa mengganti model aktif di kotak chat, dan jawaban lama tetap tersimpan — pindah antar versi lewat panah **`‹ 1/2 · nama-model ›`** di atas jawaban.
- **Cari di chat:** tekan **Ctrl+F** (atau ikon kaca pembesar di bar atas, untuk HP). Semua hasil di pesan, jawaban, dan kode diberi warna, dengan hitungan seperti **3/12**. **Enter** / **Shift+Enter** pindah ke hasil berikutnya / sebelumnya, **Esc** menutup.
- **Cari di semua sesi:** ikon kaca pembesar di sidebar mencari kata di seluruh riwayat chat (semua sesi) dan menampilkan daftar kutipan per sesi; klik untuk membuka pesannya. Raffia sendiri juga bisa mencari lewat tool `search_chats`: di sesi ini (termasuk pesan lama yang sudah diringkas atau dilepas dari ingatan model) atau di semua sesi, dan membaca satu pesan lengkap. Tidak ada yang hilang walau ingatan model sudah dipangkas.

## Kartu hasil cek & aturan setelah edit

Setiap kali Raffia selesai mengubah file, di bawah jawabannya muncul **Kartu hasil cek** yang merangkum perintah build/tes yang dijalankan:

- **Lulus**, **Gagal** (beserta kode keluar dan tombol **Lihat output** / **Minta perbaiki**), atau **Belum dicek** kalau belum ada perintah build/tes yang dijalankan.
- Kalau setelah tes lulus file diubah lagi (oleh AI di langkah berikutnya atau oleh kamu sendiri), status tes itu otomatis diberi tanda **Sudah tidak berlaku · file diubah lagi** supaya tidak mengecoh. Klik **Jalankan cek** langsung dari kartu untuk mengetes ulang.
- Di **Settings → Plugins → Agent loop → Cek tes & aturan setelah edit**, kamu juga bisa mengatur:
  - **Tombol "Cek sekarang"** di bawah jawaban terakhir (perintah tes proyek ditebak otomatis seperti npm/pnpm/yarn/bun test, pytest, cargo test, go test, dan bisa diganti per workspace lewat menu **⋯** workspace → **Perintah tes**).
  - **Jalankan tes proyek otomatis setiap kali AI selesai mengubah file** — hasilnya langsung masuk ke Kartu hasil cek.
  - **Perintah otomatis setelah AI mengubah file** — misalnya `npx prettier --write .` atau `npm run lint -- --fix` supaya kode selalu rapi tanpa perlu mengingatkan AI setiap kali (tidak dijalankan di mode Read-only).

## Mode kerja: Agent, Rencana, Desain

Tombol mode di kotak chat punya tiga pilihan. **Shift+Tab** menggilir Agent → Rencana → Desain. Mode bisa diganti kapan saja di chat yang sama.

- **Agent** (bawaan): Raffia langsung mengerjakan permintaanmu.
- **Rencana**: susun rencana dulu (lihat di bawah).
- **Desain**: buat desain website, layar aplikasi, atau grafis di **Kanvas** (lihat [Kanvas](#kanvas-desain)).

## Mode Rencana

Pilih **Rencana** di tombol mode (atau tekan **Shift+Tab**) supaya Raffia menyusun rencana dulu sebelum mengubah apa pun. Selama mode ini aktif, Raffia hanya boleh membaca file, mencari, mencari di internet, dan bertanya ke kamu. Menulis, mengedit, menghapus file, dan menjalankan perintah diblokir oleh aplikasi.

Hasilnya kartu **Rencana**: penjelasan singkat, file yang akan disentuh, hal yang perlu diperhatikan, dan daftar tugas. Tugasnya bisa diubah, ditambah, atau dihapus. Kalau rencananya kurang pas, cukup balas di chat.

- **Komentar di rencana:** arahkan kursor ke penjelasan, catatan, atau tugas, lalu klik ikon komentar. Mau mengomentari sebagian kalimat saja? Tandai teksnya dulu. Tulis komentar sebanyak yang perlu, lalu klik **Kirim komentar (n)**: semua komentar terkirim sebagai satu pesan, dan Raffia merevisi rencananya (tetap di mode Rencana, belum mengubah apa pun). Daftar tugas yang kamu ubah di kartu ikut terkirim.
- **Setujui dan lanjutkan** memulai pekerjaannya: mode kembali ke Agent, Raffia bekerja sesuai mode akses yang aktif, dan tugas-tugasnya dicentang satu per satu. Kalau Raffia berhenti padahal masih ada tugas yang belum dicentang, Raffia diminta sekali untuk meneruskannya (atau menjelaskan kenapa tugas itu tidak bisa dikerjakan). Perubahan file tetap bisa dikembalikan dengan **Kembalikan**.
- **Model sendiri untuk Mode Rencana:** di **Settings → Plugins → Agent loop → Mode Rencana**, kamu bisa memilih model yang lebih pintar khusus untuk menyusun rencana (ditampilkan sebagai `Rencana · nama-model` di tombol mode), sementara model chat biasa yang lebih cepat/hemat tetap dipakai saat mengerjakan rencana yang sudah disetujui.

## Kanvas (desain)

Kanvas adalah papan desain besar di samping chat. Desainnya halaman HTML/CSS/JS sungguhan, jadi bisa langsung dilihat dan nanti dijadikan website.

1. Pilih **Desain** di tombol mode (atau ketik `/desain`). Di sebelahnya muncul satu tombol kecil, awalnya **Otomatis**: AI memilih sendiri jenis, teknologi, library, dan ukuran dari permintaanmu. Kalau ragu (misalnya "desain untuk kedai kopi": website atau post Instagram?), AI memberi beberapa pilihan untuk tinggal diklik. Mau menentukan sendiri? Klik tombol itu: **Jenis** (Otomatis, Website, Aplikasi, Grafis), **Ukuran** untuk Grafis (post Instagram, story, thumbnail YouTube, A4, A3, banner, kartu nama, slide, atau ukuran bebas), **Teknologi** (Otomatis, HTML, React), **Library** (Otomatis, atau pilih GSAP, three.js, Lenis, Tailwind), dan **Pilihan** (1 atau 3 arah). Semuanya bisa diganti kapan saja, berlaku untuk pesan berikutnya.
2. Ceritakan yang mau dibuat, misalnya "landing page kedai kopi" atau "dasbor aplikasi kasir".
3. Kanvas terbuka sendiri dan menampilkan tiap arah (Arah A, B, C) sebagai papan. Raffia mengecek hasilnya lewat screenshot kalau modelnya bisa melihat gambar. Kalau tidak bisa, Raffia memberi tahu bahwa cek tampilan dilewati.

Di Kanvas:

- **Geser** dengan seret atau scroll, **zoom** dengan Ctrl+scroll, cubit di layar sentuh, atau tombol − / + di atas. Tombol kotak menampilkan semua papan.
- **PC / Tablet / HP** mengganti lebar layar papan. Papan memanjang sendiri mengikuti isi halaman.
- **Edit** menampilkan garis dan nama section (hanya di Kanvas, tidak ikut di desain), dan papan bisa diubah langsung:
  - **Klik** bagian papan untuk memilihnya. Panel di bawah bisa mengganti warna teks, warna latar, font, ukuran huruf, rata kiri/tengah/kanan, menduplikat (Ctrl+D), atau menghapus (Delete).
  - **Klik dua kali** teks untuk mengetik langsung (Enter = simpan, Esc = batal).
  - **Minta AI** di panel itu menyiapkan pesan "ubah hanya bagian ini" di kotak chat, jadi AI tidak menyentuh bagian lain.
  - Tombol **⋯** di nama section: tinggi **Otomatis / Layar penuh / Tetap (px)**, naikkan/turunkan, duplikat, hapus, minta AI ubah section ini, atau unduh PNG. Section juga bisa **diseret** lewat titik-titik di depan namanya untuk mengubah urutan.
  - **Batalkan** (Ctrl+Z) mengembalikan perubahan tangan terakhir.
  - Bagian yang dibuat oleh skrip (misalnya isi React) diubah lewat AI.
- **Tarik tepi bawah papan** ke bawah untuk menambah ruang kosong. Ruang ini muncul bergaris dengan tombol **Isi dengan AI**.
- Alat **Area** (A): tandai kotak di papan, lalu **Minta AI isi area ini**. Posisi dan ukurannya ikut dikirim ke AI.
- **Tambah** (＋ di bar atas, mode Edit) menaruh bagian baru di papan. Warna dan huruf mengikuti desainnya:
  - **Elemen bebas**: teks, judul, tombol, gambar, unggah gambar, kotak, lingkaran, kartu. Pilih, lalu klik di papan. Elemen bebas bisa **diseret** dan diubah ukurannya lewat sudut kanan bawah. **Garis bantu** muncul dan elemen menempel ke tengah atau tepi papan, section, dan elemen lain (tahan **Alt** untuk lepas). Tombol panah menggeser 1 px (Shift = 10 px).
  - **Section siap pakai**: Navbar, Galeri, Formulir, Testimoni, Footer. Garis menunjukkan tempat section akan masuk.
- Alat **Bingkai** (F): gambar kotak di Kanvas untuk membuat papan kosong baru, lalu pilih tempatnya: **halaman baru** atau **arah baru** di halaman ini (bisa juga proyek baru). Lebarnya menempel ke ukuran PC, tablet, atau HP. Papan baru siap diisi lewat Tambah atau lewat chat.
- **Catatan tempel** (N): klik di Kanvas untuk menaruh catatan kuning, lalu ketik langsung. Catatan bisa diseret lewat bagian atasnya, diubah ukurannya dari sudut kanan bawah, diganti warnanya (5 warna), dikirim ke AI (tombol ✨, papan di bawahnya ikut disebut), atau dihapus. Esc = selesai mengetik.
- **Pena** (P): coret atau lingkari bagian papan, lalu klik **Minta AI ubah bagian ini**. Posisi dan ukuran bagian yang dilingkari ikut dikirim ke AI, jadi AI hanya mengubah bagian itu. Klik coretan untuk memilihnya, lalu Delete untuk menghapus.
- Catatan dan coretan disimpan per halaman di `desain/<proyek>/.kanvas/catatan.json` (tidak ikut di desain dan tidak diubah oleh AI).
- **Moodboard**: lembar khusus untuk mengumpulkan acuan. Pilih **+ Moodboard baru** di pilihan halaman (atau **Atau mulai dari moodboard** saat belum ada desain). Isinya:
  - **Gambar**: lewat tombol, atau seret / tempel (Ctrl+V) gambar ke Kanvas. Gambar disimpan di `desain/<proyek>/moodboard/`.
  - **Warna** (klik kotaknya untuk mengganti warna), **Label** teks, dan **Catatan tempel**. Semua bisa diseret dan diubah ukurannya. Pena juga bisa dipakai.
  - **Desain dari moodboard** memindah chat ke mode **Desain** dan menyiapkan pesannya. AI melihat moodboard itu dulu: gambar (untuk model yang bisa melihat gambar), warna, label, dan catatannya.
  - Nama moodboard bisa diganti dengan klik namanya. Tombol tempat sampah menghapus moodboard (klik dua kali).
- **Buka proyek yang sudah ada** (ikon folder di sebelah judul Kanvas, atau **Atau buka website yang sudah ada**): pilih website di folder kerja (React + Vite, Next.js, atau HTML biasa). Butuh **Node.js**.
  - Raffia menjalankan `npm run dev` di belakang layar, dan papan menampilkannya. Perubahan file langsung terlihat (hot reload). HTML biasa tampil tanpa server.
  - Pertama kali, `npm install` **ditanya dulu** (bisa beberapa menit dan butuh internet), kecuali di mode Akses penuh. Di mode Baca saja, menjalankan proyek juga ditanya, dan file tidak bisa diubah.
  - **Pilih bagian**, lalu klik bagian halaman: Raffia menunjukkan file dan barisnya (proyek Vite), dari pengaturan sementara di folder `.raffia` proyek. File proyek sendiri tidak diubah.
  - **Teks**, **Warna teks**, **Latar**, dan **Ukuran huruf** langsung ditulis ke kodenya (JSX; kelas Tailwind kalau proyek memakai Tailwind, selain itu `style`). Tombol ↶ membatalkan perubahan terakhir. Bagian yang diisi oleh kode (misalnya daftar dari data) diubah lewat **Minta AI**.
  - Proyek yang butuh `.env`, server lain (backend), atau login bisa error. Raffia menjelaskannya dengan bahasa biasa, dan **Minta AI memperbaiki** menyiapkan pesannya beserta catatan error.
  - Server proyek tetap menyala saat kembali ke desain, berhenti lewat **Hentikan**, setelah 10 menit tidak dipakai, atau saat Raffia ditutup. Paling banyak dua proyek menyala sekaligus.
- **Rapikan untuk HP** (bar atas, saat lebar Tablet atau HP): menyiapkan permintaan di kotak chat supaya AI membuat papan terpilih pas di HP dan tablet tanpa mengubah tampilan PC.
- **Efek gerak** (di bar ubah, saat sebuah bagian dipilih): pilih animasi siap pakai, misalnya Muncul pelan, Naik dari bawah, Masuk dari kiri/kanan, Membesar, Membesar saat disentuh kursor, Melayang, atau Paralaks saat digulir. **Efek gulir** (menu ⋯ di section): Tetap di tempat (section berikutnya menimpa), Paralaks, Warna latar halaman berganti, atau Muncul pelan. Efek gulir terasa penuh lewat **Lihat**, karena di Kanvas seluruh halaman tampil sekaligus.
- **Jeda gerakan** (tombol di judul papan): menghentikan animasi, video, dan 3D di papan itu, supaya enak saat mengedit dan ringan di PC. Klik lagi untuk menjalankan.
- **Lewat tepi**: elemen bebas yang diseret melewati tepi section-nya otomatis boleh tampil di atas section lain. Bisa dimatikan lagi lewat tombol Lewat tepi di bar ubah.
- **Tweaks** (bar atas): pilih salah satu warna desain, lalu warna barunya. Semua tempat yang memakai warna itu ikut berganti, termasuk file CSS papan itu. **Latar menyambung** memberi satu latar (satu warna atau gradasi) untuk seluruh halaman, jadi tampilannya menyambung tanpa garis antar-section. Semuanya bisa dibatalkan (Ctrl+Z).
- **＋ Section** di bawah papan menyiapkan permintaan "tambah section baru" di kotak chat.
- **▶ Lihat** membuka papan sebagai halaman sungguhan yang bisa diklik.
- **Unduh** (tombol ⬇ di atas papan): pilih bagian (seluruh papan, layar pertama saja, satu section, bagian yang dipilih, atau **semua papan di halaman ini sebagai ZIP**), lalu formatnya:
  - **PNG** (bisa latar transparan) dan **JPG**, ketajaman 1x/2x/3x;
  - **PDF** untuk dicetak (teksnya tetap tajam);
  - **SVG** untuk logo/ikon sederhana (bisa diperbesar tanpa pecah).
  - **Bingkai**: desain ditaruh di dalam HP atau laptop sebagai mockup (PNG/JPG).
  - **GIF** dan **MP4** merekam animasinya (termasuk efek 3D): layar pertama papan, atau seluruh grafis. Pilih **durasi** (3, 5, atau 10 detik), **ukuran** (Kecil 480 px, Menengah 720 px, Besar 1080 px), dan **kecepatan** (0,5x, 1x, 2x). Centang **Gulir pelan ke bawah** supaya video menyusuri halaman dari atas sampai bawah. Ada tanda kemajuan dan tombol **Batal**. Animasinya tetap mulus walau PC lambat, karena Raffia menghentikan waktu di halaman dan memajukannya satu gambar demi satu gambar. GIF cocok untuk chat dan media sosial; MP4 lebih tajam dan kecil. Video dibuat oleh perekam bawaan Chrome/Edge, tanpa layanan online.
  - Versi PC/tablet/HP mengikuti pilihan di bar atas. Pilihan terakhir diingat. Gambar dibuat oleh Chrome, Edge, atau Brave di PC.
- Menu ⋯ section: **Unduh PNG section ini**, **Unduh section ini sebagai…**, dan **Salin kode** (HTML + CSS section itu, siap ditempel ke website lain).
- **Jadikan website** (bar atas, proyek website): pilih papan untuk tiap halaman (⭐ Utama dipilih duluan), bentuknya **HTML biasa** atau **React (Vite)**, dan foldernya (misalnya `website/kopi`). Raffia menyalin desain ke folder itu (gambar, CSS, library, tautan menu antar halaman ikut disambungkan). Kalau **Minta AI merapikan hasilnya** dicentang, chat pindah ke mode **Agent** dan AI merapikan foldernya: pas di HP dan tablet, judul halaman, teks alt. Desain di Kanvas tidak berubah. Kalau foldernya sudah berisi file, Raffia bertanya dulu sebelum menimpa. Proyek Vite perlu Node.js di PC (`npm install`, lalu `npm run dev`).
- **Jadikan aplikasi** (bar atas, proyek aplikasi): pilih layar, **database** (Supabase disarankan, SQLite, atau tanpa), **login** (email, Google, keduanya, atau tanpa), **pembayaran Stripe**, dan **online-kan ke Vercel**. Chat pindah ke mode **Rencana** dan AI menyusun rencana pembangunan. Setelah kamu klik **Jalankan**, mode **Agent** membangunnya (React + Vite).
- Proyek grafis punya tombol **Unduh** di bar atas untuk papan yang dipilih.
- Tombol Kanvas di bar atas membuka dan menutup Kanvas. Keadaannya diingat per chat. Garis pemisah bisa diseret untuk mengubah lebar chat, dan ada tombol layar penuh.
- **Di HP** Kanvas untuk melihat saja: geser/perbesar dengan dua jari, coba ▶ Lihat, dan minta perubahan lewat chat (tombol **Chat** kembali ke chat). Desain langsung tampil versi HP. Mengedit langsung, mengunduh, dan Jadikan website/aplikasi hanya di PC.

Aturan aman: di mode Desain, Raffia hanya boleh menulis di folder `desain/<proyek>/`. Perintah shell dan file lain diblokir oleh aplikasi. Library disimpan di `desain/_lib/` dan diunduh sekali saja, lalu bisa dipakai tanpa internet. Kalau desainnya perlu diubah di mode Agent, perubahannya tetap langsung tampil di Kanvas.

## @file dan /perintah

Ketik **@** di kotak chat untuk memilih file atau folder dari workspace. Ketik saja sebagian namanya, lalu pilih dengan panah dan Enter (atau klik). Saat pesan dikirim, isi file itu langsung ikut terkirim ke Raffia, jadi dia tidak perlu mencarinya dulu. Untuk folder, yang ikut adalah daftar isinya. File rahasia seperti `.env` dan kunci tidak pernah ikut. Di gelembung pesanmu, `@file` tampil berwarna dan bisa diklik untuk membukanya di panel kanan.

Cara lain: **seret file atau folder dari panel kanan ke kotak chat**, lalu tulis perintahnya, misalnya "hapus @catatan.md" atau "rapikan isi @docs/". Di HP, buka filenya di panel kanan lalu tekan tombol **@** (Sebut di chat).

Ketik **/** di awal kotak chat untuk perintah cepat:

| Perintah | Fungsi |
|---|---|
| `/baru` | Mulai sesi baru |
| `/rencana` | Nyalakan / matikan Mode Rencana |
| `/desain` | Pindah ke mode Desain dan buka Kanvas |
| `/periksa` | Minta AI memeriksa bug pada perubahan yang belum di-commit |
| `/ringkas` | Ringkas percakapan supaya hemat konteks |
| `/lanjutkan` | Minta Raffia melanjutkan pekerjaannya |
| `/btw pertanyaan` | Tanya sambilan tanpa mengganggu Raffia |
| `/pengaturan` | Buka Settings |

Nama bahasa Inggrisnya (`/new`, `/plan`, `/design`, `/compact`, `/continue`, `/settings`) juga bisa dipakai.

### Tanya sambilan (/btw)

Ketik `/btw` lalu pertanyaanmu, misalnya `/btw sudah sampai mana?` atau `/btw file apa yang tadi diubah?`. Ini bisa dipakai juga saat Raffia sedang bekerja. Jawabannya muncul di kotak kecil di atas kotak chat:

- Pekerjaan Raffia **tidak terganggu**: tidak berhenti, tidak dibelokkan, dan tidak masuk antrean.
- AI melihat isi chat sampai saat itu, termasuk yang sedang ditulis Raffia, tapi **hanya menjawab**: tidak menjalankan perintah, tidak membuka file, dan tidak mengubah apa pun.
- Pertanyaan dan jawabannya **tidak disimpan ke chat**, jadi tidak menambah beban konteks. Tutup kotaknya dengan ✕ atau Esc.
- Memakai model yang sedang dipilih di kotak chat. Tokennya ikut dihitung di baris statistik di bawah kotak chat.
- Bisa dipakai di PC dan di HP.

## Daftar sesi per waktu

Di sidebar, sesi dalam tiap workspace dikelompokkan menurut terakhir dipakai: **Hari ini**, **Kemarin**, **Minggu ini**, **Bulan ini**, dan **Lebih lama**. Judul kelompok baru muncul kalau sesinya berasal dari lebih dari satu waktu. Pengelompokan bisa dimatikan lewat tombol tampilan di sidebar (**Kelompokkan per waktu**). Kalau diurutkan menurut judul A–Z, sesi tidak dikelompokkan.

**Sematkan:** menu **⋯** sesi → **Sematkan** membuat sesi penting tetap di paling atas workspace-nya, di luar kelompok waktu, dengan ikon pin kecil. Workspace juga bisa disematkan (menu **⋯** workspace → **Sematkan workspace**) supaya naik ke paling atas daftar. Sematan tersimpan di Raffia, jadi sama di PC dan HP. **Lepas sematan** lewat menu yang sama.

**Ganti nama & hapus sesi:** klik **⋯** di samping sesi, atau tombol **ⓘ** (info sesi) di kanan atas saat sesi dibuka. Di PC, klik dua kali judul sesi di sidebar juga bisa untuk ganti nama. Menghapus sesi selalu ditanya dulu. Yang terhapus hanya riwayat chatnya; file di workspace tetap aman. Sesi yang sedang berjalan dihentikan dulu sebelum dihapus.

**Pindah workspace:** menu **⋯** sesi → **Pindahkan ke**. Workspace tempat sesi itu berada diberi tanda ✓. Setelah dipindah, muncul tombol **Urungkan** selama beberapa detik kalau salah pencet. Ganti nama dan pindah workspace tidak mengubah urutan sesi. Menghapus workspace juga ditanya dulu, dan sesinya tidak ikut terhapus.

## Sesi terpisah (git worktree)

Buka tombol **ⓘ** (info sesi) di kanan atas → **Jadikan sesi terpisah**. Sesi itu pindah ke salinan proyeknya sendiri: folder terpisah dan branch baru `raffia/…` dari branch yang sedang dipakai. Beberapa tugas bisa jalan bersamaan di satu proyek tanpa saling menimpa file.

- Di bawah kotak chat muncul bar **Sesi terpisah · branch** (dengan keterangan *belum ada perubahan* saat masih bersih), beserta tombol untuk menggabungkan atau membuangnya.
- **Gabungkan ke main** (atau branch asalmu): perubahan sesi di-commit dulu, lalu digabungkan ke branch asal; sesi terpisah ditutup dan folder kerja kembali seperti semula. Kalau ada file yang bentrok, penggabungan dibatalkan dan sesi tetap terbuka — minta Raffia menyesuaikan filenya, lalu coba lagi.
- **Buang sesi terpisah** menghapus salinan beserta perubahannya (selalu ditanya dulu). Menghapus sesi juga menutup salinannya, tapi branch dan commit-nya tetap tersimpan di git.
- Butuh git: folder kerja harus repository git yang sudah punya commit. Sesi terpisah ditandai ikon garpu kecil di sidebar.

## Baris di bawah kotak chat

Menampilkan ringkasan sesi: jumlah pesan dan langkah tool, kecepatan jawaban terakhir (tok/s), total token yang terpakai, dan **Cache**, yaitu bagian masukan yang diambil dari cache provider (lebih cepat dan biasanya lebih murah). Arahkan kursor ke angka token untuk melihat rinciannya. Kalau provider tidak melaporkan jumlah token, angkanya diperkirakan dan diberi tanda `~`, dan Cache tidak ditampilkan. Lingkaran % di ujung kanan tetap menunjukkan pemakaian konteks.

## Tombol update

Ikon unduh di kanan atas sesi. Ada **titik** = versi baru tersedia:
- **Aplikasi PC:** update diunduh sendiri di latar belakang (garis tipis di bawah ikon menunjukkan progresnya). Setelah siap, klik ikonnya untuk restart dan memasang versi baru.
- **Browser / HP:** klik untuk mengunduh versi baru. Di aplikasi HP, **Settings → General → Pasang pembaruan otomatis** mengunduhnya sendiri di latar belakang, lalu tinggal tekan **Pasang** (lihat [Akses dari HP](phone.md#update-di-hp)).
- **Tanpa titik:** klik untuk memeriksa apakah ada versi baru.
- **Raffia sedang bekerja?** Menekan **Restart sekarang** tidak memutus pekerjaannya: Raffia menunggu semua pekerjaan selesai (chat, sesi dari HP atau editor kode, Cek sekarang, tugas terjadwal), lalu restart sendiri. Selama menunggu ada banner dengan tombol **Batalkan**. Tidak ada pemasangan diam-diam: tetap kamu yang menekan Restart.
- **Keluar saat Raffia bekerja** (tray, menu, Ctrl+Q) selalu ditanya dulu: "Agent masih bekerja. Tetap keluar?"

## Percakapan panjang

Saat chat hampir memenuhi batas model (lingkaran **%** di bawah kotak chat, bawaannya 80%), Raffia meringkas pesan-pesan lama dengan model yang sama, lalu lanjut seperti biasa. Yang diringkas hanya ingatan model: semua pesan tetap terlihat, dengan penanda **📝 Percakapan sebelumnya diringkas**. Klik lingkaran **%** lalu **Ringkas sekarang** untuk meringkas kapan saja. Atur atau matikan di **Settings → Agent loop → Percakapan panjang**, termasuk ukuran context window modelmu.

Pesan lama yang banyak tidak dikirim sekaligus, tapi dibagi beberapa bagian (tulisan di layar menunjukkan *bagian 2 dari 5*, dst.). Kalau provider menolak satu bagian, Raffia mencoba lagi dengan bagian yang lebih kecil, dan bagian yang sudah selesai langsung disimpan. Kalau meringkas tetap gagal, alasannya ditampilkan, lalu pesan lama yang belum teringkas dilepas dari ingatan model supaya percakapan tetap muat, dengan penanda **✂️ Sebagian pesan lama dilepas dari ingatan model** (riwayat di layar tetap utuh). Pilihan ini bisa dimatikan di tempat yang sama. Kalau provider melaporkan jumlah token asli, Raffia memakainya untuk memperkirakan pemakaian konteks dengan lebih tepat.

Tiga pilihan di **Settings → Agent loop → Percakapan panjang**: **Ringkas**, **Buang yang lama** (gratis, tanpa memanggil model), atau **Ringkas lalu buang** (bawaan). Atur sendiri persen pemicunya (50–95) dan **Pesan terbaru yang tetap utuh** (jumlah giliran chat terakhir yang tidak disentuh; kosong = otomatis). **Tanya dulu sebelum meringkas atau membuang** membuat Raffia menawarkan kartu dengan tombol **Ringkas sekarang** dulu, bukan langsung mengerjakan.

- **Sematkan pesan:** ikon pin di bawah pesanmu membuat pesan itu tidak pernah diringkas atau dilepas — selalu ikut ke model utuh, juga setelah ringkasan.
- **Ingat lagi semua** di penanda mengirim seluruh riwayat ke model lagi (ingatan model penuh seperti semula).
- Ukuran context tiap model diketahui otomatis: dari daftar model provider, daftar bawaan Raffia, atau dipelajari dari pesan error provider, jadi berganti ke model lebih kecil aman. Bisa dipaksa satu angka lewat **Context window model**.
- Pesan yang sudah diringkas atau dilepas tetap tersimpan dan bisa dicari lagi (lihat [cari di chat](#edit-pesan--cari-di-chat)).

## Tugas panjang

Supaya tidak berputar tanpa akhir, Raffia berhenti setelah sejumlah langkah tool per pesan (bawaannya 20). Kalau berhenti di batas itu, muncul tombol **Lanjutkan** di bawah jawabannya: satu klik dan Raffia meneruskan tugasnya dengan jatah langkah baru. Kalau ternyata tugasnya sudah selesai tepat di batas itu, Raffia bilang begitu dan yang muncul hanya tautan kecil **Masih ada yang kurang? Lanjutkan**, untuk berjaga-jaga kalau penilaiannya keliru. Ubah batasnya di **Settings → Plugins → Agent loop**.

## Target (/goal)

Ketik `/goal` diikuti sasaran, misalnya `/goal semua tes lulus` atau `/goal perbaiki tombol simpan --tes`. Raffia terus bekerja sampai **pemeriksa terpisah** (model tanpa tool yang membaca hasil kerjanya) setuju target tercapai: setiap jawaban diperiksa; kalau belum, catatan "yang masih kurang" dikirim sebagai putaran berikutnya sampai selesai.

- `--tes` di akhir membuat pemeriksa menjalankan perintah tes proyek setiap putaran; tes yang gagal selalu dianggap belum selesai.
- Batasnya di **Settings → Plugins → Agent loop → Target (/goal)**: maks putaran (satu putaran = satu jawaban + pemeriksaan) dan batas token.
- Di bawah chat ada bar target dengan putaran berjalan dan status pemeriksaan. Saat target dijeda (batas tercapai, Stop ditekan, atau pemeriksa gagal), tombol **Lanjutkan** melanjutkan dari progres tersimpan dengan jatah baru. Tombol × menghapus target (jawaban yang sedang ditulis tetap jalan).
- Target tersimpan di sesinya, jadi tetap ada walau aplikasi ditutup atau chat lain yang dibuka; lanjutkan kapan saja.

## Subagen

Untuk tugas sampingan yang makan banyak langkah (mencari di banyak file, membandingkan beberapa pilihan, memeriksa sesuatu), Raffia bisa menyerahkannya ke **subagen**. Subagen bekerja sendiri dengan percakapan terpisah, lalu hanya mengirim laporan singkatnya ke Raffia, jadi chat utama tidak penuh. Beberapa subagen bisa jalan bersamaan.

- Di chat, tiap subagen tampil sebagai satu baris: judul tugasnya, jumlah langkah, dan yang sedang dikerjakan. Klik barisnya untuk melihat tugas dan laporannya.
- Atur di **Settings → Plugins → Agent loop → Subagen**:
  - **Izinkan subagen** (nyala secara bawaan). Kalau dimatikan, Raffia tidak memakai subagen lagi dan subagen yang sedang jalan langsung berhenti.
  - **Subagen boleh mengubah file dan menjalankan perintah**: mati secara bawaan, jadi subagen hanya membaca dan mencari. Kalau dinyalakan, subagen mengikuti mode akses chat dengan persetujuan yang sama.
  - **Model subagen**: ikuti model chat, atau pilih provider dan model sendiri (misalnya model yang lebih murah).
  - **Maks langkah per subagen** (bawaannya 25).
- Token yang dipakai subagen ikut dihitung di chat itu dan di **Pemakaian**.

## Input suara

Klik tombol mic di kotak chat, bicara, lalu klik lagi: teksnya masuk ke kotak chat. **Push-to-talk:** tahan tombol mic (atau **Ctrl+Space** di PC) sambil bicara, lalu lepas: teks langsung terkirim.

Memakai **Groq Whisper** (cloud, paket gratis ±8 jam audio per hari). Isi Groq API key sekali di **Settings → Plugins → Input suara**, dari [console.groq.com/keys](https://console.groq.com/keys). Bahasa Indonesia dan Inggris terdeteksi otomatis. **Kamus istilah** membantu ejaan nama dan istilah teknis. Tanpa key, Raffia memakai pengenal suara bawaan browser (hanya Chrome/Edge).

## Petunjuk proyek (AGENTS.md)

Taruh file **`AGENTS.md`** di folder kerja (format yang sama dengan Codex, OpenCode, dan Cursor) berisi aturan proyekmu: cara build dan tes, gaya kode, hal yang tidak boleh diubah. Raffia membacanya di setiap pesan dan mengikutinya tanpa perlu diulang di tiap chat. `CLAUDE.md`, `.claude/CLAUDE.md`, `GEMINI.md`, dan `RAFFIA.md` juga dibaca; file yang isinya sama, atau cuma menunjuk ke `AGENTS.md`, dipakai sekali saja.

- Perubahan di file itu langsung berlaku di pesan berikutnya.
- Saat pertama dipakai di sebuah chat, muncul tulisan kecil **Mengikuti petunjuk proyek: AGENTS.md**.
- File yang sangat panjang dipotong supaya tidak memenuhi konteks (sekitar 12.000 huruf per file, 20.000 total). Raffia diberi tahu bagian mana yang terpotong dan bisa membaca sisanya sendiri.
- Permintaanmu langsung di chat tetap didahulukan daripada isi file.
- **Skill proyek & impor otomatis dari Claude Code / Cursor** di folder `.claude/skills/<nama>/SKILL.md`, `.cursor/skills/<nama>/SKILL.md`, `.cursor/rules/*.mdc`, atau `.agents/skills/<nama>/SKILL.md` langsung dikenali otomatis. Skill dan server MCP yang sudah pernah dipasang di Claude Code atau Cursor pada PC ini juga muncul di **Settings → Skills** dan **Settings → MCP** supaya bisa langsung diimpor ke Raffia dengan satu klik, selain memasang skill langsung dari link GitHub atau folder lokal.
- **Tawaran skill baru & penyempurnaan skill (selalu dengan izin):** Setelah menyelesaikan tugas yang panjang dan rumit, Raffia bisa menawarkan untuk menyimpan langkah-langkahnya sebagai skill baru (atau kamu bisa klik **Jadikan skill** di bawah jawaban panjang). Kalau skill yang sudah ada menemukan langkah yang lebih rapi saat dipakai, Raffia juga bisa mengusulkan perbaikan — semua simpanan atau perubahan skill selalu meminta persetujuanmu dulu.

## Kirim gambar & rekaman layar

Selain file teks dan gambar tangkapan layar, kamu bisa melampirkan atau menempelkan **video singkat / rekaman layar** (`.mp4`, `.webm`, `.mov`) langsung di kotak chat — misalnya rekaman bug tampilan atau alur klik di aplikasi. Raffia mengambil serangkaian gambar kunci dari video itu secara otomatis sehingga model yang mendukung gambar (vision) bisa melihat urutan kejadian di layar dan menjawab berdasarkan apa yang terlihat.

## Buka beberapa chat berdampingan

Klik tombol **Buka chat berdampingan** di bagian atas layar (atau tekan **Ctrl+\\**) untuk menampilkan **2 sampai 4 sesi chat sekaligus** dalam satu jendela. Cocok untuk mengerjakan dua fitur terpisah atau memantau tugas yang sedang berjalan sambil lanjut mengobrol di sesi lain — setiap panel diperbarui langsung dan punya kotak kirim sendiri.

## Peluncur cepat & pintasan keyboard

- **Peluncur cepat dari mana saja:** Tekan **Ctrl+Shift+Space** kapan saja di aplikasi desktop (atau dari ikon tray) untuk memunculkan kotak kecil mengambang tanpa meninggalkan aplikasi yang sedang kamu buka. Ketik tugas baru untuk langsung dijalankan, atau klik sesi yang sedang berjalan untuk membukanya.
- **Pintasan keyboard yang bisa diatur sendiri:** Semua pintasan di Raffia — mulai chat baru, cari di chat, buka chat berdampingan, peluncur cepat, buka/tutup panel, ganti mode kerja, sampai push-to-talk — bisa diubah sesuai kebiasaanmu di **Settings → Pintasan**, lengkap dengan deteksi bentrok otomatis dan tombol **Kembalikan semua ke bawaan**.

## Bekerja di server lain lewat SSH

Kalau laptopmu kurang kuat untuk build besar atau kamu ingin menjalankan pekerjaan di VPS/komputer lain, tambahkan server tujuan di **Settings → Server SSH** lalu pilih servernya di bagian atas chat (atau jadikan bawaan). Raffia menjalankan perintah langsung di folder kerja server tersebut lewat SSH — dan untuk pekerjaan panjang (build besar, training, server), tugas latar belakang tetap berjalan di server walau laptopmu ditutup, lalu status dan lognya bisa dicek lagi kapan saja.

## Panel tambahan dari plugin

Plugin Raffia tidak hanya menambah alat bagi AI — plugin juga bisa mendaftarkan **panel tampilan sendiri** (seperti grafik pemantauan, daftar tiket, atau tampilan khusus proyek) yang muncul sebagai tab baru di panel kanan dan terhubung langsung dengan aksi plugin tersebut.

## Notifikasi

Saat kamu sedang tidak melihat Raffia (aplikasi lain di depan, jendela di tray, atau aplikasi HP di latar belakang), Raffia memberi notifikasi ketika **selesai menjawab**, **butuh persetujuan**, atau **bertanya**. Klik notifikasinya untuk langsung membuka chat itu. Tidak ada notifikasi saat kamu menekan Stop sendiri, atau saat pesan berikutnya di antrean langsung dikirim.

Izin notifikasi diminta sekali, saat kamu mengirim pesan pertama. Matikan atau izinkan lagi di **Settings → General → Notifikasi** (disimpan per perangkat).

## Memori

Raffia mengingat fakta dan preferensi penting (misalnya "aku pakai Windows", "jawab singkat") dan menyertakannya di chat berikutnya. Kamu bisa melihat, mengubah, menghapus, atau mematikannya di **Settings → Memori**. Teks yang mirip password, token, atau API key ditolak otomatis.

## Tugas terjadwal

Minta lewat chat, misalnya *"setiap pagi jam 7 rangkum berita teknologi"*, atau atur di **Settings → Tugas terjadwal**: harian/mingguan, interval, atau sekali jalan. Setiap run menjadi chat baru "⏰ …" plus notifikasi (lihat [Notifikasi](#notifikasi)).

- **Kotak hasil tugas terjadwal:** Hasil setiap tugas rutin masuk ke **Kotak hasil tugas terjadwal** di **Settings → Tugas terjadwal** supaya mudah diperiksa sekaligus: klik **Terima**, **Minta revisi** (dengan catatan tindak lanjut), atau **Buang** (menghapus chat hasil run yang tidak diperlukan). Kalau tugas pengecekan selesai tanpa temuan masalah baru, hasilnya **diarsipkan otomatis** supaya tidak memenuhi daftar yang perlu diperiksa.
- Hanya jalan saat Raffia hidup. Run yang terlewat kurang dari 12 jam dijalankan sekali saat Raffia dibuka.
- Tidak ada yang menjawab kartu izin, jadi kartu izin ditolak otomatis. Pilih mode akses yang cukup untuk tugasnya.

## Pemakaian

**Settings → Pemakaian** menunjukkan berapa token yang dipakai dalam 7, 30, atau 90 hari terakhir: total token masuk dan keluar, jumlah panggilan model, bagian yang diambil dari cache, grafik per hari, dan tabel per model. Semua chat, subagen, ringkasan percakapan panjang, dan tugas terjadwal ikut dihitung. Biaya tidak dihitung karena harga tiap provider berbeda. Kalau provider tidak mengirim jumlah token, angkanya perkiraan (ditandai \*). Pemakaian dicatat mulai versi ini.

## Backup & pulihkan

Di **Settings → Data**:

- **Unduh backup** menghasilkan satu file `.raffia-backup` berisi chat, provider, plugin, server MCP, skill, memori, tugas terjadwal, dan setelan. File proyek kamu tidak ikut.
- API key dan token **tidak ikut**, kecuali kamu mencentang *Sertakan API key & token*. Kalau dicentang, file dikunci dengan password (AES-256-GCM).
- **Pulihkan dari file** menampilkan isi backup dulu. Sebelum mengganti apa pun, Raffia membuat salinan "Sebelum restore", jadi pemulihan bisa dibatalkan.
- **Backup otomatis**: harian, menyimpan 7 terakhir, di folder `backups/` dalam folder data.

## Bahasa

Aplikasi tersedia dalam **Bahasa Indonesia** dan **English**. **Settings → General → Bahasa**: **Otomatis** (default; Indonesia kalau sistem/HP berbahasa Indonesia, selain itu English), atau pilih sendiri. Model selalu menjawab dalam bahasa yang kamu pakai saat menulis.
