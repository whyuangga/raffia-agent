/**
 * Kanvas stage 6a: what the user puts over a page or on a moodboard, drawn in canvas coordinates inside the
 * Kanvas world: sticky notes (type straight into them, pick a colour, drag, resize, send to the AI), Pen strokes
 * (click one to select it, Delete removes it) and, on moodboards, pictures, colour swatches and text labels.
 */
import { useRef, useState, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent } from "react";
import { KANVAS_NOTE_COLORS, type KanvasMoodItem, type KanvasNote, type KanvasSheet } from "@raffia/shared";
import { t } from "../i18n";
import { NOTE_BG, strokeBox, strokePath } from "../kanvas";
import { IconGlobe, IconImage, IconPalette, IconPencil, IconSparkles, IconSticky, IconTrash, IconType } from "./icons";

interface Props {
  sheet: KanvasSheet;
  /** Camera zoom (controls keep their screen size) */
  z: number;
  /** Notes and items take clicks only with the Pilih tool */
  interactive: boolean;
  /** Preview URL prefix for moodboard pictures (/preview/<key>/~kanvas/) */
  base: string | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onChange: (next: KanvasSheet) => void;
  /** The stroke being drawn with the Pen (canvas px) */
  drawing: number[] | null;
  drawingWidth: number;
  onAskNote: (n: KanvasNote) => void;
}

type Box = { x: number; y: number; w: number; h: number };

export default function KanvasSheetLayer(p: Props) {
  const drag = useRef<{ id: string; kind: "move" | "size"; sx: number; sy: number; box: Box; ratio: number; moved: boolean } | null>(null);
  const inv = 1 / p.z;

  const boxOf = (id: string): Box | null => p.sheet.notes.find((n) => n.id === id) ?? p.sheet.items?.find((i) => i.id === id) ?? null;

  const update = (id: string, patch: Partial<KanvasNote> | Partial<KanvasMoodItem>) => {
    p.onChange({
      ...p.sheet,
      notes: p.sheet.notes.map((n) => (n.id === id ? ({ ...n, ...patch } as KanvasNote) : n)),
      ...(p.sheet.items ? { items: p.sheet.items.map((i) => (i.id === id ? ({ ...i, ...patch } as KanvasMoodItem) : i)) } : {}),
    });
  };
  const remove = (id: string) => {
    p.onChange({
      ...p.sheet,
      notes: p.sheet.notes.filter((n) => n.id !== id),
      strokes: p.sheet.strokes.filter((s) => s.id !== id),
      ...(p.sheet.items ? { items: p.sheet.items.filter((i) => i.id !== id) } : {}),
    });
    p.onSelect(null);
  };

  const start = (e: RPointerEvent, id: string, kind: "move" | "size", keepRatio = false) => {
    if (!p.interactive || e.button !== 0) return;
    e.stopPropagation();
    const box = boxOf(id);
    if (!box) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { id, kind, sx: e.clientX, sy: e.clientY, box: { ...box }, ratio: keepRatio && box.h ? box.w / box.h : 0, moved: false };
    p.onSelect(id);
  };
  const move = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.sx) / p.z;
    const dy = (e.clientY - d.sy) / p.z;
    if (!d.moved && Math.hypot(dx * p.z, dy * p.z) < 3) return;
    d.moved = true;
    if (d.kind === "move") update(d.id, { x: Math.round(d.box.x + dx), y: Math.round(d.box.y + dy) });
    else {
      let w = Math.max(60, Math.round(d.box.w + dx));
      let h = Math.max(48, Math.round(d.box.h + dy));
      if (d.ratio) h = Math.max(24, Math.round(w / d.ratio));
      else if (w < 60) w = 60;
      update(d.id, { w, h });
    }
  };
  const end = () => {
    drag.current = null;
  };

  /** Esc in a note / label: done typing (the canvas gets the keys again) */
  const leaveOnEsc = (e: RKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    const stage = e.currentTarget.closest<HTMLElement>(".kv-stage");
    p.onSelect(null);
    stage?.focus({ preventScroll: true });
  };

  const sel = p.selected;
  const selStroke = sel ? p.sheet.strokes.find((s) => s.id === sel) : undefined;
  const selBox = selStroke ? strokeBox(selStroke.points) : null;

  return (
    <>
      <svg className="kv-ink" aria-hidden="true">
        {p.sheet.strokes.map((s) => {
          const d = strokePath(s.points);
          return (
            <g key={s.id}>
              <path d={d} stroke={s.color} strokeWidth={s.width} />
              {p.interactive && (
                <path
                  className="kv-ink-hit"
                  d={d}
                  strokeWidth={Math.max(s.width + 8 * inv, 14 * inv)}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    p.onSelect(s.id);
                  }}
                />
              )}
            </g>
          );
        })}
        {p.drawing && p.drawing.length >= 2 && <path d={strokePath(p.drawing)} stroke="#e5484d" strokeWidth={p.drawingWidth} />}
        {selBox && <rect className="kv-ink-sel" x={selBox.x - 6 * inv} y={selBox.y - 6 * inv} width={selBox.w + 12 * inv} height={selBox.h + 12 * inv} strokeWidth={1.5 * inv} strokeDasharray={`${5 * inv} ${4 * inv}`} />}
      </svg>
      {selStroke && selBox && p.interactive && (
        <div className="kv-sheet-tools" style={{ left: selBox.x + selBox.w + 8 * inv, top: selBox.y - 6 * inv, transform: `scale(${inv})` }} onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" className="ghost-icon" onClick={() => remove(selStroke.id)} title={t("Hapus coretan")} aria-label={t("Hapus coretan")}>
            <IconTrash size={14} />
          </button>
        </div>
      )}

      {p.sheet.items?.map((it) => {
        const on = sel === it.id;
        return (
          <div
            key={it.id}
            className={`kv-mood-item ${it.kind} ${on ? "on" : ""}`}
            style={{ left: it.x, top: it.y, width: it.w, height: it.h, outlineWidth: (on ? 2 : 0) * inv, pointerEvents: p.interactive ? "auto" : "none" }}
            onPointerDown={(e) => start(e, it.id, "move", it.kind === "image")}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
          >
            {it.kind === "image" && it.src && base(p.base, it.src) && <img src={base(p.base, it.src)!} alt={it.text ?? ""} draggable={false} />}
            {it.kind === "color" && (
              <>
                <span className="kv-swatch" style={{ background: it.color }} />
                <span className="kv-swatch-label" style={{ fontSize: Math.max(11, it.w * 0.09) }}>
                  {it.color}
                </span>
                {on && (
                  <input
                    type="color"
                    className="kv-swatch-pick"
                    value={it.color ?? "#888888"}
                    onPointerDown={(e) => e.stopPropagation()}
                    onChange={(e) => update(it.id, { color: e.target.value })}
                    aria-label={t("Ganti warna")}
                    title={t("Ganti warna")}
                  />
                )}
              </>
            )}
            {it.kind === "text" && (
              <textarea
                className="kv-mood-text"
                value={it.text ?? ""}
                placeholder={t("Tulis label…")}
                style={{ fontSize: Math.max(14, it.h * 0.42) }}
                onPointerDown={(e) => (e.stopPropagation(), p.onSelect(it.id))}
                onChange={(e) => update(it.id, { text: e.target.value.slice(0, 2000) })}
                onKeyDown={leaveOnEsc}
                aria-label={t("Label")}
              />
            )}
            {on && p.interactive && (
              <>
                <div className="kv-sheet-tools" style={{ left: "100%", top: 0, marginLeft: 8 * inv, transform: `scale(${inv})` }} onPointerDown={(e) => e.stopPropagation()}>
                  <button type="button" className="ghost-icon" onClick={() => remove(it.id)} title={t("Hapus")} aria-label={t("Hapus")}>
                    <IconTrash size={14} />
                  </button>
                </div>
                <div className="kv-sheet-size" style={{ width: 14 * inv, height: 14 * inv, right: -7 * inv, bottom: -7 * inv }} onPointerDown={(e) => start(e, it.id, "size", it.kind === "image")} onPointerMove={move} onPointerUp={end} />
              </>
            )}
          </div>
        );
      })}

      {p.sheet.notes.map((n) => {
        const on = sel === n.id;
        const font = Math.max(12, n.w * 0.068);
        return (
          <div
            key={n.id}
            className={`kv-note ${on ? "on" : ""}`}
            data-note={n.id}
            style={{ left: n.x, top: n.y, width: n.w, height: n.h, background: NOTE_BG[n.color], outlineWidth: (on ? 2 : 0) * inv, pointerEvents: p.interactive ? "auto" : "none" }}
          >
            <div className="kv-note-bar" style={{ height: font * 1.6 }} onPointerDown={(e) => start(e, n.id, "move")} onPointerMove={move} onPointerUp={end} onPointerCancel={end} title={t("Seret untuk memindah")} />
            <textarea
              className="kv-note-text"
              value={n.text}
              placeholder={t("Tulis catatan…")}
              style={{ fontSize: font }}
              onPointerDown={(e) => (e.stopPropagation(), p.onSelect(n.id))}
              onChange={(e) => update(n.id, { text: e.target.value.slice(0, 2000) })}
              onKeyDown={leaveOnEsc}
              aria-label={t("Catatan tempel")}
            />
            {on && p.interactive && (
              <>
                <div className="kv-sheet-tools kv-note-tools" style={{ left: 0, bottom: "100%", marginBottom: 6 * inv, transform: `scale(${inv})` }} onPointerDown={(e) => e.stopPropagation()}>
                  {KANVAS_NOTE_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`kv-note-dot ${n.color === c ? "on" : ""}`}
                      style={{ background: NOTE_BG[c] }}
                      onClick={() => update(n.id, { color: c })}
                      aria-label={t("Warna catatan")}
                      aria-pressed={n.color === c}
                    />
                  ))}
                  <span className="kv-sheet-sep" />
                  <button type="button" className="ghost-icon" onClick={() => p.onAskNote(n)} disabled={!n.text.trim()} title={t("Kirim catatan ini ke AI")} aria-label={t("Kirim catatan ini ke AI")}>
                    <IconSparkles size={14} />
                  </button>
                  <button type="button" className="ghost-icon" onClick={() => remove(n.id)} title={t("Hapus catatan")} aria-label={t("Hapus catatan")}>
                    <IconTrash size={14} />
                  </button>
                </div>
                <div className="kv-sheet-size" style={{ width: 14 * inv, height: 14 * inv, right: -7 * inv, bottom: -7 * inv }} onPointerDown={(e) => start(e, n.id, "size")} onPointerMove={move} onPointerUp={end} />
              </>
            )}
          </div>
        );
      })}
    </>
  );
}

function base(prefix: string | null, src: string): string | null {
  if (!prefix) return null;
  return prefix + src.split("/").map(encodeURIComponent).join("/");
}

/**
 * Moodboard tools (bottom of the canvas): add pictures / a colour / a label / a sticky note, rename or delete the
 * moodboard, and ask the AI to design from it.
 */
export function KanvasMoodBar(p: {
  name: string;
  busy: boolean;
  onPictures: (files: File[]) => void;
  onUrl: (url: string) => Promise<void> | void;
  onColor: () => void;
  onLabel: () => void;
  onNote: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  onAsk: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlText, setUrlText] = useState("");
  const [sure, setSure] = useState(false);
  return (
    <div className="kv-mood-bar" onPointerDown={(e) => e.stopPropagation()}>
      {renaming !== null ? (
        <form
          className="kv-mood-rename"
          onSubmit={(e) => {
            e.preventDefault();
            if (renaming.trim()) p.onRename(renaming.trim().slice(0, 60));
            setRenaming(null);
          }}
        >
          <input autoFocus value={renaming} maxLength={60} onChange={(e) => setRenaming(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setRenaming(null)} aria-label={t("Nama moodboard")} />
          <button type="submit" className="kv-btn">
            {t("Simpan")}
          </button>
        </form>
      ) : (
        <button type="button" className="kv-mood-name" onClick={() => setRenaming(p.name)} title={t("Ganti nama moodboard")}>
          {p.name}
          <IconPencil size={12} />
        </button>
      )}
      <span className="kv-sheet-sep" />
      <button type="button" className="kv-btn" onClick={() => fileRef.current?.click()} disabled={p.busy} title={t("Tambah gambar (atau seret / tempel gambar ke kanvas)")}>
        <IconImage size={14} />
        <span className="kv-btn-text">{t("Gambar")}</span>
      </button>
      {urlOpen ? (
        <form
          className="kv-mood-url"
          onSubmit={async (e) => {
            e.preventDefault();
            const target = urlText.trim();
            if (!target) return;
            await p.onUrl(target);
            setUrlText("");
            setUrlOpen(false);
          }}
        >
          <input
            autoFocus
            value={urlText}
            disabled={p.busy}
            placeholder="https://example.com"
            aria-label={t("Alamat website referensi")}
            onChange={(e) => setUrlText(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setUrlOpen(false)}
          />
          <button type="submit" className="kv-btn primary" disabled={p.busy || !urlText.trim()}>
            {p.busy ? t("Mengambil…") : t("Ambil")}
          </button>
          <button type="button" className="kv-btn" disabled={p.busy} onClick={() => setUrlOpen(false)}>
            {t("Batal")}
          </button>
        </form>
      ) : (
        <button type="button" className="kv-btn" disabled={p.busy} onClick={() => setUrlOpen(true)} title={t("Ambil referensi tampilan, warna, dan font dari link website")}>
          <IconGlobe size={14} />
          <span className="kv-btn-text">{t("Link web")}</span>
        </button>
      )}
      <button type="button" className="kv-btn" onClick={p.onColor} title={t("Tambah contoh warna")}>
        <IconPalette size={14} />
        <span className="kv-btn-text">{t("Warna")}</span>
      </button>
      <button type="button" className="kv-btn" onClick={p.onLabel} title={t("Tambah label teks")}>
        <IconType size={14} />
        <span className="kv-btn-text">{t("Label")}</span>
      </button>
      <button type="button" className="kv-btn" onClick={p.onNote} title={t("Tambah catatan tempel")}>
        <IconSticky size={14} />
        <span className="kv-btn-text">{t("Catatan")}</span>
      </button>
      <span className="kv-sheet-sep" />
      <button type="button" className="kv-btn primary" onClick={p.onAsk} title={t("Minta AI membuat desain dengan suasana, warna, dan catatan moodboard ini")}>
        <IconSparkles size={13} />
        <span className="kv-btn-text">{t("Desain dari moodboard")}</span>
      </button>
      <button
        type="button"
        className={`ghost-icon ${sure ? "danger" : ""}`}
        onClick={() => (sure ? (setSure(false), p.onDelete()) : setSure(true))}
        onBlur={() => setSure(false)}
        title={sure ? t("Klik sekali lagi untuk menghapus moodboard") : t("Hapus moodboard")}
        aria-label={sure ? t("Klik sekali lagi untuk menghapus moodboard") : t("Hapus moodboard")}
      >
        <IconTrash size={14} />
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) p.onPictures(files);
        }}
      />
    </div>
  );
}
