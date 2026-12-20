# MCP, Skills & Plugin

**Bahasa Indonesia** · [English](en/extensions.md)

Ada tiga cara menambah kemampuan Raffia:

- **MCP**: menyambung layanan luar (Notion, GitHub, Figma, …).
- **Skills**: instruksi siap pakai yang mengajari agent cara mengerjakan sesuatu.
- **Plugin**: menambah tool baru.

Ketiganya bisa diatur di Settings atau langsung lewat chat ("tambahkan MCP Notion"). Di mode **Full access** perubahannya langsung dijalankan. Di mode lain, muncul kartu **Butuh izin** dulu.

> ⚠️ Server MCP lokal, script skill, dan plugin menjalankan kode di PC kamu. Pasang hanya dari sumber yang kamu percaya.

## MCP (Settings → MCP)

Raffia adalah klien [Model Context Protocol](https://modelcontextprotocol.io), seperti Claude Code dan Cursor. Klik **+ Tambah server**:

- **Katalog** (satu klik): Framer, Figma (Desktop), Webflow, Notion, Linear, Atlassian, GitHub, Supabase, Sentry, Stripe, Neon, Hugging Face, Cloudflare Docs, Firebase, Chrome DevTools, Filesystem, dan lainnya.
- **MCP Registry**: cari di registry resmi `registry.modelcontextprotocol.io`.
- **Manual**: server remote (Streamable HTTP / SSE) atau lokal (stdio: perintah + argumen).
- **Import JSON**: tempel konfigurasi dari Claude Desktop, Cursor, VS Code, atau OpenCode.

Untuk server dengan **login OAuth** (Framer, Notion, Linear, …), klik **Login**, izinkan di browser, lalu kembali ke Raffia. Token disimpan di server Raffia, tidak pernah di browser. GitHub memakai *Personal Access Token*.

Tool MCP diberi awalan nama servernya (`framer·create_page`). Matikan server atau tool yang jarang dipakai supaya konteks tetap lega: perkiraan token tiap tool ditampilkan. Izin mengikuti mode akses, dan bisa diubah per server atau per tool (*Selalu tanya* / *Langsung jalan*).

Ikon layanan dari [Simple Icons](https://simpleicons.org) (CC0), dipakai hanya untuk mengenali layanan. Semua merek milik pemiliknya masing-masing.

## Skills (Settings → Skills)

Skill adalah folder berisi `SKILL.md`: instruksi dalam format [agentskills.io](https://agentskills.io), sama dengan Claude Code dan Codex. Agent hanya melihat nama dan deskripsi skill, lalu memuat isi lengkapnya saat tugasnya cocok. Jadi puluhan skill tidak memenuhi konteks.

- **Pasang**: alamat GitHub (`https://github.com/anthropics/skills/tree/main/skills/frontend-design`, `owner/repo`) atau folder lokal. **Pratinjau** dulu, centang, lalu pasang. Script di dalam skill tidak pernah dijalankan saat dipasang.
- **Buat skill**: tulis playbook sendiri.
- **Skill proyek**: skill di folder kerja, `.claude/skills/<nama>/SKILL.md` atau `.agents/skills/<nama>/SKILL.md`, langsung dipakai tanpa dipasang (lihat [Petunjuk proyek](features.md#petunjuk-proyek-agentsmd)).
- **Lewat chat**: *"Pilihkan skill yang cocok untuk proyek ini dari heilcheng/awesome-agent-skills"*. Agent membaca proyekmu, lalu menyarankan 3–5 skill beserta alasannya.

Skill tidak bisa melewati mode akses atau kartu izin. Memasang dari GitHub butuh `git` di PC.

## Plugin (Settings → Plugins)

Raffia menjalankan plugin [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) yang menambah tool, dari **npm**, **GitHub**, atau **folder lokal**. Plugin yang butuh fitur DSH lain ditandai **Butuh service DSH** dan tidak aktif. Plugin dari npm/GitHub butuh Node.js di PC.

### Tool browser bawaan

Plugin bawaan **`@raffia/dsh-browser`** membuat agent bisa memakai **browser kamu sendiri** (Chrome, Edge, Brave, Chromium) lewat CDP:

- **Tanpa izin:** membaca tab, isi halaman, screenshot (model vision ikut melihat gambarnya), dan daftar elemen bernomor.
- **Butuh izin:** membuka halaman, klik, mengetik, menekan tombol, menutup tab.

Minta agent "buka browser", atau jalankan `scripts/launch-chrome.ps1` / `.sh`. Raffia memakai profil terpisah (`~/.raffia-chrome-profile`): cukup login sekali, sesinya tersimpan. Atur lewat **Settings → Plugins → Browser** (mode baca saja, domain yang diizinkan, …). Detail: [packages/plugin-browser](../packages/plugin-browser/README.md).

### Kendali PC (Windows)

**Settings → Plugins → Kendali PC** (mati secara bawaan). Kalau dinyalakan, agent bisa:

- **melihat aplikasi yang terpasang** (dari Start Menu) dan **membukanya**, termasuk halaman Pengaturan Windows (mis. Bluetooth);
- **mencari aplikasi** di winget (katalog winget + Microsoft Store) lalu **memasangnya**. Sebelum memasang selalu muncul pertanyaan **"Pasang VLC media player versi … dari winget? Ya / Tidak"**. Windows bisa menampilkan izin admin (UAC); klik Ya kalau setuju.

Contoh: "Buka Notepad", "Pasang VLC lalu buka", "Buka pengaturan Bluetooth".

Membuka aplikasi tidak perlu izin, kecuali di mode Read-only. Di mode Full access, pertanyaan Ya / Tidak tetap muncul kecuali kamu mematikan "Tanya dulu sebelum memasang". Butuh winget (bawaan Windows 10/11 lewat "App Installer"). Linux menyusul.

#### Kendalikan isi aplikasi

Saklar terpisah di halaman yang sama (juga mati secara bawaan). Kalau dinyalakan, agent bisa **membaca tombol, kolom, dan menu** sebuah jendela lewat Windows UI Automation (tanpa tangkapan layar, jadi semua model bisa), lalu **mengklik, mengetik, dan menekan pintasan** (mis. Ctrl+S). Contoh: "Di Notepad, tulis daftar belanja lalu simpan", "Buka Kalkulator dan hitung 125 × 48".

- **Izin:** setiap langkah muncul di kartu izin (Tolak / Izinkan / Setujui semua). Bisa diganti ke "Hanya langkah berisiko". Langkah berisiko (kirim, hapus, bayar, tutup aplikasi, tekan Enter) **selalu** ditanya, juga setelah "Setujui semua".
- **Password dan kode OTP/PIN** tidak pernah diketik agent: kamu mengisinya sendiri lewat "Ambil alih sebentar", lalu klik Lanjutkan.
- **Aplikasi terlarang:** pengelola password dan aplikasi bank (daftarnya bisa diubah), jendela login Windows, dan jendela Raffia sendiri tidak pernah dibaca atau dikendalikan.
- **Browser tidak ikut:** jendela Chrome, Edge, Firefox, Brave, Helium, dll. tidak dibaca atau dikendalikan Kendali PC. Urusan website selalu lewat [plugin Browser](#tool-browser-bawaan), supaya daftar situs terlarang dan izin per situs tetap berlaku. Kalau plugin Browser mati, agent meminta kamu menyalakannya.
- **Ambil alih kapan saja:** gerakkan mouse, klik **Stop** di bar "Agent mengendalikan PC", atau tekan **Ctrl+Alt+Shift+Backspace** (aplikasi desktop) — agent berhenti dan tidak klik/ketik lagi di balasan itu.
- Nomor kartu di layar disamarkan (••••) sebelum dibaca model, dan teks dari layar diperlakukan sebagai data, bukan perintah.

Agent juga bisa:

- **Menggulir** daftar atau halaman untuk melihat isi yang belum terlihat di layar.
- **Menyeret** sesuatu ke tempat lain, mis. file ke folder di File Explorer. Menyeret ke Tempat Sampah selalu ditanya.
- **Klik kanan** untuk membuka menu, lalu memilih salah satu pilihannya. Pilihan berisiko (mis. "Hapus") tetap selalu ditanya.
- **Menunggu** sampai sebuah tulisan muncul atau hilang (mis. "Selesai", "Memproses…"), atau sampai jendela baru terbuka. Menunggu tidak perlu izin; gerakkan mouse atau tekan tombol pintas Stop untuk menghentikannya.
- **Tonton langsung:** setelah tiap langkah, panel kanan → Agent menampilkan gambar kecil jendela yang sedang dikendalikan, dengan keterangan langkahnya dan tombol Hentikan. Gambar ini tidak dikirim ke AI dan tidak disimpan di chat. Bisa dimatikan ("Tonton langsung di panel kanan").

**Cadangan screenshot (untuk model yang bisa melihat gambar).** Beberapa aplikasi — game, aplikasi yang digambar sendiri, kanvas, peta — tidak memberi tahu tombolnya ke Windows, jadi agent tidak bisa membacanya. Untuk aplikasi seperti itu agent bisa mengambil **gambar jendela itu saja**, dengan kotak biru bernomor di atas tiap elemen yang terbaca dan garis koordinat merah tiap 100 piksel, lalu mengklik, menyeret, atau menggulir di titik tertentu.

- Hanya untuk model yang bisa melihat gambar (mis. Gemini, GPT-4o, Claude, Qwen-VL; atur di **Settings → Agent loop → Gambar dari tool (vision)**). Model lain tetap memakai cara biasa, dan agent memberi tahu kalau aplikasinya butuh model yang bisa melihat gambar.
- Yang tergambar hanya jendela aplikasi itu — jendela lain (termasuk browser dan aplikasi terlarang) tidak ikut. Gambarnya tidak disimpan di chat.
- Sebelum mengklik di sebuah titik, agent mengecek jendelanya tidak bergeser sejak gambar diambil dan titik itu tidak tertutup jendela lain. Kartu izinnya menyebut apa yang ada di titik itu; kalau namanya berisiko (mis. "Hapus"), selalu ditanya.
- Bisa dimatikan: **Cadangan screenshot untuk aplikasi yang tidak terbaca**.
