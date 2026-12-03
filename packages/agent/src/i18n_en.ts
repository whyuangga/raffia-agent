/**
 * English catalog for server messages that reach the screen (see i18n.ts).
 * Key = the Indonesian text exactly as the code produces it; `{name}` matches a dynamic part.
 * Keep keys in sync when you change a message in the code (tests/i18n.test.ts checks the important ones).
 */
export const EN: Record<string, string> = {
  // ----- server.ts -----
  "Token akses tidak valid atau kosong. Isi Access Token (RUNE_AUTH_TOKEN) di Settings.":
    "The access token is invalid or empty. Enter the Access Token (RUNE_AUTH_TOKEN) in Settings.",
  "Provider tidak ditemukan": "Provider not found",
  "Sistem plugin dimatikan di server (RUNE_DISABLE_PLUGINS).": "The plugin system is turned off on the server (RUNE_DISABLE_PLUGINS).",
  "body harus objek { web?, shell?, agent?, voice? }": "body must be an object { web?, shell?, agent?, voice? }",
  "Plugin tidak ditemukan": "Plugin not found",
  "Skill tidak ditemukan": "Skill not found",
  "Tidak ada skill terpasang.": "No skills were installed.",
  "Penjadwal tidak aktif.": "The scheduler is not running.",
  "Model LLM belum dipilih. Ketik/pilih model di composer atau set LLM_MODEL di file .env.":
    "No LLM model selected. Type/pick a model in the composer or set LLM_MODEL in the .env file.",
  "⚠️ Tugas terjadwal gagal: {error}": "⚠️ Scheduled task failed: {error}",

  // ----- agent.ts -----
  "Tool {name} gagal: {error}": "Tool {name} failed: {error}",

  // ----- llm.ts / providers.ts -----
  "API key belum diisi. Tambahkan provider di Settings → Models, atau isi LLM_API_KEY di file .env.":
    "No API key yet. Add a provider in Settings → Models, or set LLM_API_KEY in the .env file.",
  "Nama provider wajib diisi.": "A provider name is required.",
  "Base URL tidak valid (harus http:// atau https://).": "Invalid base URL (must be http:// or https://).",
  "Provider .env hanya bisa diubah lewat file .env.": "The .env provider can only be changed in the .env file.",
  "Provider .env tidak bisa dihapus dari UI.": "The .env provider cannot be deleted from the UI.",
  "Belum ada provider. Tambahkan provider di Settings → Models, atau isi LLM_API_KEY di file .env.":
    "No provider yet. Add a provider in Settings → Models, or set LLM_API_KEY in the .env file.",
  "Provider tidak ditemukan. Pilih ulang model di composer.": "Provider not found. Pick the model again in the composer.",
  'Provider "{name}" sedang nonaktif. Aktifkan di Settings → Models.': 'Provider "{name}" is turned off. Turn it on in Settings → Models.',
  "Base URL tidak valid.": "Invalid base URL.",
  "API key ditolak": "API key rejected",
  "API key ditolak — {detail}": "API key rejected — {detail}",
  "Timeout (12 detik) — endpoint tidak menjawab.": "Timeout (12 seconds) — the endpoint did not answer.",
  "Tidak bisa terhubung: {error}": "Could not connect: {error}",

  // ----- workspace.ts / fs_tools.ts -----
  "File rahasia (.env / key) tidak ditampilkan di UI.": "Secret files (.env / keys) are not shown in the UI.",
  "Path di luar workspace ditolak: {path}": "Path outside the workspace refused: {path}",

  // ----- memory.ts -----
  "Teks ingatan kosong.": "The memory text is empty.",
  "Terlalu panjang (maks {n} karakter). Ringkas jadi satu kalimat.": "Too long (max {n} characters). Shorten it to one sentence.",
  "Tidak disimpan: terlihat seperti password/token/API key. Rahasia tidak boleh masuk ingatan.":
    "Not saved: it looks like a password/token/API key. Secrets must not go into memory.",
  "Ingatan penuh ({n}). Hapus yang sudah tidak relevan dulu.": "Memory is full ({n}). Delete items that are no longer relevant first.",
  "Ingatan {id} tidak ada.": "Memory {id} does not exist.",

  // ----- scheduler.ts -----
  "Waktu harus berformat YYYY-MM-DDTHH:MM (waktu lokal).": "The time must look like YYYY-MM-DDTHH:MM (local time).",
  "Jam harus berformat HH:MM, mis. 07:00.": "The time must look like HH:MM, e.g. 07:00.",
  "Jadwal tidak valid (daily, interval, atau once).": "Invalid schedule (daily, interval, or once).",
  "Terputus: Rune berhenti saat tugas berjalan.": "Interrupted: Rune stopped while the task was running.",
  "Tugas {id} tidak ada.": "Task {id} does not exist.",
  "Maksimal {n} tugas terjadwal.": "At most {n} scheduled tasks.",
  "Isi perintah tugas kosong.": "The task prompt is empty.",
  "Pilih model untuk tugas ini.": "Pick a model for this task.",
  "Waktu itu sudah lewat.": "That time has already passed.",
  "Interval minimal {n} menit.": "The interval must be at least {n} minutes.",
  "Terlewat ({time}) karena Rune tidak menyala.": "Missed ({time}) because Rune was not running.",
  "Dihentikan setelah {n} menit.": "Stopped after {n} minutes.",
  "Isi `time`, `every_minutes`, atau `at`.": "Set `time`, `every_minutes`, or `at`.",
  'Buat tugas otomatis "{name}" ({when}, mode {mode})?': 'Create the automatic task "{name}" ({when}, {mode} mode)?',
  'delete tugas terjadwal "{name}"?': 'Delete the scheduled task "{name}"?',
  'pause tugas terjadwal "{name}"?': 'Pause the scheduled task "{name}"?',
  'resume tugas terjadwal "{name}"?': 'Resume the scheduled task "{name}"?',
  'run tugas terjadwal "{name}"?': 'Run the scheduled task "{name}" now?',

  // ----- update.ts -----
  "Repo harus berformat pemilik/nama, mis. whyuangga/rune-agent.": "The repo must look like owner/name, e.g. whyuangga/rune-agent.",
  "Belum ada rilis di {repo}, atau token tidak punya akses ke repo itu.": "No releases in {repo} yet, or the token has no access to that repo.",
  "{repo} tidak ditemukan. Kalau repo-nya privat, isi GitHub token (read-only) atau login dengan gh auth login.":
    "{repo} not found. If the repo is private, enter a GitHub token (read-only) or log in with gh auth login.",
  "GitHub token tidak valid atau kedaluwarsa.": "The GitHub token is invalid or expired.",
  "Batas permintaan GitHub tercapai; coba lagi nanti.": "GitHub rate limit reached; try again later.",
  "GitHub tidak menjawab (timeout).": "GitHub did not answer (timeout).",

  // ----- shells.ts -----
  "Bawaan sistem": "System default",
  "Custom tanpa path — memakai Auto": "Custom without a path — using Auto",
  "{shell} tidak ditemukan — memakai {fallback}": "{shell} not found — using {fallback}",
  "[tidak merespons dalam {n} detik]": "[no response within {n} seconds]",
  "Tidak ditemukan: {path}": "Not found: {path}",

  // ----- shell.ts (approval prompts) -----
  "Mode {mode}: {reason}. Izinkan sekali untuk perintah ini?\n{command}": "{mode} mode: {reason}. Allow it once for this command?\n{command}",
  "Izinkan agent menjalankan perintah: {command}": "Allow the agent to run this command: {command}",

  // ----- access.ts (why a command needs approval) -----
  "operasi .NET yang mengubah file/sistem ({code})": "a .NET operation that changes files/the system ({code})",
  "`Invoke-Expression` menjalankan teks sebagai kode — tidak bisa diperiksa": "`Invoke-Expression` runs text as code — it cannot be checked",
  "`Start-Process -Verb RunAs` berjalan sebagai administrator": "`Start-Process -Verb RunAs` runs as administrator",
  "{cmd} mungkin mengubah file": "{cmd} may change files",
  "{cmd} mengubah sistem / layanan / registry": "{cmd} changes the system / services / registry",
  "menjalankan {cmd} di folder di luar workspace ({dir})": "runs {cmd} in a folder outside the workspace ({dir})",
  "{cmd} mengubah file di luar workspace ({path})": "{cmd} changes files outside the workspace ({path})",
  "{cmd} mengubah registry": "{cmd} changes the registry",
  "`setx` mengubah environment variable permanen": "`setx` changes environment variables permanently",
  "{cmd} mengubah layanan Windows": "{cmd} changes Windows services",
  "{cmd} mengubah pengguna/layanan/jaringan": "{cmd} changes users/services/networking",
  "`netsh` mengubah konfigurasi jaringan": "`netsh` changes the network configuration",
  "`schtasks` mengubah task terjadwal": "`schtasks` changes scheduled tasks",
  "`icacls` mengubah izin file": "`icacls` changes file permissions",
  "{cmd} mengubah sistem / berjalan dengan hak lain": "{cmd} changes the system / runs with other privileges",
  "`wmic` mengubah sistem": "`wmic` changes the system",
  "`-EncodedCommand` tidak bisa diperiksa": "`-EncodedCommand` cannot be checked",
  "menjalankan script PowerShell {file}": "runs the PowerShell script {file}",
  "menjalankan script PowerShell": "runs a PowerShell script",
  "shell PowerShell interaktif": "an interactive PowerShell shell",
  "shell cmd interaktif": "an interactive cmd shell",
  "folder tidak bisa dipastikan": "folder could not be determined",
  "{path} (path tidak bisa dipastikan)": "{path} (path could not be determined)",
  "{cmd} memasang/mengubah paket sistem": "{cmd} installs/changes system packages",
  "{cmd} global (-g) menulis di luar workspace": "{cmd} global (-g) writes outside the workspace",
  "`yarn global` menulis di luar workspace": "`yarn global` writes outside the workspace",
  "{cmd} di luar virtualenv menulis ke Python sistem/user": "{cmd} outside a virtualenv writes to the system/user Python",
  "{cmd} menulis di luar workspace": "{cmd} writes outside the workspace",
  "`git config --global/--system` mengubah konfigurasi di luar workspace": "`git config --global/--system` changes configuration outside the workspace",
  "menulis ke file lewat redirect ({target})": "writes to a file through a redirect ({target})",
  "menulis di luar workspace lewat redirect ({target})": "writes outside the workspace through a redirect ({target})",
  "shell interaktif {cmd}": "interactive shell {cmd}",
  "menjalankan script {cmd}": "runs the script {cmd}",
  "{cmd} mengubah file dari daftar yang tidak bisa diperiksa": "{cmd} changes files from a list that cannot be checked",
  "perintah bersarang terlalu dalam untuk diperiksa": "the command is nested too deeply to check",
  "perintah tidak bisa diperiksa ({error})": "the command cannot be checked ({error})",
  "redirect {op} tanpa target": "redirect {op} without a target",
  "kutip ' tidak ditutup": "unclosed ' quote",
  'kutip " tidak ditutup': 'unclosed " quote',
  "$( tidak ditutup": "unclosed $(",
  "$(( tidak ditutup": "unclosed $((",
  "backtick tidak ditutup": "unclosed backtick",
  "here-string tidak ditutup": "unclosed here-string",
  "{open} tidak ditutup": "unclosed {open}",

  // ----- skills.ts -----
  "SKILL.md tidak punya frontmatter (--- name/description ---)": "SKILL.md has no frontmatter (--- name/description ---)",
  "frontmatter YAML tidak valid: {error}": "invalid YAML frontmatter: {error}",
  'Nama "{name}" ambigu, pakai id lengkap: {ids}': 'The name "{name}" is ambiguous, use the full id: {ids}',
  "Skill {id} tidak ditemukan": "Skill {id} not found",
  "Skill bawaan tidak punya file tambahan.": "Built-in skills have no extra files.",
  "Path file tidak valid.": "Invalid file path.",
  "File {file} tidak ada di skill {id}.": "File {file} does not exist in skill {id}.",
  "git tidak ditemukan di mesin agent. Install git dulu untuk memasang skill dari GitHub.":
    "git was not found on the agent machine. Install git first to install skills from GitHub.",
  "Repo {repo} tidak ditemukan atau privat.": "Repo {repo} not found or private.",
  'Branch/tag "{ref}" tidak ada di {repo}.': 'Branch/tag "{ref}" does not exist in {repo}.',
  "git fetch gagal:\n{output}": "git fetch failed:\n{output}",
  "git ls-tree gagal:\n{output}": "git ls-tree failed:\n{output}",
  "git checkout gagal:\n{output}": "git checkout failed:\n{output}",
  "Tidak ada description di frontmatter — dipakai paragraf pertama.": "No description in the frontmatter — using the first paragraph.",
  "Lebih dari {n} file — terlalu besar untuk dipasang.": "More than {n} files — too large to install.",
  "Berisi {n} script; hanya dijalankan lewat tool shell sesuai mode akses.": "Contains {n} script(s); they only run through the shell tool according to the access mode.",
  "Tidak ada SKILL.md di {path}.": "No SKILL.md in {path}.",
  "Folder {dir} tidak ada di {repo}.": "Folder {dir} does not exist in {repo}.",
  "tidak ditemukan di sumber": "not found in the source",
  "Skill {names} tidak ditemukan di {source}. Ada: {available}": "Skill {names} not found in {source}. Available: {available}",
  "{source} berisi {n} skill — pilih maksimal {max} (pratinjau dulu).": "{source} contains {n} skills — pick at most {max} (preview first).",
  "SKILL.md tidak terbaca": "SKILL.md could not be read",
  "{id} adalah skill bawaan": "{id} is a built-in skill",
  "id {id} sudah dipakai skill lain{source} — copot dulu": "id {id} is already used by another skill{source} — uninstall it first",
  "Deskripsi wajib — agent memilih skill dari deskripsinya.": "A description is required — the agent picks skills by their description.",
  "Skill {id} sudah ada.": "Skill {id} already exists.",
  "Nama skill wajib (huruf kecil, angka, tanda -).": "A skill name is required (lowercase letters, digits, -).",
  "Skill bawaan tidak bisa diedit. Matikan saja bila tidak dipakai.": "Built-in skills cannot be edited. Just turn it off if you don't use it.",
  "Skill dari GitHub akan tertimpa saat diperbarui — salin jadi skill sendiri dulu.":
    "Skills from GitHub are overwritten when updated — copy it into your own skill first.",
  "SKILL.md terlalu besar.": "SKILL.md is too large.",
  "Frontmatter butuh description.": "The frontmatter needs a description.",
  "Skill ini tidak punya sumber untuk diperbarui (bawaan atau buatan sendiri).": "This skill has no source to update from (built-in or your own).",
  "Gagal memperbarui skill.": "Failed to update the skill.",
  "Skill bawaan tidak bisa dicopot — matikan saja.": "Built-in skills cannot be uninstalled — just turn it off.",
  "Skill dipasang dari GitHub (URL atau owner/repo/path) atau folder lokal, bukan npm.":
    "Skills are installed from GitHub (a URL or owner/repo/path) or a local folder, not npm.",
  "Folder {dir} tidak ada.": "Folder {dir} does not exist.",
  "Lebih dari {n} file — terlalu besar untuk sebuah skill.": "More than {n} files — too large for a skill.",
  "Lebih dari {n} MB — terlalu besar untuk sebuah skill.": "More than {n} MB — too large for a skill.",
  "Aktifkan skill {id}?": "Turn on skill {id}?",
  "Nonaktifkan skill {id}?": "Turn off skill {id}?",
  "Copot skill {id}?": "Uninstall skill {id}?",
  "Pasang {n} skill dari {source}: {ids}?{scripts} Skill = instruksi yang dibaca agent; bisa dimatikan/dicopot di Settings → Skills.":
    "Install {n} skill(s) from {source}: {ids}?{scripts} A skill = instructions the agent reads; you can turn it off/uninstall it in Settings → Skills.",
  " Berisi {n} script (hanya dijalankan lewat shell sesuai mode akses).": " Contains {n} script(s) (they only run through the shell according to the access mode).",

  // ----- plugin_sources.ts / plugins.ts / plugin_tools.ts -----
  "Subfolder repo tidak valid.": "Invalid repo subfolder.",
  "Repo GitHub tidak valid. Contoh: owner/repo atau https://github.com/owner/repo": "Invalid GitHub repo. Example: owner/repo or https://github.com/owner/repo",
  "Branch/tag/commit tidak valid.": "Invalid branch/tag/commit.",
  "Isi nama paket, repo GitHub, atau path folder plugin.": "Enter a package name, a GitHub repo, or a plugin folder path.",
  "Terlalu panjang.": "Too long.",
  "Tidak dikenali. Contoh: dsh-hello-tool, @scope/nama@1.2.0, owner/repo, https://github.com/owner/repo, atau /path/ke/plugin":
    "Not recognized. Examples: dsh-hello-tool, @scope/name@1.2.0, owner/repo, https://github.com/owner/repo, or /path/to/plugin",
  "Versi paket tidak valid.": "Invalid package version.",
  "Nama paket npm tidak valid. Contoh: dsh-hello-tool atau @scope/nama@1.2.0": "Invalid npm package name. Example: dsh-hello-tool or @scope/name@1.2.0",
  "npm tidak ditemukan di PC ini. Pasang Node.js (https://nodejs.org) lalu buka ulang Rune agar bisa menambah plugin dari npm/GitHub. Plugin bawaan tetap jalan.":
    "npm was not found on this PC. Install Node.js (https://nodejs.org) and reopen Rune to add plugins from npm/GitHub. Built-in plugins keep working.",
  "npm install gagal:\n{output}": "npm install failed:\n{output}",
  "Paket tidak ditemukan di folder plugin. Coba pasang ulang.": "The package was not found in the plugin folder. Try reinstalling it.",
  "Bukan bundle DSH (package.json tidak punya dsh.bundle.patch yang memasang plugin).":
    "Not a DSH bundle (package.json has no dsh.bundle.patch that installs a plugin).",
  "{name}: tidak mengekspor apply()/plugin": "{name}: does not export apply()/plugin",
  "{name}: konfigurasi tidak valid — {error}": "{name}: invalid configuration — {error}",
  "{name} sedang diproses, tunggu sebentar.": "{name} is being processed, please wait.",
  "{name} bukan plugin DSH (tidak ada dsh.bundle.patch di package.json).": "{name} is not a DSH plugin (no dsh.bundle.patch in package.json).",
  "git tidak ditemukan di mesin agent. Install git dulu untuk memasang plugin dari GitHub.":
    "git was not found on the agent machine. Install git first to install plugins from GitHub.",
  "Repo ini tidak menyertakan file hasil build (mis. lib/) dan tidak punya script build. Coba pasang dari npm atau rilis/tag lain.":
    "This repo has no build output (e.g. lib/) and no build script. Try installing from npm or another release/tag.",
  "Gagal memasang dependency untuk build:\n{output}": "Failed to install dependencies for the build:\n{output}",
  "Build gagal:\n{output}": "Build failed:\n{output}",
  "Build selesai tapi file entry plugin tetap tidak ada.": "The build finished but the plugin entry file is still missing.",
  "Gagal memasang dependency plugin:\n{output}": "Failed to install plugin dependencies:\n{output}",
  "Tidak ada package.json di {dir}.": "No package.json in {dir}.",
  "Tidak ada package.json di root repo. Kalau plugin ada di subfolder, tulis owner/repo/path/ke/plugin.":
    "No package.json at the repo root. If the plugin is in a subfolder, write owner/repo/path/to/plugin.",
  "Repo ini monorepo. Pilih salah satu plugin di dalamnya:\n{list}": "This repo is a monorepo. Pick one of the plugins inside it:\n{list}",
  'package.json repo tidak punya "name".': 'The repo\'s package.json has no "name".',
  "Folder tidak ditemukan di mesin agent: {dir}": "Folder not found on the agent machine: {dir}",
  "Tidak ada package.json di {dir}": "No package.json in {dir}",
  'package.json tidak punya "name".': 'package.json has no "name".',
  "File entry ({entry}) belum ada. Build dulu di folder itu (mis. npm run build), lalu pasang lagi.":
    "The entry file ({entry}) does not exist yet. Build it in that folder first (e.g. npm run build), then install again.",
  "Folder plugin tidak boleh berada di dalam folder plugin Rune.": "The plugin folder must not be inside Rune's plugin folder.",
  "package.json hilang setelah update.": "package.json disappeared after the update.",
  "Plugin bawaan Rune tidak bisa dicopot. Matikan saja lewat toggle.": "Rune's built-in plugins cannot be uninstalled. Just turn it off with the toggle.",
  "Registry npm tidak menjawab (timeout).": "The npm registry did not answer (timeout).",
  "Gagal mencari plugin: {error}": "Failed to search plugins: {error}",
  "Batas pencarian GitHub tercapai (10×/menit tanpa token). Tunggu sebentar, atau set GITHUB_TOKEN di .env server.":
    "GitHub search limit reached (10×/minute without a token). Wait a moment, or set GITHUB_TOKEN in the server's .env.",
  "Gagal mencari di GitHub: {error}": "Failed to search GitHub: {error}",
  "Pasang plugin {spec}? Plugin adalah kode yang langsung jalan dengan akses penuh di mesin ini (npm/git install, lalu dimuat ke Rune).":
    "Install plugin {spec}? A plugin is code that runs right away with full access on this machine (npm/git install, then loaded into Rune).",
  "Aktifkan plugin {name}?": "Turn on plugin {name}?",
  "Nonaktifkan plugin {name}?": "Turn off plugin {name}?",
  "Perbarui plugin {name}?": "Update plugin {name}?",
  "Muat ulang plugin {name}?": "Reload plugin {name}?",
  "Copot plugin {name}?": "Uninstall plugin {name}?",

  // ----- web_search.ts -----
  "DuckDuckGo membatasi permintaan (captcha/rate limit). Coba lagi sebentar lagi atau pakai provider lain.":
    "DuckDuckGo is limiting requests (captcha/rate limit). Try again shortly or use another provider.",
  "API key Brave belum diisi.": "No Brave API key yet.",
  "API key Brave ditolak.": "The Brave API key was rejected.",
  "Kuota Brave habis / rate limit.": "Brave quota used up / rate limit.",
  "API key Tavily belum diisi.": "No Tavily API key yet.",
  "API key Tavily ditolak.": "The Tavily API key was rejected.",
  "Kuota Tavily habis / rate limit.": "Tavily quota used up / rate limit.",
  "URL SearXNG belum diisi.": "No SearXNG URL yet.",
  "SearXNG menolak format=json — aktifkan `json` di search.formats (settings.yml).":
    "SearXNG refused format=json — enable `json` in search.formats (settings.yml).",
  "Parallel (gratis) sedang membatasi permintaan. Isi API key untuk batas lebih tinggi.":
    "Parallel (free) is limiting requests. Add an API key for higher limits.",
  "Parallel MCP: initialize gagal": "Parallel MCP: initialize failed",
  "Parallel MCP menolak akses (HTTP {status}).": "Parallel MCP refused access (HTTP {status}).",
  "Parallel tidak mengirim hasil.": "Parallel sent no results.",
  "Parallel MCP tidak bisa dihubungi (HTTP 400/404).": "Parallel MCP could not be reached (HTTP 400/404).",
  "API key Parallel ditolak.": "The Parallel API key was rejected.",
  "Kredit Parallel API habis.": "Parallel API credit used up.",
  "tidak bisa terhubung": "could not connect",
  "tidak bisa terhubung ({code})": "could not connect ({code})",
  // added with the tool-output pass
  'Bukan plugin DSH: package.json perlu "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }.':
    'Not a DSH plugin: package.json needs "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }.',
  "{file} bukan file.": "{file} is not a file.",
  "Path adalah direktori": "The path is a directory",
  "Parallel tidak bisa membaca halaman ({detail}).": "Parallel could not read the page ({detail}).",
  "Parallel tidak mengembalikan isi halaman.": "Parallel returned no page content.",
  // ----- transcribe.ts (voice input) -----
  "API key Groq belum diisi. Isi di Settings → Plugins → Input suara.": "No Groq API key yet. Add it in Settings → Plugins → Voice input.",
  "Rekaman kosong.": "The recording is empty.",
  "Rekaman terlalu besar (maks 25 MB).": "The recording is too large (max 25 MB).",
  "Groq tidak menjawab (timeout).": "Groq did not answer (timeout).",
  "Tidak bisa terhubung ke Groq.": "Could not connect to Groq.",
  "API key Groq ditolak.": "The Groq API key was rejected.",
  "Batas pemakaian Groq tercapai. Coba lagi dalam {after} detik.": "Groq usage limit reached. Try again in {after} seconds.",
  "Batas pemakaian Groq tercapai. Coba lagi sebentar lagi.": "Groq usage limit reached. Try again shortly.",
  "Groq gagal (HTTP {status}): {msg}": "Groq failed (HTTP {status}): {msg}",
  "Groq gagal (HTTP {status}).": "Groq failed (HTTP {status}).",
  "Upload rekaman gagal.": "The recording upload failed.",
};
