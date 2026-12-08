/**
 * Kanvas helpers (pure, tested in tests/kanvas.test.ts): chat-box modes, Desain settings, size presets,
 * the canvas camera (pan / zoom / fit), board layout and per-chat Kanvas state.
 */
import { DESIGN_LIBS, KANVAS_DIR, type DesignLib, type DesignOptions, type KanvasProject } from "@raffia/shared";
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

/** Download name for a board / section picture */
export function pngName(boardPath: string, section?: string): string {
  const parts = boardPath.split("/").slice(1);
  const file = (parts.pop() ?? "papan").replace(/\.html?$/i, "");
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return [...parts, file, ...(section ? [section] : [])].map(clean).filter(Boolean).join("-") + ".png";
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
