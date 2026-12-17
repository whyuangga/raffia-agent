/**
 * Kanvas "Unduh" panel (stage 4a): what to download (the whole board, the first screen, one section, the picked
 * part, or every board of the page as a ZIP), the format (PNG, JPG, PDF, SVG), the sharpness (1x/2x/3x), a
 * see-through background and an HP / laptop frame. The choices are remembered for the next download.
 */
import { useState } from "react";
import type { KanvasBoard } from "@raffia/shared";
import { downloadKanvas, downloadKanvasZip, type KanvasExportOptions } from "../api";
import { t } from "../i18n";
import { boardLabel, exportAllows, exportFileName, loadExportPrefs, partKind, saveExportPrefs, type ExportFormat, type ExportFrame, type ExportPrefs } from "../kanvas";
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

const FORMATS: ExportFormat[] = ["png", "jpg", "pdf", "svg"];

export default function KanvasExport(p: Props) {
  const [prefs, setPrefs] = useState<ExportPrefs>(loadExportPrefs);
  const [what, setWhat] = useState(p.initial ?? "page");
  const [busy, setBusy] = useState(false);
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

  const run = async () => {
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
      <div className="kv-export-row">
        <span>{t("Format")}</span>
        <div className="kv-group" role="radiogroup" aria-label={t("Format")}>
          {FORMATS.map((f) => (
            <button key={f} type="button" role="radio" aria-checked={prefs.format === f} className={prefs.format === f ? "on" : ""} onClick={() => set({ format: f })}>
              {f.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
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
        {frame !== "none"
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
      <button type="button" className="btn-primary kv-export-go" disabled={busy} onClick={() => void run()}>
        <IconDownload size={14} />
        {busy ? t("Membuat file…") : t("Unduh")}
      </button>
    </div>
  );
}
