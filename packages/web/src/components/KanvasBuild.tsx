/**
 * Kanvas "Jadikan website" / "Jadikan aplikasi" panel (stage 4b).
 *
 * - Website: pick the board of each page (⭐ Utama first), plain HTML or a Vite project and the folder. Raffia copies
 *   the files right away (no AI); with "Rapikan dengan AI" the chat then switches to Agent and asks the model to tidy
 *   the folder (phone/tablet, menu links, page titles). Without it the result shows here, with Lihat for plain HTML.
 * - Aplikasi: pick the screens, database (Supabase / SQLite / none), login, payments and Vercel; the chat switches to
 *   Rencana with a ready request, the model proposes the build plan and Jalankan builds it in Agent mode.
 */
import { useMemo, useState } from "react";
import type { KanvasBuild, KanvasProject, KanvasSiteResult } from "@raffia/shared";
import { buildKanvasSite, SiteBuildError } from "../api";
import { mentionToken } from "../commands";
import { t } from "../i18n";
import { boardLabel, buildBoards, buildDir, validBuildDir } from "../kanvas";
import { IconAppWindow, IconCheck, IconGlobe, IconX } from "./icons";

type Db = "supabase" | "sqlite" | "none";
type Auth = "email" | "google" | "both" | "none";

interface Props {
  project: KanvasProject;
  kind: "site" | "app";
  /** The board picked on the canvas (its direction is used for pages without a ⭐ Utama board) */
  selected: string | null;
  onClose: () => void;
  onToast: (text: string) => void;
  /** Lihat: show a page of the made website */
  onView: (path: string) => void;
  /** Send the follow-up chat message in Agent / Rencana mode (false = not sent, e.g. a reply is still running) */
  onChat: (text: string, mode: "agent" | "plan", build: KanvasBuild) => boolean;
}

const DB_LABEL: Record<Db, () => string> = {
  supabase: () => t("Supabase (disarankan)"),
  sqlite: () => t("SQLite (server sendiri)"),
  none: () => t("Tanpa database"),
};
const AUTH_LABEL: Record<Auth, () => string> = {
  email: () => t("Email & kata sandi"),
  google: () => t("Google"),
  both: () => t("Email + Google"),
  none: () => t("Tanpa login"),
};

export default function KanvasBuild(p: Props) {
  const site = p.kind === "site";
  const [boards, setBoards] = useState<string[]>(() => buildBoards(p.project, p.selected));
  const [target, setTarget] = useState<"html" | "vite">(p.project.tech === "react" ? "vite" : "html");
  const [dir, setDir] = useState(() => buildDir(p.project.slug, p.kind));
  const [tidy, setTidy] = useState(true);
  const [db, setDb] = useState<Db>("supabase");
  const [auth, setAuth] = useState<Auth>("email");
  const [pay, setPay] = useState(false);
  const [deploy, setDeploy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [exists, setExists] = useState(false);
  const [done, setDone] = useState<KanvasSiteResult | null>(null);
  const cleanDir = dir.trim().replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  const dirOk = validBuildDir(cleanDir);
  // Pages with a choice (more than one board) or more than one page: show the list
  const showPages = p.project.pages.length > 1 || p.project.pages.some((pg) => pg.boards.length > 1);
  const pages = useMemo(() => p.project.pages.filter((pg) => pg.boards.length > 0), [p.project]);

  const makeSite = async (overwrite: boolean) => {
    setBusy(true);
    try {
      const r = await buildKanvasSite({ project: p.project.slug, pages: boards, target, dir: cleanDir, ...(overwrite ? { overwrite: true } : {}) });
      setExists(false);
      if (tidy) {
        const sent = p.onChat(
          t("Website sudah dibuat dari Kanvas di folder {dir}. Rapikan supaya siap dipakai: pas di HP dan tablet, tautan menu benar, judul halaman lengkap.", { dir: r.dir }),
          "agent",
          { kind: "site", dir: r.dir, target: r.target, pages: r.pages.map((x) => x.file), boards: r.pages.map((x) => x.from) }
        );
        if (sent) {
          p.onToast(t("Website dibuat di {dir}", { dir: r.dir }));
          p.onClose();
          return;
        }
      }
      setDone(r);
    } catch (e) {
      if (e instanceof SiteBuildError && e.code === "exists") setExists(true);
      else p.onToast((e as Error)?.message || t("Gagal membuat website"));
    } finally {
      setBusy(false);
    }
  };

  const planApp = () => {
    const yes = (v: boolean) => (v ? t("ya") : t("tidak"));
    const text = [
      t("Jadikan aplikasi dari desain Kanvas \"{name}\" di folder {dir}.", { name: p.project.name, dir: cleanDir }),
      `${t("Layar:")} ${boards.map((b) => mentionToken(b)).join(" ")}`,
      `${t("Database:")} ${DB_LABEL[db]()} · ${t("Login:")} ${AUTH_LABEL[auth]()} · ${t("Pembayaran:")} ${pay ? "Stripe" : t("tidak ada")} · ${t("Online-kan ke Vercel:")} ${yes(deploy)}`,
      t("Susun dulu rencana pembangunannya."),
    ].join("\n");
    const build: KanvasBuild = { kind: "app", project: p.project.slug, dir: cleanDir, screens: boards, db, auth, pay: pay ? "stripe" : "none", deploy };
    if (p.onChat(text, "plan", build)) p.onClose();
  };

  const go = () => {
    if (!dirOk || !boards.length) return;
    if (site) void makeSite(exists);
    else planApp();
  };

  if (done) {
    const index = `${done.dir}/${done.pages[0]?.file ?? "index.html"}`;
    return (
      <div className="menu-pop kv-menu kv-export kv-build" role="dialog" aria-label={t("Jadikan website")} onPointerDown={(e) => e.stopPropagation()}>
        <div className="kv-export-head">
          <span className="menu-label">{t("Website dibuat")}</span>
          <button type="button" className="ghost-icon" onClick={p.onClose} title={t("Tutup")} aria-label={t("Tutup")}>
            <IconX size={13} />
          </button>
        </div>
        <div className="kv-build-done">
          <IconCheck size={16} />
          <span>{t("{n} file di folder {dir}", { n: String(done.files.length), dir: done.dir })}</span>
        </div>
        <div className="menu-foot">
          {done.target === "vite"
            ? t("Proyek Vite: buka foldernya di terminal, lalu jalankan npm install dan npm run dev.")
            : t("Buka index.html di browser, atau unggah foldernya ke hosting mana pun (misalnya Vercel).")}
        </div>
        {done.target === "html" && (
          <button type="button" className="btn-primary kv-export-go" onClick={() => (p.onView(index), p.onClose())}>
            <IconGlobe size={14} />
            {t("Lihat website")}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="menu-pop kv-menu kv-export kv-build" role="dialog" aria-label={site ? t("Jadikan website") : t("Jadikan aplikasi")} onPointerDown={(e) => e.stopPropagation()}>
      <div className="kv-export-head">
        <span className="menu-label">{site ? t("Jadikan website") : t("Jadikan aplikasi")}</span>
        <button type="button" className="ghost-icon" onClick={p.onClose} title={t("Tutup")} aria-label={t("Tutup")}>
          <IconX size={13} />
        </button>
      </div>
      {showPages && (
        <div className="kv-build-pages" aria-label={site ? t("Halaman") : t("Layar")}>
          <div className="kv-build-sub">{site ? t("Papan yang dipakai tiap halaman") : t("Papan yang dipakai tiap layar")}</div>
          {pages.map((pg, i) => (
            <label key={pg.name + i} className="kv-export-row">
              <span title={pg.name}>{pg.name}</span>
              <select
                className="kv-select"
                value={boards[i] ?? ""}
                onChange={(e) => setBoards((cur) => cur.map((b, j) => (j === i ? e.target.value : b)))}
                disabled={pg.boards.length < 2}
              >
                {pg.boards.map((b) => (
                  <option key={b.path} value={b.path}>
                    {b.title === "" ? `⭐ ${boardLabel(b.title)}` : boardLabel(b.title)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      {site ? (
        <div className="kv-export-row">
          <span>{t("Bentuk")}</span>
          <div className="kv-group" role="radiogroup" aria-label={t("Bentuk")}>
            {(["html", "vite"] as const).map((v) => (
              <button key={v} type="button" role="radio" aria-checked={target === v} className={target === v ? "on" : ""} onClick={() => setTarget(v)}>
                {v === "html" ? t("HTML biasa") : t("React (Vite)")}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <label className="kv-export-row">
            <span>{t("Database")}</span>
            <select className="kv-select" value={db} onChange={(e) => setDb(e.target.value as Db)}>
              {(Object.keys(DB_LABEL) as Db[]).map((v) => (
                <option key={v} value={v}>
                  {DB_LABEL[v]()}
                </option>
              ))}
            </select>
          </label>
          <label className="kv-export-row">
            <span>{t("Login")}</span>
            <select className="kv-select" value={auth} onChange={(e) => setAuth(e.target.value as Auth)}>
              {(Object.keys(AUTH_LABEL) as Auth[]).map((v) => (
                <option key={v} value={v}>
                  {AUTH_LABEL[v]()}
                </option>
              ))}
            </select>
          </label>
          <label className="kv-export-check">
            <input type="checkbox" checked={pay} onChange={(e) => setPay(e.target.checked)} />
            <span>{t("Pembayaran dengan Stripe")}</span>
          </label>
          <label className="kv-export-check">
            <input type="checkbox" checked={deploy} onChange={(e) => setDeploy(e.target.checked)} />
            <span>{t("Online-kan ke Vercel")}</span>
          </label>
        </>
      )}
      <label className="kv-export-row">
        <span>{t("Folder")}</span>
        <input className={`kv-build-dir${dirOk ? "" : " bad"}`} value={dir} onChange={(e) => (setDir(e.target.value), setExists(false))} spellCheck={false} aria-invalid={!dirOk} />
      </label>
      {site && (
        <label className="kv-export-check">
          <input type="checkbox" checked={tidy} onChange={(e) => setTidy(e.target.checked)} />
          <span>{t("Minta AI merapikan hasilnya")}</span>
        </label>
      )}
      <div className={`menu-foot${exists || !dirOk ? " kv-build-warn" : ""}`}>
        {!dirOk
          ? t("Pakai folder di dalam folder kerja, bukan desain/.")
          : exists
            ? t("Folder ini sudah berisi file. File dengan nama yang sama akan ditimpa, file lain tetap.")
            : site
              ? target === "vite"
                ? t("Proyek Vite perlu Node.js di PC untuk dijalankan (npm install, lalu npm run dev).")
                : tidy
                  ? t("File disalin dulu, lalu AI merapikannya di mode Agent. Desain di Kanvas tidak berubah.")
                  : t("Hasilnya file HTML biasa: buka index.html, atau unggah foldernya ke hosting mana pun.")
              : t("Raffia pindah ke mode Rencana dan menyusun rencana pembangunan. Setelah kamu klik Jalankan, mode Agent membangunnya.")}
      </div>
      <button type="button" className="btn-primary kv-export-go" disabled={busy || !dirOk || !boards.length} onClick={go}>
        {site ? <IconGlobe size={14} /> : <IconAppWindow size={14} />}
        {busy ? t("Membuat website…") : site ? (exists ? t("Timpa dan buat") : t("Buat website")) : t("Susun rencana")}
      </button>
    </div>
  );
}
