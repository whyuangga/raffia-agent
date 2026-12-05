/**
 * Result files of a chat turn: how the right panel shows a file, which one opens automatically,
 * and the "Open result files automatically" setting (Settings → General; stored per browser, kept in backups).
 */
import { useSyncExternalStore } from "react";

export type FileKind = "html" | "markdown" | "image" | "pdf" | "office" | "media" | "text" | "other";

const EXT_KIND: Record<string, FileKind> = {
  html: "html",
  htm: "html",
  md: "markdown",
  markdown: "markdown",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  svg: "image",
  bmp: "image",
  ico: "image",
  pdf: "pdf",
  xlsx: "office",
  xls: "office",
  xlsm: "office",
  ods: "office",
  docx: "office",
  doc: "office",
  odt: "office",
  rtf: "office",
  pptx: "office",
  ppt: "office",
  odp: "office",
  mp3: "media",
  wav: "media",
  ogg: "media",
  m4a: "media",
  mp4: "media",
  webm: "media",
  mov: "media",
  zip: "other",
  rar: "other",
  "7z": "other",
  gz: "other",
  tar: "other",
  exe: "other",
  msi: "other",
  dll: "other",
  bin: "other",
  apk: "other",
  woff: "other",
  woff2: "other",
  ttf: "other",
  otf: "other",
  sqlite: "other",
  db: "other",
};

export function extOf(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

/** How the right panel shows a file (anything unknown is treated as text). */
export function fileKind(path: string): FileKind {
  return EXT_KIND[extOf(path)] ?? "text";
}

/** Code and data files: shown, but a result the user reads (a page, a document, a picture) is opened first. */
const CODE_EXT = new Set([
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "css", "scss", "py", "rb", "go", "rs", "java", "kt", "c", "h", "cpp", "cs", "php",
  "sh", "ps1", "bat", "json", "yaml", "yml", "toml", "ini", "lock", "map", "xml", "sql", "log",
]);

function rank(path: string): number {
  const kind = fileKind(path);
  if (kind === "html") return 0;
  if (kind === "office" || kind === "pdf" || kind === "markdown") return 1;
  if (kind === "image" || kind === "media") return 2;
  if (kind === "text" && !CODE_EXT.has(extOf(path))) return 2; // .txt, .csv, …
  if (kind === "text") return 3;
  return 4;
}

/**
 * The result file the panel opens by itself: a web page first, then documents, pictures, other text, code.
 * Among equals the newest wins (`files` is newest first). Pages under a folder's index.html beat other pages.
 */
export function pickResultFile(files: string[]): string | null {
  let best: string | null = null;
  let bestRank = Infinity;
  for (const f of files) {
    let r = rank(f);
    if (r === 0 && baseName(f).toLowerCase() === "index.html") r = -1;
    if (r < bestRank) {
      best = f;
      bestRank = r;
    }
  }
  return best;
}

/** Programs and scripts are never started from the panel (same list as the desktop app's main process). */
const NO_OPEN_EXT =
  /\.(exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|mjs|cjs|wsf|wsh|hta|msi|msp|scr|pif|cpl|lnk|reg|jar|sh|bash|zsh|command|appimage|desktop|run|bin|py|pyw|rb|pl|php|app|deb|rpm|apk|dll|so|dylib|url|scf|inf|chm|msc|ws|vb|vbscript|application|appref-ms|gadget|xll|iqy|slk|settingcontent-ms|library-ms|search-ms|diagcab|psd1|ps1xml|mst|sys|drv|ocx|cab|pyz|pyc)$/i;

export function canOpenExternally(path: string): boolean {
  return !NO_OPEN_EXT.test(path);
}

// ---------- Setting: open result files automatically (default on) ----------

const KEY = "raffia.autoOpen";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

let enabled = read();

export function autoOpenEnabled(): boolean {
  return enabled;
}

export function setAutoOpen(next: boolean): void {
  enabled = next;
  try {
    if (next) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "off");
  } catch {
    /* storage blocked: applies for this session */
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useAutoOpen(): boolean {
  return useSyncExternalStore(subscribe, autoOpenEnabled, autoOpenEnabled);
}

/**
 * A full folder path as the server will accept it: `~`, `/…`, `C:\…`, `\\server\share`. The server checks it
 * again (and creates the folder); this only catches typos before saving.
 */
export function looksLikeFolder(v: string): boolean {
  const s = v.trim().replace(/^["']+|["']+$/g, "").trim();
  return /^(~([\\/]|$)|\/|[a-zA-Z]:[\\/]|\\\\[^\\]+\\)/.test(s);
}
