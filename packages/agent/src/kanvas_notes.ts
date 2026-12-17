/**
 * Kanvas stage 6a: sticky notes (Catatan tempel) and Pen strokes drawn over a page, and moodboards (a special
 * sheet with pictures, colour swatches, labels and notes). Everything of a project is kept in
 * desain/<project>/.kanvas/catatan.json (a dot folder: the AI never writes there); moodboard pictures go to
 * desain/<project>/moodboard/ so the AI can use them. The AI sees a moodboard through the moodboard_view tool
 * (Desain mode): notes, colours and the pictures themselves for models that see images.
 */
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  KANVAS_DIR,
  KANVAS_NOTE_COLORS,
  type KanvasMoodItem,
  type KanvasMoodboard,
  type KanvasNote,
  type KanvasNoteColor,
  type KanvasNotes,
  type KanvasSheet,
  type KanvasStroke,
  type ToolResult,
  type UiLang,
} from "@raffia/shared";
import { pick } from "./i18n.js";
import { designWritable } from "./kanvas.js";
import { assetName, slugify } from "./kanvas_parts.js";
import { LIB_DIR } from "./kanvas_lib.js";

export const NOTES_FILE = ".kanvas/catatan.json";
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
  constructor(public code: "project" | "image" | "moodboard" | "big") {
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
