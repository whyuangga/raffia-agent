/**
 * Kanvas: the design canvas next to the chat. Every HTML file of a desain/<project>/ is a board (real page in a
 * sandboxed iframe); the same file across directions (arah-a, arah-b, …) is one page. Infinite canvas: drag or
 * scroll to move, Ctrl+scroll / pinch to zoom. Boards grow with their page; Edit shows the section lines.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from "react";
import { createPortal } from "react-dom";
import type { KanvasBoard, KanvasProject } from "@raffia/shared";
import { downloadKanvasPng, listKanvasProjects, workspacePreviewUrl } from "../api";
import { t } from "../i18n";
import { useBackLayer } from "../back";
import { mentionToken } from "../commands";
import {
  DEVICES,
  DEVICE_SIZE,
  MAX_BOARD_HEIGHT,
  boardLabel,
  fitRect,
  layoutRow,
  loadKanvasState,
  pageLabel,
  pickProject,
  pngName,
  saveKanvasState,
  zoomAt,
  zoomStep,
  type Camera,
  type Device,
} from "../kanvas";
import {
  IconAtSign,
  IconDownload,
  IconFit,
  IconHand,
  IconMaximize,
  IconMinimize,
  IconMinus,
  IconMonitor,
  IconMoreH,
  IconPalette,
  IconPencil,
  IconPhone,
  IconPlay,
  IconPlus,
  IconPointer,
  IconRefresh,
  IconTablet,
  IconX,
} from "./icons";

interface Props {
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
  onToast: (text: string) => void;
}

type Tool = "select" | "hand";

interface BoardSize {
  h: number;
  sections: { name: string; top: number; height: number }[];
}

const DEVICE_ICON: Record<Device, typeof IconMonitor> = { pc: IconMonitor, tablet: IconTablet, hp: IconPhone };

function deviceName(d: Device): string {
  return d === "pc" ? t("PC") : d === "tablet" ? t("Tablet") : t("HP");
}

export default function Kanvas(p: Props) {
  const saved = useMemo(() => loadKanvasState(p.chatKey), [p.chatKey]);
  const [projects, setProjects] = useState<KanvasProject[] | null>(null);
  const [slug, setSlug] = useState<string | undefined>(saved.project);
  const [pageIdx, setPageIdx] = useState(saved.page ?? 0);
  const [device, setDevice] = useState<Device>(saved.device ?? "pc");
  const [tool, setTool] = useState<Tool>("select");
  const [edit, setEdit] = useState(false);
  const [cam, setCam] = useState<Camera>({ x: 60, y: 80, z: 0.3 });
  const [selected, setSelected] = useState<string | null>(null);
  const [sizes, setSizes] = useState<Record<string, BoardSize>>({});
  const [base, setBase] = useState<string | null>(null);
  const [viewing, setViewing] = useState<KanvasBoard | null>(null);
  const [menu, setMenu] = useState<{ path: string; kind: "more" | "download" } | null>(null);
  const [reloadSeq, setReloadSeq] = useState<Record<string, number>>({});
  const [space, setSpace] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const fittedFor = useRef("");
  // The camera follows the panel size until the user moves or zooms it
  const userMoved = useRef(false);

  // Per-chat state follows the chat
  useEffect(() => {
    setSlug(saved.project);
    setPageIdx(saved.page ?? 0);
    setDevice(saved.device ?? "pc");
  }, [saved]);

  const project = useMemo(() => (projects ? pickProject(projects, slug) : null), [projects, slug]);
  const page = project?.pages[Math.min(pageIdx, project.pages.length - 1)] ?? null;
  const graphic = project?.kind === "graphic";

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
    saveKanvasState(p.chatKey, { project: project.slug, page: pageIdx, device });
  }, [p.chatKey, project, pageIdx, device]);

  // Board heights / sections reported by the pages
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { kanvas?: number; type?: string; h?: number; sections?: BoardSize["sections"] } | null;
      if (!d || d.kanvas !== 1 || d.type !== "size" || typeof d.h !== "number") return;
      for (const [path, frame] of frames.current) {
        if (frame.contentWindow !== e.source) continue;
        const sections = Array.isArray(d.sections)
          ? d.sections
              .filter((s) => s && typeof s.top === "number" && typeof s.height === "number")
              .slice(0, 80)
              .map((s) => ({ name: String(s.name ?? "").slice(0, 40), top: s.top, height: s.height }))
          : [];
        setSizes((prev) => ({ ...prev, [path]: { h: Math.min(MAX_BOARD_HEIGHT, Math.max(1, Math.round(d.h!))), sections } }));
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  // A new device = new page heights
  useEffect(() => setSizes({}), [device]);

  const dev = DEVICE_SIZE[device];
  const boards = page?.boards ?? [];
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
    if (!boxes.length) return { x: 0, y: 0, w: 1, h: 1 };
    const right = Math.max(...boxes.map((b) => b.x + b.w));
    const bottom = Math.max(...boxes.map((b) => b.h));
    return { x: 0, y: 0, w: right, h: Math.min(bottom, dev.h * 1.6) };
  }, [boxes, dev.h]);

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
  const fitKey = `${project?.slug ?? ""}|${pageIdx}|${device}|${boxes.length}`;
  useLayoutEffect(() => {
    if (!boxes.length || fittedFor.current === fitKey) return;
    fittedFor.current = fitKey;
    userMoved.current = false;
    fit();
  }, [fitKey, boxes.length, fit]);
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
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      userMoved.current = true;
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
        setCam((c) => zoomAt(c, factor, e.clientX - r.left, e.clientY - r.top));
      } else {
        const k = e.deltaMode === 1 ? 16 : 1;
        const dx = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k;
        const dy = (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * k;
        setCam((c) => ({ ...c, x: c.x - dx, y: c.y - dy }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [project]);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ x: number; y: number; moved: boolean; board: string | null; pinch?: number } | null>(null);

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button, a, input, .kv-menu")) return;
    if (e.button !== 0 && e.button !== 1) return;
    stageRef.current?.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const boardEl = (e.target as HTMLElement).closest<HTMLElement>("[data-board]");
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
    if (pointers.current.size === 0) {
      drag.current = null;
      if (d && !d.moved && tool === "select") setSelected(d.board);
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

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, select")) return;
    if (e.key === " " && !space) {
      e.preventDefault();
      setSpace(true);
    } else if (e.key === "v" || e.key === "V") setTool("select");
    else if (e.key === "h" || e.key === "H") setTool("hand");
    else if (e.key === "+" || e.key === "=") zoomBy(1);
    else if (e.key === "-") zoomBy(-1);
    else if (e.key === "0") zoomTo(1);
    else if (e.key === "!" || (e.shiftKey && e.key === "1")) {
      userMoved.current = false;
      fit();
    }
    else if (e.key === "Escape") {
      if (menu) setMenu(null);
      else setSelected(null);
    }
  };

  // ---------------------------------------------------------------- board actions
  const frameUrl = (b: KanvasBoard, viewH: number) => {
    if (!base) return null;
    const rel = b.path.split("/").map(encodeURIComponent).join("/");
    return `${base}${rel}?kh=${viewH}&v=${b.updatedAt ?? 0}.${reloadSeq[b.path] ?? 0}`;
  };

  const download = async (b: KanvasBoard, section?: { index: number; name: string }) => {
    setMenu(null);
    p.onToast(t("Membuat gambar…"));
    try {
      await downloadKanvasPng(
        b.path,
        { device, ...(section ? { section: section.index } : {}), ...(graphic && b.w && b.h ? { w: b.w, h: b.h } : {}) },
        pngName(b.path, section?.name)
      );
      p.onToast(t("Gambar diunduh"));
    } catch (e) {
      p.onToast((e as Error)?.message || t("Gagal membuat gambar"));
    }
  };

  const addSection = (b: KanvasBoard) => {
    p.onCompose(`${mentionToken(b.path)} ${t("tambahkan section baru di bagian bawah:")} `);
  };

  useBackLayer(viewing !== null, () => setViewing(null));
  useBackLayer(menu !== null, () => setMenu(null));

  // ---------------------------------------------------------------- render
  const grid = Math.max(8, 24 * cam.z);
  const stageStyle: CSSProperties = {
    backgroundSize: `${grid}px ${grid}px`,
    backgroundPosition: `${cam.x}px ${cam.y}px`,
    cursor: tool === "hand" || space ? (drag.current?.moved ? "grabbing" : "grab") : "default",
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
          {projects && projects.length > 0 && (
            <select className="kv-select" value={project?.slug ?? ""} onChange={(e) => (setSlug(e.target.value), setPageIdx(0))} aria-label={t("Proyek")}>
              {projects.map((pr) => (
                <option key={pr.slug} value={pr.slug}>
                  {pr.name}
                </option>
              ))}
            </select>
          )}
          {project && project.pages.length > 1 && (
            <select className="kv-select" value={Math.min(pageIdx, project.pages.length - 1)} onChange={(e) => setPageIdx(Number(e.target.value))} aria-label={t("Halaman")}>
              {project.pages.map((pg, i) => (
                <option key={pg.name + i} value={i}>
                  {pageLabel(pg.name)}
                </option>
              ))}
            </select>
          )}
        </div>
        {project && (
          <div className="kv-bar-mid">
            <div className="kv-group" role="radiogroup" aria-label={t("Alat")}>
              <button type="button" role="radio" aria-checked={tool === "select"} className={tool === "select" ? "on" : ""} onClick={() => setTool("select")} title={t("Pilih (V)")} aria-label={t("Pilih (V)")}>
                <IconPointer size={15} />
              </button>
              <button type="button" role="radio" aria-checked={tool === "hand"} className={tool === "hand" ? "on" : ""} onClick={() => setTool("hand")} title={t("Geser (H, atau tahan Spasi)")} aria-label={t("Geser (H, atau tahan Spasi)")}>
                <IconHand size={15} />
              </button>
            </div>
            {!graphic && (
              <button type="button" className={`kv-btn ${edit ? "on" : ""}`} aria-pressed={edit} onClick={() => setEdit((v) => !v)} title={t("Edit: tampilkan garis section")}>
                <IconPencil size={14} />
                <span className="kv-btn-text">{t("Edit")}</span>
              </button>
            )}
            {!graphic && (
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
          </div>
        )}
        <div className="kv-bar-right">
          {project && (
            <>
              <div className="kv-group">
                <button type="button" onClick={() => zoomBy(-1)} title={t("Perkecil (-)")} aria-label={t("Perkecil (-)")}>
                  <IconMinus size={15} />
                </button>
                <button type="button" className="kv-zoom" onClick={() => zoomTo(1)} title={t("Ukuran asli (0)")}>
                  {Math.round(cam.z * 100)}%
                </button>
                <button type="button" onClick={() => zoomBy(1)} title={t("Perbesar (+)")} aria-label={t("Perbesar (+)")}>
                  <IconPlus size={15} />
                </button>
                <button type="button" onClick={() => ((userMoved.current = false), fit())} title={t("Tampilkan semua (Shift+1)")} aria-label={t("Tampilkan semua (Shift+1)")}>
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
            </>
          )}
          <button type="button" className="ghost-icon" onClick={p.onToggleFullscreen} title={p.fullscreen ? t("Keluar layar penuh") : t("Layar penuh")} aria-label={p.fullscreen ? t("Keluar layar penuh") : t("Layar penuh")}>
            {p.fullscreen ? <IconMinimize size={16} /> : <IconMaximize size={16} />}
          </button>
          <button type="button" className="ghost-icon" onClick={p.onClose} title={t("Tutup Kanvas")} aria-label={t("Tutup Kanvas")}>
            <IconX size={16} />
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
        </div>
      ) : (
        <div
          ref={stageRef}
          className={`kv-stage ${edit ? "editing" : ""}`}
          style={stageStyle}
          tabIndex={0}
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
                  <div className="kv-board-head" style={{ width: w * cam.z, transform: `scale(${inv})` }}>
                    <span className="kv-board-name" title={b.path}>
                      {boardLabel(b.title)}
                      <small>
                        {screenW >= 120 ? (graphic && b.w && b.h ? `${b.w}×${b.h}` : `${w} px`) : null}
                      </small>
                    </span>
                    <span className="kv-board-tools" hidden={!roomy && !sel}>
                      <button type="button" onClick={() => setViewing(b)} title={t("Lihat")} aria-label={t("Lihat")}>
                        <IconPlay size={13} />
                      </button>
                      <button type="button" onClick={() => focusBoard(b.path)} title={t("Fokus ke papan ini")} aria-label={t("Fokus ke papan ini")}>
                        <IconFit size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => (graphic || !secs.length ? void download(b) : setMenu((m) => (m?.path === b.path && m.kind === "download" ? null : { path: b.path, kind: "download" })))}
                        title={graphic ? t("Unduh PNG") : t("Unduh PNG")}
                        aria-label={t("Unduh PNG")}
                      >
                        <IconDownload size={14} />
                      </button>
                      <button type="button" onClick={() => setMenu((m) => (m?.path === b.path && m.kind === "more" ? null : { path: b.path, kind: "more" }))} title={t("Lainnya")} aria-label={t("Lainnya")}>
                        <IconMoreH size={14} />
                      </button>
                    </span>
                    {menu?.path === b.path && (
                      <div className="menu-pop kv-menu" role="menu">
                        {menu.kind === "download" ? (
                          <>
                            <div className="menu-label">{t("Unduh PNG")}</div>
                            <button type="button" className="menu-item" onClick={() => void download(b)}>
                              {t("Seluruh papan")}
                            </button>
                            {secs.map((s, i) => (
                              <button key={i} type="button" className="menu-item" onClick={() => void download(b, { index: i, name: s.name })}>
                                {t("Section: {name}", { name: s.name || String(i + 1) })}
                              </button>
                            ))}
                          </>
                        ) : (
                          <>
                            <button type="button" className="menu-item" onClick={() => (setMenu(null), p.onCompose(`${mentionToken(b.path)} `))}>
                              <span>{t("Sebut di chat")}</span>
                              <IconAtSign size={14} />
                            </button>
                            <button type="button" className="menu-item" onClick={() => (setMenu(null), setReloadSeq((r) => ({ ...r, [b.path]: (r[b.path] ?? 0) + 1 })))}>
                              <span>{t("Muat ulang")}</span>
                              <IconRefresh size={14} />
                            </button>
                          </>
                        )}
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
                    />
                  )}
                  {edit &&
                    secs.map((s, i) => (
                      <div key={i} className="kv-section" style={{ top: s.top, height: s.height, borderTopWidth: i ? 1.5 * inv : 0 }}>
                        <span className="kv-section-tag" hidden={s.height * cam.z < 26 || screenW < 120} style={{ transform: `scale(${inv})` }}>
                          {s.name || String(i + 1)}
                          <button type="button" onClick={() => void download(b, { index: i, name: s.name })} title={t("Unduh PNG section ini")} aria-label={t("Unduh PNG section ini")}>
                            <IconDownload size={12} />
                          </button>
                        </span>
                      </div>
                    ))}
                  {!graphic && screenW >= 130 && (
                    <button type="button" className="kv-add" style={{ transform: `translateX(-50%) scale(${inv})` }} onClick={() => addSection(b)} title={t("Minta AI menambah section di bawah papan ini")}>
                      <IconPlus size={13} />
                      {t("Section")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {!boards.length && <div className="kv-empty overlay">{t("Halaman ini belum punya papan.")}</div>}
        </div>
      )}

      {/* Over the whole app (the Kanvas card is its own stacking layer) */}
      {viewing && createPortal(<Viewer board={viewing} graphic={graphic} device={device} onDevice={setDevice} onClose={() => setViewing(null)} />, document.body)}
    </section>
  );
}

/** ▶ Lihat: one board as a real, clickable page (its own links work) at the chosen screen width */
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

