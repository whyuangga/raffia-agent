/**
 * Kanvas helpers (pure, tested in tests/kanvas.test.ts): chat-box modes, Desain settings, size presets,
 * the canvas camera (pan / zoom / fit), board layout and per-chat Kanvas state.
 */
import { DESIGN_LIBS, KANVAS_DIR, type DesignLib, type DesignOptions, type KanvasNoteColor, type KanvasProject, type KanvasSheet } from "@raffia/shared";
import { t } from "./i18n";

// ---------------------------------------------------------------- chat-box mode

/** Agent = do it right away (default) · Rencana = plan first · Desain = design on the Kanvas */
export type ChatMode = "agent" | "plan" | "design";
export const CHAT_MODES: readonly ChatMode[] = ["agent", "plan", "design"];

/** Shift+Tab: Agent → Rencana → Desain → Agent */
export function nextMode(m: ChatMode): ChatMode {
  return CHAT_MODES[(CHAT_MODES.indexOf(m) + 1) % CHAT_MODES.length]!;
}

export function modeLabel(m: ChatMode): string {
  // "Agent" is the same word in both languages (the t("Agent") key is the "Agents" tab of the right panel)
  return m === "plan" ? t("Rencana") : m === "design" ? t("Desain") : "Agent";
}

export function modeDescription(m: ChatMode): string {
  return m === "plan"
    ? t("Susun rencana dulu, belum mengubah apa pun")
    : m === "design"
      ? t("Buat desain website, aplikasi, atau grafis di Kanvas")
      : t("Kerjakan langsung (bawaan)");
}

// ---------------------------------------------------------------- Desain settings

/** Everything on "Otomatis": the AI chooses (and asks with option cards when it is unsure) */
export const DEFAULT_DESIGN: DesignOptions = { kind: "auto", tech: "auto", libs: "auto", variants: 3 };
const DESIGN_KEY = "raffia.design";

export interface SizePreset {
  id: string;
  w: number;
  h: number;
}

/** Graphic sizes (px). "free" = the user types the size */
export const GRAPHIC_PRESETS: readonly SizePreset[] = [
  { id: "ig-square", w: 1080, h: 1080 },
  { id: "ig-portrait", w: 1080, h: 1350 },
  { id: "story", w: 1080, h: 1920 },
  { id: "youtube", w: 1280, h: 720 },
  { id: "a4", w: 794, h: 1123 },
  { id: "a3", w: 1123, h: 1587 },
  { id: "banner", w: 1500, h: 500 },
  { id: "card", w: 1050, h: 600 },
  { id: "slide", w: 1920, h: 1080 },
];

export function presetLabel(id: string): string {
  switch (id) {
    case "ig-square":
      return t("Post Instagram");
    case "ig-portrait":
      return t("Post Instagram potret");
    case "story":
      return t("Story / Reels");
    case "youtube":
      return t("Thumbnail YouTube");
    case "a4":
      return "A4";
    case "a3":
      return "A3";
    case "banner":
      return t("Banner web");
    case "card":
      return t("Kartu nama");
    case "slide":
      return t("Slide presentasi");
    case "auto":
      return t("Otomatis");
    default:
      return t("Ukuran bebas");
  }
}

/** The preset a size matches ("free" when none) */
export function presetOf(size: DesignOptions["size"]): string {
  if (!size) return "auto";
  return GRAPHIC_PRESETS.find((p) => p.w === size.w && p.h === size.h)?.id ?? "free";
}

export function clampSide(v: number): number {
  return Number.isFinite(v) ? Math.max(16, Math.min(8000, Math.round(v))) : 1080;
}

/** Saved Desain settings (checked, so an old or broken value falls back to the defaults) */
export function loadDesign(raw: string | null = readStore(DESIGN_KEY)): DesignOptions {
  try {
    const o = JSON.parse(raw ?? "{}") as Partial<DesignOptions>;
    const kind = o.kind === "web" || o.kind === "app" || o.kind === "graphic" ? o.kind : "auto";
    const libs = Array.isArray(o.libs) ? [...new Set(o.libs.filter((l): l is DesignLib => (DESIGN_LIBS as readonly string[]).includes(l)))] : "auto";
    const size = o.size && Number.isFinite(o.size.w) && Number.isFinite(o.size.h) ? { w: clampSide(o.size.w), h: clampSide(o.size.h) } : undefined;
    const tech = o.tech === "react" ? "react" : o.tech === "html" ? "html" : "auto";
    return { kind, tech, libs, variants: o.variants === 1 ? 1 : 3, ...(size ? { size } : {}) };
  } catch {
    return { ...DEFAULT_DESIGN };
  }
}

export function saveDesign(d: DesignOptions): void {
  writeStore(DESIGN_KEY, JSON.stringify(d));
}

/** What the server gets: the graphic size only for graphics when one is chosen (with its preset name for the model) */
export function designRequest(d: DesignOptions): DesignOptions {
  const { size, ...rest } = d;
  if (d.kind !== "graphic" || !size) return rest;
  const id = presetOf(size);
  return { ...rest, size: { w: size.w, h: size.h, ...(id !== "free" ? { label: presetLabel(id) } : {}) } };
}

/** Everything left to the AI */
export function isAllAuto(d: DesignOptions): boolean {
  return d.kind === "auto" && d.tech === "auto" && d.libs === "auto" && d.variants === 3;
}

export const LIB_LABEL: Record<DesignLib, string> = { gsap: "GSAP", three: "three.js", lenis: "Lenis", tailwind: "Tailwind" };

export function kindLabel(k: DesignOptions["kind"]): string {
  return k === "web" ? t("Website") : k === "app" ? t("Aplikasi") : k === "graphic" ? t("Grafis") : t("Otomatis");
}

/** Short text on the Desain button: "Otomatis", or what was chosen ("Website · React · 1 pilihan") */
export function designSummary(d: DesignOptions): string {
  if (isAllAuto(d)) return t("Otomatis");
  const parts: string[] = [];
  if (d.kind !== "auto") parts.push(kindLabel(d.kind));
  if (d.kind === "graphic" && d.size) {
    const id = presetOf(d.size);
    parts.push(id === "free" ? `${d.size.w}×${d.size.h}` : presetLabel(id));
  }
  if (d.tech !== "auto") parts.push(d.tech === "react" ? "React" : "HTML");
  if (d.libs !== "auto") parts.push(d.libs.length ? d.libs.map((l) => LIB_LABEL[l]).join(", ") : t("Tanpa library"));
  if (d.variants === 1) parts.push(t("1 pilihan"));
  return parts.join(" · ");
}

// ---------------------------------------------------------------- devices and boards

export type Device = "pc" | "tablet" | "hp";
export const DEVICES: readonly Device[] = ["pc", "tablet", "hp"];
export const DEVICE_SIZE: Record<Device, { w: number; h: number }> = {
  pc: { w: 1440, h: 900 },
  tablet: { w: 834, h: 1112 },
  hp: { w: 390, h: 844 },
};

/** Space between boards on the canvas (world px) */
export const BOARD_GAP = 160;
/** Tallest board drawn (a runaway page stops here) */
export const MAX_BOARD_HEIGHT = 30_000;

/** "arah-a" → "Arah A"; other folder names stay; "" (project root) → "Utama" */
export function boardLabel(title: string): string {
  const m = /^arah-([a-z0-9]+)$/i.exec(title);
  if (m) return t("Arah {x}", { x: m[1]!.toUpperCase() });
  return title || t("Utama");
}

/** "index" → "Beranda" (the first page of a website) */
export function pageLabel(name: string): string {
  return name.toLowerCase() === "index" ? t("Beranda") : name;
}

/** Left edge of each board when laid out in a row */
export function layoutRow(widths: readonly number[], gap = BOARD_GAP): number[] {
  const xs: number[] = [];
  let x = 0;
  for (const w of widths) {
    xs.push(x);
    x += w + gap;
  }
  return xs;
}

/** The project a changed file belongs to ("desain/kopi/arah-a/index.html" → "kopi"), null outside Kanvas projects */
export function projectOfPath(p: string): string | null {
  const parts = p.replace(/\\/g, "/").replace(/^\.\//, "").split("/");
  if (parts[0] !== KANVAS_DIR || parts.length < 3) return null;
  const slug = parts[1]!;
  return slug.startsWith("_") || slug.startsWith(".") ? null : slug;
}

/** Download name for a board / section file (`ext` without the dot) */
export function exportFileName(boardPath: string, ext: string, extra?: string): string {
  const parts = boardPath.split("/").slice(1);
  const file = (parts.pop() ?? "papan").replace(/\.html?$/i, "");
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return [...parts, file, ...(extra ? [extra] : [])].map(clean).filter(Boolean).join("-") + "." + ext;
}

/** Download name for a board / section picture */
export function pngName(boardPath: string, section?: string): string {
  return exportFileName(boardPath, "png", section);
}

// ---------------------------------------------------------------- downloads (stage 4a)

export type ExportFormat = "png" | "jpg" | "pdf" | "svg" | "gif" | "mp4";
export type ExportFrame = "none" | "hp" | "laptop";
/** Recording choices (GIF / MP4, stage 5) */
export type RecordSeconds = 3 | 5 | 10;
export type RecordSpeed = 0.5 | 1 | 2;
export type RecordSize = "s" | "m" | "l";

export interface ExportPrefs {
  format: ExportFormat;
  scale: 1 | 2 | 3;
  transparent: boolean;
  frame: ExportFrame;
  seconds: RecordSeconds;
  speed: RecordSpeed;
  size: RecordSize;
  /** Scroll slowly down the page while recording */
  scroll: boolean;
}

export const EXPORT_DEFAULTS: ExportPrefs = { format: "png", scale: 2, transparent: false, frame: "none", seconds: 5, speed: 1, size: "m", scroll: false };

/** GIF and MP4 are recordings (moving pictures), the others still pictures */
export const isMotionFormat = (f: ExportFormat): f is "gif" | "mp4" => f === "gif" || f === "mp4";
/** Width of the result per size (the server uses the same numbers) */
export const RECORD_WIDTH: Record<RecordSize, number> = { s: 480, m: 720, l: 1080 };
/** Frames per second: GIF 15, MP4 30 */
export const recordFps = (f: "gif" | "mp4") => (f === "gif" ? 15 : 30);
const EXPORT_KEY = "raffia.kanvas.export";

/** What each format can do: sharper pictures (PNG/JPG), a see-through background (PNG/SVG), device frames (PNG/JPG) */
export function exportAllows(format: ExportFormat): { scale: boolean; transparent: boolean; frame: boolean } {
  const raster = format === "png" || format === "jpg";
  return { scale: raster, transparent: format === "png" || format === "svg", frame: raster };
}

/** The last download choices (kept for the next download) */
export function loadExportPrefs(): ExportPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(EXPORT_KEY) ?? "null") as Partial<ExportPrefs> | null;
    if (!v || typeof v !== "object") return { ...EXPORT_DEFAULTS };
    return {
      format: v.format === "jpg" || v.format === "pdf" || v.format === "svg" || v.format === "gif" || v.format === "mp4" ? v.format : "png",
      scale: v.scale === 1 || v.scale === 3 ? v.scale : 2,
      transparent: v.transparent === true,
      frame: v.frame === "hp" || v.frame === "laptop" ? v.frame : "none",
      seconds: v.seconds === 3 || v.seconds === 10 ? v.seconds : 5,
      speed: v.speed === 0.5 || v.speed === 2 ? v.speed : 1,
      size: v.size === "s" || v.size === "l" ? v.size : "m",
      scroll: v.scroll === true,
    };
  } catch {
    return { ...EXPORT_DEFAULTS };
  }
}

export function saveExportPrefs(p: ExportPrefs): void {
  try {
    localStorage.setItem(EXPORT_KEY, JSON.stringify(p));
  } catch {
    // storage blocked: the choices are simply not remembered
  }
}

// ---------------------------------------------------------------- Jadikan website / aplikasi (stage 4b)

/**
 * The board used for each page when making the website / app: the page's ⭐ Utama board (a file in the project
 * folder itself), else the board of the same direction as the one picked on the canvas, else the first one.
 */
export function buildBoards(project: KanvasProject, selected: string | null): string[] {
  const dirOf = (path: string) => path.split("/").slice(2, -1).join("/");
  const want = selected ? dirOf(selected) : null;
  return project.pages.map((page) => (page.boards.find((b) => b.title === "") ?? (want !== null ? page.boards.find((b) => dirOf(b.path) === want) : undefined) ?? page.boards[0])?.path ?? "").filter(Boolean);
}

/** Output folder suggested for a project: website/<slug> or aplikasi/<slug> */
export function buildDir(slug: string, kind: "site" | "app"): string {
  return `${kind === "app" ? "aplikasi" : "website"}/${slug}`;
}

/** A folder name the server accepts (inside the work folder, not desain/, no dot folders, at most 4 levels) */
export function validBuildDir(dir: string): boolean {
  const parts = dir.replace(/\\/g, "/").trim().replace(/^\.\/+/, "").replace(/\/+$/, "").split("/").filter(Boolean);
  if (!parts.length || parts.length > 4) return false;
  if (parts.some((s) => s === ".." || s.startsWith(".") || s.length > 60 || !/^[\p{L}\p{N} ._()-]+$/u.test(s))) return false;
  return parts[0]!.toLowerCase() !== KANVAS_DIR && parts[0] !== "node_modules";
}

// ---------------------------------------------------------------- camera

/** screen = world × z + (x, y) */
export interface Camera {
  x: number;
  y: number;
  z: number;
}

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 4;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Zoom by `factor` keeping the world point under (px, py) in place */
export function zoomAt(cam: Camera, factor: number, px: number, py: number): Camera {
  const z = clamp(cam.z * factor, MIN_ZOOM, MAX_ZOOM);
  const k = z / cam.z;
  return { z, x: px - (px - cam.x) * k, y: py - (py - cam.y) * k };
}

/** Camera that shows the whole rectangle in a viewport of vw × vh (never zoomed in past 100%) */
export function fitRect(r: { x: number; y: number; w: number; h: number }, vw: number, vh: number, pad = 48, maxZoom = 1): Camera {
  const z = clamp(Math.min((vw - pad * 2) / Math.max(1, r.w), (vh - pad * 2) / Math.max(1, r.h), maxZoom), MIN_ZOOM, MAX_ZOOM);
  return { z, x: (vw - r.w * z) / 2 - r.x * z, y: Math.max(pad, (vh - r.h * z) / 2) - r.y * z };
}

/** The next / previous step of the zoom buttons (25 %, 50 %, 100 %, …) */
export function zoomStep(z: number, dir: 1 | -1): number {
  const steps = [0.03, 0.05, 0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
  if (dir > 0) return steps.find((s) => s > z + 1e-3) ?? MAX_ZOOM;
  return [...steps].reverse().find((s) => s < z - 1e-3) ?? MIN_ZOOM;
}

// ---------------------------------------------------------------- per-chat state

const STATE_KEY = "raffia.kanvas";
const MAX_CHATS = 100;

export interface KanvasChatState {
  open: boolean;
  project?: string;
  page?: number;
  device?: Device;
  /** Open moodboard (its id) instead of a page */
  mood?: string;
}

function readStore(key: string): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStore(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage full / unavailable: only the preference is lost
  }
}

function readAll(): Record<string, KanvasChatState & { at?: number }> {
  try {
    const v = JSON.parse(readStore(STATE_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** Kanvas state saved for a chat ("" = the new chat on Home) */
export function loadKanvasState(chat: string): KanvasChatState {
  const s = readAll()[chat];
  if (!s || typeof s !== "object") return { open: false };
  return {
    open: s.open === true,
    ...(typeof s.project === "string" ? { project: s.project } : {}),
    ...(Number.isInteger(s.page) && (s.page as number) >= 0 ? { page: s.page } : {}),
    ...(s.device === "pc" || s.device === "tablet" || s.device === "hp" ? { device: s.device } : {}),
    ...(typeof s.mood === "string" && s.mood ? { mood: s.mood } : {}),
  };
}

export function saveKanvasState(chat: string, patch: Partial<KanvasChatState>): KanvasChatState {
  const all = readAll();
  const next = { ...loadKanvasState(chat), ...patch };
  all[chat] = { ...next, at: Date.now() };
  // Keep the newest chats only
  const keys = Object.keys(all).sort((a, b) => (all[b]!.at ?? 0) - (all[a]!.at ?? 0));
  for (const k of keys.slice(MAX_CHATS)) delete all[k];
  writeStore(STATE_KEY, JSON.stringify(all));
  return next;
}

/** The project to show: the saved one if it still exists, else the newest */
export function pickProject(projects: readonly KanvasProject[], wanted?: string): KanvasProject | null {
  return projects.find((p) => p.slug === wanted) ?? projects[0] ?? null;
}

// ---------------------------------------------------------------- direct edits (stage 2)

/** A part of a board picked in Edit view (what the page reports about it) */
export interface PickedPart {
  path: string;
  kv: number;
  tag: string;
  cls: string;
  text: string;
  textOnly: boolean;
  /** Placed by hand (data-kv-free): can be dragged, resized and nudged */
  free?: boolean;
  hidden?: boolean;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  /** Stage 3b: animation preset (data-kv-anim, "" = none) and whether a free element may show over its section edge */
  anim?: string;
  cross?: boolean;
  section: { kv: number; name: string } | null;
  rect: { x: number; y: number; w: number; h: number };
  style: {
    color: string;
    background: string;
    fontFamily: string;
    fontSize: number;
    fontWeight: string;
    textAlign: string;
    padding?: number;
    margin?: number;
    gap?: number;
  };
  fonts: string[];
}

/** `rgb(12, 34, 56)` → `#0c2238`; transparent / unknown → null */
export function cssColorHex(css: string): string | null {
  const m = /^rgba?\(\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i.exec(css.trim());
  if (m) {
    const alpha = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
    if (alpha === 0) return null;
    return "#" + [m[1], m[2], m[3]].map((v) => Math.max(0, Math.min(255, Math.round(Number(v)))).toString(16).padStart(2, "0")).join("");
  }
  return /^#[0-9a-f]{6}$/i.test(css.trim()) ? css.trim().toLowerCase() : null;
}

/** First family of a CSS font-family list, without quotes */
export function firstFont(family: string): string {
  return (family.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "");
}

const GENERIC_FONTS = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-sans-serif", "ui-serif", "ui-monospace"]);

/** CSS value for a chosen font: `"Playfair Display", serif` (keeps the serif / sans feel of the current font) */
export function fontValue(name: string, current: string): string {
  if (GENERIC_FONTS.has(name)) return name;
  const fallback = /(^|,)\s*serif\b/i.test(current) || /georgia|times|playfair|serif/i.test(name) ? "serif" : "sans-serif";
  return `${/[^a-z0-9-]/i.test(name) ? `"${name}"` : name}, ${fallback}`;
}

/** Fonts offered in the inspector: the page's own first, then common ones */
export function fontChoices(pageFonts: string[], current: string): string[] {
  return [...new Set([firstFont(current), ...pageFonts, "system-ui", "Georgia", "serif", "monospace"].filter(Boolean))].slice(0, 16);
}

/** `<h1 class="hero title">` "Kopi yang…" */
export function partLabel(p: Pick<PickedPart, "tag" | "cls" | "text">, textMax = 60): string {
  const cls = p.cls ? ` class="${p.cls.split(/\s+/).slice(0, 3).join(" ")}"` : "";
  const text = p.text ? ` "${p.text.length > textMax ? p.text.slice(0, textMax - 1) + "…" : p.text}"` : "";
  return `<${p.tag}${cls}>${text}`;
}

/** Short name in the inspector: Judul / Paragraf / Tombol / Gambar … or the tag */
export function partKind(tag: string): string {
  if (/^h[1-6]$/.test(tag)) return t("Judul");
  switch (tag) {
    case "p":
      return t("Paragraf");
    case "a":
      return t("Tautan");
    case "button":
      return t("Tombol");
    case "img":
    case "picture":
    case "svg":
      return t("Gambar");
    case "section":
    case "header":
    case "footer":
    case "nav":
    case "main":
      return t("Section");
    case "span":
    case "em":
    case "strong":
    case "b":
    case "i":
    case "small":
      return t("Teks");
    case "li":
      return t("Item daftar");
    default:
      return t("Kotak");
  }
}

/** Section index under a y position of the board (or -1) */
export function sectionAt(sections: { top: number; height: number }[], y: number): number {
  return sections.findIndex((s) => y >= s.top && y < s.top + s.height);
}

/** Where a dragged section lands: the insertion index 0…n (in the original order) for a pointer at board y */
export function dropIndex(sections: { top: number; height: number }[], from: number, y: number): number {
  let to = 0;
  sections.forEach((s, i) => {
    if (i !== from && y > s.top + s.height / 2) to = i + 1;
  });
  return to;
}

/** The move edit for a section dropped at insertion index `to` (null = it stays where it was) */
export function moveFor(sections: { kv: number | null }[], from: number, to: number): { before: number } | { after: number } | null {
  if (to === from || to === from + 1) return null;
  if (to < from) {
    const ref = sections[to]?.kv;
    return typeof ref === "number" ? { before: ref } : null;
  }
  const ref = sections[to - 1]?.kv;
  return typeof ref === "number" ? { after: ref } : null;
}

// ---------------------------------------------------------------- stage 3a: Tambah, Bingkai, Rapikan untuk HP

/** Free parts (placed with a click, dragged later) and their default size (px; same as the agent's FREE_SIZE) */
export const FREE_PARTS = [
  { kind: "text", w: 320, h: 54 },
  { kind: "heading", w: 520, h: 56 },
  { kind: "button", w: 150, h: 48 },
  { kind: "image", w: 360, h: 240 },
  { kind: "box", w: 240, h: 160 },
  { kind: "circle", w: 160, h: 160 },
  { kind: "card", w: 300, h: 300 },
] as const;
/** Ready-made sections (put above / below the section that is clicked) */
export const BLOCK_PARTS = ["navbar", "gallery", "form", "testimonials", "footer"] as const;
export type FreePartKind = (typeof FREE_PARTS)[number]["kind"];
export type BlockPartKind = (typeof BLOCK_PARTS)[number];

export function addLabel(kind: string): string {
  switch (kind) {
    case "text":
      return t("Teks");
    case "heading":
      return t("Judul");
    case "button":
      return t("Tombol");
    case "image":
      return t("Gambar");
    case "upload":
      return t("Unggah gambar…");
    case "box":
      return t("Kotak");
    case "circle":
      return t("Lingkaran");
    case "card":
      return t("Kartu");
    case "navbar":
      return t("Navbar");
    case "gallery":
      return t("Galeri");
    case "form":
      return t("Formulir");
    case "testimonials":
      return t("Testimoni");
    case "footer":
      return t("Footer");
    default:
      return kind;
  }
}

export const isFreePart = (k: string): k is FreePartKind => FREE_PARTS.some((p) => p.kind === k);
export const isBlockPart = (k: string): k is BlockPartKind => (BLOCK_PARTS as readonly string[]).includes(k);

/** Theme values from a board's drop message (strings only, short) */
export function dropTheme(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of ["font", "headFont", "fg", "bg", "accent", "accentFg", "radius"]) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === "string" && v.length <= 200) out[k] = v;
  }
  return out;
}

/** Frame sizes for websites / apps (the width follows the screen switch; the height is the empty space) */
export const FRAME_HEIGHTS = [
  { id: "screen", h: 900 },
  { id: "tall", h: 1800 },
  { id: "short", h: 480 },
] as const;

/** A box drawn on the canvas (world px) → frame size: small drags count as a click (null) */
export function drawnSize(a: { x: number; y: number }, b: { x: number; y: number }, z: number): { w: number; h: number } | null {
  const w = Math.abs(b.x - a.x);
  const h = Math.abs(b.y - a.y);
  if (w * z < 12 || h * z < 12) return null;
  return { w: Math.round(Math.min(8000, Math.max(16, w))), h: Math.round(Math.min(8000, Math.max(16, h))) };
}

/** A drawn size close to a preset (within 4%) snaps to it, so "about 1080×1080" becomes an Instagram post */
export function snapToPreset(size: { w: number; h: number }): { w: number; h: number; id: string } {
  const near = (a: number, b: number) => Math.abs(a - b) <= b * 0.04;
  const p = GRAPHIC_PRESETS.find((g) => near(size.w, g.w) && near(size.h, g.h));
  return p ? { w: p.w, h: p.h, id: p.id } : { ...size, id: "free" };
}

/** Direction folders of a page's boards ("" = project root) */
export function directionsOf(project: KanvasProject): string[] {
  const dirs = new Set<string>();
  for (const pg of project.pages) for (const b of pg.boards) dirs.add(b.title);
  return [...dirs].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}

/** File name of a board path (desain/x/arah-a/harga.html → harga.html) */
export const boardFile = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Where a board path is: page index in the project (or -1) */
export function pageOf(project: KanvasProject, path: string): number {
  return project.pages.findIndex((pg) => pg.boards.some((b) => b.path === path));
}

/** "Rapikan untuk HP": the chat text that asks the AI to make one board fit phones and tablets */
export function tidyPrompt(mention: string): string {
  return `${mention} ${t(
    "rapikan papan ini supaya pas di HP (390 px) dan tablet (834 px). Tampilan PC jangan diubah. Pakai CSS responsif (media query): susun ulang kolom, ukuran huruf dan jarak; elemen yang ditaruh manual (data-kv-free) dipindah supaya tidak terpotong, tidak menutupi teks, dan halaman tidak bisa digeser ke samping. Cek hasilnya di lebar HP."
  )}`;
}

// ---------------------------------------------------------------- stage 3b: motion, Tweaks

/** Animation presets for one element (data-kv-anim; the board's runtime plays them) */
export const ANIM_PRESETS = ["fade", "rise", "left", "right", "zoom", "hover", "float", "parallax"] as const;
export type AnimPreset = (typeof ANIM_PRESETS)[number];
/** Scroll effects for a whole section (data-kv-scroll) */
export const SCROLL_PRESETS = ["pin", "parallax", "color", "reveal"] as const;
export type ScrollPreset = (typeof SCROLL_PRESETS)[number];
export const isAnimPreset = (v: unknown): v is AnimPreset => typeof v === "string" && (ANIM_PRESETS as readonly string[]).includes(v);
export const isScrollPreset = (v: unknown): v is ScrollPreset => typeof v === "string" && (SCROLL_PRESETS as readonly string[]).includes(v);

export function animLabel(v: string): string {
  switch (v) {
    case "fade":
      return t("Muncul pelan");
    case "rise":
      return t("Naik dari bawah");
    case "left":
      return t("Masuk dari kiri");
    case "right":
      return t("Masuk dari kanan");
    case "zoom":
      return t("Membesar");
    case "hover":
      return t("Membesar saat disentuh kursor");
    case "float":
      return t("Melayang");
    case "parallax":
      return t("Paralaks saat digulir");
    default:
      return t("Tanpa efek");
  }
}

export function scrollLabel(v: string): string {
  switch (v) {
    case "pin":
      return t("Tetap di tempat (section berikutnya menimpa)");
    case "parallax":
      return t("Paralaks (isi bergeser pelan)");
    case "color":
      return t("Warna latar halaman berganti");
    case "reveal":
      return t("Muncul pelan saat digulir");
    default:
      return t("Tanpa efek");
  }
}

/** Ready-made accent colours of the Tweaks panel */
export const ACCENT_SWATCHES = ["#e4572e", "#f2a541", "#2a9d8f", "#3a86ff", "#7b5cff", "#ff4f8b", "#2f5d50", "#111111"] as const;

/** What a board reports for Tweaks: its colours (most used first), the sections' backgrounds and the body's */
export interface BoardLook {
  colors: string[];
  sections: (string | null)[];
  body: string | null;
  /** Latar menyambung now set on the board (null = off) */
  flow: { mode: "solid" | "gradient"; a: string | null; b: string | null } | null;
}

const HEX6 = /^#[0-9a-f]{6}$/;

/** A board's look message, checked (#rrggbb only, a few at most) */
export function readLook(d: Record<string, unknown>): BoardLook {
  const hex = (v: unknown): string | null => (typeof v === "string" && HEX6.test(v.toLowerCase()) ? v.toLowerCase() : null);
  const list = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max).map(hex) : []);
  return {
    colors: [...new Set(list(d.colors, 12).filter((c): c is string => c !== null))].slice(0, 6),
    sections: list(d.sections, 80),
    body: hex(d.body),
    flow: d.flow && typeof d.flow === "object" ? flowOf(d.flow as Record<string, unknown>, hex) : null,
  };
}

const flowOf = (f: Record<string, unknown>, hex: (v: unknown) => string | null): BoardLook["flow"] => ({ mode: f.mode === "gradient" ? "gradient" : "solid", a: hex(f.a), b: hex(f.b) });

/** Starting colours for Latar menyambung: the first section background that is set (else the page's), and a different one for the bottom */
export function flowDefaults(look: BoardLook | null): { a: string; b: string } {
  if (look?.flow?.a) return { a: look.flow.a, b: look.flow.b ?? look.flow.a };
  const set = (look?.sections ?? []).filter((c): c is string => c !== null);
  const a = set[0] ?? look?.body ?? "#ffffff";
  // The bottom colour: the last section background that differs from the top one (a gradient of one colour is flat)
  const b = [...set].reverse().find((c) => c !== a) ?? look?.colors.find((c) => c !== a) ?? a;
  return { a, b };
}

// ---------------------------------------------------------------- sticky notes, Pen, moodboards (stage 6a)

/** Background of each sticky note colour */
export const NOTE_BG: Record<KanvasNoteColor, string> = { yellow: "#fde68a", pink: "#fbcfe8", green: "#bbf7d0", blue: "#bfdbfe", purple: "#ddd6fe" };
export const PEN_COLOR = "#e5484d";

/** Short random id for a note, stroke or moodboard item */
export const sheetId = () => Math.random().toString(36).slice(2, 12);

export const emptySheet = (mood = false): KanvasSheet => ({ notes: [], strokes: [], ...(mood ? { items: [] } : {}) });

/** Key of a page's notes: the file name of its boards (index.html) */
export function sheetKey(page: { boards: { path: string }[] } | null): string | null {
  const p = page?.boards[0]?.path;
  return p ? p.split("/").pop() ?? null : null;
}

/** Drops points closer than `min` to the last kept one (a hand-drawn circle keeps its shape with far fewer points) */
export function simplifyStroke(points: number[], min: number): number[] {
  if (points.length <= 4) return points.map((n) => Math.round(n * 10) / 10);
  const out = [points[0]!, points[1]!];
  for (let i = 2; i < points.length - 2; i += 2) {
    const dx = points[i]! - out[out.length - 2]!;
    const dy = points[i + 1]! - out[out.length - 1]!;
    if (dx * dx + dy * dy >= min * min) out.push(points[i]!, points[i + 1]!);
  }
  out.push(points[points.length - 2]!, points[points.length - 1]!);
  return out.map((n) => Math.round(n * 10) / 10);
}

export function strokeBox(points: number[]): { x: number; y: number; w: number; h: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < points.length; i += 2) {
    x0 = Math.min(x0, points[i]!);
    x1 = Math.max(x1, points[i]!);
    y0 = Math.min(y0, points[i + 1]!);
    y1 = Math.max(y1, points[i + 1]!);
  }
  return Number.isFinite(x0) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 };
}

/** SVG path of a stroke (smoothed with midpoints) */
export function strokePath(points: number[]): string {
  if (points.length < 4) return points.length === 2 ? `M${points[0]} ${points[1]}h0.1` : "";
  let d = `M${points[0]} ${points[1]}`;
  for (let i = 2; i + 3 < points.length; i += 2) {
    const mx = (points[i]! + points[i + 2]!) / 2;
    const my = (points[i + 1]! + points[i + 3]!) / 2;
    d += `Q${points[i]} ${points[i + 1]} ${Math.round(mx * 10) / 10} ${Math.round(my * 10) / 10}`;
  }
  return `${d}L${points[points.length - 2]} ${points[points.length - 1]}`;
}

/** The board (index into `boxes`) a canvas rectangle overlaps most, or -1 */
export function boardUnder(boxes: { x: number; w: number; h: number }[], r: { x: number; y: number; w: number; h: number }): number {
  let best = -1;
  let area = 0;
  boxes.forEach((b, i) => {
    const w = Math.min(r.x + r.w, b.x + b.w) - Math.max(r.x, b.x);
    const h = Math.min(r.y + r.h, b.h) - Math.max(r.y, 0);
    const a = Math.max(0, w) * Math.max(0, h);
    if (a > area) {
      area = a;
      best = i;
    }
  });
  return best;
}

/** Size of a picture placed on a moodboard: its own shape, at most `max` px on the long side */
export function fitPicture(w: number, h: number, max = 320): { w: number; h: number } {
  if (!(w > 0 && h > 0)) return { w: max, h: max };
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(24, Math.round(w * k)), h: Math.max(24, Math.round(h * k)) };
}

/** What a moodboard holds (canvas px) for "fit"; an empty one shows a 1200×800 area */
export function sheetBounds(sheet: KanvasSheet): { x: number; y: number; w: number; h: number } {
  const all: { x: number; y: number; w: number; h: number }[] = [...sheet.notes, ...(sheet.items ?? []), ...sheet.strokes.map((s) => strokeBox(s.points))];
  if (!all.length) return { x: 0, y: 0, w: 1200, h: 800 };
  const x = Math.min(...all.map((b) => b.x));
  const y = Math.min(...all.map((b) => b.y));
  const w = Math.max(...all.map((b) => b.x + b.w)) - x;
  const h = Math.max(...all.map((b) => b.y + b.h)) - y;
  return { x, y, w: Math.max(400, w), h: Math.max(300, h) };
}
