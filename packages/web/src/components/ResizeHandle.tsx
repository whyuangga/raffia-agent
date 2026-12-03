import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import type { KeyboardEvent, PointerEvent } from "react";

// ---------------------------------------------------------------- Layout widths

export const SIDEBAR_DEFAULT = 280;
export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 420;
export const PANEL_DEFAULT = 356;
export const PANEL_MIN = 300;
export const PANEL_MAX = 640;
/** The thread column never gets narrower than this while panels are being resized. */
const MAIN_MIN = 440;
/** .app padding (2 × 9px) + the 4px gutter beside each card. */
const CHROME = 18 + 8;
const LAYOUT_KEY = "raffia.layout";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function readLayout(): { sidebar: number; panel: number } {
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as { sidebar?: unknown; panel?: unknown };
    return {
      sidebar: typeof raw.sidebar === "number" ? clamp(raw.sidebar, SIDEBAR_MIN, SIDEBAR_MAX) : SIDEBAR_DEFAULT,
      panel: typeof raw.panel === "number" ? clamp(raw.panel, PANEL_MIN, PANEL_MAX) : PANEL_DEFAULT,
    };
  } catch {
    return { sidebar: SIDEBAR_DEFAULT, panel: PANEL_DEFAULT };
  }
}

/**
 * Remembered widths for the sidebar and the right panel (desktop only).
 * `sidebar`/`panel` are the effective widths: the saved preference, shrunk if
 * the window is too narrow to fit it next to a usable thread column.
 */
export function usePanelLayout(opts: { sidebarOpen: boolean; panelOpen: boolean }) {
  const [pref, setPref] = useState(readLayout);
  const [winW, setWinW] = useState(() => window.innerWidth);

  useEffect(() => {
    const onResize = () => setWinW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(pref));
  }, [pref]);

  const room = winW - CHROME - MAIN_MIN;
  const sidebar = clamp(Math.min(pref.sidebar, room - (opts.panelOpen ? PANEL_MIN : 0)), SIDEBAR_MIN, pref.sidebar);
  const panel = clamp(Math.min(pref.panel, room - (opts.sidebarOpen ? sidebar : 0)), PANEL_MIN, pref.panel);

  /** Largest width each side may be dragged to right now. */
  const sidebarMax = clamp(room - (opts.panelOpen ? panel : 0), SIDEBAR_MIN, SIDEBAR_MAX);
  const panelMax = clamp(room - (opts.sidebarOpen ? sidebar : 0), PANEL_MIN, PANEL_MAX);

  const setSidebar = useCallback((w: number) => setPref((p) => ({ ...p, sidebar: Math.round(w) })), []);
  const setPanel = useCallback((w: number) => setPref((p) => ({ ...p, panel: Math.round(w) })), []);

  return { sidebar, panel, sidebarMax, panelMax, setSidebar, setPanel };
}

// ---------------------------------------------------------------- Drag handle

interface HandleProps {
  /** Which edge of the card the handle sits on; "right" for the sidebar, "left" for the right panel. */
  edge: "left" | "right";
  label: string;
  width: number;
  min: number;
  max: number;
  defaultWidth: number;
  onResize: (width: number) => void;
}

/**
 * Thin vertical separator between a side card and the thread. Drag to resize,
 * double-click to reset, or focus it and use ←/→ (Shift = bigger steps).
 */
export function ResizeHandle({ edge, label, width, min, max, defaultWidth, onResize }: HandleProps) {
  const drag = useRef<{ startX: number; startW: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  // Dragging right grows the sidebar but shrinks the right panel.
  const dir = edge === "right" ? 1 : -1;

  useEffect(() => {
    document.body.classList.toggle("is-resizing", dragging);
    return () => document.body.classList.remove("is-resizing");
  }, [dragging]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { startX: e.clientX, startW: width };
    setDragging(true);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    onResize(clamp(drag.current.startW + (e.clientX - drag.current.startX) * dir, min, max));
  };

  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 48 : 16;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const sign = e.key === "ArrowRight" ? 1 : -1;
      onResize(clamp(width + sign * step * dir, min, max));
    } else if (e.key === "Home") {
      e.preventDefault();
      onResize(min);
    } else if (e.key === "End") {
      e.preventDefault();
      onResize(max);
    } else if (e.key === "Enter") {
      e.preventDefault();
      onResize(clamp(defaultWidth, min, max));
    }
  };

  return (
    <div
      className={`resize-handle edge-${edge} ${dragging ? "dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title={t("{label} — seret untuk mengubah lebar, klik dua kali untuk reset", { label })}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={() => {
        drag.current = null;
        setDragging(false);
      }}
      onDoubleClick={() => onResize(clamp(defaultWidth, min, max))}
      onKeyDown={onKeyDown}
    />
  );
}
