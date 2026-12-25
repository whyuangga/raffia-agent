/**
 * Kanvas stage 6a: sticky notes (Catatan tempel) and Pen strokes drawn over a page, and moodboards (a special
 * sheet with pictures, colour swatches, labels and notes). Everything of a project is kept in
 * desain/<project>/.kanvas/catatan.json (a dot folder: the AI never writes there); moodboard pictures go to
 * desain/<project>/moodboard/ so the AI can use them. The AI sees a moodboard through the moodboard_view tool
 * (Desain mode): notes, colours and the pictures themselves for models that see images.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { findBrowser } from "@raffia/dsh-browser";
import {
  KANVAS_DIR,
  KANVAS_NOTE_COLORS,
  type KanvasMoodItem,
  type KanvasMoodboard,
  type KanvasNote,
  type KanvasNoteColor,
  type KanvasNotes,
  type KanvasProjectStyle,
  type KanvasSheet,
  type KanvasStroke,
  type ToolResult,
  type UiLang,
} from "@raffia/shared";
import { pick } from "./i18n.js";
import { designWritable } from "./kanvas.js";
import { cleanProjectStyle, parseColor, toHex, withProjectStyle } from "./kanvas_motion.js";
import { assetName, slugify } from "./kanvas_parts.js";
import { LIB_DIR } from "./kanvas_lib.js";
import { getSettings } from "./settings.js";
import { isPrivateHost } from "./web_fetch.js";
import { decodeEntities, hostBlocked } from "./web_search.js";

export const NOTES_FILE = ".kanvas/catatan.json";
export const STYLE_FILE = ".kanvas/gaya.json";
export const MOODBOARD_DIR = "moodboard";
export const MOODBOARD_TOOL = "moodboard_view";

const MAX_NOTES = 300;
const MAX_STROKES = 300;
const MAX_POINTS = 2000;
const MAX_ITEMS = 200;
const MAX_MOODBOARDS = 20;
const MAX_TEXT = 2000;
const MAX_COORD = 200_000;
const MAX_FILE = 1_900_000;

export class NotesError extends Error {
  constructor(public code: "project" | "image" | "moodboard" | "big" | "url" | "blocked" | "fetch") {
    super(code);
  }
}

const num = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n * 10) / 10)) : d;
};
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const id = (v: unknown) => (typeof v === "string" && /^[\w-]{1,40}$/.test(v) ? v : randomUUID().slice(0, 12));
const list = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max) : []);
const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const HEX = /^#[0-9a-f]{6}$/i;

function cleanNote(v: unknown): KanvasNote {
  const o = obj(v);
  return {
    id: id(o.id),
    x: num(o.x, -MAX_COORD, MAX_COORD, 0),
    y: num(o.y, -MAX_COORD, MAX_COORD, 0),
    w: num(o.w, 80, 2000, 220),
    h: num(o.h, 60, 2000, 160),
    text: str(o.text, MAX_TEXT),
    color: (KANVAS_NOTE_COLORS as readonly unknown[]).includes(o.color) ? (o.color as KanvasNoteColor) : "yellow",
  };
}

function cleanStroke(v: unknown): KanvasStroke | null {
  const o = obj(v);
  const pts = list(o.points, MAX_POINTS * 2).map((n) => num(n, -MAX_COORD, MAX_COORD, 0));
  if (pts.length < 4) return null;
  if (pts.length % 2) pts.pop();
  return { id: id(o.id), points: pts, color: typeof o.color === "string" && HEX.test(o.color) ? o.color : "#e5484d", width: num(o.width, 1, 40, 4) };
}

function cleanItem(v: unknown, slug: string): KanvasMoodItem | null {
  const o = obj(v);
  const kind = o.kind === "image" || o.kind === "color" || o.kind === "text" ? o.kind : null;
  if (!kind) return null;
  const item: KanvasMoodItem = {
    id: id(o.id),
    kind,
    x: num(o.x, -MAX_COORD, MAX_COORD, 0),
    y: num(o.y, -MAX_COORD, MAX_COORD, 0),
    w: num(o.w, 24, 4000, 240),
    h: num(o.h, 24, 4000, 240),
  };
  if (kind === "image") {
    // Only pictures saved in this project's moodboard folder
    const src = str(o.src, 300);
    const prefix = `${KANVAS_DIR}/${slug}/${MOODBOARD_DIR}/`;
    if (!src.startsWith(prefix) || src.slice(prefix.length).includes("/") || src.includes("..")) return null;
    item.src = src;
  }
  if (kind === "color") item.color = typeof o.color === "string" && HEX.test(o.color) ? o.color.toLowerCase() : "#888888";
  const text = str(o.text, MAX_TEXT);
  if (text || kind === "text") item.text = text;
  return item;
}

export function cleanSheet(v: unknown, slug: string, mood: boolean): KanvasSheet {
  const o = obj(v);
  const sheet: KanvasSheet = {
    notes: list(o.notes, MAX_NOTES).map(cleanNote),
    strokes: list(o.strokes, MAX_STROKES)
      .map(cleanStroke)
      .filter((s): s is KanvasStroke => s !== null),
  };
  if (mood) sheet.items = list(o.items, MAX_ITEMS).map((i) => cleanItem(i, slug)).filter((i): i is KanvasMoodItem => i !== null);
  return sheet;
}

/** Checks everything sent by the app (sizes, counts, colours, picture paths) */
export function cleanNotes(v: unknown, slug: string): KanvasNotes {
  const o = obj(v);
  const pages: Record<string, KanvasSheet> = {};
  for (const [k, sheet] of Object.entries(obj(o.pages)).slice(0, 200)) {
    if (!/^[^/\\]{1,120}\.html?$/i.test(k)) continue;
    const s = cleanSheet(sheet, slug, false);
    if (s.notes.length || s.strokes.length) pages[k] = s;
  }
  const seen = new Set<string>();
  const moodboards: KanvasMoodboard[] = [];
  for (const m of list(o.moodboards, MAX_MOODBOARDS)) {
    const mo = obj(m);
    const mid = id(mo.id);
    if (seen.has(mid)) continue;
    seen.add(mid);
    moodboards.push({ id: mid, name: str(mo.name, 60).replace(/\s+/g, " ").trim() || "Moodboard", sheet: cleanSheet(mo.sheet, slug, true) });
  }
  return { pages, moodboards };
}

const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

async function projectDir(root: string, slug: string): Promise<string> {
  if (!SLUG.test(slug) || slug === LIB_DIR || !(await designWritable(root, `${KANVAS_DIR}/${slug}/kanvas.json`))) throw new NotesError("project");
  const dir = path.join(root, KANVAS_DIR, slug);
  const st = await stat(dir).catch(() => null);
  if (!st?.isDirectory()) throw new NotesError("project");
  return dir;
}

export async function readNotes(root: string, slug: string): Promise<KanvasNotes> {
  const dir = await projectDir(root, slug);
  try {
    const raw = await readFile(path.join(dir, NOTES_FILE));
    if (raw.length > MAX_FILE) return { pages: {}, moodboards: [] };
    return cleanNotes(JSON.parse(raw.toString("utf8")), slug);
  } catch {
    return { pages: {}, moodboards: [] };
  }
}

/** Moodboards of a project for the project list (no error when there is no file) */
export async function moodboardNames(projectAbs: string, slug: string): Promise<{ id: string; name: string }[]> {
  try {
    const raw = await readFile(path.join(projectAbs, NOTES_FILE));
    if (raw.length > MAX_FILE) return [];
    return cleanNotes(JSON.parse(raw.toString("utf8")), slug).moodboards.map((m) => ({ id: m.id, name: m.name }));
  } catch {
    return [];
  }
}

export async function writeNotes(root: string, slug: string, data: unknown): Promise<KanvasNotes> {
  const dir = await projectDir(root, slug);
  const clean = cleanNotes(data, slug);
  const text = JSON.stringify(clean);
  if (text.length > MAX_FILE) throw new NotesError("big");
  await mkdir(path.join(dir, ".kanvas"), { recursive: true });
  // Written to a temporary file first, so a crash never leaves half a file
  const file = path.join(dir, NOTES_FILE);
  await writeFile(`${file}.tmp`, text, "utf8");
  await rename(`${file}.tmp`, file);
  return clean;
}

/** A new moodboard (in a new project when `projectName` is given) */
export async function addMoodboard(root: string, o: { project?: string; projectName?: string; name: string; lang?: UiLang }): Promise<{ slug: string; id: string }> {
  let slug = o.project ?? "";
  if (o.projectName !== undefined) {
    const pname = o.projectName.replace(/\s+/g, " ").trim().slice(0, 80);
    const stem = slugify(pname, "moodboard");
    slug = stem;
    const base = path.join(root, KANVAS_DIR);
    for (let i = 2; (await stat(path.join(base, slug)).catch(() => null)) || slug === LIB_DIR; i++) slug = `${stem}-${i}`;
    await mkdir(path.join(base, slug), { recursive: true });
    await writeFile(path.join(base, slug, "kanvas.json"), JSON.stringify({ name: pname || slug, kind: "web", tech: "html", pages: [] }, null, 2) + "\n", "utf8");
  }
  const notes = await readNotes(root, slug);
  if (notes.moodboards.length >= MAX_MOODBOARDS) throw new NotesError("moodboard");
  const mid = randomUUID().slice(0, 12);
  const name = o.name.replace(/\s+/g, " ").trim().slice(0, 60) || pick(o.lang, `Moodboard ${notes.moodboards.length + 1}`, `Moodboard ${notes.moodboards.length + 1}`);
  notes.moodboards.push({ id: mid, name, sheet: { notes: [], strokes: [], items: [] } });
  await writeNotes(root, slug, notes);
  return { slug, id: mid };
}

/** Picture type from its first bytes (null = not a supported picture) */
export function imageExt(data: Buffer): "png" | "jpg" | "gif" | "webp" | "avif" | null {
  const head = data.subarray(0, 16);
  if (head[0] === 0x89 && head.toString("latin1", 1, 4) === "PNG") return "png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpg";
  if (head.toString("latin1", 0, 4) === "GIF8") return "gif";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (head.toString("latin1", 4, 12) === "ftypavif") return "avif";
  return null;
}

/** Saves a moodboard picture; returns its workspace path */
export async function saveMoodImage(root: string, slug: string, data: Buffer, original: string): Promise<string> {
  const dir = await projectDir(root, slug);
  const ext = imageExt(data);
  if (!ext) throw new NotesError("image");
  const out = path.join(dir, MOODBOARD_DIR);
  await mkdir(out, { recursive: true });
  const name = await assetName(out, original, ext);
  const rel = `${KANVAS_DIR}/${slug}/${MOODBOARD_DIR}/${name}`;
  if (!(await designWritable(root, rel))) throw new NotesError("project");
  await writeFile(path.join(out, name), data);
  return rel;
}

// ---------------------------------------------------------------- moodboard_view (Desain mode tool)

export const MOODBOARD_SCHEMA = {
  type: "function" as const,
  function: {
    name: MOODBOARD_TOOL,
    description:
      "Kanvas: look at a moodboard the user collected (reference pictures, colour swatches, labels and sticky notes). " +
      "Use it when the user asks to design from a moodboard; follow its mood, colours and notes.",
    parameters: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project folder under desain/, e.g. kopi-senja" },
        name: { type: "string", description: "Moodboard name (default: the first one)" },
      },
      required: ["project"],
    },
  },
};

const MAX_TOOL_IMAGES = 8;
const MAX_TOOL_IMAGE_BYTES = 3 * 1024 * 1024;
const IMAGE_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif" };

export async function moodboardTool(args: Record<string, unknown>, root: string, vision: boolean, lang?: UiLang): Promise<ToolResult> {
  const slug = String(args.project ?? "").trim().replace(/^desain\//, "").replace(/\/.*$/, "");
  let notes: KanvasNotes;
  try {
    notes = await readNotes(root, slug);
  } catch {
    return { output: pick(lang, `Proyek tidak ditemukan: ${slug || "(kosong)"}`, `Project not found: ${slug || "(empty)"}`) };
  }
  const want = String(args.name ?? "").trim().toLowerCase();
  const mb = notes.moodboards.find((m) => m.name.toLowerCase() === want) ?? (want ? undefined : notes.moodboards[0]);
  if (!mb) {
    const names = notes.moodboards.map((m) => m.name).join(", ");
    return { output: pick(lang, `Moodboard tidak ditemukan. Yang ada: ${names || "(belum ada)"}`, `Moodboard not found. Available: ${names || "(none yet)"}`) };
  }
  const items = [...(mb.sheet.items ?? [])].sort((a, b) => a.y - b.y || a.x - b.x);
  const pics = items.filter((i) => i.kind === "image" && i.src);
  const colors = items.filter((i) => i.kind === "color");
  const labels = items.filter((i) => i.kind === "text" && i.text?.trim());
  const notesText = [...mb.sheet.notes].sort((a, b) => a.y - b.y || a.x - b.x).filter((n) => n.text.trim());
  const images: { data: string; mimeType: string }[] = [];
  const picLines: string[] = [];
  for (const [i, p] of pics.entries()) {
    let shown = false;
    if (vision && images.length < MAX_TOOL_IMAGES) {
      try {
        const data = await readFile(path.join(root, p.src!));
        const ext = imageExt(data);
        if (ext && ext !== "avif" && data.length <= MAX_TOOL_IMAGE_BYTES) {
          images.push({ data: data.toString("base64"), mimeType: IMAGE_MIME[ext]! });
          shown = true;
        }
      } catch {
        // a missing picture is only listed
      }
    }
    picLines.push(`${i + 1}. ${p.src}${p.text ? ` — ${p.text}` : ""}${shown ? "" : vision ? pick(lang, " (tidak dilampirkan)", " (not attached)") : ""}`);
  }
  const strokes = mb.sheet.strokes.length;
  const out = [
    pick(lang, `Moodboard "${mb.name}" (proyek ${slug})`, `Moodboard "${mb.name}" (project ${slug})`),
    `${pick(lang, "Gambar", "Pictures")} (${pics.length}):${picLines.length ? `\n${picLines.join("\n")}` : " -"}`,
    `${pick(lang, "Warna", "Colours")}: ${colors.map((c) => `${c.color}${c.text ? ` (${c.text})` : ""}`).join(", ") || "-"}`,
    `${pick(lang, "Label", "Labels")}: ${labels.map((l) => `"${l.text!.trim()}"`).join(", ") || "-"}`,
    `${pick(lang, "Catatan tempel", "Sticky notes")}:${notesText.length ? `\n${notesText.map((n) => `- ${n.text.trim()}`).join("\n")}` : " -"}`,
    strokes ? pick(lang, `(${strokes} coretan pena di moodboard)`, `(${strokes} pen strokes on the moodboard)`) : "",
    vision && images.length ? pick(lang, `${images.length} gambar dilampirkan sesuai urutan di atas.`, `${images.length} pictures attached in the order above.`) : !vision && pics.length ? pick(lang, "Model ini tidak bisa melihat gambar: pakai nama file, warna, dan catatannya.", "This model cannot see images: use the file names, colours and notes.") : "",
  ]
    .filter(Boolean)
    .join("\n");
  return { output: out, ...(images.length ? { images } : {}) };
}

// ---------------------------------------------------------------- project-wide style (Gaya Proyek)

export async function projectStyleOnDisk(projectAbs: string): Promise<KanvasProjectStyle | undefined> {
  try {
    const raw = await readFile(path.join(projectAbs, STYLE_FILE), "utf8");
    const clean = cleanProjectStyle(JSON.parse(raw));
    return Object.keys(clean).length ? clean : undefined;
  } catch {
    return undefined;
  }
}

export async function readProjectStyle(root: string, slug: string): Promise<KanvasProjectStyle> {
  const dir = await projectDir(root, slug);
  return (await projectStyleOnDisk(dir)) ?? {};
}

async function projectBoardFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const top = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of top) {
    if (e.name.startsWith(".") || e.name === "node_modules" || e.name === LIB_DIR || e.name === MOODBOARD_DIR) continue;
    const abs = path.join(dir, e.name);
    if (e.isFile() && /\.html?$/i.test(e.name)) out.push(abs);
    else if (e.isDirectory()) {
      const sub = await readdir(abs, { withFileTypes: true }).catch(() => []);
      for (const s of sub) if (s.isFile() && /\.html?$/i.test(s.name)) out.push(path.join(abs, s.name));
    }
  }
  return out;
}

export async function applyProjectStyle(
  root: string,
  slug: string,
  rawStyle: unknown
): Promise<{ style: KanvasProjectStyle; updatedBoards: number }> {
  const dir = await projectDir(root, slug);
  const style = cleanProjectStyle(rawStyle);
  await mkdir(path.join(dir, ".kanvas"), { recursive: true });
  const file = path.join(dir, STYLE_FILE);
  await writeFile(`${file}.tmp`, JSON.stringify(style, null, 2) + "\n", "utf8");
  await rename(`${file}.tmp`, file);
  const boards = await projectBoardFiles(dir);
  let updatedBoards = 0;
  for (const board of boards) {
    const cur = await readFile(board, "utf8").catch(() => null);
    if (cur === null || cur.length > 4 * 1024 * 1024) continue;
    const next = withProjectStyle(cur, style);
    if (next !== cur) {
      await writeFile(board, next, "utf8");
      updatedBoards++;
    }
  }
  return { style, updatedBoards };
}

// ---------------------------------------------------------------- website reference capture (Moodboard)

const GENERIC_FONTS = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "-apple-system",
  "blinkmacsystemfont",
  "segoe ui",
  "arial",
  "helvetica",
  "inherit",
  "initial",
  "unset",
]);

export function extractReferenceFromHtml(html: string, cssText = "", baseUrl?: string): {
  title: string;
  ogImage: string | null;
  colors: string[];
  fonts: string[];
} {
  const title = decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim()).slice(0, 100);
  let ogImage: string | null = null;
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\b(?:property|name)\s*=\s*["'](?:og:image|twitter:image)["']/i.test(tag)) continue;
    const content = /\bcontent\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tag);
    const raw = (content?.[1] ?? content?.[2] ?? "").trim();
    if (raw) {
      try {
        ogImage = baseUrl ? new URL(raw, baseUrl).href : raw;
        break;
      } catch {
        // ignore invalid URL
      }
    }
  }
  // Theme-color meta gets priority if present
  const counts = new Map<string, number>();
  for (const m of html.matchAll(/<meta\b[^>]*\bname\s*=\s*["']theme-color["'][^>]*>/gi)) {
    const c = /\bcontent\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(m[0]);
    const parsed = parseColor(c?.[1] ?? c?.[2] ?? "");
    if (parsed && parsed.a > 0.2) counts.set(toHex(parsed), 50);
  }
  const combined = `${html.slice(0, 200_000)}\n${cssText.slice(0, 300_000)}`;
  for (const m of combined.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*[\d.]+)?\s*\)/g)) {
    const parsed = parseColor(m[0]);
    if (!parsed || parsed.a < 0.3) continue;
    const hex = toHex(parsed);
    counts.set(hex, (counts.get(hex) ?? 0) + 1);
  }
  // Prefer distinct colours (accent/brand first, plus dark/light surface)
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([hex]) => hex);
  const vivid = sorted.filter((h) => {
    const c = parseColor(h)!;
    const max = Math.max(c.r, c.g, c.b);
    const min = Math.min(c.r, c.g, c.b);
    return max - min >= 24;
  });
  const neutrals = sorted.filter((h) => !vivid.includes(h));
  const colors = [...vivid.slice(0, 4), ...neutrals.slice(0, 2)].slice(0, 5);

  const fontSet: string[] = [];
  const addFont = (raw: string) => {
    for (const part of raw.split(",")) {
      const clean = part.replace(/\s*!important\b/gi, "").replace(/["']/g, "").trim();
      if (!clean || clean.startsWith("var(") || clean.length > 48) continue;
      if (GENERIC_FONTS.has(clean.toLowerCase())) continue;
      if (!/^[A-Za-z][A-Za-z0-9 _-]*$/.test(clean)) continue;
      if (!fontSet.some((f) => f.toLowerCase() === clean.toLowerCase()) && fontSet.length < 4) fontSet.push(clean);
      break;
    }
  };
  for (const m of html.matchAll(/fonts\.googleapis\.com\/css2\?([^"'<>]+)/gi)) {
    for (const fm of m[1]!.matchAll(/family=([^&:]+)/gi)) {
      addFont(decodeURIComponent(fm[1]!.replace(/\+/g, " ")));
    }
  }
  for (const m of combined.matchAll(/font-family\s*:\s*([^;}{<>]+)/gi)) addFont(m[1]!);
  return { title, ogImage, colors, fonts: fontSet };
}

type LookupFn = (hostname: string) => Promise<Array<{ address: string }>>;
const defaultLookup: LookupFn = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

async function checkPublicUrl(rawUrl: string, lookupImpl?: LookupFn | null): Promise<URL> {
  const trimmed = rawUrl.trim();
  const withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withProto);
  } catch {
    throw new NotesError("url");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new NotesError("url");
  const blocked = getSettings().web.blockedDomains;
  if (isPrivateHost(parsed.hostname) || hostBlocked(parsed.href, blocked)) throw new NotesError("blocked");
  if (lookupImpl) {
    const bareHost = parsed.hostname.replace(/^\[|\]$/g, "");
    const addrs = await lookupImpl(bareHost).catch(() => null);
    if (!addrs || addrs.length === 0) throw new NotesError("fetch");
    if (addrs.some((a) => isPrivateHost(a.address))) throw new NotesError("blocked");
  }
  return parsed;
}

async function readBodyCapped(res: Response, maxBytes: number, ac: AbortController): Promise<Buffer> {
  if (!res.body) {
    const ab = await res.arrayBuffer();
    return Buffer.from(ab.byteLength > maxBytes ? ab.slice(0, maxBytes) : ab);
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const room = maxBytes - total;
      if (value.byteLength >= room) {
        if (room > 0) chunks.push(Buffer.from(value.buffer, value.byteOffset, room));
        total = maxBytes;
        ac.abort();
        break;
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      total += value.byteLength;
    }
  } catch {
    if (total === 0) throw new NotesError("fetch");
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

async function safePublicFetch(
  targetUrl: string,
  fetchImpl: typeof fetch,
  maxBytes: number,
  lookupImpl?: LookupFn | null
): Promise<{ url: string; contentType: string; buf: Buffer }> {
  let current = (await checkPublicUrl(targetUrl, lookupImpl)).href;
  for (let hop = 0; hop < 4; hop++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 12_000);
    try {
      const res = await fetchImpl(current, {
        redirect: "manual",
        signal: ac.signal,
        headers: { "User-Agent": "Mozilla/5.0 (compatible; RaffiaKanvas/1.0)", Accept: "text/html,text/css,image/*,*/*;q=0.8" },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        current = (await checkPublicUrl(new URL(res.headers.get("location")!, current).href, lookupImpl)).href;
        continue;
      }
      if (!res.ok) throw new NotesError("fetch");
      const buf = await readBodyCapped(res, maxBytes, ac);
      return { url: current, contentType: res.headers.get("content-type") ?? "", buf };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new NotesError("fetch");
}

async function captureWithBrowser(
  url: string,
  lookupImpl: LookupFn | null
): Promise<{ shot: Buffer; title: string; colors: string[]; fonts: string[] } | null> {
  const exe = findBrowser("auto", process.env.RAFFIA_KANVAS_BROWSER || undefined);
  if (!exe) return null;
  const blocked = getSettings().web.blockedDomains;
  const hostCache = new Map<string, boolean>();
  const hostAllowed = async (hostname: string): Promise<boolean> => {
    if (isPrivateHost(hostname)) return false;
    if (!lookupImpl) return true;
    const key = hostname.toLowerCase();
    const cached = hostCache.get(key);
    if (cached !== undefined) return cached;
    const addrs = await lookupImpl(hostname.replace(/^\[|\]$/g, "")).catch(() => null);
    const ok = !!addrs && addrs.length > 0 && !addrs.some((a) => isPrivateHost(a.address));
    hostCache.set(key, ok);
    return ok;
  };
  let browser: import("playwright-core").Browser | null = null;
  try {
    const { chromium } = await import("playwright-core");
    browser = await chromium.launch({
      executablePath: exe,
      headless: true,
      args: ["--hide-scrollbars", "--mute-audio"],
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.route("**/*", async (route) => {
      try {
        const u = new URL(route.request().url());
        if ((u.protocol !== "http:" && u.protocol !== "https:") || hostBlocked(u.href, blocked) || !(await hostAllowed(u.hostname))) {
          return route.abort();
        }
        return route.continue();
      } catch {
        return route.abort();
      }
    });
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 });
    await page.waitForTimeout(800);
    const shot = Buffer.from(await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: 1440, height: 900 } }));
    const meta = await page.evaluate(() => {
      const g = globalThis as unknown as { document: { title?: string; querySelectorAll: (q: string) => ArrayLike<unknown> }; getComputedStyle: (e: unknown) => { backgroundColor?: string; color?: string; fontFamily?: string } };
      const rawColors: string[] = [];
      const rawFonts: string[] = [];
      const qs = ["body", "header", "main", "section", "h1", "h2", "p", "button", "a", "[class*='btn']", "[class*='card']"];
      for (const q of qs) {
        const els = Array.from(g.document.querySelectorAll(q)).slice(0, 12);
        for (const el of els) {
          const cs = g.getComputedStyle(el);
          if (cs.backgroundColor) rawColors.push(cs.backgroundColor);
          if (cs.color) rawColors.push(cs.color);
          if (cs.fontFamily) rawFonts.push(cs.fontFamily);
        }
      }
      return { title: g.document.title || "", rawColors, rawFonts };
    });
    const cleanTitle = (meta.title || "").replace(/\s+/g, " ").trim().slice(0, 100);
    const extracted = extractReferenceFromHtml(
      "",
      `${meta.rawColors.join(" ")}\n${meta.rawFonts.map((f) => `font-family: ${f};`).join("\n")}`
    );
    await ctx.close();
    return { shot, title: cleanTitle, colors: extracted.colors, fonts: extracted.fonts };
  } catch {
    return null;
  } finally {
    await browser?.close().catch(() => {});
  }
}

export async function captureWebsiteReference(
  root: string,
  opts: { project: string; moodboardId: string; url: string; lang?: UiLang },
  deps?: { fetchImpl?: typeof fetch; lookupImpl?: LookupFn | null; skipBrowser?: boolean }
): Promise<{ notes: KanvasNotes; host: string; title: string; colors: string[]; fonts: string[]; image: string | null }> {
  const lookupImpl = deps?.lookupImpl !== undefined ? deps.lookupImpl : deps?.fetchImpl ? null : defaultLookup;
  const parsed = await checkPublicUrl(opts.url, lookupImpl);
  const notes = await readNotes(root, opts.project);
  const mb = notes.moodboards.find((m) => m.id === opts.moodboardId) ?? notes.moodboards[0];
  if (!mb) throw new NotesError("moodboard");

  const fetchImpl = deps?.fetchImpl ?? fetch;
  let title = "";
  let colors: string[] = [];
  let fonts: string[] = [];
  let imageRel: string | null = null;

  const browserRes = deps?.skipBrowser ? null : await captureWithBrowser(parsed.href, lookupImpl);
  if (browserRes) {
    title = browserRes.title;
    colors = browserRes.colors;
    fonts = browserRes.fonts;
    imageRel = await saveMoodImage(root, opts.project, browserRes.shot, `${parsed.hostname}.png`).catch(() => null);
  } else {
    const pageRes = await safePublicFetch(parsed.href, fetchImpl, 512 * 1024, lookupImpl);
    const html = pageRes.buf.toString("utf8");
    const cssUrls: string[] = [];
    for (const m of html.matchAll(/<link\b[^>]*rel\s*=\s*["']?stylesheet\b[^>]*>/gi)) {
      const href = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(m[0]);
      const raw = href?.[1] ?? href?.[2];
      if (raw && cssUrls.length < 2) {
        try {
          cssUrls.push(new URL(raw, pageRes.url).href);
        } catch {
          // ignore
        }
      }
    }
    let cssText = "";
    for (const cu of cssUrls) {
      const cssRes = await safePublicFetch(cu, fetchImpl, 256 * 1024, lookupImpl).catch(() => null);
      if (cssRes) cssText += "\n" + cssRes.buf.toString("utf8");
    }
    const ext = extractReferenceFromHtml(html, cssText, pageRes.url);
    title = ext.title;
    colors = ext.colors;
    fonts = ext.fonts;
    if (ext.ogImage) {
      const imgRes = await safePublicFetch(ext.ogImage, fetchImpl, 4 * 1024 * 1024, lookupImpl).catch(() => null);
      if (imgRes && imageExt(imgRes.buf)) {
        imageRel = await saveMoodImage(root, opts.project, imgRes.buf, `${parsed.hostname}-ref`).catch(() => null);
      }
    }
  }

  const existingItems = mb.sheet.items ?? [];
  const existingNotes = mb.sheet.notes ?? [];
  const maxBottom = Math.max(
    40,
    ...existingItems.map((i) => i.y + i.h + 40),
    ...existingNotes.map((n) => n.y + n.h + 40)
  );
  let curX = 60;
  const items = [...existingItems];
  if (imageRel && items.length < MAX_ITEMS) {
    items.push({
      id: randomUUID().slice(0, 12),
      kind: "image",
      x: curX,
      y: maxBottom,
      w: 360,
      h: 225,
      src: imageRel,
      text: `${title || parsed.hostname} (${parsed.href})`.slice(0, 200),
    });
    curX += 384;
  }
  colors.forEach((hex, idx) => {
    if (items.length >= MAX_ITEMS) return;
    items.push({
      id: randomUUID().slice(0, 12),
      kind: "color",
      x: curX + idx * 124,
      y: maxBottom,
      w: 110,
      h: 120,
      color: hex,
      text: parsed.hostname.slice(0, 40),
    });
  });
  const summaryLines = [
    pick(opts.lang, `Referensi web: ${title || parsed.hostname}`, `Web reference: ${title || parsed.hostname}`),
    `URL: ${parsed.href}`,
    fonts.length ? `Font: ${fonts.join(", ")}` : "",
    colors.length ? `${pick(opts.lang, "Palet", "Palette")}: ${colors.join(", ")}` : "",
  ].filter(Boolean);
  if (mb.sheet.notes.length < MAX_NOTES) {
    mb.sheet.notes.push({
      id: randomUUID().slice(0, 12),
      x: curX,
      y: maxBottom + (colors.length ? 136 : 0),
      w: 300,
      h: 150,
      color: "blue",
      text: summaryLines.join("\n").slice(0, MAX_TEXT),
    });
  }
  mb.sheet.items = items;
  const saved = await writeNotes(root, opts.project, notes);
  return { notes: saved, host: parsed.hostname, title: title || parsed.hostname, colors, fonts, image: imageRel };
}

