/**
 * Kanvas "Unduh" panel (stage 4a): what to download (the whole board, the first screen, one section, the picked
 * part, or every board of the page as a ZIP), the format (PNG, JPG, PDF, SVG), the sharpness (1x/2x/3x), a
 * see-through background and an HP / laptop frame. The choices are remembered for the next download.
 *
 * Stage 5: GIF and MP4 record the first screen (or the whole graphic) with its animations, for 3, 5 or 10 seconds,
 * small / medium / large, at 0.5x, 1x or 2x speed, optionally scrolling slowly down. The panel shows the progress
 * and can cancel.
 */
import { useEffect, useRef, useState } from "react";
import type { KanvasBoard } from "@raffia/shared";
import { downloadKanvas, downloadKanvasZip, recordKanvas, type KanvasExportOptions } from "../api";
import { t } from "../i18n";
import {
  boardLabel,
  exportAllows,
  exportFileName,
  isMotionFormat,
  loadExportPrefs,
  partKind,
  RECORD_WIDTH,
  recordFps,
  saveExportPrefs,
  type ExportFormat,
  type ExportFrame,
  type ExportPrefs,
  type RecordSeconds,
  type RecordSize,
  type RecordSpeed,
} from "../kanvas";
import { IconDownload, IconX } from "./icons";

type Device = "pc" | "tablet" | "hp";

export interface ExportSection {
  name: string;
}

interface Props {
  board: KanvasBoard;
  /** Every board of the page (ZIP) */
  pageBoards: KanvasBoard[];
  graphic: boolean;
  device: Device;
  sections: ExportSection[];
  /** The part picked on this board (Edit view) */
  picked: { kv: number; tag: string } | null;
  /** "page" | "screen" | "s:<index>" | "part" | "zip" */
  initial?: string;
  onClose: () => void;
  onToast: (text: string) => void;
}

const FORMATS: ExportFormat[] = ["png", "jpg", "pdf", "svg", "gif", "mp4"];
const SECONDS: RecordSeconds[] = [3, 5, 10];
const SPEEDS: RecordSpeed[] = [0.5, 1, 2];
const SIZES: RecordSize[] = ["s", "m", "l"];

export default function KanvasExport(p: Props) {
  const [prefs, setPrefs] = useState<ExportPrefs>(loadExportPrefs);
  const [what, setWhat] = useState(p.initial ?? "page");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const stop = useRef<AbortController | null>(null);
  // Closing the panel stops a recording that is still running
  useEffect(() => () => stop.current?.abort(), []);
  const motion = isMotionFormat(prefs.format);
  const allows = exportAllows(prefs.format);
  const zip = what === "zip";
  const whole = what === "page" || what === "screen" || zip;
  const frame: ExportFrame = allows.frame && whole ? prefs.frame : "none";
  const set = (v: Partial<ExportPrefs>) =>
    setPrefs((cur) => {
      const next = { ...cur, ...v };
      saveExportPrefs(next);
      return next;
    });

  const record = async (format: "gif" | "mp4") => {
    const ctl = new AbortController();
    stop.current = ctl;
    setBusy(true);
    setProgress({ done: 0, total: prefs.seconds * recordFps(format) });
    try {
      const codec = await recordKanvas(
        p.board.path,
        {
          device: p.device,
          ...(p.graphic && p.board.w && p.board.h ? { w: p.board.w, h: p.board.h } : {}),
          format,
          seconds: prefs.seconds,
          speed: prefs.speed,
          size: prefs.size,
          scroll: !p.graphic && prefs.scroll,
        },
        exportFileName(p.board.path, format, prefs.speed !== 1 ? `${String(prefs.speed).replace(".", "-")}x` : ""),
        (done, total) => setProgress({ done, total }),
        ctl.signal
      );
      p.onToast(codec === "vp09" ? t("Video dibuat dengan format VP9. Kalau tidak bisa diputar, buka dengan Chrome atau VLC.") : t("File diunduh"));
      p.onClose();
    } catch (e) {
      if (!ctl.signal.aborted) p.onToast((e as Error)?.message || t("Gagal membuat file"));
    } finally {
      if (stop.current === ctl) stop.current = null;
      setBusy(false);
      setProgress(null);
    }
  };

  const cancel = () => {
    stop.current?.abort();
    p.onToast(t("Rekaman dibatalkan."));
  };

  const run = async () => {
    if (isMotionFormat(prefs.format)) return record(prefs.format);
    setBusy(true);
    p.onToast(t("Membuat file…"));
    const base: Omit<KanvasExportOptions, "part"> = {
      device: p.device,
      format: prefs.format,
      scale: allows.scale ? prefs.scale : 1,
      transparent: allows.transparent && frame === "none" && prefs.transparent,
      ...(frame !== "none" ? { frame } : {}),
    };
    try {
      let used: number;
      if (zip) {
        const boards = p.pageBoards.map((b) => ({ path: b.path, name: boardLabel(b.title), ...(p.graphic && b.w && b.h ? { w: b.w, h: b.h } : {}) }));
        used = await downloadKanvasZip(boards, { ...base, part: "page" }, exportFileName(p.board.path.split("/").filter((_, i, a) => i !== a.length - 2).join("/"), "zip", t("semua")));
      } else {
        const sec = what.startsWith("s:") ? Number(what.slice(2)) : -1;
        const opts: KanvasExportOptions = {
          ...base,
          ...(p.graphic && p.board.w && p.board.h ? { w: p.board.w, h: p.board.h } : {}),
          part: sec >= 0 ? "section" : what === "part" && p.picked ? "part" : what === "screen" ? "screen" : "page",
          ...(sec >= 0 ? { section: sec } : {}),
          ...(what === "part" && p.picked ? { id: p.picked.kv, tag: p.picked.tag } : {}),
        };
        const extra = sec >= 0 ? p.sections[sec]?.name || String(sec + 1) : what === "part" && p.picked ? p.picked.tag : what === "screen" ? "layar" : frame !== "none" ? frame : "";
        used = await downloadKanvas(p.board.path, opts, exportFileName(p.board.path, prefs.format, extra));
      }
      p.onToast(allows.scale && used < prefs.scale ? t("Halaman panjang, jadi ketajaman diturunkan ke {n}x.", { n: String(used) }) : t("File diunduh"));
      p.onClose();
    } catch (e) {
      p.onToast((e as Error)?.message || t("Gagal membuat file"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="menu-pop kv-menu kv-export" role="dialog" aria-label={t("Unduh")} onPointerDown={(e) => e.stopPropagation()}>
      <div className="kv-export-head">
        <span className="menu-label">{t("Unduh")}</span>
        <button type="button" className="ghost-icon" onClick={p.onClose} title={t("Tutup")} aria-label={t("Tutup")}>
          <IconX size={13} />
        </button>
      </div>
      {!motion && (
      <label className="kv-export-row">
        <span>{t("Bagian")}</span>
        <select className="kv-select" value={what} onChange={(e) => setWhat(e.target.value)}>
          <option value="page">{t("Seluruh papan")}</option>
          {!p.graphic && <option value="screen">{t("Layar pertama saja")}</option>}
          {p.sections.map((s, i) => (
            <option key={i} value={`s:${i}`}>
              {t("Section: {name}", { name: s.name || String(i + 1) })}
            </option>
          ))}
          {p.picked && <option value="part">{t("Bagian terpilih: {name}", { name: partKind(p.picked.tag) })}</option>}
          {p.pageBoards.length > 1 && <option value="zip">{t("Semua papan di halaman ini (ZIP)")}</option>}
        </select>
      </label>
      )}
      <div className="kv-export-row">
        <span>{t("Format")}</span>
        <div className="kv-group" role="radiogroup" aria-label={t("Format")}>
          {FORMATS.map((f) => (
            <button key={f} type="button" role="radio" aria-checked={prefs.format === f} className={prefs.format === f ? "on" : ""} disabled={busy} onClick={() => set({ format: f })}>
              {f.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      {motion && (
        <>
          <div className="kv-export-row">
            <span>{t("Durasi")}</span>
            <div className="kv-group" role="radiogroup" aria-label={t("Durasi")}>
              {SECONDS.map((s) => (
                <button key={s} type="button" role="radio" aria-checked={prefs.seconds === s} className={prefs.seconds === s ? "on" : ""} disabled={busy} onClick={() => set({ seconds: s })}>
                  {t("{n} dtk", { n: String(s) })}
                </button>
              ))}
            </div>
          </div>
          <div className="kv-export-row">
            <span>{t("Ukuran")}</span>
            <div className="kv-group" role="radiogroup" aria-label={t("Ukuran")}>
              {SIZES.map((s) => (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={prefs.size === s}
                  className={prefs.size === s ? "on" : ""}
                  disabled={busy}
                  title={t("Lebar {n} px", { n: String(RECORD_WIDTH[s]) })}
                  onClick={() => set({ size: s })}
                >
                  {s === "s" ? t("Kecil") : s === "m" ? t("Menengah") : t("Besar")}
                </button>
              ))}
            </div>
          </div>
          <div className="kv-export-row">
            <span>{t("Kecepatan")}</span>
            <div className="kv-group" role="radiogroup" aria-label={t("Kecepatan")}>
              {SPEEDS.map((s) => (
                <button key={s} type="button" role="radio" aria-checked={prefs.speed === s} className={prefs.speed === s ? "on" : ""} disabled={busy} onClick={() => set({ speed: s })}>
                  {s === 0.5 ? t("0,5x") : `${s}x`}
                </button>
              ))}
            </div>
          </div>
          {!p.graphic && (
            <label className="kv-export-check">
              <input type="checkbox" checked={prefs.scroll} disabled={busy} onChange={(e) => set({ scroll: e.target.checked })} />
              <span>{t("Gulir pelan ke bawah")}</span>
            </label>
          )}
        </>
      )}
      {allows.scale && (
        <div className="kv-export-row">
          <span>{t("Ketajaman")}</span>
          <div className="kv-group" role="radiogroup" aria-label={t("Ketajaman")}>
            {([1, 2, 3] as const).map((s) => (
              <button key={s} type="button" role="radio" aria-checked={prefs.scale === s} className={prefs.scale === s ? "on" : ""} onClick={() => set({ scale: s })}>
                {s}x
              </button>
            ))}
          </div>
        </div>
      )}
      {allows.frame && whole && (
        <div className="kv-export-row">
          <span>{t("Bingkai")}</span>
          <div className="kv-group" role="radiogroup" aria-label={t("Bingkai perangkat")}>
            {(["none", "hp", "laptop"] as const).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={prefs.frame === f} className={prefs.frame === f ? "on" : ""} onClick={() => set({ frame: f })}>
                {f === "none" ? t("Tanpa") : f === "hp" ? t("HP") : t("Laptop")}
              </button>
            ))}
          </div>
        </div>
      )}
      {allows.transparent && frame === "none" && (
        <label className="kv-export-check">
          <input type="checkbox" checked={prefs.transparent} onChange={(e) => set({ transparent: e.target.checked })} />
          <span>{t("Latar transparan")}</span>
        </label>
      )}
      <div className="menu-foot">
        {motion
          ? progress
            ? t("Merekam {done} dari {total} gambar… Animasi tetap mulus walau PC lambat.", { done: String(progress.done), total: String(progress.total) })
            : (p.graphic ? t("Merekam seluruh grafis beserta animasi dan efek 3D-nya.") : prefs.scroll ? t("Merekam dari atas sampai bawah halaman, beserta animasi dan efek 3D-nya.") : t("Merekam layar pertama papan beserta animasi dan efek 3D-nya.")) +
              " " +
              (prefs.format === "gif" ? t("GIF cocok untuk chat dan media sosial, tapi warnanya terbatas.") : t("MP4 lebih tajam dan kecil, cocok untuk video promosi."))
          : frame !== "none"
          ? p.graphic
            ? t("Desain dipasang di layar bingkai, cocok untuk portofolio dan promosi.")
            : frame === "hp"
              ? t("Bingkai memakai layar pertama versi HP.")
              : t("Bingkai memakai layar pertama versi PC.")
          : prefs.format === "svg"
            ? t("SVG cocok untuk logo dan grafis sederhana. Bayangan, blur, putaran, dan efek 3D tidak ikut.")
            : prefs.format === "pdf"
              ? t("PDF tetap tajam saat diperbesar atau dicetak.")
              : prefs.transparent && allows.transparent
                ? t("Latar halaman dibuat tembus pandang. Warna latar section tetap ada.")
                : p.graphic
                  ? t("Ukuran asli desain.")
                  : t("Lebar mengikuti pilihan PC, Tablet, atau HP di atas.")}
      </div>
      {progress && (
        <div className="kv-export-progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
          <span style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
        </div>
      )}
      {progress ? (
        <button type="button" className="btn-secondary kv-export-go" onClick={cancel}>
          <IconX size={14} />
          {t("Batal")}
        </button>
      ) : (
        <button type="button" className="btn-primary kv-export-go" disabled={busy} onClick={() => void run()}>
          <IconDownload size={14} />
          {busy ? t("Membuat file…") : motion ? t("Rekam dan unduh") : t("Unduh")}
        </button>
      )}
    </div>
  );
}
