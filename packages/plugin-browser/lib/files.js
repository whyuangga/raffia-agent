/**
 * Files in and out of the browser:
 * - downloads land in the work folder (`<workspace>/downloads`), duplicate names get " (1)", " (2)", …;
 * - uploads may only come from the work folder: no file://, no "../" escapes, no symlinks.
 */
import { lstat, mkdir, realpath, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
export const DOWNLOAD_SUBDIR = "downloads";
export const MAX_UPLOAD_FILES = 10;
/** A safe single file name: no folders, no characters Windows refuses, not empty. */
export function safeFileName(raw, fallback = "unduhan") {
    let s = path.basename(String(raw ?? "").replace(/\\/g, "/"));
    s = s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/^\.+/, "").trim();
    if (s.length > 150) {
        const ext = path.extname(s).slice(0, 12);
        s = s.slice(0, 150 - ext.length) + ext;
    }
    // Windows refuses CON, PRN, AUX, NUL, COM1…, LPT1… (with any extension) and names ending in a dot or space
    s = s.replace(/[. ]+$/, "");
    if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(s))
        s = `_${s}`;
    return s || fallback;
}
/** `name.ext`, or `name (1).ext`, `name (2).ext`, … when taken (on disk or in `taken`). */
export function uniquePath(dir, name, taken = new Set(), exists = existsSync) {
    const ext = path.extname(name);
    const base = name.slice(0, name.length - ext.length) || "unduhan";
    for (let i = 0; i < 10_000; i++) {
        const candidate = path.join(dir, i === 0 ? `${base}${ext}` : `${base} (${i})${ext}`);
        if (!taken.has(candidate) && !exists(candidate))
            return candidate;
    }
    return path.join(dir, `${base}-${Date.now()}${ext}`);
}
/**
 * A download folder chosen in the settings: `~` / `~/…` is the home folder; anything that is not an absolute path
 * (after that) is ignored, so a typo never lands files in some relative place.
 */
export function folderSetting(raw, home) {
    if (typeof raw !== "string")
        return "";
    let v = raw.trim().replace(/^["']+|["']+$/g, "").trim();
    if (!v || v.includes("\0"))
        return "";
    if (v === "~" || v.startsWith("~/") || v.startsWith("~\\"))
        v = path.join(home, v.slice(1));
    if (!path.isAbsolute(v))
        return "";
    // "C:" alone or "\\server" alone are not folders a file can be written to
    if (/^[a-zA-Z]:$/.test(v) || /^[\\/]{2}[^\\/]+[\\/]?$/.test(v))
        return "";
    return path.resolve(v);
}
export async function ensureDir(dir) {
    await mkdir(dir, { recursive: true });
    return dir;
}
/** Extension for a MIME type when the URL / headers give no file name. */
export function extForMime(mime) {
    const m = mime.split(";")[0].trim().toLowerCase();
    const map = {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/webp": ".webp",
        "image/gif": ".gif",
        "image/svg+xml": ".svg",
        "image/avif": ".avif",
        "application/pdf": ".pdf",
        "text/csv": ".csv",
        "text/plain": ".txt",
        "text/html": ".html",
        "application/json": ".json",
        "application/zip": ".zip",
        "video/mp4": ".mp4",
        "video/webm": ".webm",
        "audio/mpeg": ".mp3",
        "audio/wav": ".wav",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    };
    return map[m] ?? "";
}
/** File name from a Content-Disposition header, if any. */
export function nameFromDisposition(header) {
    if (!header)
        return "";
    const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header);
    if (star) {
        try {
            return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ""));
        }
        catch {
            /* fall through */
        }
    }
    const plain = /filename\s*=\s*("?)([^";]+)\1/i.exec(header);
    return plain ? plain[2].trim() : "";
}
/** Last path segment of a URL ("" for blob:, data: and bare hosts). */
export function nameFromUrl(url) {
    try {
        const u = new URL(url);
        if (u.protocol !== "http:" && u.protocol !== "https:")
            return "";
        const seg = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() ?? "");
        return /\.[a-z0-9]{1,8}$/i.test(seg) ? seg : "";
    }
    catch {
        return "";
    }
}
const isInside = (root, p) => {
    const rel = path.relative(root, p);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};
/**
 * Check the files the agent wants to upload and return their absolute paths. Throws with a short reason
 * (in Indonesian, for the model) when a path leaves the allowed folders, is a symlink, or is not a file.
 */
export async function resolveUploads(files, roots) {
    const list = (Array.isArray(files) ? files : typeof files === "string" ? [files] : []).map((f) => String(f ?? "").trim()).filter(Boolean);
    if (!list.length)
        throw new Error("Parameter files wajib diisi: path file di folder kerja, mis. [\"downloads/foto.png\"].");
    if (list.length > MAX_UPLOAD_FILES)
        throw new Error(`Maksimal ${MAX_UPLOAD_FILES} file sekali unggah.`);
    const realRoots = [];
    for (const r of roots) {
        if (!r)
            continue;
        try {
            realRoots.push(await realpath(r));
        }
        catch {
            /* missing root: skip */
        }
    }
    if (!realRoots.length)
        throw new Error("Folder kerja tidak diketahui; unggah file hanya boleh dari folder kerja.");
    const out = [];
    for (const f of list) {
        if (/^file:/i.test(f))
            throw new Error(`Pakai path biasa, bukan file:// (${f}).`);
        const abs = path.isAbsolute(f) ? path.resolve(f) : path.resolve(realRoots[0], f);
        if (!realRoots.some((r) => isInside(r, abs)))
            throw new Error(`File di luar folder kerja tidak boleh diunggah: ${f}. Salin dulu ke folder kerja (kalau mode akses mengizinkan), lalu unggah salinannya.`);
        let st;
        try {
            st = await lstat(abs);
        }
        catch {
            throw new Error(`File tidak ditemukan: ${f}`);
        }
        if (st.isSymbolicLink())
            throw new Error(`Symlink tidak boleh diunggah: ${f}`);
        const real = await realpath(abs);
        if (!realRoots.some((r) => isInside(r, real)))
            throw new Error(`File di luar folder kerja tidak boleh diunggah: ${f}. Salin dulu ke folder kerja (kalau mode akses mengizinkan), lalu unggah salinannya.`);
        if (!(await stat(real)).isFile())
            throw new Error(`Bukan file: ${f}`);
        out.push(real);
    }
    return out;
}
/** "downloads/foto.png" when inside the workspace, else the absolute path. */
export function displayPath(file, workspace) {
    if (workspace && isInside(workspace, file))
        return path.relative(workspace, file).split(path.sep).join("/");
    return file;
}
