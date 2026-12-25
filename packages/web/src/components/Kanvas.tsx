/**
 * Kanvas: the design canvas next to the chat. Every HTML file of a desain/<project>/ is a board (real page in a
 * sandboxed iframe); the same file across directions (arah-a, arah-b, …) is one page. Infinite canvas: drag or
 * scroll to move, Ctrl+scroll / pinch to zoom. Boards grow with their page; Edit shows the section lines.
 */
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from "react";
import { createPortal } from "react-dom";
import type { AccessMode, KanvasBoard, KanvasBuild as KanvasBuildNote, KanvasLayerNode, KanvasMoodItem, KanvasNote, KanvasProject, KanvasProjectStyle, KanvasSheet } from "@raffia/shared";
import {
  KanvasEditError,
  captureMoodboardUrl,
  createKanvasFrame,
  createKanvasMoodboard,
  downloadKanvas,
  saveKanvasProjectStyle,
  uploadMoodImage,
  kanvasSectionCode,
  editKanvasBoard,
  listKanvasProjects,
  uploadKanvasAsset,
  workspacePreviewUrl,
  type KanvasEdit,
  type KanvasFrameRequest,
} from "../api";
import { t } from "../i18n";
import { useBackLayer } from "../back";
import { mentionToken } from "../commands";
import {
  ACCENT_SWATCHES,
  ANIM_PRESETS,
  BLOCK_PARTS,
  DEVICES,
  SCROLL_PRESETS,
  animLabel,
  flowDefaults,
  readLook,
  scrollLabel,
  type BoardLook,
  DEVICE_SIZE,
  FREE_PARTS,
  GRAPHIC_PRESETS,
  MAX_BOARD_HEIGHT,
  addLabel,
  boardFile,
  boardLabel,
  clampSide,
  directionsOf,
  drawnSize,
  dropTheme,
  isBlockPart,
  isFreePart,
  isAnimPreset,
  isScrollPreset,
  pageOf,
  presetLabel,
  snapToPreset,
  tidyPrompt,
  cssColorHex,
  dropIndex,
  firstFont,
  fitRect,
  fontChoices,
  fontValue,
  layoutRow,
  loadKanvasState,
  moveFor,
  pageLabel,
  partKind,
  partLabel,
  pickProject,
  pngName,
  loadExportPrefs,
  saveKanvasState,
  sectionAt,
  zoomAt,
  zoomStep,
  PEN_COLOR,
  boardUnder,
  emptySheet,
  fitPicture,
  sheetBounds,
  sheetId,
  sheetKey,
  simplifyStroke,
  strokeBox,
  type Camera,
  type Device,
  type PickedPart,
} from "../kanvas";
import KanvasExport from "./KanvasExport";
import KanvasBuild from "./KanvasBuild";
import KanvasSheetLayer, { KanvasMoodBar } from "./KanvasSheetLayer";
import { useKanvasNotes } from "../useKanvasNotes";
import {
  IconMoodboard,
  IconPen,
  IconSticky,
  IconAlignCenter,
  IconAppWindow,
  IconGlobe,
  IconCode,
  IconAlignLeft,
  IconAlignRight,
  IconArea,
  IconAtSign,
  IconButton,
  IconCard,
  IconChevronDown,
  IconChevronUp,
  IconCircle,
  IconCopy,
  IconDownload,
  IconEye,
  IconEyeOff,
  IconFit,
  IconFolderOpen,
  IconFrame,
  IconGrip,
  IconHand,
  IconHeading,
  IconHeight,
  IconImage,
  IconLayers,
  IconLayout,
  IconMaximize,
  IconMessage,
  IconMinimize,
  IconMinus,
  IconMonitor,
  IconMoreH,
  IconPalette,
  IconPause,
  IconPencil,
  IconPhone,
  IconPlay,
  IconPlus,
  IconPointer,
  IconRefresh,
  IconSliders,
  IconSparkles,
  IconSquare,
  IconTablet,
  IconTrash,
  IconType,
  IconUndo,
  IconUpload,
  IconX,
  IconZap,
} from "./icons";

/** Stage 6b: existing projects (loaded only when opened) */
const KanvasDev = lazy(() => import("./KanvasDev"));

interface Props {
  /** Access mode of the chat: running an existing project (npm) and editing its files follow it */
  accessMode: AccessMode;
  /** Chat the Kanvas state is saved for ("" = new chat) */
  chatKey: string;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onClose: () => void;
  /** Bumped when the agent changed files: the projects are read again, changed boards reload */
  fileTick: number;
  /** Show this project (the agent just wrote into it) */
  focusProject: { slug: string; seq: number } | null;
  /** Put text into the chat box (＋ Section, Sebut di chat) */
  onCompose: (text: string) => void;
  /** Switch the chat box to Desain mode */
  onDesignMode: () => void;
  /** Jadikan website / aplikasi: send the follow-up message in Agent / Rencana mode (false = not sent) */
  onBuildChat: (text: string, mode: "agent" | "plan", build: KanvasBuildNote) => boolean;
  onToast: (text: string) => void;
}

type Tool = "select" | "hand" | "area" | "frame" | "note" | "pen";

/** Tambah: a part waiting for the click that places it (an uploaded picture is sent with the click) */
interface Placing {
  kind: string;
  file?: File;
}

/** Bingkai form: the size drawn on the canvas (or the defaults after a click), or a new project */
interface FrameForm {
  w: number;
  h: number;
  drawn: boolean;
  newProject: boolean;
}

const PART_ICON: Record<string, typeof IconType> = {
  text: IconType,
  heading: IconHeading,
  button: IconButton,
  image: IconImage,
  upload: IconUpload,
  box: IconSquare,
  circle: IconCircle,
  card: IconCard,
};

interface Section {
  name: string;
  top: number;
  height: number;
  /** data-kv number of the section element (null = made by a script: not editable by hand) */
  kv: number | null;
  /** Empty space added by dragging the board's bottom edge */
  space: boolean;
  /** Element tag (header, section, …): edits check it against the file */
  tag: string;
  /** Stage 3b: scroll effect preset of the section ("" = none) */
  scroll: string;
}

interface BoardSize {
  h: number;
  sections: Section[];
}

/** Box drawn with the Area tool (board coordinates) */
interface AreaBox {
  path: string;
  x: number;
  y: number;
  w: number;
  h: number;
  done: boolean;
}

const DEVICE_ICON: Record<Device, typeof IconMonitor> = { pc: IconMonitor, tablet: IconTablet, hp: IconPhone };

/** Width shown when a chat has none saved yet: phones start with the HP version of the design */
function firstDevice(): Device {
  return typeof window !== "undefined" && window.matchMedia?.("(max-width: 560px)").matches ? "hp" : "pc";
}

function deviceName(d: Device): string {
  return d === "pc" ? t("PC") : d === "tablet" ? t("Tablet") : t("HP");
}

export default function Kanvas(p: Props) {
  const saved = useMemo(() => loadKanvasState(p.chatKey), [p.chatKey]);
  const [projects, setProjects] = useState<KanvasProject[] | null>(null);
  const [slug, setSlug] = useState<string | undefined>(saved.project);
  const [pageIdx, setPageIdx] = useState(saved.page ?? 0);
  const [device, setDevice] = useState<Device>(saved.device ?? firstDevice());
  const [tool, setTool] = useState<Tool>("select");
  const [edit, setEdit] = useState(false);
  const [cam, setCam] = useState<Camera>({ x: 60, y: 80, z: 0.3 });
  const [selected, setSelected] = useState<string | null>(null);
  const [sizes, setSizes] = useState<Record<string, BoardSize>>({});
  const [base, setBase] = useState<string | null>(null);
  /** Stage 6b: the existing-project view is open (its dev server keeps running when it closes) */
  const [devOpen, setDevOpen] = useState(false);
  const [viewing, setViewing] = useState<KanvasBoard | null>(null);
  /** Jadikan website / Jadikan aplikasi panel */
  const [building, setBuilding] = useState(false);
  const [menu, setMenu] = useState<{ path: string; kind: "more" | "download"; initial?: string } | null>(null);
  const [reloadSeq, setReloadSeq] = useState<Record<string, number>>({});
  const [space, setSpace] = useState(false);
  // Edit view: the picked part, a box drawn with Area, the bottom edge being dragged, a section being moved
  const [picked, setPicked] = useState<PickedPart | null>(null);
  const [area, setArea] = useState<AreaBox | null>(null);
  const [grow, setGrow] = useState<{ path: string; startY: number; extra: number } | null>(null);
  const [secDrag, setSecDrag] = useState<{ path: string; from: number; startY: number; dy: number } | null>(null);
  const [secMenu, setSecMenu] = useState<{ path: string; index: number; up: boolean } | null>(null);
  const [undoLeft, setUndoLeft] = useState<Record<string, number>>({});
  const [fixedPx, setFixedPx] = useState("");
  // Stage 3a: a frame being drawn (world px), the Bingkai form, the Tambah menu and the part being placed
  const [frameDraw, setFrameDraw] = useState<{ a: { x: number; y: number }; b: { x: number; y: number } } | null>(null);
  const [frameForm, setFrameForm] = useState<FrameForm | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [placing, setPlacing] = useState<Placing | null>(null);
  const placingRef = useRef(placing);
  placingRef.current = placing;
  // Stage 3b: boards whose motion is paused, the Tweaks panel and the colours each board reported
  const [paused, setPaused] = useState<Record<string, boolean>>({});
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const [tweaksOpen, setTweaksOpen] = useState(false);
  const tweaksRef = useRef(tweaksOpen);
  tweaksRef.current = tweaksOpen;
  const [layersOpen, setLayersOpen] = useState(false);
  const layersRef = useRef(layersOpen);
  layersRef.current = layersOpen;
  const [layersByBoard, setLayersByBoard] = useState<Record<string, KanvasLayerNode[]>>({});
  const [looks, setLooks] = useState<Record<string, BoardLook>>({});
  const uploadRef = useRef<HTMLInputElement>(null);
  // A board just made with Bingkai: shown (page + focus) once the project list has it
  const pendingFocus = useRef<string | null>(null);
  const focusAfter = useRef<string | null>(null);
  const lastEdited = useRef<string | null>(null);
  const editQueue = useRef<Promise<unknown>>(Promise.resolve());
  // Part to select again after a board reloads (null = nothing)
  const reselect = useRef<Record<string, number | null>>({});
  const styleTimer = useRef(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const fittedFor = useRef("");
  // The camera follows the panel size until the user moves or zooms it
  const userMoved = useRef(false);
  // Stage 6a: the open moodboard, the picked note / stroke / moodboard item, the Pen line being drawn
  const [mood, setMood] = useState<string | null>(saved.mood ?? null);
  const [sheetSel, setSheetSel] = useState<string | null>(null);
  const [ink, setInk] = useState<number[] | null>(null);
  const inkRef = useRef<{ pts: number[]; left: number; top: number } | null>(null);
  const [penAsk, setPenAsk] = useState<string | null>(null);
  const [moodBusy, setMoodBusy] = useState(false);

  // Per-chat state follows the chat
  useEffect(() => {
    setSlug(saved.project);
    setPageIdx(saved.page ?? 0);
    setDevice(saved.device ?? firstDevice());
    setMood(saved.mood ?? null);
  }, [saved]);

  const project = useMemo(() => (projects ? pickProject(projects, slug) : null), [projects, slug]);
  const page = project?.pages[Math.min(pageIdx, project.pages.length - 1)] ?? null;
  const graphic = project?.kind === "graphic";

  // Sticky notes and Pen lines of the page shown, or the moodboard shown (a project of only moodboards opens the first)
  const sheetStore = useKanvasNotes(project?.slug ?? null, p.onToast);
  const moodList = sheetStore.notes?.moodboards ?? project?.moodboards ?? [];
  const moodId = project ? (mood && moodList.some((m) => m.id === mood) ? mood : !project.pages.length ? moodList[0]?.id ?? null : null) : null;
  const moodboard = moodId ? sheetStore.notes?.moodboards.find((m) => m.id === moodId) ?? null : null;
  const pageKey = moodId ? null : sheetKey(page);
  const sheet: KanvasSheet = useMemo(
    () => (moodId ? moodboard?.sheet ?? emptySheet(true) : (pageKey && sheetStore.notes?.pages[pageKey]) || emptySheet()),
    [moodId, moodboard, pageKey, sheetStore.notes]
  );
  const setSheet = (next: KanvasSheet) => {
    if (moodId) sheetStore.setMoodSheet(moodId, next);
    else if (pageKey) sheetStore.setPageSheet(pageKey, next);
  };
  useEffect(() => {
    setSheetSel(null);
    setPenAsk(null);
  }, [moodId, pageKey]);

  // Projects: on open, after the agent changes files (debounced), and on request
  const load = useCallback(() => {
    listKanvasProjects()
      .then(setProjects)
      .catch(() => setProjects((prev) => prev ?? []));
  }, []);
  useEffect(() => {
    const id = setTimeout(load, p.fileTick ? 400 : 0);
    return () => clearTimeout(id);
  }, [load, p.fileTick]);

  // Preview base URL (/preview/<key>/~kanvas/)
  useEffect(() => {
    let alive = true;
    workspacePreviewUrl("~kanvas/")
      .then((u) => alive && setBase(u))
      .catch(() => alive && setBase(null));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!p.focusProject) return;
    setSlug(p.focusProject.slug);
    load();
  }, [p.focusProject, load]);

  // Remember what is shown for this chat
  useEffect(() => {
    if (!project) return;
    saveKanvasState(p.chatKey, { project: project.slug, page: pageIdx, device, mood: moodId ?? "" });
  }, [p.chatKey, project, pageIdx, device, moodId]);

  // Messages from the boards: heights / sections, and in Edit view the picked part, typed text, keys, wheel
  const onFrameMsg = useRef<(path: string, d: Record<string, unknown>) => void>(() => {});
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as Record<string, unknown> | null;
      if (!d || typeof d !== "object" || d.kanvas !== 1) return;
      for (const [path, frame] of frames.current) {
        if (frame.contentWindow === e.source) onFrameMsg.current(path, d);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  // A new device = new page heights
  useEffect(() => setSizes({}), [device]);

  const dev = DEVICE_SIZE[device];
  const boards = moodId ? [] : page?.boards ?? [];
  const boxes = useMemo(() => {
    const widths = boards.map((b) => (graphic && b.w ? b.w : dev.w));
    const xs = layoutRow(widths);
    return boards.map((b, i) => {
      const fixedH = graphic && b.h ? b.h : null;
      const h = fixedH ?? Math.max(dev.h, sizes[b.path]?.h ?? dev.h);
      return { board: b, x: xs[i]!, w: widths[i]!, h, viewH: fixedH ?? dev.h };
    });
  }, [boards, graphic, dev, sizes]);

  const worldRect = useMemo(() => {
    if (moodId) return sheetBounds(sheet);
    if (!boxes.length) return { x: 0, y: 0, w: 1, h: 1 };
    const right = Math.max(...boxes.map((b) => b.x + b.w));
    const bottom = Math.max(...boxes.map((b) => b.h));
    return { x: 0, y: 0, w: right, h: Math.min(bottom, dev.h * 1.6) };
  }, [boxes, dev.h, moodId, sheet]);

  const fit = useCallback(
    (r = worldRect) => {
      const el = stageRef.current;
      if (!el || el.clientWidth < 80 || el.clientHeight < 80) return;
      setCam(fitRect(r, el.clientWidth, el.clientHeight, 56));
    },
    [worldRect]
  );
  const fitRef = useRef(fit);
  fitRef.current = fit;

  // Fit when the page / device / project changes (not on every height report)
  const fitKey = `${project?.slug ?? ""}|${pageIdx}|${device}|${boxes.length}|${moodId ?? ""}${moodId && sheetStore.notes ? "+" : ""}`;
  useLayoutEffect(() => {
    if ((!boxes.length && !moodId) || fittedFor.current === fitKey) return;
    fittedFor.current = fitKey;
    userMoved.current = false;
    fit();
  }, [fitKey, boxes.length, moodId, fit]);
  // Panel resized (divider, full screen, window) or the first page heights came in: fit again if untouched
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (!userMoved.current) fitRef.current();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [project]);

  // ---------------------------------------------------------------- pan / zoom
  /** Wheel: move the canvas, Ctrl = zoom at the pointer (also for wheels inside a board in Edit view) */
  const wheel = useCallback((w: { deltaX: number; deltaY: number; deltaMode: number; ctrl: boolean; shift: boolean; clientX: number; clientY: number }) => {
    const el = stageRef.current;
    if (!el) return;
    userMoved.current = true;
    const r = el.getBoundingClientRect();
    if (w.ctrl) {
      const factor = Math.exp(-w.deltaY * (w.deltaMode === 1 ? 0.05 : 0.0025));
      setCam((c) => zoomAt(c, factor, w.clientX - r.left, w.clientY - r.top));
    } else {
      const k = w.deltaMode === 1 ? 16 : 1;
      const dx = (w.shift && !w.deltaX ? w.deltaY : w.deltaX) * k;
      const dy = (w.shift && !w.deltaX ? 0 : w.deltaY) * k;
      setCam((c) => ({ ...c, x: c.x - dx, y: c.y - dy }));
    }
  }, []);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      wheel({ deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, clientX: e.clientX, clientY: e.clientY });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [project, wheel]);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const areaStart = useRef<{ path: string; x: number; y: number; left: number; top: number } | null>(null);
  const frameStart = useRef<{ left: number; top: number } | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean; board: string | null; pinch?: number } | null>(null);

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button, a, input, .kv-menu")) return;
    if (e.button !== 0 && e.button !== 1) return;
    stageRef.current?.focus({ preventScroll: true });
    setSheetSel(null);
    if (tool !== "note" || space) {
      e.currentTarget.setPointerCapture(e.pointerId);
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    const boardEl = (e.target as HTMLElement).closest<HTMLElement>("[data-board]");
    // Bingkai: draw the size of a new empty board anywhere on the canvas
    if (tool === "frame" && !space && pointers.current.size === 1 && e.button === 0) {
      const r = e.currentTarget.getBoundingClientRect();
      const at = { x: (e.clientX - r.left - cam.x) / cam.z, y: (e.clientY - r.top - cam.y) / cam.z };
      frameStart.current = { left: r.left, top: r.top };
      drag.current = { x: e.clientX, y: e.clientY, moved: false, board: null };
      setFrameDraw({ a: at, b: at });
      setMenu(null);
      return;
    }
    // Catatan tempel: a click puts a new note there
    if (tool === "note" && !space && pointers.current.size === 0 && e.button === 0) {
      const r = e.currentTarget.getBoundingClientRect();
      drag.current = null;
      addNote((e.clientX - r.left - cam.x) / cam.z, (e.clientY - r.top - cam.y) / cam.z);
      return;
    }
    // Pena: draw a line (circle a part of a board, then ask the AI to change it)
    if (tool === "pen" && !space && pointers.current.size === 1 && e.button === 0) {
      const r = e.currentTarget.getBoundingClientRect();
      const x = (e.clientX - r.left - cam.x) / cam.z;
      const y = (e.clientY - r.top - cam.y) / cam.z;
      inkRef.current = { pts: [x, y], left: r.left, top: r.top };
      drag.current = { x: e.clientX, y: e.clientY, moved: false, board: null };
      setInk([x, y]);
      setPenAsk(null);
      setMenu(null);
      return;
    }
    // Area tool: draw a box on a board, then ask the AI to fill it
    if (tool === "area" && !space && boardEl && pointers.current.size === 1 && e.button === 0) {
      const r = boardEl.getBoundingClientRect();
      const x = (e.clientX - r.left) / cam.z;
      const y = (e.clientY - r.top) / cam.z;
      drag.current = { x: e.clientX, y: e.clientY, moved: false, board: boardEl.dataset.board ?? null };
      areaStart.current = { path: boardEl.dataset.board!, x, y, left: r.left, top: r.top };
      setArea({ path: boardEl.dataset.board!, x, y, w: 0, h: 0, done: false });
      setMenu(null);
      return;
    }
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      drag.current = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2, moved: true, board: null, pinch: Math.hypot(a!.x - b!.x, a!.y - b!.y) };
    } else {
      drag.current = { x: e.clientX, y: e.clientY, moved: false, board: boardEl?.dataset.board ?? null };
    }
    setMenu(null);
  };

  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId) || !drag.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const d = drag.current;
    const f0 = frameStart.current;
    if (f0) {
      const b = { x: (e.clientX - f0.left - cam.x) / cam.z, y: (e.clientY - f0.top - cam.y) / cam.z };
      setFrameDraw((fd) => (fd ? { ...fd, b } : fd));
      return;
    }
    const k0 = inkRef.current;
    if (k0) {
      if (k0.pts.length < 8000) k0.pts.push((e.clientX - k0.left - cam.x) / cam.z, (e.clientY - k0.top - cam.y) / cam.z);
      setInk([...k0.pts]);
      return;
    }
    const a0 = areaStart.current;
    if (a0) {
      const x = (e.clientX - a0.left) / cam.z;
      const y = (e.clientY - a0.top) / cam.z;
      setArea({ path: a0.path, x: Math.min(a0.x, x), y: Math.min(a0.y, y), w: Math.abs(x - a0.x), h: Math.abs(y - a0.y), done: false });
      return;
    }
    if (pointers.current.size >= 2 && d.pinch) {
      const [a, b] = [...pointers.current.values()];
      const mx = (a!.x + b!.x) / 2;
      const my = (a!.y + b!.y) / 2;
      const dist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const r = stageRef.current!.getBoundingClientRect();
      setCam((c) => {
        const moved = { ...c, x: c.x + (mx - d.x), y: c.y + (my - d.y) };
        return zoomAt(moved, dist / d.pinch!, mx - r.left, my - r.top);
      });
      drag.current = { ...d, x: mx, y: my, pinch: dist };
      userMoved.current = true;
      return;
    }
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    userMoved.current = true;
    d.x = e.clientX;
    d.y = e.clientY;
    setCam((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
  };

  const onPointerUp = (e: RPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    const d = drag.current;
    if (frameStart.current) {
      frameStart.current = null;
      drag.current = null;
      pointers.current.clear();
      const fd = frameDraw;
      setFrameDraw(null);
      openFrameForm(fd ? drawnSize(fd.a, fd.b, cam.z) : null);
      return;
    }
    if (inkRef.current) {
      const pts = simplifyStroke(inkRef.current.pts, 2 / cam.z);
      inkRef.current = null;
      drag.current = null;
      pointers.current.clear();
      setInk(null);
      finishStroke(pts);
      return;
    }
    if (areaStart.current) {
      areaStart.current = null;
      drag.current = null;
      pointers.current.clear();
      // A tap (no box): nothing to fill
      setArea((a) => (a && a.w * cam.z >= 8 && a.h * cam.z >= 8 ? { ...a, done: true } : null));
      return;
    }
    if (pointers.current.size === 0) {
      drag.current = null;
      if (d && !d.moved && tool === "select") {
        setSelected(d.board);
        if (!d.board) pickPart(null);
      }
      if (d && !d.moved) setArea(null);
    } else if (d?.pinch) {
      const [a] = [...pointers.current.values()];
      drag.current = { x: a!.x, y: a!.y, moved: true, board: null };
    }
  };

  const zoomBy = (dir: 1 | -1) => {
    const el = stageRef.current;
    if (!el) return;
    userMoved.current = true;
    setCam((c) => zoomAt(c, zoomStep(c.z, dir) / c.z, el.clientWidth / 2, el.clientHeight / 2));
  };
  const zoomTo = (z: number) => {
    const el = stageRef.current;
    if (!el) return;
    userMoved.current = true;
    setCam((c) => zoomAt(c, z / c.z, el.clientWidth / 2, el.clientHeight / 2));
  };
  const focusBoard = (path: string) => {
    const b = boxes.find((x) => x.board.path === path);
    if (!b) return;
    userMoved.current = true;
    fit({ x: b.x, y: 0, w: b.w, h: Math.min(b.h, b.viewH * 1.4) });
  };
  const focusBoardRef = useRef(focusBoard);
  focusBoardRef.current = focusBoard;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, select")) return;
    if (e.key === " " && !space) {
      e.preventDefault();
      setSpace(true);
    } else if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      void undo();
    } else if ((e.ctrlKey || e.metaKey) && (e.key === "d" || e.key === "D")) {
      e.preventDefault();
      if (picked) void runEdit(picked.path, { op: "duplicate", id: picked.kv, tag: picked.tag });
    } else if ((e.key === "Delete" || e.key === "Backspace") && sheetSel) {
      e.preventDefault();
      removeSheetThing(sheetSel);
    } else if ((e.key === "Delete" || e.key === "Backspace") && picked && edit) {
      e.preventDefault();
      void runEdit(picked.path, { op: "delete", id: picked.kv, tag: picked.tag });
    } else if (e.ctrlKey || e.metaKey || e.altKey) return;
    else if (e.key === "v" || e.key === "V") setTool("select");
    else if (e.key === "h" || e.key === "H") setTool("hand");
    else if ((e.key === "a" || e.key === "A") && !moodId) setTool("area");
    else if ((e.key === "f" || e.key === "F") && !moodId) setTool("frame");
    else if (e.key === "n" || e.key === "N") setTool("note");
    else if (e.key === "p" || e.key === "P") setTool("pen");
    else if (e.key === "+" || e.key === "=") zoomBy(1);
    else if (e.key === "-") zoomBy(-1);
    else if (e.key === "0") zoomTo(1);
    else if (e.key === "!" || (e.shiftKey && e.key === "1")) {
      userMoved.current = false;
      fit();
    }
    else if (e.key === "Escape") {
      // A button that disappears with what Esc closes (a note's colour dot) must not take the keys with it
      stageRef.current?.focus({ preventScroll: true });
      if (placing) setPlacing(null);
      else if (addOpen) setAddOpen(false);
      else if (tweaksOpen) setTweaksOpen(false);
      else if (frameForm) setFrameForm(null);
      else if (penAsk) setPenAsk(null);
      else if (tool === "frame" || tool === "note" || tool === "pen") setTool("select");
      else if (sheetSel) setSheetSel(null);
      else if (menu || secMenu) (setMenu(null), setSecMenu(null));
      else if (area) setArea(null);
      else if (picked) pickPart(null);
      else setSelected(null);
    }
  };

  // ---------------------------------------------------------------- board actions
  const frameUrl = (b: KanvasBoard, viewH: number) => {
    if (!base) return null;
    const rel = b.path.split("/").map(encodeURIComponent).join("/");
    return `${base}${rel}?kh=${viewH}&v=${b.updatedAt ?? 0}.${reloadSeq[b.path] ?? 0}`;
  };

  /** Quick PNG of a section (its ⋯ menu), with the last chosen sharpness */
  const download = async (b: KanvasBoard, section: { index: number; name: string }) => {
    setMenu(null);
    p.onToast(t("Membuat gambar…"));
    try {
      const prefs = loadExportPrefs();
      await downloadKanvas(
        b.path,
        { device, part: "section", section: section.index, format: "png", scale: prefs.scale, transparent: false, ...(graphic && b.w && b.h ? { w: b.w, h: b.h } : {}) },
        pngName(b.path, section.name)
      );
      p.onToast(t("Gambar diunduh"));
    } catch (e) {
      p.onToast((e as Error)?.message || t("Gagal membuat gambar"));
    }
  };

  /** Salin kode: the section's HTML with the CSS that styles it, on the clipboard */
  const copyCode = async (b: KanvasBoard, s: { kv: number | null; tag: string }) => {
    setSecMenu(null);
    if (s.kv === null) return;
    p.onToast(t("Menyiapkan kode…"));
    try {
      const text = await kanvasSectionCode(b.path, s.kv, s.tag);
      await navigator.clipboard.writeText(text);
      p.onToast(t("Kode section disalin"));
    } catch (e) {
      p.onToast((e as Error)?.message || t("Gagal menyalin kode"));
    }
  };

  const addSection = (b: KanvasBoard) => {
    p.onCompose(`${mentionToken(b.path)} ${t("tambahkan section baru di bagian bawah:")} `);
  };

  // ---------------------------------------------------------------- direct edits (Edit view)
  const accent = useMemo(() => {
    const v = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    return /^#[0-9a-f]{3,8}$/i.test(v) ? v : "#b4692e";
  }, []);

  /** Tell a board whether Edit view is on, and which of its parts is picked */
  const tellBoard = useCallback(
    (path: string, sel: number | null) => {
      frames.current.get(path)?.contentWindow?.postMessage({ kanvas: 1, type: "edit", on: edit, sel, color: accent, z: camZ.current }, "*");
    },
    [edit, accent]
  );
  const camZ = useRef(cam.z);
  camZ.current = cam.z;
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  useEffect(() => {
    for (const path of frames.current.keys()) tellBoard(path, pickedRef.current?.path === path ? pickedRef.current.kv : null);
    if (!edit) (setPicked(null), setSecMenu(null), setPlacing(null));
  }, [edit, tellBoard]);

  /** Tambah: tell the boards which part the next click places (or that placing ended) */
  const tellPlacing = useCallback((path?: string) => {
    const pl = placingRef.current;
    const free = pl ? FREE_PARTS.find((f) => f.kind === pl.kind) : undefined;
    const msg = { kanvas: 1, type: "place", on: !!pl, kind: pl?.kind, block: !!pl && isBlockPart(pl.kind), w: free?.w, h: free?.h };
    for (const [p2, frame] of frames.current) if (!path || p2 === path) frame.contentWindow?.postMessage(msg, "*");
  }, []);
  useEffect(() => tellPlacing(), [placing, edit, tellPlacing]);

  // Zoom → the boards keep guide snapping and the resize handle the same size on screen
  useEffect(() => {
    if (!edit) return;
    const id = setTimeout(() => {
      for (const frame of frames.current.values()) frame.contentWindow?.postMessage({ kanvas: 1, type: "zoom", z: cam.z }, "*");
    }, 120);
    return () => clearTimeout(id);
  }, [cam.z, edit]);

  const pickPart = (part: PickedPart | null) => {
    const prev = pickedRef.current;
    if (prev && prev.path !== part?.path) tellBoard(prev.path, null);
    setPicked(part);
  };

  /** A board was (re)loaded: Edit view state, and the part to keep selected after an edit */
  const onFrameLoad = (path: string) => {
    const again = reselect.current[path];
    delete reselect.current[path];
    tellBoard(path, again !== undefined ? again : pickedRef.current?.path === path ? pickedRef.current.kv : null);
    if (placingRef.current) tellPlacing(path);
    const win = frames.current.get(path)?.contentWindow;
    if (pausedRef.current[path]) win?.postMessage({ kanvas: 1, type: "motion", paused: true }, "*");
    if (tweaksRef.current) win?.postMessage({ kanvas: 1, type: "look" }, "*");
    if (layersRef.current) win?.postMessage({ kanvas: 1, type: "layers" }, "*");
  };

  /** Play / pause the motion of one board (CSS animations, videos, three.js / GSAP loops) */
  const togglePause = (path: string) => {
    const next = !pausedRef.current[path];
    setPaused((m) => ({ ...m, [path]: next }));
    frames.current.get(path)?.contentWindow?.postMessage({ kanvas: 1, type: "motion", paused: next }, "*");
  };

  const touchBoard = (path: string, updatedAt: number) => {
    // New file time on the board → its frame reloads once (the project list later reports the same time)
    setProjects((prev) =>
      prev
        ? prev.map((pr) => ({
            ...pr,
            pages: pr.pages.map((pg) => ({ ...pg, boards: pg.boards.map((b) => (b.path === path ? { ...b, updatedAt: Math.max(updatedAt, (b.updatedAt ?? 0) + 1) } : b)) })),
          }))
        : prev
    );
  };

  // One edit at a time, in order (a colour picked right after typing waits for the text to be written)
  const runEdit = (path: string, change: KanvasEdit | "undo") => {
    const next = editQueue.current.then(() => doEdit(path, change));
    editQueue.current = next.catch(() => {});
    return next;
  };
  const doEdit = async (path: string, change: KanvasEdit | "undo") => {
    try {
      const r = await editKanvasBoard(path, change);
      lastEdited.current = path;
      setUndoLeft((u) => ({ ...u, [path]: r.undo }));
      reselect.current[path] = r.select;
      if (r.select === null && pickedRef.current?.path === path) setPicked(null);
      touchBoard(path, r.updatedAt);
      return r;
    } catch (e) {
      p.onToast((e as Error)?.message || t("Gagal mengubah papan"));
      if (e instanceof KanvasEditError && e.code === "noundo") setUndoLeft((u) => ({ ...u, [path]: 0 }));
      if (e instanceof KanvasEditError && e.code === "stale") {
        reselect.current[path] = null;
        setPicked(null);
        setReloadSeq((r) => ({ ...r, [path]: (r[path] ?? 0) + 1 }));
        load();
      }
      return null;
    }
  };

  const undo = async () => {
    const path = lastEdited.current;
    if (!path || !undoLeft[path]) return;
    await runEdit(path, "undo");
  };

  /** Colour / font / size / alignment of the picked part: shown at once, written to the file a moment later */
  const setStyle = (styles: Record<string, string | null>, now = false) => {
    const part = pickedRef.current;
    if (!part) return;
    frames.current.get(part.path)?.contentWindow?.postMessage({ kanvas: 1, type: "style", kv: part.kv, styles }, "*");
    window.clearTimeout(styleTimer.current);
    const write = () => void runEdit(part.path, { op: "style", id: part.kv, tag: part.tag, styles });
    if (now) write();
    else styleTimer.current = window.setTimeout(write, 450);
  };

  onFrameMsg.current = (path, d) => {
    switch (d.type) {
      case "size": {
        if (typeof d.h !== "number") return;
        const sections: Section[] = Array.isArray(d.sections)
          ? (d.sections as Record<string, unknown>[])
              .filter((s) => s && typeof s.top === "number" && typeof s.height === "number")
              .slice(0, 80)
              .map((s) => ({
                name: String(s.name ?? "").slice(0, 40),
                top: s.top as number,
                height: s.height as number,
                kv: typeof s.kv === "number" && Number.isInteger(s.kv) ? s.kv : null,
                space: s.space === true,
                tag: typeof s.tag === "string" && /^[a-z][a-z0-9-]*$/.test(s.tag) ? s.tag : "section",
                scroll: isScrollPreset(s.scroll) ? s.scroll : "",
              }))
          : [];
        setSizes((prev) => ({ ...prev, [path]: { h: Math.min(MAX_BOARD_HEIGHT, Math.max(1, Math.round(d.h as number))), sections } }));
        return;
      }
      case "select": {
        if (!edit) return;
        if (typeof d.kv !== "number") {
          if (pickedRef.current?.path === path) setPicked(null);
          return;
        }
        const st = (d.style ?? {}) as Record<string, unknown>;
        const sec = d.section as { kv?: unknown; name?: unknown } | null;
        const r = (d.rect ?? {}) as Record<string, unknown>;
        const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
        pickPart({
          path,
          kv: d.kv,
          tag: String(d.tag ?? "div").slice(0, 30),
          cls: String(d.cls ?? "").slice(0, 80),
          text: String(d.text ?? "").slice(0, 120),
          textOnly: d.textOnly === true,
          free: d.free === true,
          hidden: d.hidden === true,
          canMoveUp: d.canMoveUp === true,
          canMoveDown: d.canMoveDown === true,
          anim: isAnimPreset(d.anim) ? d.anim : "",
          cross: d.cross === true,
          section: sec && typeof sec.kv === "number" ? { kv: sec.kv, name: String(sec.name ?? "").slice(0, 40) } : null,
          rect: { x: num(r.x), y: num(r.y), w: num(r.w), h: num(r.h) },
          style: {
            color: String(st.color ?? ""),
            background: String(st.background ?? ""),
            fontFamily: String(st.fontFamily ?? ""),
            fontSize: num(st.fontSize) || 16,
            fontWeight: String(st.fontWeight ?? ""),
            textAlign: String(st.textAlign ?? ""),
            padding: num(st.padding),
            margin: num(st.margin),
            gap: num(st.gap),
          },
          fonts: Array.isArray(d.fonts) ? d.fonts.filter((f): f is string => typeof f === "string").map((f) => f.slice(0, 60)).slice(0, 12) : [],
        });
        setSelected(path);
        // Keys (Delete, Ctrl+D, Ctrl+Z, Esc) work right away, also when the chat box had the focus
        if (!(document.activeElement instanceof HTMLIFrameElement)) stageRef.current?.focus({ preventScroll: true });
        return;
      }
      case "text":
        if (edit && typeof d.kv === "number" && typeof d.text === "string" && typeof d.tag === "string") void runEdit(path, { op: "text", id: d.kv, tag: d.tag, text: d.text });
        return;
      case "key": {
        const part = pickedRef.current;
        const key = String(d.key ?? "");
        if (d.ctrl && /^z$/i.test(key)) void undo();
        else if (d.ctrl && /^d$/i.test(key) && part) void runEdit(part.path, { op: "duplicate", id: part.kv, tag: part.tag });
        else if ((key === "Delete" || key === "Backspace") && part) void runEdit(part.path, { op: "delete", id: part.kv, tag: part.tag });
        else if (key === "Escape") {
          if (placingRef.current) setPlacing(null);
          else pickPart(null);
        }
        return;
      }
      case "wheel": {
        const frame = frames.current.get(path);
        if (!frame) return;
        const r = frame.getBoundingClientRect();
        const z = r.width / (frame.offsetWidth || 1);
        const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
        wheel({ deltaX: n(d.dx), deltaY: n(d.dy), deltaMode: n(d.mode), ctrl: d.ctrl === true, shift: d.shift === true, clientX: r.left + n(d.x) * z, clientY: r.top + n(d.y) * z });
        return;
      }
      case "hint":
        p.onToast(t("Teks ini bercampur dengan bagian lain. Klik bagian yang lebih kecil, atau minta AI mengubahnya."));
        return;
      case "drop":
        void onDrop(path, d);
        return;
      case "moved": {
        if (!edit || typeof d.kv !== "number" || typeof d.tag !== "string" || typeof d.x !== "number" || typeof d.y !== "number") return;
        const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
        const w = n(d.w);
        const h = n(d.h);
        // Dragged partly out of its section: it shows over the edge from now on (Inspector: "Lewat tepi")
        const out = d.out === true;
        if (out) p.onToast(t("Elemen ini sekarang boleh keluar dari section-nya dan tampil di atas section lain."));
        void runEdit(path, { op: "place", id: d.kv, tag: d.tag, x: Math.round(d.x), y: Math.round(d.y), ...(w ? { w: Math.round(w) } : {}), ...(h ? { h: Math.round(h) } : {}), ...(out ? { cross: true } : {}) });
        return;
      }
      case "look":
        setLooks((m) => ({ ...m, [path]: readLook(d) }));
        return;
      case "layers":
        if (Array.isArray(d.tree)) setLayersByBoard((m) => ({ ...m, [path]: d.tree as KanvasLayerNode[] }));
        return;
    }
  };

  /** A click in Place mode: the part lands there, in the look of that spot */
  const onDrop = async (path: string, d: Record<string, unknown>) => {
    const pl = placingRef.current;
    if (!pl || !edit) return;
    setPlacing(null);
    const theme = dropTheme(d.theme);
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);
    if (isBlockPart(pl.kind)) {
      const before = num(d.before);
      const after = num(d.after);
      await runEdit(path, { op: "block", kind: pl.kind, theme, ...(before !== undefined ? { before } : after !== undefined ? { after } : {}) });
      return;
    }
    if (!isFreePart(pl.kind)) return;
    const into = num(d.into);
    const x = num(d.x);
    const y = num(d.y);
    if (into === undefined || x === undefined || y === undefined) return;
    const size = FREE_PARTS.find((f) => f.kind === pl.kind)!;
    let src: string | undefined;
    let h: number = size.h;
    if (pl.file) {
      p.onToast(t("Mengunggah gambar…"));
      try {
        src = await uploadKanvasAsset(path, pl.file);
        // Keep the picture's own shape
        const bmp = await createImageBitmap(pl.file).catch(() => null);
        if (bmp && bmp.width > 0) h = Math.round((size.w * bmp.height) / bmp.width);
        bmp?.close();
      } catch (e) {
        p.onToast((e as Error)?.message || t("Gagal mengunggah gambar"));
        return;
      }
    }
    await runEdit(path, {
      op: "insert",
      kind: pl.kind,
      into,
      ...(typeof d.intoTag === "string" && d.intoTag ? { intoTag: d.intoTag } : {}),
      x,
      y,
      w: size.w,
      h,
      relative: d.relative === true,
      theme,
      ...(src ? { src } : {}),
    });
  };

  /** Tambah menu: pick a part, then click on a board to place it */
  const startPlacing = (kind: string) => {
    setAddOpen(false);
    if (kind === "upload") {
      uploadRef.current?.click();
      return;
    }
    setEdit(true);
    setTool("select");
    pickPart(null);
    setPlacing({ kind });
  };

  // ---------------------------------------------------------------- Bingkai (new empty board)
  const openFrameForm = (size: { w: number; h: number } | null, newProject = false) => {
    const first = boards[0];
    const w = size?.w ?? (graphic && first?.w ? first.w : 1080);
    const h = size?.h ?? (graphic && first?.h ? first.h : graphic ? 1080 : DEVICE_SIZE[device].h);
    setFrameForm({ w, h, drawn: !!size, newProject });
  };
  const makeFrame = async (req: KanvasFrameRequest) => {
    try {
      const out = await createKanvasFrame(req);
      setFrameForm(null);
      setTool("select");
      pendingFocus.current = out.path;
      if (req.newProject) setSlug(out.slug);
      p.onToast(t("Bingkai dibuat"));
      load();
    } catch (e) {
      p.onToast((e as Error)?.message || t("Gagal membuat bingkai"));
    }
  };
  // The new board's page is shown and the canvas moves to it
  useEffect(() => {
    const want = pendingFocus.current;
    if (!want || !projects) return;
    for (const pr of projects) {
      const i = pageOf(pr, want);
      if (i < 0) continue;
      pendingFocus.current = null;
      focusAfter.current = want;
      setSlug(pr.slug);
      setPageIdx(i);
      setSelected(want);
      if (pr.kind !== "graphic") setEdit(true);
      return;
    }
  }, [projects]);
  useEffect(() => {
    const want = focusAfter.current;
    if (!want || !boxes.some((b) => b.board.path === want)) return;
    focusAfter.current = null;
    const id = requestAnimationFrame(() => focusBoardRef.current(want));
    return () => cancelAnimationFrame(id);
  }, [boxes]);

  /** Rapikan untuk HP: the AI makes one board fit phones and tablets (the canvas switches to HP to watch it) */
  const tidyForPhone = (b: KanvasBoard) => {
    setMenu(null);
    p.onCompose(tidyPrompt(mentionToken(b.path)));
    setDevice("hp");
  };

  /** "Minta AI": the chat box gets the board + exactly which part to change */
  const askAiPart = (part: PickedPart) => {
    const where = part.section ? ` ${t("(di section \"{name}\")", { name: part.section.name })}` : "";
    p.onCompose(`${mentionToken(part.path)} ${t("ubah hanya bagian ini:")} ${partLabel(part)}${where}. ${t("Ubah jadi:")} `);
  };
  const askAiSection = (path: string, s: Section) => {
    p.onCompose(`${mentionToken(path)} ${t("ubah hanya section \"{name}\":", { name: s.name })} `);
  };
  const askAiSpace = (path: string, s: Section) => {
    p.onCompose(`${mentionToken(path)} ${t("isi ruang kosong \"{name}\" (tinggi {h} px) dengan:", { name: s.name, h: Math.round(s.height) })} `);
  };
  const askAiArea = (a: AreaBox) => {
    const secs = sizes[a.path]?.sections ?? [];
    const i = sectionAt(secs, a.y + a.h / 2);
    const where = i >= 0 ? ` ${t("(di section \"{name}\")", { name: secs[i]!.name || String(i + 1) })}` : "";
    const box = { x: Math.round(a.x), y: Math.round(a.y), w: Math.round(a.w), h: Math.round(a.h), dw: graphic ? Math.round(boxes.find((b) => b.board.path === a.path)?.w ?? dev.w) : dev.w };
    p.onCompose(`${mentionToken(a.path)} ${t("isi area ini: x {x}, y {y}, lebar {w} px, tinggi {h} px (layar {dw} px)", box)}${where}. ${t("Isinya:")} `);
    setArea(null);
  };

  // ---------------------------------------------------------------- sticky notes, Pen, moodboards (stage 6a)
  /** Middle of what the canvas shows (canvas px) */
  const viewCenter = () => {
    const el = stageRef.current;
    return { x: ((el?.clientWidth ?? 800) / 2 - cam.x) / cam.z, y: ((el?.clientHeight ?? 600) / 2 - cam.y) / cam.z };
  };
  const addNote = (x: number, y: number) => {
    // About 210 px wide on screen, whatever the zoom
    const w = Math.round(Math.min(2000, Math.max(120, 210 / cam.z)));
    const n: KanvasNote = { id: sheetId(), x: Math.round(x), y: Math.round(y), w, h: Math.round(w * 0.72), text: "", color: "yellow" };
    setSheet({ ...sheet, notes: [...sheet.notes, n].slice(-300) });
    setSheetSel(n.id);
    setTool("select");
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(`[data-note="${n.id}"] textarea`)?.focus({ preventScroll: true }));
  };
  const addMoodItem = (item: Omit<KanvasMoodItem, "id">) => {
    const it: KanvasMoodItem = { ...item, id: sheetId() };
    setSheet({ ...sheet, items: [...(sheet.items ?? []), it].slice(-200) });
    setSheetSel(it.id);
    setTool("select");
  };
  const removeSheetThing = (id: string) => {
    setSheet({ ...sheet, notes: sheet.notes.filter((n) => n.id !== id), strokes: sheet.strokes.filter((x) => x.id !== id), ...(sheet.items ? { items: sheet.items.filter((i) => i.id !== id) } : {}) });
    setSheetSel(null);
    if (penAsk === id) setPenAsk(null);
  };
  const finishStroke = (pts: number[]) => {
    if (pts.length < 4) return;
    const stroke = { id: sheetId(), points: pts.slice(0, 4000), color: PEN_COLOR, width: Math.round(Math.min(40, Math.max(1, 3 / cam.z)) * 10) / 10 };
    setSheet({ ...sheet, strokes: [...sheet.strokes, stroke].slice(-300) });
    const r = strokeBox(pts);
    if (!moodId && r.w * cam.z >= 10 && r.h * cam.z >= 10 && boardUnder(boxes, r) >= 0) setPenAsk(stroke.id);
  };
  /** Pena: the chat box gets the board + the spot the user circled */
  const askAiPen = (id: string) => {
    setPenAsk(null);
    const st = sheet.strokes.find((x) => x.id === id);
    if (!st) return;
    const r = strokeBox(st.points);
    const b = boxes[boardUnder(boxes, r)];
    if (!b) return;
    const x0 = Math.max(0, r.x - b.x);
    const y0 = Math.max(0, r.y);
    const x1 = Math.min(b.w, r.x + r.w - b.x);
    const y1 = Math.min(b.h, r.y + r.h);
    const secs = sizes[b.board.path]?.sections ?? [];
    const i = sectionAt(secs, (y0 + y1) / 2);
    const where = i >= 0 ? ` ${t("(di section \"{name}\")", { name: secs[i]!.name || String(i + 1) })}` : "";
    const box = { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0), dw: Math.round(b.w) };
    p.onCompose(`${mentionToken(b.board.path)} ${t("ubah bagian yang saya lingkari dengan pena: x {x}, y {y}, lebar {w} px, tinggi {h} px (layar {dw} px)", box)}${where}. ${t("Ubah jadi:")} `);
  };
  /** A sticky note's text goes to the chat box (with the board it sits on, or the moodboard) */
  const askAiNote = (n: KanvasNote) => {
    const text = n.text.trim().replace(/\s+/g, " ");
    if (!text) return;
    if (moodboard && project) {
      p.onCompose(`${t("Catatan dari moodboard \"{name}\" (proyek {slug}):", { name: moodboard.name, slug: project.slug })} "${text}" `);
      return;
    }
    const b = boxes[boardUnder(boxes, n)] ?? boxes.find((x) => x.board.path === selected) ?? boxes[0];
    p.onCompose(`${b ? `${mentionToken(b.board.path)} ` : ""}${t("ikuti catatan ini:")} "${text}" `);
  };
  const newMoodboard = async () => {
    const name = t("Moodboard {n}", { n: moodList.length + 1 });
    if (!project) {
      try {
        const r = await createKanvasMoodboard({ projectName: t("Moodboard"), name });
        setSlug(r.slug);
        setMood(r.id);
        load();
      } catch (e) {
        p.onToast((e as Error)?.message || t("Gagal membuat moodboard"));
      }
      return;
    }
    if (!sheetStore.notes) return;
    if (moodList.length >= 20) {
      p.onToast(t("Paling banyak 20 moodboard per proyek."));
      return;
    }
    const id = sheetId();
    sheetStore.update((n) => ({ ...n, moodboards: [...n.moodboards, { id, name, sheet: emptySheet(true) }] }), true);
    setMood(id);
    setTool("select");
    setEdit(false);
    setTimeout(load, 400);
  };
  const deleteMoodboard = () => {
    if (!moodId) return;
    const id = moodId;
    sheetStore.update((n) => ({ ...n, moodboards: n.moodboards.filter((m) => m.id !== id) }), true);
    setMood(null);
    setTimeout(load, 400);
  };
  const addPictures = async (files: File[]) => {
    if (!project || !moodId) return;
    const pics = files.filter((f) => /^image\/(png|jpeg|webp|gif|avif)$/.test(f.type)).slice(0, 12);
    if (!pics.length) {
      p.onToast(t("Pilih gambar PNG, JPG, WebP, GIF, atau AVIF."));
      return;
    }
    const mid = moodId;
    const slugNow = project.slug;
    const c = viewCenter();
    const max = Math.round(Math.min(4000, 260 / cam.z));
    const gap = Math.round(24 / cam.z);
    const items: KanvasMoodItem[] = [];
    let x = c.x - max / 2;
    setMoodBusy(true);
    p.onToast(t("Mengunggah gambar…"));
    try {
      for (const f of pics) {
        const src = await uploadMoodImage(slugNow, f, f.name || "gambar");
        const size = await createImageBitmap(f)
          .then((b) => {
            const r = { w: b.width, h: b.height };
            b.close();
            return r;
          })
          .catch(() => ({ w: 0, h: 0 }));
        const fit = fitPicture(size.w, size.h, max);
        items.push({ id: sheetId(), kind: "image", x: Math.round(x), y: Math.round(c.y - fit.h / 2), w: fit.w, h: fit.h, src });
        x += fit.w + gap;
      }
    } catch (e) {
      p.onToast((e as Error)?.message || t("Gagal mengunggah gambar"));
    } finally {
      setMoodBusy(false);
    }
    if (!items.length) return;
    sheetStore.update((n) => ({ ...n, moodboards: n.moodboards.map((m) => (m.id === mid ? { ...m, sheet: { ...m.sheet, items: [...(m.sheet.items ?? []), ...items].slice(-200) } } : m)) }));
    p.onToast(items.length === 1 ? t("Gambar ditambahkan") : t("{n} gambar ditambahkan", { n: items.length }));
  };
  /** Desain dari moodboard: Desain mode + a message that points the AI at the moodboard */
  const askMood = () => {
    if (!project || !moodboard) return;
    void sheetStore.flush();
    p.onDesignMode();
    p.onCompose(`${t("Buat desain dari moodboard \"{name}\" di proyek {slug} (lihat dulu moodboard-nya).", { name: moodboard.name, slug: project.slug })} `);
  };
  const captureUrl = async (url: string) => {
    if (!project || !moodId) return;
    setMoodBusy(true);
    p.onToast(t("Mengambil referensi website…"));
    try {
      await sheetStore.flush();
      const res = await captureMoodboardUrl({ project: project.slug, moodboardId: moodId, url });
      sheetStore.replace(res.notes);
      p.onToast(t("Referensi dari {host} ditambahkan", { host: res.host }));
    } catch (e) {
      p.onToast((e as Error)?.message || t("Gagal mengambil referensi website"));
    } finally {
      setMoodBusy(false);
    }
  };

  // Bottom edge of a board: drag down to add empty space (one "Ruang kosong" section at the end)
  const onGrowDown = (e: RPointerEvent<HTMLDivElement>, path: string) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setGrow({ path, startY: e.clientY, extra: 0 });
  };
  const onGrowMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (!grow) return;
    setGrow({ ...grow, extra: Math.max(0, Math.min(3000, (e.clientY - grow.startY) / cam.z)) });
  };
  const onGrowUp = () => {
    const g = grow;
    setGrow(null);
    if (!g || g.extra < 24) return;
    const secs = sizes[g.path]?.sections ?? [];
    const last = secs[secs.length - 1];
    const extra = Math.round(g.extra);
    if (last?.space && last.kv !== null) void runEdit(g.path, { op: "height", id: last.kv, tag: last.tag, mode: "fixed", px: Math.round(last.height) + extra });
    else void runEdit(g.path, { op: "space", px: extra, name: t("Ruang kosong"), ...(last?.kv != null ? { after: last.kv } : {}) });
  };

  // Section grip: drag up / down to change the order
  const onSecDown = (e: RPointerEvent<HTMLButtonElement>, path: string, from: number) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSecMenu(null);
    setSecDrag({ path, from, startY: e.clientY, dy: 0 });
  };
  const onSecMove = (e: RPointerEvent<HTMLButtonElement>) => {
    if (!secDrag) return;
    setSecDrag({ ...secDrag, dy: (e.clientY - secDrag.startY) / cam.z });
  };
  const onSecUp = () => {
    const d = secDrag;
    setSecDrag(null);
    if (!d || Math.abs(d.dy) < 6) return;
    const secs = sizes[d.path]?.sections ?? [];
    const s = secs[d.from];
    if (!s || s.kv === null) return;
    const to = dropIndex(secs, d.from, s.top + s.height / 2 + d.dy);
    const where = moveFor(secs, d.from, to);
    if (where) void runEdit(d.path, { op: "move", id: s.kv, tag: s.tag, ...where });
  };

  useBackLayer(viewing !== null, () => setViewing(null));
  useBackLayer(building && viewing === null, () => setBuilding(false));
  // Another project: its own build panel
  useEffect(() => setBuilding(false), [slug]);
  useBackLayer(menu !== null, () => setMenu(null));
  useBackLayer(frameForm !== null, () => setFrameForm(null));
  useBackLayer(addOpen, () => setAddOpen(false));
  useBackLayer(tweaksOpen, () => setTweaksOpen(false));

  // Tweaks: the board it works on (the selected one, else the first), asked for its colours when the panel opens
  const tweakBoard = boards.find((b) => b.path === selected) ?? boards[0] ?? null;
  useEffect(() => {
    if (!tweaksOpen || !tweakBoard) return;
    frames.current.get(tweakBoard.path)?.contentWindow?.postMessage({ kanvas: 1, type: "look" }, "*");
  }, [tweaksOpen, tweakBoard?.path]);
  useEffect(() => {
    if (!layersOpen || !tweakBoard) return;
    frames.current.get(tweakBoard.path)?.contentWindow?.postMessage({ kanvas: 1, type: "layers" }, "*");
  }, [layersOpen, tweakBoard?.path]);
  const recolor = async (path: string, from: string, to: string) => {
    const r = await runEdit(path, { op: "recolor", from, to });
    if (r && !r.changed) p.onToast(t("Warna ini tidak ada di kode papan (mungkin dibuat oleh skrip). Minta AI mengubahnya."));
    return !!r?.changed;
  };
  const applyProjectTheme = async (style: KanvasProjectStyle) => {
    if (!project) return;
    try {
      const res = await saveKanvasProjectStyle(project.slug, style);
      setReloadSeq((prev) => {
        const next = { ...prev };
        for (const pg of project.pages) for (const b of pg.boards) next[b.path] = (next[b.path] ?? 0) + 1;
        return next;
      });
      load();
      p.onToast(
        Object.keys(res.style).length
          ? t("Gaya proyek diterapkan ke {n} papan", { n: res.updatedBoards })
          : t("Gaya proyek direset")
      );
    } catch (e) {
      p.onToast((e as Error)?.message || t("Gagal menyimpan gaya proyek"));
    }
  };

  // ---------------------------------------------------------------- render
  const grid = Math.max(8, 24 * cam.z);
  const stageStyle: CSSProperties = {
    backgroundSize: `${grid}px ${grid}px`,
    backgroundPosition: `${cam.x}px ${cam.y}px`,
    cursor: tool === "hand" || space ? (drag.current?.moved ? "grabbing" : "grab") : tool === "area" || tool === "frame" || tool === "pen" ? "crosshair" : tool === "note" ? "copy" : "default",
  };
  const inv = 1 / cam.z;

  return (
    <section className={`kanvas ${p.fullscreen ? "full" : ""}`} aria-label="Kanvas">
      <header className="kv-bar">
        <div className="kv-bar-left">
          <span className="kv-title">
            <IconPalette size={15} />
            Kanvas
          </span>
          <button type="button" className="ghost-icon kv-desk-only" onClick={() => setDevOpen(true)} title={t("Buka proyek yang sudah ada (React, Vite, Next.js, HTML)")} aria-label={t("Buka proyek yang sudah ada (React, Vite, Next.js, HTML)")}>
            <IconFolderOpen size={15} />
          </button>
          {projects && projects.length > 0 && (
            <select className="kv-select" value={project?.slug ?? ""} onChange={(e) => (setSlug(e.target.value), setPageIdx(0), setMood(null))} aria-label={t("Proyek")}>
              {projects.map((pr) => (
                <option key={pr.slug} value={pr.slug}>
                  {pr.name}
                </option>
              ))}
            </select>
          )}
          {project && (
            <select
              className="kv-select"
              value={moodId ? `m:${moodId}` : `p:${Math.min(pageIdx, project.pages.length - 1)}`}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "new") void newMoodboard();
                else if (v.startsWith("m:")) (setMood(v.slice(2)), setEdit(false), setTool("select"));
                else (setMood(null), setPageIdx(Number(v.slice(2))));
              }}
              aria-label={t("Halaman")}
            >
              {project.pages.map((pg, i) => (
                <option key={pg.name + i} value={`p:${i}`}>
                  {pageLabel(pg.name)}
                </option>
              ))}
              {moodList.length > 0 && (
                <optgroup label={t("Moodboard")}>
                  {moodList.map((m) => (
                    <option key={m.id} value={`m:${m.id}`}>
                      {m.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <option value="new">{t("+ Moodboard baru")}</option>
            </select>
          )}
        </div>
        {project && (
          <div className="kv-bar-mid">
            <div className="kv-group kv-desk-only" role="radiogroup" aria-label={t("Alat")}>
              <button type="button" role="radio" aria-checked={tool === "select"} className={tool === "select" ? "on" : ""} onClick={() => setTool("select")} title={t("Pilih (V)")} aria-label={t("Pilih (V)")}>
                <IconPointer size={15} />
              </button>
              <button type="button" role="radio" aria-checked={tool === "hand"} className={tool === "hand" ? "on" : ""} onClick={() => setTool("hand")} title={t("Geser (H, atau tahan Spasi)")} aria-label={t("Geser (H, atau tahan Spasi)")}>
                <IconHand size={15} />
              </button>
              <button type="button" role="radio" aria-checked={tool === "area"} hidden={!!moodId} className={`kv-desk-only ${tool === "area" ? "on" : ""}`} onClick={() => setTool("area")} title={t("Area (A): tandai tempat, lalu minta AI mengisinya")} aria-label={t("Area (A): tandai tempat, lalu minta AI mengisinya")}>
                <IconArea size={15} />
              </button>
              <button type="button" role="radio" aria-checked={tool === "frame"} hidden={!!moodId} className={`kv-desk-only ${tool === "frame" ? "on" : ""}`} onClick={() => setTool("frame")} title={t("Bingkai (F): gambar papan kosong baru")} aria-label={t("Bingkai (F): gambar papan kosong baru")}>
                <IconFrame size={15} />
              </button>
              <button type="button" role="radio" aria-checked={tool === "note"} className={tool === "note" ? "on" : ""} onClick={() => setTool("note")} title={t("Catatan tempel (N): klik di kanvas untuk menaruh catatan")} aria-label={t("Catatan tempel (N): klik di kanvas untuk menaruh catatan")}>
                <IconSticky size={15} />
              </button>
              <button type="button" role="radio" aria-checked={tool === "pen"} className={tool === "pen" ? "on" : ""} onClick={() => setTool("pen")} title={t("Pena (P): lingkari bagian papan, lalu minta AI mengubahnya")} aria-label={t("Pena (P): lingkari bagian papan, lalu minta AI mengubahnya")}>
                <IconPen size={15} />
              </button>
            </div>
            <button type="button" hidden={!!moodId} className={`kv-btn kv-desk-only ${edit ? "on" : ""}`} aria-pressed={edit} onClick={() => setEdit((v) => !v)} title={t("Edit: pilih bagian papan untuk diubah langsung")}>
              <IconPencil size={14} />
              <span className="kv-btn-text">{t("Edit")}</span>
            </button>
            <button
              type="button"
              hidden={!!moodId}
              className={`kv-btn kv-desk-only ${layersOpen ? "on" : ""}`}
              aria-pressed={layersOpen}
              disabled={!boards.length}
              onClick={() => setLayersOpen((v) => !v)}
              title={t("Layer: lihat susunan section dan elemen, geser urutan, atau sembunyikan")}
            >
              <IconLayers size={14} />
              <span className="kv-btn-text">{t("Layer")}</span>
            </button>
            <div className="kv-add-wrap kv-desk-only" hidden={!!moodId}>
              <button type="button" className={`kv-btn ${addOpen || placing ? "on" : ""}`} aria-expanded={addOpen} aria-haspopup="menu" onClick={() => (setTweaksOpen(false), setAddOpen((v) => !v))} title={t("Tambah elemen atau section ke papan")} aria-label={t("Tambah")} disabled={!boards.length}>
                <IconPlus size={14} />
                <span className="kv-btn-text">{t("Tambah")}</span>
              </button>
              {addOpen && (
                <div className="menu-pop kv-menu kv-add-menu" role="menu">
                  <div className="menu-label">{t("Elemen")}</div>
                  {[...FREE_PARTS.map((f) => f.kind as string).slice(0, 4), "upload", ...FREE_PARTS.map((f) => f.kind as string).slice(4)].map((k) => {
                    const Icon = PART_ICON[k] ?? IconSquare;
                    return (
                      <button key={k} type="button" role="menuitem" className="menu-item" onClick={() => startPlacing(k)}>
                        <span>{addLabel(k)}</span>
                        <Icon size={14} />
                      </button>
                    );
                  })}
                  {!graphic && (
                    <>
                      <div className="menu-sep" />
                      <div className="menu-label">{t("Section siap pakai")}</div>
                      {BLOCK_PARTS.map((k) => (
                        <button key={k} type="button" role="menuitem" className="menu-item" onClick={() => startPlacing(k)}>
                          <span>{addLabel(k)}</span>
                          <IconLayout size={14} />
                        </button>
                      ))}
                    </>
                  )}
                  <div className="menu-foot">{t("Pilih, lalu klik di papan. Warna dan huruf mengikuti desainnya.")}</div>
                </div>
              )}
              <input
                ref={uploadRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  setEdit(true);
                  setTool("select");
                  pickPart(null);
                  setPlacing({ kind: "image", file });
                }}
              />
            </div>
            <div className="kv-add-wrap kv-desk-only" hidden={!!moodId}>
              <button
                type="button"
                className={`kv-btn ${tweaksOpen ? "on" : ""}`}
                aria-expanded={tweaksOpen}
                onClick={() => (setAddOpen(false), setTweaksOpen((v) => !v))}
                title={t("Tweaks: ganti warna utama dan latar desain sekaligus")}
                aria-label={t("Tweaks")}
                disabled={!boards.length}
              >
                <IconSliders size={14} />
                <span className="kv-btn-text">{t("Tweaks")}</span>
              </button>
              {tweaksOpen && tweakBoard && (
                <TweaksPanel
                  key={tweakBoard.path}
                  name={boardLabel(tweakBoard.title)}
                  look={looks[tweakBoard.path] ?? null}
                  graphic={graphic}
                  projectStyle={project.style}
                  onRecolor={(from, to) => recolor(tweakBoard.path, from, to)}
                  onFlow={(f) => void runEdit(tweakBoard.path, { op: "flow", ...f })}
                  onProjectStyle={(s) => void applyProjectTheme(s)}
                  onClose={() => setTweaksOpen(false)}
                />
              )}
            </div>
            {(edit || tweaksOpen || layersOpen) && (
              <button
                type="button"
                className="ghost-icon kv-desk-only"
                onClick={() => void undo()}
                disabled={!lastEdited.current || !undoLeft[lastEdited.current]}
                title={t("Batalkan perubahan terakhir (Ctrl+Z)")}
                aria-label={t("Batalkan perubahan terakhir (Ctrl+Z)")}
              >
                <IconUndo size={15} />
              </button>
            )}
            {!graphic && !moodId && (
              <div className="kv-group" role="radiogroup" aria-label={t("Ukuran layar")}>
                {DEVICES.map((d) => {
                  const Icon = DEVICE_ICON[d];
                  return (
                    <button key={d} type="button" role="radio" aria-checked={device === d} className={device === d ? "on" : ""} onClick={() => setDevice(d)} title={`${deviceName(d)} · ${DEVICE_SIZE[d].w} px`} aria-label={deviceName(d)}>
                      <Icon size={15} />
                    </button>
                  );
                })}
              </div>
            )}
            {!graphic && device !== "pc" && boards.length > 0 && (
              <button
                type="button"
                className="kv-btn kv-desk-only"
                onClick={() => tidyForPhone(boards.find((b) => b.path === selected) ?? boards[0]!)}
                title={t("Minta AI merapikan papan terpilih untuk HP dan tablet (tampilan PC tetap)")}
                aria-label={t("Rapikan untuk HP")}
              >
                <IconSparkles size={13} />
                <span className="kv-btn-text">{t("Rapikan untuk HP")}</span>
              </button>
            )}
          </div>
        )}
        <div className="kv-bar-right">
          {project && (
            <>
              <div className="kv-group">
                <button type="button" className="kv-zoom-step" onClick={() => zoomBy(-1)} title={t("Perkecil (-)")} aria-label={t("Perkecil (-)")}>
                  <IconMinus size={15} />
                </button>
                <button type="button" className="kv-zoom" onClick={() => zoomTo(1)} title={t("Ukuran asli (0)")}>
                  {Math.round(cam.z * 100)}%
                </button>
                <button type="button" className="kv-zoom-step" onClick={() => zoomBy(1)} title={t("Perbesar (+)")} aria-label={t("Perbesar (+)")}>
                  <IconPlus size={15} />
                </button>
                <button type="button" className="kv-zoom-step" onClick={() => ((userMoved.current = false), fit())} title={t("Tampilkan semua (Shift+1)")} aria-label={t("Tampilkan semua (Shift+1)")}>
                  <IconFit size={15} />
                </button>
              </div>
              <button
                type="button"
                className="kv-btn primary"
                onClick={() => setViewing(boards.find((b) => b.path === selected) ?? boards[0] ?? null)}
                disabled={!boards.length}
                title={t("Lihat papan seperti halaman sungguhan")}
              >
                <IconPlay size={13} />
                <span className="kv-btn-text">{t("Lihat")}</span>
              </button>
              {graphic && boards.length > 0 && (
                <button
                  type="button"
                  className="kv-btn kv-desk-only"
                  onClick={() => {
                    const b = boards.find((x) => x.path === selected) ?? boards[0]!;
                    setSelected(b.path);
                    focusBoard(b.path);
                    setMenu({ path: b.path, kind: "download" });
                  }}
                  title={t("Unduh papan yang dipilih")}
                  aria-label={t("Unduh")}
                >
                  <IconDownload size={13} />
                  <span className="kv-btn-text">{t("Unduh")}</span>
                </button>
              )}
              {!graphic && boards.length > 0 && (
                <span className="kv-build-anchor kv-desk-only">
                  <button
                    type="button"
                    className={`kv-btn${building ? " on" : ""}`}
                    onClick={() => setBuilding((v) => !v)}
                    title={project.kind === "app" ? t("Bangun aplikasi sungguhan dari layar-layar ini") : t("Jadikan desain ini website sungguhan")}
                    aria-label={project.kind === "app" ? t("Jadikan aplikasi") : t("Jadikan website")}
                    aria-expanded={building}
                  >
                    {project.kind === "app" ? <IconAppWindow size={13} /> : <IconGlobe size={13} />}
                    <span className="kv-btn-text">{project.kind === "app" ? t("Jadikan aplikasi") : t("Jadikan website")}</span>
                  </button>
                  {building && (
                    <KanvasBuild
                      key={project.slug}
                      project={project}
                      kind={project.kind === "app" ? "app" : "site"}
                      selected={selected}
                      onClose={() => setBuilding(false)}
                      onToast={p.onToast}
                      onView={(path) => setViewing({ path, title: path.split("/").slice(0, -1).join("/") })}
                      onChat={p.onBuildChat}
                    />
                  )}
                </span>
              )}
            </>
          )}
          <button type="button" className="ghost-icon kv-desk-only" onClick={p.onToggleFullscreen} title={p.fullscreen ? t("Keluar layar penuh") : t("Layar penuh")} aria-label={p.fullscreen ? t("Keluar layar penuh") : t("Layar penuh")}>
            {p.fullscreen ? <IconMinimize size={16} /> : <IconMaximize size={16} />}
          </button>
          <button type="button" className="ghost-icon kv-desk-only" onClick={p.onClose} title={t("Tutup Kanvas")} aria-label={t("Tutup Kanvas")}>
            <IconX size={16} />
          </button>
          {/* Phones: the Kanvas covers the chat; one tap goes back to it (the Kanvas button brings this back) */}
          <button type="button" className="kv-btn kv-phone-only" onClick={p.onClose} title={t("Kembali ke chat (Kanvas tetap tersimpan)")}>
            <IconMessage size={14} />
            {t("Chat")}
          </button>
        </div>
      </header>

      {projects === null ? (
        <div className="kv-empty">{t("Memuat…")}</div>
      ) : !project ? (
        <div className="kv-empty">
          <IconPalette size={28} />
          <strong>{t("Belum ada desain")}</strong>
          <p>{t("Pilih mode Desain di kotak chat, lalu ceritakan website, aplikasi, atau grafis yang mau dibuat. Hasilnya muncul di sini.")}</p>
          <button type="button" className="btn-primary" onClick={p.onDesignMode}>
            {t("Pakai mode Desain")}
          </button>
          <button type="button" className="kv-btn" onClick={() => openFrameForm(null, true)}>
            <IconFrame size={14} />
            {t("Atau buat bingkai kosong sendiri")}
          </button>
          <button type="button" className="kv-btn kv-desk-only" onClick={() => void newMoodboard()}>
            <IconMoodboard size={14} />
            {t("Atau mulai dari moodboard")}
          </button>
          <button type="button" className="kv-btn kv-desk-only" onClick={() => setDevOpen(true)}>
            <IconFolderOpen size={14} />
            {t("Atau buka website yang sudah ada")}
          </button>
          {frameForm && <FrameDialog form={frameForm} project={null} page={null} onCancel={() => setFrameForm(null)} onCreate={(r) => void makeFrame(r)} />}
        </div>
      ) : (
        <div
          ref={stageRef}
          className={`kv-stage ${edit ? "editing" : ""} ${edit && tool === "select" && !space ? "pick" : ""} ${tool === "area" && !space ? "area-tool" : ""} ${placing ? "placing" : ""} ${moodId ? "mood" : ""}`}
          style={stageStyle}
          tabIndex={0}
          onDragOver={(e) => {
            if (moodId && e.dataTransfer.types.includes("Files")) e.preventDefault();
          }}
          onDrop={(e) => {
            if (!moodId || !e.dataTransfer.files.length) return;
            e.preventDefault();
            void addPictures([...e.dataTransfer.files]);
          }}
          onPaste={(e) => {
            if (!moodId || (e.target as HTMLElement).closest("input, textarea")) return;
            const files = [...e.clipboardData.files];
            if (!files.length) return;
            e.preventDefault();
            void addPictures(files);
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onKeyDown}
          onKeyUp={(e) => e.key === " " && setSpace(false)}
          onBlur={() => setSpace(false)}
        >
          <div className="kv-world" style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})` }}>
            {boxes.map(({ board: b, x, w, h, viewH }) => {
              const url = frameUrl(b, viewH);
              const secs = sizes[b.path]?.sections ?? [];
              const sel = selected === b.path;
              const screenW = w * cam.z;
              // Small on screen: only the name (tools on the selected board / when zoomed in)
              const roomy = screenW >= 190;
              return (
                <div key={b.path} className={`kv-board ${sel ? "selected" : ""}`} data-board={b.path} style={{ left: x, top: 0, width: w, height: h, outlineWidth: (sel ? 2 : 1) * inv }}>
                  <div className={menu?.path === b.path ? "kv-board-head open" : "kv-board-head"} style={{ width: w * cam.z, transform: `scale(${inv})` }}>
                    <span className="kv-board-name" title={b.path}>
                      {boardLabel(b.title)}
                      <small>
                        {screenW >= 120 ? (graphic && b.w && b.h ? `${b.w}×${b.h}` : `${w} px`) : null}
                      </small>
                    </span>
                    <span className="kv-board-tools" hidden={!roomy && !sel}>
                      <button
                        type="button"
                        className={paused[b.path] ? "on" : ""}
                        aria-pressed={!!paused[b.path]}
                        onClick={() => togglePause(b.path)}
                        title={paused[b.path] ? t("Jalankan gerakan di papan ini") : t("Jeda gerakan di papan ini")}
                        aria-label={paused[b.path] ? t("Jalankan gerakan di papan ini") : t("Jeda gerakan di papan ini")}
                      >
                        {paused[b.path] ? <IconZap size={13} /> : <IconPause size={13} />}
                      </button>
                      <button type="button" onClick={() => setViewing(b)} title={t("Lihat")} aria-label={t("Lihat")}>
                        <IconPlay size={13} />
                      </button>
                      <button type="button" onClick={() => focusBoard(b.path)} title={t("Fokus ke papan ini")} aria-label={t("Fokus ke papan ini")}>
                        <IconFit size={14} />
                      </button>
                      <button
                        type="button"
                        className={menu?.path === b.path && menu.kind === "download" ? "on" : ""}
                        onClick={() => setMenu((m) => (m?.path === b.path && m.kind === "download" ? null : { path: b.path, kind: "download" }))}
                        title={t("Unduh")}
                        aria-label={t("Unduh")}
                      >
                        <IconDownload size={14} />
                      </button>
                      <button type="button" onClick={() => setMenu((m) => (m?.path === b.path && m.kind === "more" ? null : { path: b.path, kind: "more" }))} title={t("Lainnya")} aria-label={t("Lainnya")}>
                        <IconMoreH size={14} />
                      </button>
                    </span>
                    {menu?.path === b.path && menu.kind === "download" && (
                      <KanvasExport
                        key={`${b.path}:${menu.initial ?? ""}`}
                        board={b}
                        pageBoards={page?.boards ?? [b]}
                        graphic={graphic}
                        device={device}
                        sections={secs}
                        picked={picked?.path === b.path ? { kv: picked.kv, tag: picked.tag } : null}
                        initial={menu.initial}
                        onClose={() => setMenu(null)}
                        onToast={p.onToast}
                      />
                    )}
                    {menu?.path === b.path && menu.kind === "more" && (
                      <div className="menu-pop kv-menu" role="menu">
                            <button type="button" className="menu-item" onClick={() => (setMenu(null), p.onCompose(`${mentionToken(b.path)} `))}>
                              <span>{t("Sebut di chat")}</span>
                              <IconAtSign size={14} />
                            </button>
                            {!graphic && (
                              <button type="button" className="menu-item" onClick={() => tidyForPhone(b)}>
                                <span>{t("Rapikan untuk HP")}</span>
                                <IconPhone size={14} />
                              </button>
                            )}
                            <button type="button" className="menu-item" onClick={() => (setMenu(null), setReloadSeq((r) => ({ ...r, [b.path]: (r[b.path] ?? 0) + 1 })))}>
                              <span>{t("Muat ulang")}</span>
                              <IconRefresh size={14} />
                            </button>
                      </div>
                    )}
                  </div>
                  {url && (
                    <iframe
                      ref={(el) => {
                        if (el) frames.current.set(b.path, el);
                        else frames.current.delete(b.path);
                      }}
                      key={url}
                      className="kv-frame"
                      src={url}
                      title={`${boardLabel(b.title)} · ${b.path}`}
                      width={w}
                      height={h}
                      // Opaque origin: the design cannot reach the Raffia API, the app's storage or the token
                      sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      tabIndex={-1}
                      onLoad={() => onFrameLoad(b.path)}
                    />
                  )}
                  {!graphic &&
                    secs.map((s, i) => {
                      if (!edit && !s.space) return null;
                      const dragging = secDrag?.path === b.path && secDrag.from === i;
                      const canEdit = edit && s.kv !== null;
                      const open = secMenu?.path === b.path && secMenu.index === i;
                      return (
                        <div
                          key={i}
                          className={`kv-section ${s.space ? "space" : ""} ${dragging ? "dragging" : ""} ${open ? "menu-open" : ""} ${edit ? "" : "quiet"}`}
                          style={{ top: s.top, height: s.height, borderTopWidth: i && edit ? 1.5 * inv : 0, transform: dragging ? `translateY(${secDrag!.dy}px)` : undefined }}
                        >
                          {edit && (
                            <span className="kv-section-tag" hidden={s.height * cam.z < 26 || screenW < 120} style={{ transform: `scale(${inv})` }}>
                              {canEdit && (
                                <button
                                  type="button"
                                  className="kv-grip"
                                  onPointerDown={(e) => onSecDown(e, b.path, i)}
                                  onPointerMove={onSecMove}
                                  onPointerUp={onSecUp}
                                  onPointerCancel={() => setSecDrag(null)}
                                  title={t("Tarik untuk memindah section")}
                                  aria-label={t("Tarik untuk memindah section")}
                                >
                                  <IconGrip size={12} />
                                </button>
                              )}
                              <span className="kv-section-name">{s.name || String(i + 1)}</span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  // Low on the screen: the menu opens upwards so it stays in view
                                  const st = stageRef.current?.getBoundingClientRect();
                                  const up = st ? e.currentTarget.getBoundingClientRect().top - st.top > st.height * 0.45 : false;
                                  setSecMenu(open ? null : { path: b.path, index: i, up });
                                  setFixedPx(String(Math.round(s.height)));
                                }}
                                title={t("Pengaturan section")}
                                aria-label={t("Pengaturan section")}
                                aria-expanded={open}
                              >
                                <IconMoreH size={12} />
                              </button>
                            </span>
                          )}
                          {open && (
                            <div
                              className={`menu-pop kv-menu kv-sec-menu ${secMenu.up ? "up" : ""}`}
                              role="menu"
                              style={secMenu.up ? { transform: `scale(${inv})`, top: "auto", bottom: s.height + 4 * inv } : { transform: `scale(${inv})`, top: 28 * inv }}
                            >
                              <div className="menu-label">{s.name || String(i + 1)}</div>
                              {canEdit && (
                                <>
                                  <div className="kv-sec-height">
                                    <span>
                                      <IconHeight size={13} />
                                      {t("Tinggi")}
                                    </span>
                                    <div className="dbar-seg">
                                      <button type="button" onClick={() => (setSecMenu(null), void runEdit(b.path, { op: "height", id: s.kv!, tag: s.tag, mode: "auto" }))}>
                                        {t("Otomatis")}
                                      </button>
                                      <button type="button" onClick={() => (setSecMenu(null), void runEdit(b.path, { op: "height", id: s.kv!, tag: s.tag, mode: "full" }))}>
                                        {t("Layar penuh")}
                                      </button>
                                    </div>
                                  </div>
                                  <form
                                    className="kv-sec-fixed"
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      const px = Number(fixedPx);
                                      if (!Number.isFinite(px) || px < 16) return;
                                      setSecMenu(null);
                                      void runEdit(b.path, { op: "height", id: s.kv!, tag: s.tag, mode: "fixed", px });
                                    }}
                                  >
                                    <span>{t("Tetap")}</span>
                                    <input type="number" min={16} max={8000} value={fixedPx} onChange={(e) => setFixedPx(e.target.value)} aria-label={t("Tinggi tetap (px)")} />
                                    <span>px</span>
                                    <button type="submit" className="kv-btn">
                                      {t("Pakai")}
                                    </button>
                                  </form>
                                  <label className="kv-sec-fixed kv-sec-effect">
                                    <span>{t("Efek gulir")}</span>
                                    <select
                                      className="kv-select"
                                      value={s.scroll}
                                      onChange={(e) => (setSecMenu(null), void runEdit(b.path, { op: "scroll", id: s.kv!, tag: s.tag, value: e.target.value || null }))}
                                    >
                                      {["", ...SCROLL_PRESETS].map((v) => (
                                        <option key={v} value={v}>
                                          {scrollLabel(v)}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  <div className="menu-sep" />
                                  <button type="button" className="menu-item" disabled={i === 0 || secs[i - 1]?.kv == null} onClick={() => (setSecMenu(null), void runEdit(b.path, { op: "move", id: s.kv!, tag: s.tag, before: secs[i - 1]!.kv! }))}>
                                    <span>{t("Naikkan")}</span>
                                    <IconChevronUp size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    className="menu-item"
                                    disabled={i === secs.length - 1 || secs[i + 1]?.kv == null}
                                    onClick={() => (setSecMenu(null), void runEdit(b.path, { op: "move", id: s.kv!, tag: s.tag, after: secs[i + 1]!.kv! }))}
                                  >
                                    <span>{t("Turunkan")}</span>
                                    <IconChevronDown size={14} />
                                  </button>
                                  <button type="button" className="menu-item" onClick={() => (setSecMenu(null), void runEdit(b.path, { op: "duplicate", id: s.kv!, tag: s.tag }))}>
                                    <span>{t("Duplikat")}</span>
                                    <IconCopy size={14} />
                                  </button>
                                  <button type="button" className="menu-item danger" onClick={() => (setSecMenu(null), void runEdit(b.path, { op: "delete", id: s.kv!, tag: s.tag }))}>
                                    <span>{t("Hapus")}</span>
                                    <IconTrash size={14} />
                                  </button>
                                  <div className="menu-sep" />
                                </>
                              )}
                              <button type="button" className="menu-item" onClick={() => (setSecMenu(null), askAiSection(b.path, s))}>
                                <span>{t("Minta AI ubah section ini")}</span>
                                <IconSparkles size={14} />
                              </button>
                              <button type="button" className="menu-item" onClick={() => (setSecMenu(null), void download(b, { index: i, name: s.name }))}>
                                <span>{t("Unduh PNG section ini")}</span>
                                <IconDownload size={14} />
                              </button>
                              <button type="button" className="menu-item" onClick={() => (setSecMenu(null), setMenu({ path: b.path, kind: "download", initial: `s:${i}` }))}>
                                <span>{t("Unduh section ini sebagai…")}</span>
                                <IconMoreH size={14} />
                              </button>
                              {!graphic && (
                                <button type="button" className="menu-item" disabled={s.kv === null} onClick={() => void copyCode(b, s)}>
                                  <span>{t("Salin kode")}</span>
                                  <IconCode size={14} />
                                </button>
                              )}
                              {edit && s.kv === null && <div className="menu-foot">{t("Section ini dibuat oleh skrip, jadi diubah lewat AI.")}</div>}
                            </div>
                          )}
                          {s.space && s.height * cam.z >= 40 && screenW >= 120 && (
                            <button type="button" className="kv-fill" style={{ transform: `translate(-50%, -50%) scale(${inv})` }} onClick={() => askAiSpace(b.path, s)}>
                              <IconSparkles size={13} />
                              {t("Isi dengan AI")}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  {secDrag?.path === b.path &&
                    (() => {
                      const from = secs[secDrag.from];
                      if (!from) return null;
                      const to = dropIndex(secs, secDrag.from, from.top + from.height / 2 + secDrag.dy);
                      if (!moveFor(secs, secDrag.from, to)) return null;
                      const y = to < secs.length ? secs[to]!.top : secs[secs.length - 1]!.top + secs[secs.length - 1]!.height;
                      return <div className="kv-drop-line" style={{ top: y, height: 3 * inv, marginTop: -1.5 * inv }} />;
                    })()}
                  {area?.path === b.path && (
                    <div className="kv-area" style={{ left: area.x, top: area.y, width: area.w, height: area.h, borderWidth: 1.5 * inv }}>
                      {area.done && (
                        <div className="kv-area-pop" style={{ transform: `scale(${inv})` }}>
                          <button type="button" className="kv-btn primary" onClick={() => askAiArea(area)}>
                            <IconSparkles size={13} />
                            {t("Minta AI isi area ini")}
                          </button>
                          <button type="button" className="ghost-icon" onClick={() => setArea(null)} title={t("Batal")} aria-label={t("Batal")}>
                            <IconX size={14} />
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                  {!graphic && (screenW >= 130 || sel) && (
                    <div
                      className={`kv-grow ${grow?.path === b.path ? "active" : ""}`}
                      style={{ height: 14 * inv, bottom: -7 * inv }}
                      onPointerDown={(e) => onGrowDown(e, b.path)}
                      onPointerMove={onGrowMove}
                      onPointerUp={onGrowUp}
                      onPointerCancel={() => setGrow(null)}
                      title={t("Tarik ke bawah untuk menambah ruang kosong")}
                    >
                      <span style={{ transform: `translate(-50%, -50%) scale(${inv})` }} />
                    </div>
                  )}
                  {grow?.path === b.path && grow.extra > 0 && (
                    <div className="kv-grow-ghost" style={{ top: h, height: grow.extra }}>
                      <span style={{ transform: `scale(${inv})` }}>{t("+{n} px ruang kosong", { n: Math.round(grow.extra) })}</span>
                    </div>
                  )}
                  {!graphic && screenW >= 130 && grow?.path !== b.path && (
                    <button type="button" className="kv-add" style={{ transform: `translateX(-50%) scale(${inv})`, marginTop: 14 * inv }} onClick={() => addSection(b)} title={t("Minta AI menambah section di bawah papan ini")}>
                      <IconPlus size={13} />
                      {t("Section")}
                    </button>
                  )}
                </div>
              );
            })}
            {frameDraw &&
              (() => {
                const x = Math.min(frameDraw.a.x, frameDraw.b.x);
                const y = Math.min(frameDraw.a.y, frameDraw.b.y);
                const w = Math.abs(frameDraw.b.x - frameDraw.a.x);
                const h = Math.abs(frameDraw.b.y - frameDraw.a.y);
                return (
                  <div className="kv-frame-draw" style={{ left: x, top: y, width: w, height: h, borderWidth: 1.5 * inv }}>
                    {w * cam.z >= 12 && h * cam.z >= 12 && (
                      <span style={{ transform: `translateX(-50%) scale(${inv})` }}>
                        {Math.round(w)} × {Math.round(h)}
                      </span>
                    )}
                  </div>
                );
              })()}
            <KanvasSheetLayer
              sheet={sheet}
              z={cam.z}
              interactive={tool === "select" && !space && !placing}
              base={base}
              selected={sheetSel}
              onSelect={(id) => (setSheetSel(id), id && (setSelected(null), setPenAsk(null)))}
              onChange={setSheet}
              drawing={ink}
              drawingWidth={Math.min(40, Math.max(1, 3 / cam.z))}
              onAskNote={askAiNote}
            />
            {penAsk &&
              (() => {
                const st = sheet.strokes.find((x) => x.id === penAsk);
                if (!st) return null;
                const r = strokeBox(st.points);
                return (
                  <div className="kv-area-pop kv-pen-pop" style={{ left: r.x, top: r.y + r.h + 8 * inv, transform: `scale(${inv})` }} onPointerDown={(e) => e.stopPropagation()}>
                    <button type="button" className="kv-btn primary" onClick={() => askAiPen(st.id)}>
                      <IconSparkles size={13} />
                      {t("Minta AI ubah bagian ini")}
                    </button>
                    <button type="button" className="ghost-icon" onClick={() => removeSheetThing(st.id)} title={t("Hapus coretan")} aria-label={t("Hapus coretan")}>
                      <IconTrash size={14} />
                    </button>
                    <button type="button" className="ghost-icon" onClick={() => setPenAsk(null)} title={t("Tutup")} aria-label={t("Tutup")}>
                      <IconX size={14} />
                    </button>
                  </div>
                );
              })()}
          </div>
          {!boards.length && !moodId && <div className="kv-empty overlay">{t("Halaman ini belum punya papan.")}</div>}
          {moodId && sheetStore.notes && !sheet.notes.length && !sheet.strokes.length && !sheet.items?.length && (
            <div className="kv-empty overlay">
              <IconMoodboard size={26} />
              <strong>{t("Moodboard masih kosong")}</strong>
              <p>{t("Kumpulkan gambar acuan, warna, dan catatan di sini. Seret atau tempel gambar ke kanvas, atau pakai tombol di bawah. Lalu tekan Desain dari moodboard.")}</p>
            </div>
          )}
          {(tool === "note" || tool === "pen") && !edit && !ink && (
            <div className="kv-inspect hint kv-sheet-hint">
              {tool === "note"
                ? t("Catatan tempel: klik di kanvas untuk menaruh catatan · Esc untuk batal")
                : moodId
                  ? t("Pena: coret atau lingkari di moodboard · Esc untuk selesai")
                  : t("Pena: lingkari bagian papan, lalu minta AI mengubahnya · Esc untuk selesai")}
            </div>
          )}
          {layersOpen && !moodId && tweakBoard && (
            <LayersPanel
              boardName={boardLabel(tweakBoard.title)}
              nodes={layersByBoard[tweakBoard.path] ?? []}
              pickedKv={picked?.path === tweakBoard.path ? picked.kv : null}
              onPick={(kv) => {
                setSelected(tweakBoard.path);
                if (!edit) setEdit(true);
                setTimeout(() => frames.current.get(tweakBoard.path)?.contentWindow?.postMessage({ kanvas: 1, type: "selectKv", kv }, "*"), edit ? 0 : 80);
              }}
              onReorder={(node, dir) => void runEdit(tweakBoard.path, { op: "reorder", id: node.kv, tag: node.tag, dir })}
              onToggleHide={(node) => void runEdit(tweakBoard.path, { op: "style", id: node.kv, tag: node.tag, styles: { display: node.hidden ? null : "none" } })}
              onClose={() => setLayersOpen(false)}
            />
          )}
          {moodId && moodboard && tool !== "note" && tool !== "pen" && (
            <KanvasMoodBar
              key={moodboard.id}
              name={moodboard.name}
              busy={moodBusy}
              onPictures={(f) => void addPictures(f)}
              onUrl={(u) => captureUrl(u)}
              onColor={() => {
                const c = viewCenter();
                const w = Math.round(Math.min(4000, 150 / cam.z));
                addMoodItem({ kind: "color", x: Math.round(c.x - w / 2), y: Math.round(c.y - w * 0.6), w, h: Math.round(w * 1.2), color: "#b4692e" });
              }}
              onLabel={() => {
                const c = viewCenter();
                const w = Math.round(Math.min(4000, 300 / cam.z));
                addMoodItem({ kind: "text", x: Math.round(c.x - w / 2), y: Math.round(c.y), w, h: Math.round(Math.max(24, 52 / cam.z)), text: "" });
              }}
              onNote={() => {
                const c = viewCenter();
                addNote(c.x - 105 / cam.z, c.y - 75 / cam.z);
              }}
              onRename={(name) => sheetStore.update((n) => ({ ...n, moodboards: n.moodboards.map((m) => (m.id === moodboard.id ? { ...m, name } : m)) }), true)}
              onDelete={deleteMoodboard}
              onAsk={askMood}
            />
          )}
          {tool === "frame" && !frameDraw && !frameForm && <div className="kv-inspect hint">{t("Bingkai: tarik kotak di kanvas untuk ukuran papan baru, atau klik sekali untuk ukuran biasa · Esc untuk batal")}</div>}
          {frameForm && <FrameDialog form={frameForm} project={project} page={page} onCancel={() => setFrameForm(null)} onCreate={(r) => void makeFrame(r)} />}
          {placing ? (
            <div className="kv-inspect hint kv-place-hint" onPointerDown={(e) => e.stopPropagation()}>
              <span>
                {isBlockPart(placing.kind)
                  ? t("Klik di papan: {name} ditaruh di atas atau di bawah section yang diklik (lihat garisnya)", { name: addLabel(placing.kind) })
                  : t("Klik di papan untuk menaruh {name} · garis bantu menempel otomatis (tahan Alt untuk lepas)", { name: placing.file ? placing.file.name : addLabel(placing.kind) })}
              </span>
              <button type="button" className="kv-btn" onClick={() => setPlacing(null)}>
                {t("Batal")}
              </button>
            </div>
          ) : (
            edit && !secMenu && <Inspector part={picked} onStyle={setStyle} onEdit={(c) => picked && void runEdit(picked.path, c)} onText={() => picked && frames.current.get(picked.path)?.contentWindow?.postMessage({ kanvas: 1, type: "text-edit", kv: picked.kv }, "*")} onAsk={() => picked && askAiPart(picked)} onClose={() => pickPart(null)} />
          )}
        </div>
      )}

      {/* Over the whole app (the Kanvas card is its own stacking layer) */}
      {devOpen && (
        <Suspense fallback={<div className="kv-dev" />}>
          <KanvasDev accessMode={p.accessMode} onClose={() => setDevOpen(false)} onCompose={p.onCompose} onToast={p.onToast} />
        </Suspense>
      )}
      {viewing && createPortal(<Viewer board={viewing} graphic={graphic} device={device} onDevice={setDevice} onClose={() => setViewing(null)} />, document.body)}
    </section>
  );
}

/**
 * Bingkai: a new empty board. In a project: a new page in one of its directions, or a new direction of the page that
 * is shown. Without a project: a whole new project (name + type). Graphics get a size (presets or the drawn size);
 * websites and apps follow the screen width, so only the height of the empty space is asked.
 */
function FrameDialog({
  form,
  project,
  page,
  onCancel,
  onCreate,
}: {
  form: FrameForm;
  project: KanvasProject | null;
  page: KanvasProject["pages"][number] | null;
  onCancel: () => void;
  onCreate: (req: KanvasFrameRequest) => void;
}) {
  const dirs = useMemo(() => (project ? directionsOf(project) : []), [project]);
  const [pname, setPname] = useState("");
  const [kind, setKind] = useState<"web" | "app" | "graphic">("web");
  const graphic = project ? project.kind === "graphic" : kind === "graphic";
  const [target, setTarget] = useState<"page" | "direction">("page");
  const [dir, setDir] = useState(dirs[0] ?? "");
  const nextNo = (project?.pages.length ?? 0) + 1;
  const [name, setName] = useState("");
  const snapped = snapToPreset({ w: form.w, h: form.h });
  const [preset, setPreset] = useState(snapped.id);
  const [w, setW] = useState(String(snapped.w));
  const [h, setH] = useState(String(graphic ? snapped.h : form.drawn ? form.h : 900));
  const [busy, setBusy] = useState(false);
  const namePh = graphic ? `Slide ${project ? nextNo : 1}` : project ? t("Halaman {n}", { n: nextNo }) : t("Beranda");
  const sizeAsked = !(project && target === "direction");
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const W = clampSide(Number(w));
    const H = clampSide(Number(h));
    setBusy(true);
    const base = { name: name.trim() || namePh, w: W, h: H };
    if (!project) onCreate({ ...base, newProject: { name: pname.trim() || t("Desain baru"), kind }, target: "page" });
    else if (target === "direction" && page?.boards[0]) onCreate({ ...base, project: project.slug, target, page: boardFile(page.boards[0].path) });
    else onCreate({ ...base, project: project.slug, target: "page", dir });
    window.setTimeout(() => setBusy(false), 1500);
  };
  return (
    <div className="kv-dialog-back" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <form className="kv-dialog" role="dialog" aria-modal="true" aria-label={t("Bingkai baru")} onSubmit={submit}>
        <strong className="kv-dialog-title">
          <IconFrame size={15} />
          {project ? t("Bingkai baru") : t("Proyek baru dengan bingkai kosong")}
        </strong>
        {!project && (
          <>
            <label className="kv-field">
              <span>{t("Nama proyek")}</span>
              <input autoFocus value={pname} onChange={(e) => setPname(e.target.value)} placeholder={t("Desain baru")} maxLength={80} />
            </label>
            <div className="kv-field">
              <span>{t("Jenis")}</span>
              <div className="dbar-seg" role="radiogroup" aria-label={t("Jenis")}>
                {(
                  [
                    ["web", t("Website")],
                    ["app", t("Aplikasi")],
                    ["graphic", t("Grafis")],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={kind === k}
                    className={kind === k ? "on" : ""}
                    onClick={() => {
                      setKind(k);
                      if (k === "graphic") {
                        setPreset("ig-square");
                        setW("1080");
                        setH("1080");
                      } else setH("900");
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
        {project && (
          <div className="kv-field">
            <span>{t("Taruh di")}</span>
            <div className="dbar-seg" role="radiogroup" aria-label={t("Taruh di")}>
              <button type="button" role="radio" aria-checked={target === "page"} className={target === "page" ? "on" : ""} onClick={() => setTarget("page")}>
                {t("Halaman baru")}
              </button>
              <button type="button" role="radio" aria-checked={target === "direction"} className={target === "direction" ? "on" : ""} disabled={!page?.boards.length} onClick={() => setTarget("direction")}>
                {t("Arah baru halaman ini")}
              </button>
            </div>
          </div>
        )}
        {project && target === "page" && dirs.length > 1 && (
          <label className="kv-field">
            <span>{t("Di arah")}</span>
            <select className="kv-select" value={dir} onChange={(e) => setDir(e.target.value)}>
              {dirs.map((d) => (
                <option key={d} value={d}>
                  {boardLabel(d)}
                </option>
              ))}
            </select>
          </label>
        )}
        {!(project && target === "direction") && (
          <label className="kv-field">
            <span>{graphic ? t("Nama slide") : t("Nama halaman")}</span>
            <input autoFocus={!!project} value={name} onChange={(e) => setName(e.target.value)} placeholder={namePh} maxLength={60} />
          </label>
        )}
        {sizeAsked && graphic && (
          <div className="kv-field">
            <span>{t("Ukuran")}</span>
            <div className="kv-size-row">
              <select
                className="kv-select"
                value={preset}
                aria-label={t("Ukuran")}
                onChange={(e) => {
                  setPreset(e.target.value);
                  const p = GRAPHIC_PRESETS.find((g) => g.id === e.target.value);
                  if (p) (setW(String(p.w)), setH(String(p.h)));
                }}
              >
                {GRAPHIC_PRESETS.map((g) => (
                  <option key={g.id} value={g.id}>
                    {presetLabel(g.id)} · {g.w}×{g.h}
                  </option>
                ))}
                <option value="free">{form.drawn && snapped.id === "free" ? t("Seperti yang digambar") : t("Ukuran bebas")}</option>
              </select>
              <input type="number" min={16} max={8000} value={w} onChange={(e) => (setW(e.target.value), setPreset("free"))} aria-label={t("Lebar (px)")} />
              <span>×</span>
              <input type="number" min={16} max={8000} value={h} onChange={(e) => (setH(e.target.value), setPreset("free"))} aria-label={t("Tinggi (px)")} />
            </div>
          </div>
        )}
        {sizeAsked && !graphic && (
          <label className="kv-field">
            <span>{t("Tinggi ruang kosong (px)")}</span>
            <input type="number" min={120} max={4000} value={h} onChange={(e) => setH(e.target.value)} />
          </label>
        )}
        <p className="kv-dialog-note">
          {project && target === "direction"
            ? t("Papan kosong baru di sebelah papan halaman ini, untuk mencoba arah lain.")
            : graphic
              ? t("Papan kosong seukuran ini. Isi lewat Tambah, atau minta AI di chat.")
              : t("Lebar mengikuti tombol layar (PC 1440 px, tablet 834, HP 390). Isi lewat Tambah, atau minta AI di chat.")}
        </p>
        <div className="kv-dialog-actions">
          <button type="button" className="kv-btn" onClick={onCancel}>
            {t("Batal")}
          </button>
          <button type="submit" className="kv-btn primary" disabled={busy}>
            {t("Buat bingkai")}
          </button>
        </div>
      </form>
    </div>
  );
}

/** ▶ Lihat: one board as a real, clickable page (its own links work) at the chosen screen width */
/**
 * Edit panel at the bottom of the canvas: what is picked, and the simple changes (text, colour, background, font,
 * size, alignment, duplicate, delete) or "Minta AI" for anything bigger. Without a pick: a short how-to.
 */
function Inspector(p: {
  part: PickedPart | null;
  onStyle: (styles: Record<string, string | null>, now?: boolean) => void;
  onEdit: (change: KanvasEdit) => void;
  onText: () => void;
  onAsk: () => void;
  onClose: () => void;
}) {
  if (!p.part) {
    return (
      <div className="kv-inspect hint" onPointerDown={(e) => e.stopPropagation()}>
        {t("Klik bagian papan untuk memilih · klik dua kali pada teks untuk mengetik · seret elemen bebas untuk memindah · tarik tepi bawah papan untuk menambah ruang")}
      </div>
    );
  }
  return <InspectorFor key={`${p.part.path}:${p.part.kv}`} {...p} part={p.part} />;
}

function InspectorFor({ part, onStyle, onEdit, onText, onAsk, onClose }: Parameters<typeof Inspector>[0] & { part: PickedPart }) {
  const [color, setColor] = useState(cssColorHex(part.style.color) ?? "#000000");
  const [bg, setBg] = useState(cssColorHex(part.style.background));
  const [size, setSize] = useState(String(Math.round(part.style.fontSize)));
  const [pad, setPad] = useState(String(Math.round(part.style.padding ?? 0)));
  const [mar, setMar] = useState(String(Math.round(part.style.margin ?? 0)));
  const [gap, setGap] = useState(String(Math.round(part.style.gap ?? 0)));
  const [font, setFont] = useState(firstFont(part.style.fontFamily));
  const [align, setAlign] = useState(part.style.textAlign === "start" ? "left" : part.style.textAlign === "end" ? "right" : part.style.textAlign);
  const fonts = useMemo(() => fontChoices(part.fonts, part.style.fontFamily), [part.fonts, part.style.fontFamily]);
  const [anim, setAnim] = useState(part.anim ?? "");
  const label = partLabel(part, 40);
  return (
    <div className="kv-inspect" role="toolbar" aria-label={t("Ubah bagian terpilih")} onPointerDown={(e) => e.stopPropagation()}>
      <span className="kv-inspect-name" title={partLabel(part, 120)}>
        <strong>{partKind(part.tag)}</strong>
        <small>{label}</small>
      </span>
      <span className="kv-inspect-sep" />
      {part.textOnly && (
        <button type="button" className="ghost-icon kv-text-btn" onClick={onText} title={t("Ubah teks (atau klik dua kali di papan)")} aria-label={t("Ubah teks")}>
          <IconPencil size={15} />
        </button>
      )}
      <label className="kv-swatch" title={t("Warna teks")}>
        <span className="kv-swatch-a">
          A
          <i style={{ background: color }} />
        </span>
        <input
          type="color"
          value={color}
          aria-label={t("Warna teks")}
          onChange={(e) => {
            setColor(e.target.value);
            onStyle({ color: e.target.value });
          }}
        />
      </label>
      <label className="kv-swatch" title={t("Warna latar")}>
        <span className={`kv-swatch-bg ${bg ? "" : "none"}`} style={bg ? { background: bg } : undefined} />
        <input
          type="color"
          value={bg ?? "#ffffff"}
          aria-label={t("Warna latar")}
          onChange={(e) => {
            setBg(e.target.value);
            onStyle({ background: e.target.value });
          }}
        />
      </label>
      <select
        className="kv-select kv-font"
        value={font}
        aria-label={t("Font")}
        title={t("Font")}
        onChange={(e) => {
          setFont(e.target.value);
          onStyle({ "font-family": fontValue(e.target.value, part.style.fontFamily) }, true);
        }}
      >
        {fonts.map((f) => (
          <option key={f} value={f}>
            {f}
          </option>
        ))}
      </select>
      <input
        className="kv-size"
        type="number"
        min={6}
        max={400}
        value={size}
        aria-label={t("Ukuran huruf (px)")}
        title={t("Ukuran huruf (px)")}
        onChange={(e) => {
          setSize(e.target.value);
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n >= 6 && n <= 400) onStyle({ "font-size": `${n}px` });
        }}
      />
      <div className="kv-group" role="radiogroup" aria-label={t("Rata")}>
        {(
          [
            ["left", IconAlignLeft, t("Rata kiri")],
            ["center", IconAlignCenter, t("Rata tengah")],
            ["right", IconAlignRight, t("Rata kanan")],
          ] as const
        ).map(([v, Icon, name]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={align === v}
            className={align === v ? "on" : ""}
            title={name}
            aria-label={name}
            onClick={() => {
              setAlign(v);
              onStyle({ "text-align": v }, true);
            }}
          >
            <Icon size={14} />
          </button>
        ))}
      </div>
      <span className="kv-inspect-sep" />
      <div className="kv-space-group" role="group" aria-label={t("Jarak (px)")}>
        <label className="kv-space-field" title={t("Ruang dalam (padding, px)")}>
          <span>P</span>
          <input
            type="number"
            min={0}
            max={400}
            value={pad}
            aria-label={t("Ruang dalam (padding, px)")}
            onChange={(e) => {
              setPad(e.target.value);
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n >= 0 && n <= 400) onStyle({ padding: `${Math.round(n)}px` });
            }}
          />
        </label>
        <label className="kv-space-field" title={t("Jarak luar (margin, px)")}>
          <span>M</span>
          <input
            type="number"
            min={0}
            max={400}
            value={mar}
            aria-label={t("Jarak luar (margin, px)")}
            onChange={(e) => {
              setMar(e.target.value);
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n >= 0 && n <= 400) onStyle({ margin: `${Math.round(n)}px` });
            }}
          />
        </label>
        <label className="kv-space-field" title={t("Jarak antar isi (gap, px)")}>
          <span>G</span>
          <input
            type="number"
            min={0}
            max={400}
            value={gap}
            aria-label={t("Jarak antar isi (gap, px)")}
            onChange={(e) => {
              setGap(e.target.value);
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n >= 0 && n <= 400) onStyle({ gap: `${Math.round(n)}px` });
            }}
          />
        </label>
      </div>
      {(part.canMoveUp || part.canMoveDown) && (
        <div className="kv-group" role="group" aria-label={t("Urutan elemen")}>
          <button
            type="button"
            disabled={!part.canMoveUp}
            onClick={() => onEdit({ op: "reorder", id: part.kv, tag: part.tag, dir: -1 })}
            title={t("Geser ke atas")}
            aria-label={t("Geser ke atas")}
          >
            <IconChevronUp size={14} />
          </button>
          <button
            type="button"
            disabled={!part.canMoveDown}
            onClick={() => onEdit({ op: "reorder", id: part.kv, tag: part.tag, dir: 1 })}
            title={t("Geser ke bawah")}
            aria-label={t("Geser ke bawah")}
          >
            <IconChevronDown size={14} />
          </button>
        </div>
      )}
      <span className="kv-inspect-sep" />
      <select
        className="kv-select kv-anim"
        value={anim}
        aria-label={t("Efek gerak")}
        title={t("Efek gerak")}
        onChange={(e) => {
          setAnim(e.target.value);
          onEdit({ op: "anim", id: part.kv, tag: part.tag, value: e.target.value || null });
        }}
      >
        {["", ...ANIM_PRESETS].map((v) => (
          <option key={v} value={v}>
            {v ? animLabel(v) : t("Efek: tidak ada")}
          </option>
        ))}
      </select>
      {part.free && (
        <button
          type="button"
          className={`ghost-icon ${part.cross ? "on" : ""}`}
          aria-pressed={!!part.cross}
          onClick={() => onEdit({ op: "cross", id: part.kv, tag: part.tag, on: !part.cross })}
          title={part.cross ? t("Lewat tepi: aktif (klik agar tetap di dalam section-nya)") : t("Lewat tepi: biarkan elemen ini tampil melewati tepi section")}
          aria-label={t("Lewat tepi section")}
        >
          <IconLayout size={15} />
        </button>
      )}
      <span className="kv-inspect-sep" />
      <button type="button" className="ghost-icon" onClick={() => onEdit({ op: "duplicate", id: part.kv, tag: part.tag })} title={t("Duplikat (Ctrl+D)")} aria-label={t("Duplikat (Ctrl+D)")}>
        <IconCopy size={15} />
      </button>
      <button type="button" className="ghost-icon" onClick={() => onEdit({ op: "delete", id: part.kv, tag: part.tag })} title={t("Hapus (Delete)")} aria-label={t("Hapus (Delete)")}>
        <IconTrash size={15} />
      </button>
      <button type="button" className="kv-btn primary" onClick={onAsk} title={t("Minta AI mengubah bagian ini saja")}>
        <IconSparkles size={13} />
        <span className="kv-btn-text">{t("Minta AI")}</span>
      </button>
      <button type="button" className="ghost-icon" onClick={onClose} title={t("Batal pilih (Esc)")} aria-label={t("Batal pilih (Esc)")}>
        <IconX size={15} />
      </button>
    </div>
  );
}

const PROJECT_FONT_OPTIONS = [
  "",
  "Plus Jakarta Sans",
  "Inter",
  "DM Sans",
  "Space Grotesk",
  "Sora",
  "Outfit",
  "Playfair Display",
  "Fraunces",
  "Lora",
  "Merriweather",
  "JetBrains Mono",
] as const;

const PROJECT_RADII = [
  ["", "Asli"],
  ["0px", "Tajam"],
  ["6px", "Halus"],
  ["12px", "Sedang"],
  ["20px", "Bulat"],
  ["999px", "Kapsul"],
] as const;

/** Layer panel: hierarchical view of sections and elements on the active board */
function LayersPanel({
  boardName,
  nodes,
  pickedKv,
  onPick,
  onReorder,
  onToggleHide,
  onClose,
}: {
  boardName: string;
  nodes: KanvasLayerNode[];
  pickedKv: number | null;
  onPick: (kv: number) => void;
  onReorder: (node: KanvasLayerNode, dir: -1 | 1) => void;
  onToggleHide: (node: KanvasLayerNode) => void;
  onClose: () => void;
}) {
  const renderNode = (node: KanvasLayerNode, depth: number) => (
    <div key={node.kv}>
      <div className={`kv-layer-row ${pickedKv === node.kv ? "on" : ""} ${node.hidden ? "dim" : ""}`} style={{ paddingLeft: 4 + depth * 12 }}>
        <button type="button" className="kv-layer-pick" onClick={() => onPick(node.kv)} title={`<${node.tag}> ${node.label}`}>
          <span className="kv-layer-tag">{node.tag}</span>
          <span className="kv-layer-label">{node.label}</span>
        </button>
        <span className="kv-layer-btns">
          <button
            type="button"
            className="ghost-icon"
            disabled={!node.canMoveUp}
            onClick={() => onReorder(node, -1)}
            title={t("Geser ke atas")}
            aria-label={t("Geser ke atas")}
          >
            <IconChevronUp size={12} />
          </button>
          <button
            type="button"
            className="ghost-icon"
            disabled={!node.canMoveDown}
            onClick={() => onReorder(node, 1)}
            title={t("Geser ke bawah")}
            aria-label={t("Geser ke bawah")}
          >
            <IconChevronDown size={12} />
          </button>
          <button
            type="button"
            className="ghost-icon"
            onClick={() => onToggleHide(node)}
            title={node.hidden ? t("Tampilkan elemen") : t("Sembunyikan elemen")}
            aria-label={node.hidden ? t("Tampilkan elemen") : t("Sembunyikan elemen")}
          >
            {node.hidden ? <IconEyeOff size={12} /> : <IconEye size={12} />}
          </button>
        </span>
      </div>
      {node.children?.map((c) => renderNode(c, depth + 1))}
    </div>
  );
  return (
    <aside className="kv-layers" aria-label={t("Layer")} onPointerDown={(e) => e.stopPropagation()}>
      <div className="kv-layers-head">
        <strong>{t("Layer")}</strong>
        <small title={boardName}>{boardName}</small>
        <button type="button" className="ghost-icon" onClick={onClose} title={t("Tutup")} aria-label={t("Tutup")}>
          <IconX size={13} />
        </button>
      </div>
      <div className="kv-layers-list">
        {nodes.length === 0 ? <div className="menu-foot">{t("Belum ada elemen di papan ini.")}</div> : nodes.map((n) => renderNode(n, 0))}
      </div>
    </aside>
  );
}

/** Tweaks: board-specific colour swap / flowing background, plus project-wide theme across all boards */
function TweaksPanel({
  name,
  look,
  graphic,
  projectStyle,
  onRecolor,
  onFlow,
  onProjectStyle,
  onClose,
}: {
  name: string;
  look: BoardLook | null;
  graphic: boolean;
  projectStyle?: KanvasProjectStyle;
  onRecolor: (from: string, to: string) => Promise<boolean>;
  onFlow: (f: { mode: "off" | "solid" | "gradient"; a?: string; b?: string }) => void;
  onProjectStyle: (style: KanvasProjectStyle) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"board" | "project">("board");
  const [from, setFrom] = useState<string | null>(null);
  const [custom, setCustom] = useState("#3a86ff");
  const [flowMode, setFlowMode] = useState<"off" | "solid" | "gradient">("off");
  const [fa, setFa] = useState("#ffffff");
  const [fb, setFb] = useState("#ffffff");
  const [pPrimary, setPPrimary] = useState(projectStyle?.primary ?? "#b4692e");
  const [pAccent, setPAccent] = useState(projectStyle?.accent ?? "#3a86ff");
  const [pBg, setPBg] = useState(projectStyle?.bg ?? "#ffffff");
  const [pText, setPText] = useState(projectStyle?.text ?? "#1a1917");
  const [useColors, setUseColors] = useState(!!(projectStyle?.primary || projectStyle?.accent || projectStyle?.bg || projectStyle?.text));
  const [headFont, setHeadFont] = useState(projectStyle?.headingFont ?? "");
  const [bodyFont, setBodyFont] = useState(projectStyle?.bodyFont ?? "");
  const [radius, setRadius] = useState(projectStyle?.radius ?? "");
  const seeded = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // First look from the board: the most used colour is picked, the background fields start from the page
  useEffect(() => {
    if (!look || seeded.current) return;
    seeded.current = true;
    setFrom(look.colors[0] ?? null);
    setFlowMode(look.flow?.mode ?? "off");
    const d = flowDefaults(look);
    setFa(d.a);
    setFb(d.b);
  }, [look]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const swap = async (to: string) => {
    if (!from || from === to) return;
    if (await onRecolor(from, to)) setFrom(to);
  };
  const flow = (mode: "off" | "solid" | "gradient", a = fa, b = fb, wait = false) => {
    setFlowMode(mode);
    if (timer.current) clearTimeout(timer.current);
    const go = () => onFlow(mode === "off" ? { mode } : mode === "solid" ? { mode, a } : { mode, a, b });
    if (wait) timer.current = setTimeout(go, 450);
    else go();
  };
  const saveProject = () => {
    onProjectStyle({
      ...(useColors ? { primary: pPrimary, accent: pAccent, bg: pBg, text: pText } : {}),
      ...(headFont ? { headingFont: headFont } : {}),
      ...(bodyFont ? { bodyFont } : {}),
      ...(radius ? { radius } : {}),
    });
  };
  const resetProject = () => {
    setUseColors(false);
    setHeadFont("");
    setBodyFont("");
    setRadius("");
    onProjectStyle({});
  };
  const colors = look?.colors ?? [];
  return (
    <div className="menu-pop kv-menu kv-add-menu kv-tweaks" role="dialog" aria-label={t("Tweaks")} onPointerDown={(e) => e.stopPropagation()}>
      <div className="kv-tweaks-head">
        <strong>{t("Tweaks")}</strong>
        <small title={name}>{tab === "board" ? name : t("Semua papan")}</small>
        <button type="button" className="ghost-icon" onClick={onClose} title={t("Tutup")} aria-label={t("Tutup")}>
          <IconX size={14} />
        </button>
      </div>
      <div className="kv-tweaks-tabs">
        <div className="dbar-seg" role="tablist" aria-label={t("Cakupan gaya")}>
          <button type="button" role="tab" aria-selected={tab === "board"} className={tab === "board" ? "on" : ""} onClick={() => setTab("board")}>
            {t("Papan ini")}
          </button>
          <button type="button" role="tab" aria-selected={tab === "project"} className={tab === "project" ? "on" : ""} onClick={() => setTab("project")}>
            {t("Seluruh proyek")}
          </button>
        </div>
      </div>
      {tab === "project" ? (
        <>
          <label className="kv-export-check">
            <input type="checkbox" checked={useColors} onChange={(e) => setUseColors(e.target.checked)} />
            <span>{t("Seragamkan palet warna proyek")}</span>
          </label>
          {useColors && (
            <div className="kv-pstyle-grid">
              <label className="kv-pstyle-color">
                <span>{t("Utama")}</span>
                <input type="color" value={pPrimary} onChange={(e) => setPPrimary(e.target.value)} aria-label={t("Warna utama proyek")} />
              </label>
              <label className="kv-pstyle-color">
                <span>{t("Aksen")}</span>
                <input type="color" value={pAccent} onChange={(e) => setPAccent(e.target.value)} aria-label={t("Warna aksen proyek")} />
              </label>
              <label className="kv-pstyle-color">
                <span>{t("Latar")}</span>
                <input type="color" value={pBg} onChange={(e) => setPBg(e.target.value)} aria-label={t("Warna latar proyek")} />
              </label>
              <label className="kv-pstyle-color">
                <span>{t("Teks")}</span>
                <input type="color" value={pText} onChange={(e) => setPText(e.target.value)} aria-label={t("Warna teks proyek")} />
              </label>
            </div>
          )}
          <div className="menu-sep" />
          <div className="kv-pstyle-selects">
            <label>
              <span>{t("Font judul")}</span>
              <select className="kv-select" value={headFont} onChange={(e) => setHeadFont(e.target.value)} aria-label={t("Font judul")}>
                {PROJECT_FONT_OPTIONS.map((f) => (
                  <option key={f || "orig"} value={f}>
                    {f || t("Ikuti papan")}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t("Font isi")}</span>
              <select className="kv-select" value={bodyFont} onChange={(e) => setBodyFont(e.target.value)} aria-label={t("Font isi")}>
                {PROJECT_FONT_OPTIONS.map((f) => (
                  <option key={f || "orig"} value={f}>
                    {f || t("Ikuti papan")}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t("Sudut")}</span>
              <select className="kv-select" value={radius} onChange={(e) => setRadius(e.target.value)} aria-label={t("Sudut")}>
                {PROJECT_RADII.map(([val, label]) => (
                  <option key={val || "orig"} value={val}>
                    {t(label)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="kv-pstyle-actions">
            <button type="button" className="kv-btn primary" onClick={saveProject}>
              {t("Terapkan ke proyek")}
            </button>
            <button type="button" className="kv-btn" onClick={resetProject}>
              {t("Reset")}
            </button>
          </div>
          <div className="menu-foot">{t("Berlaku untuk semua papan dan halaman di proyek ini sekaligus.")}</div>
        </>
      ) : (
        <>
          <div className="menu-label">{t("Warna di desain ini")}</div>
          {look === null ? (
            <div className="menu-foot">{t("Membaca warna papan…")}</div>
          ) : colors.length === 0 ? (
            <div className="menu-foot">{t("Belum ada warna menonjol di papan ini (hanya hitam, putih, atau abu-abu).")}</div>
          ) : (
            <div className="kv-tweak-row" role="radiogroup" aria-label={t("Warna di desain ini")}>
              {colors.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={from === c} className={`kv-dot ${from === c ? "on" : ""}`} style={{ background: c }} title={c} aria-label={c} onClick={() => setFrom(c)} />
              ))}
            </div>
          )}
          {colors.length > 0 && (
            <>
              <div className="menu-label">{t("Ganti jadi")}</div>
              <div className="kv-tweak-row">
                {ACCENT_SWATCHES.map((c) => (
                  <button key={c} type="button" className="kv-dot" style={{ background: c }} title={c} aria-label={t("Ganti jadi {color}", { color: c })} disabled={!from} onClick={() => void swap(c)} />
                ))}
                <label className="kv-dot kv-dot-custom" title={t("Warna lain…")}>
                  <IconPalette size={13} />
                  <input type="color" value={custom} aria-label={t("Warna lain…")} onChange={(e) => setCustom(e.target.value)} onBlur={() => void swap(custom)} />
                </label>
              </div>
              <div className="menu-foot">{t("Pilih warna di atas, lalu warna barunya. Semua tempat yang memakai warna itu ikut berganti.")}</div>
            </>
          )}
          {!graphic && (
            <>
              <div className="menu-sep" />
              <div className="menu-label">{t("Latar menyambung")}</div>
              <div className="kv-tweak-flow">
                <div className="dbar-seg" role="radiogroup" aria-label={t("Latar menyambung")}>
                  {(
                    [
                      ["off", t("Mati")],
                      ["solid", t("Satu warna")],
                      ["gradient", t("Gradasi")],
                    ] as const
                  ).map(([m, label]) => (
                    <button key={m} type="button" role="radio" aria-checked={flowMode === m} className={flowMode === m ? "on" : ""} onClick={() => flow(m)}>
                      {label}
                    </button>
                  ))}
                </div>
                {flowMode !== "off" && (
                  <div className="kv-tweak-row">
                    <label className="kv-swatch" title={flowMode === "gradient" ? t("Warna atas") : t("Warna latar")}>
                      <span className="kv-swatch-bg" style={{ background: fa }} />
                      <input type="color" value={fa} aria-label={flowMode === "gradient" ? t("Warna atas") : t("Warna latar")} onChange={(e) => (setFa(e.target.value), flow(flowMode, e.target.value, fb, true))} />
                    </label>
                    {flowMode === "gradient" && (
                      <label className="kv-swatch" title={t("Warna bawah")}>
                        <span className="kv-swatch-bg" style={{ background: fb }} />
                        <input type="color" value={fb} aria-label={t("Warna bawah")} onChange={(e) => (setFb(e.target.value), flow(flowMode, fa, e.target.value, true))} />
                      </label>
                    )}
                  </div>
                )}
              </div>
              <div className="menu-foot">{t("Satu latar untuk seluruh halaman: latar tiap section jadi transparan, jadi tampilannya menyambung tanpa garis.")}</div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function Viewer({ board, graphic, device, onDevice, onClose }: { board: KanvasBoard; graphic: boolean; device: Device; onDevice: (d: Device) => void; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    let alive = true;
    workspacePreviewUrl(board.path)
      .then((u) => alive && setUrl(`${u}?v=${board.updatedAt ?? 0}`))
      .catch(() => alive && setUrl(null));
    return () => {
      alive = false;
    };
  }, [board]);
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const w = graphic && board.w ? board.w : DEVICE_SIZE[device].w;
  const h = graphic && board.h ? board.h : Math.max(200, box.h - 24);
  // Wider than the window: shrink to fit (the page itself keeps its real width)
  const scale = box.w ? Math.min(1, (box.w - 24) / w, graphic ? (box.h - 24) / h : 1) : 1;
  return (
    <div className="kv-viewer" role="dialog" aria-modal="true" aria-label={t("Lihat")}>
      <div className="kv-viewer-bar">
        <strong>{boardLabel(board.title)}</strong>
        <span className="kv-viewer-path">{board.path}</span>
        {!graphic && (
          <div className="kv-group" role="radiogroup" aria-label={t("Ukuran layar")}>
            {DEVICES.map((d) => {
              const Icon = DEVICE_ICON[d];
              return (
                <button key={d} type="button" role="radio" aria-checked={device === d} className={device === d ? "on" : ""} onClick={() => onDevice(d)} title={`${deviceName(d)} · ${DEVICE_SIZE[d].w} px`} aria-label={deviceName(d)}>
                  <Icon size={15} />
                </button>
              );
            })}
          </div>
        )}
        <button type="button" className="ghost-icon" onClick={onClose} title={t("Tutup")} aria-label={t("Tutup")}>
          <IconX size={16} />
        </button>
      </div>
      <div className="kv-viewer-body" ref={boxRef}>
        {url && (
          <iframe
            key={url}
            src={url}
            title={board.path}
            style={{ width: w, height: scale < 1 && !graphic ? h / scale : h, transform: `scale(${scale})` }}
            sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
            referrerPolicy="no-referrer"
          />
        )}
      </div>
    </div>
  );
}

