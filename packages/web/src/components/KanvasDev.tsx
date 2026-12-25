// Kanvas stage 6b: open an existing website project (React + Vite, Next.js, plain HTML) and edit it visually.
// Raffia runs the project's own dev server in the background (hot reload); the board shows it through Raffia's
// local proxy, which adds a small picker script to the pages (never to the files). Clicking an element tells
// which file and line it comes from; text, colours, font size, spacing and order are written straight into the source.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AccessMode, KanvasDevLayerNode, KanvasDevProject, KanvasDevStatus } from "@raffia/shared";
import { DevApproval, devEdit, devInspect, devStatus, devUndo, listDevProjects, startDev, stopDev, workspacePreviewUrl, type DevEditOp } from "../api";
import { t } from "../i18n";
import { mentionToken } from "../commands";
import { DEVICES, DEVICE_SIZE, type Device } from "../kanvas";
import {
  IconChevronDown,
  IconChevronLeft,
  IconChevronUp,
  IconCode,
  IconEye,
  IconEyeOff,
  IconFolderOpen,
  IconLayers,
  IconMessage,
  IconMonitor,
  IconPhone,
  IconPointer,
  IconRefresh,
  IconSquare,
  IconTablet,
  IconUndo,
  IconX,
} from "./icons";

const DEVICE_ICON: Record<Device, typeof IconMonitor> = { pc: IconMonitor, tablet: IconTablet, hp: IconPhone };

interface Picked {
  src: string;
  tag: string;
  text: string;
  color: string | null;
  background: string | null;
  fontSize: number;
  padding?: number;
  margin?: number;
  gap?: number;
  hidden?: boolean;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  className: string;
}

interface Issue {
  kind: "error" | "login" | "backend";
  message: string;
}

/** Plain words for why a dev server did not start or stopped */
export function devProblemText(problem: KanvasDevStatus["problem"]): string {
  switch (problem) {
    case "node":
      return t("Node.js belum terpasang di PC ini. Pasang dulu dari nodejs.org (versi LTS), lalu buka ulang Raffia.");
    case "install":
      return t("npm install gagal. Periksa koneksi internet, lalu coba lagi. Kalau tetap gagal, tanyakan ke AI di chat.");
    case "deps":
      return t("Ada paket proyek yang belum terpasang atau rusak. Coba lagi dengan npm install.");
    case "env":
      return t("Proyek ini butuh pengaturan rahasia (file .env), misalnya kunci API atau alamat database. Minta pemilik proyek, atau tanyakan ke AI.");
    case "port":
      return t("Port yang dipakai proyek ini sedang dipakai program lain. Tutup program itu, lalu coba lagi.");
    case "timeout":
      return t("Proyek terlalu lama menyala. PC mungkin sedang sibuk; coba lagi.");
    default:
      return t("Proyek berhenti karena error. Lihat catatan di bawah, atau minta AI memperbaikinya.");
  }
}

/** Plain words for problems the page itself reported */
function issueText(i: Issue): string {
  if (i.kind === "login") return t("Bagian ini butuh login. Masuk dulu di dalam papan, atau ubah bagian lain.");
  if (i.kind === "backend") return t("Halaman ini memanggil server (backend) yang tidak menyala atau error. Tampilan bisa kosong sebagian.");
  return t("Halaman ini punya error JavaScript. Tampilan mungkin tidak lengkap.");
}

/** "src/App.tsx:12:5" → { file, line } (absolute paths shortened to the project) */
export function srcParts(src: string, projectDir: string): { file: string; line: number } | null {
  const m = /^(.+):(\d+):(\d+)$/.exec(src);
  if (!m) return null;
  let file = m[1]!.replace(/\\/g, "/");
  const at = projectDir === "." ? -1 : file.lastIndexOf(`/${projectDir}/`);
  if (at >= 0) file = file.slice(at + projectDir.length + 2);
  return { file, line: Number(m[2]) };
}

interface Props {
  accessMode: AccessMode;
  onClose: () => void;
  onCompose: (text: string) => void;
  onToast: (text: string) => void;
}

export default function KanvasDev(p: Props) {
  const [projects, setProjects] = useState<KanvasDevProject[] | null>(null);
  const [project, setProject] = useState<KanvasDevProject | null>(null);
  const [status, setStatus] = useState<KanvasDevStatus | null>(null);
  const [ask, setAsk] = useState<DevApproval | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [staticUrl, setStaticUrl] = useState<string | null>(null);
  const [device, setDevice] = useState<Device>("pc");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [staticText, setStaticText] = useState<boolean | null>(null);
  const [layersOpen, setLayersOpen] = useState(false);
  const [layers, setLayers] = useState<KanvasDevLayerNode[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [markers, setMarkers] = useState<boolean | null>(null);
  const [undoLeft, setUndoLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const [seq, setSeq] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });

  useEffect(() => {
    listDevProjects()
      .then(setProjects)
      .catch((e: Error) => (setProjects([]), setFailure(e.message)));
  }, []);

  const post = useCallback((m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ raffiaDev: 1, ...m }, "*"), []);

  const start = useCallback(
    async (pr: KanvasDevProject, approved = false) => {
      setProject(pr);
      setAsk(null);
      setFailure(null);
      setPicked(null);
      setLayers([]);
      setIssues([]);
      setMarkers(null);
      if (pr.kind === "static") {
        // Plain HTML needs no server: the workspace preview shows it
        setStatus(null);
        workspacePreviewUrl(`${pr.dir === "." ? "" : pr.dir + "/"}index.html`)
          .then(setStaticUrl)
          .catch((e: Error) => setFailure(e.message));
        return;
      }
      setStaticUrl(null);
      try {
        const r = await startDev(pr.dir, p.accessMode, approved);
        setProject(r.project);
        setStatus(r.status);
      } catch (e) {
        if (e instanceof DevApproval) setAsk(e);
        else setFailure((e as Error).message);
      }
    },
    [p.accessMode]
  );

  // Follow the server while it installs / starts (and notice when it stops)
  const state = status?.state;
  useEffect(() => {
    if (!project || !state || state === "error" || state === "stopped") return;
    const every = state === "running" ? 4000 : 1000;
    const id = setInterval(() => {
      devStatus(project.dir)
        .then((r) => setStatus(r.status))
        .catch(() => {});
    }, every);
    return () => clearInterval(id);
  }, [project, state]);

  // Messages from the page (only from our own frame)
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const d = e.data as { raffiaDev?: number; type?: string } & Partial<Picked> & Partial<Issue> & { none?: boolean; markers?: boolean; layers?: KanvasDevLayerNode[] };
      if (!d || d.raffiaDev !== 1) return;
      if (d.type === "ready") {
        setMarkers(!!d.markers);
        if (picking) post({ type: "pick", on: true });
      } else if (d.type === "layers" && Array.isArray(d.layers)) {
        setLayers(d.layers);
      } else if (d.type === "picked") {
        if (d.none) {
          setPicked(null);
          p.onToast(t("Bagian ini tidak bisa dilacak ke file. Ubah lewat chat."));
        } else setPicked(d as Picked);
      } else if (d.type === "issue" && d.kind) {
        const kind = d.kind;
        setIssues((list) => (list.some((x) => x.kind === kind) ? list : [...list, { kind, message: d.message ?? "" }]));
      } else if (d.type === "escape") {
        setPicking(false);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [picking, post, p]);

  // Check right away whether a picked element's text is plain static JSX or dynamic {…}
  useEffect(() => {
    if (!project || !picked || !picked.text) {
      setStaticText(null);
      return;
    }
    setStaticText(null);
    let alive = true;
    devInspect({ dir: project.dir, src: picked.src, tag: picked.tag, text: picked.text })
      .then((r) => alive && setStaticText(r.staticText))
      .catch(() => alive && setStaticText(false));
    return () => {
      alive = false;
    };
  }, [project, picked?.src, picked?.tag, picked?.text]);

  useEffect(() => {
    post({ type: "pick", on: picking });
    if (!picking && !layersOpen) setPicked(null);
  }, [picking, layersOpen, post]);

  useEffect(() => {
    if (layersOpen) post({ type: "layers" });
  }, [layersOpen, post]);

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [project, status?.url, staticUrl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.target as HTMLElement)?.closest?.("input, textarea")) return;
      if (picked) setPicked(null);
      else if (picking) setPicking(false);
      else if (layersOpen) setLayersOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picked, picking, layersOpen]);

  const stop = async () => {
    if (!project) return;
    if (project.kind !== "static") await stopDev(project.dir).catch(() => {});
    setProject(null);
    setStatus(null);
    setStaticUrl(null);
    setPicking(false);
    setLayersOpen(false);
    setLayers([]);
    setPicked(null);
  };

  const apply = async (op: DevEditOp, value: string, targetOverride?: { src: string; tag: string; text?: string }) => {
    if (!project) return;
    const target = targetOverride ?? picked;
    if (!target) return;
    setBusy(true);
    try {
      const r = await devEdit({
        dir: project.dir,
        src: target.src,
        tag: target.tag,
        op,
        value,
        old: op === "text" ? target.text : undefined,
        mode: p.accessMode,
      });
      setUndoLeft(r.undo);
      if (r.changed) {
        if (r.newSrc) {
          setPicked((prev) => (prev && prev.src === target.src ? { ...prev, src: r.newSrc! } : prev));
        }
        p.onToast(t("Tersimpan di {file}", { file: r.file }));
        // The dev server reloads the part; then the same element and layers are read again
        const refreshMsg = r.newSrc ? { type: "refresh", selectSrc: r.newSrc } : { type: "refresh" };
        setTimeout(() => post(refreshMsg), 700);
        setTimeout(() => post(refreshMsg), 1800);
      }
    } catch (e) {
      p.onToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    if (!project) return;
    const r = await devUndo(project.dir).catch((e: Error) => (p.onToast(e.message), setUndoLeft(0), null));
    if (!r) return;
    setUndoLeft(r.undo);
    if (r.undone) {
      p.onToast(t("Perubahan terakhir dibatalkan"));
      setTimeout(() => post({ type: "refresh" }), 900);
    }
  };

  const askAi = () => {
    if (!project || !picked) return;
    const at = srcParts(picked.src, project.dir);
    const path = at ? `${project.dir === "." ? "" : project.dir + "/"}${at.file}` : project.dir;
    const what = picked.text ? ` ("${picked.text.slice(0, 60)}")` : "";
    p.onCompose(`${mentionToken(path)} ${t("ubah elemen <{tag}>{what} di baris {line}:", { tag: picked.tag, what, line: at?.line ?? "?" })} `);
  };

  const askFix = () => {
    if (!project) return;
    const log = (status?.log ?? "").split("\n").slice(-15).join("\n");
    p.onCompose(`${t("Proyek {dir} gagal dijalankan dengan npm run dev. Tolong cari penyebabnya dan perbaiki. Catatan terakhir:", { dir: project.dir })}\n${log}`);
  };

  const url = project?.kind === "static" ? staticUrl : status?.state === "running" ? status.url : null;
  const W = DEVICE_SIZE[device].w;
  const scale = box.w ? Math.min(1, (box.w - 24) / W) : 1;
  const H = Math.max(200, (box.h - 24) / scale);
  const at = picked && project ? srcParts(picked.src, project.dir) : null;
  const canPick = project?.kind !== "static" && !!url;

  return (
    <div className="kv-dev" role="region" aria-label={t("Proyek yang sudah ada")}>
      <header className="kv-bar kv-dev-bar">
        <div className="kv-bar-left">
          <button type="button" className="kv-btn" onClick={() => (project ? void stop() : p.onClose())} title={project ? t("Hentikan dan kembali ke daftar proyek") : t("Kembali ke desain")}>
            <IconChevronLeft size={14} />
            <span className="kv-btn-text">{project ? t("Proyek lain") : t("Kanvas")}</span>
          </button>
          {project && (
            <span className="kv-dev-name">
              <strong>{project.name}</strong>
              <span className="kv-dev-chip">{project.label}</span>
            </span>
          )}
        </div>
        {project && (
          <div className="kv-bar-mid">
            {canPick && (
              <>
                <button type="button" className={`kv-btn${picking ? " on" : ""}`} aria-pressed={picking} onClick={() => setPicking((v) => !v)} title={t("Klik bagian halaman untuk mengubahnya (Esc untuk berhenti)")}>
                  <IconPointer size={13} />
                  <span className="kv-btn-text">{t("Pilih bagian")}</span>
                </button>
                <button type="button" className={`kv-btn${layersOpen ? " on" : ""}`} aria-pressed={layersOpen} onClick={() => setLayersOpen((v) => !v)} title={t("Layer: lihat susunan elemen, geser urutan, atau sembunyikan")}>
                  <IconLayers size={13} />
                  <span className="kv-btn-text">{t("Layer")}</span>
                </button>
              </>
            )}
            <div className="kv-group" role="radiogroup" aria-label={t("Ukuran layar")}>
              {DEVICES.map((d) => {
                const Icon = DEVICE_ICON[d];
                return (
                  <button key={d} type="button" role="radio" aria-checked={device === d} className={device === d ? "on" : ""} onClick={() => setDevice(d)} title={`${DEVICE_SIZE[d].w} px`} aria-label={`${DEVICE_SIZE[d].w} px`}>
                    <Icon size={15} />
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="kv-bar-right">
          {project && project.kind !== "static" && (
            <button type="button" className="ghost-icon" onClick={() => void undo()} disabled={!undoLeft} title={t("Batalkan perubahan terakhir")} aria-label={t("Batalkan perubahan terakhir")}>
              <IconUndo size={15} />
            </button>
          )}
          {url && (
            <button type="button" className="ghost-icon" onClick={() => (setSeq((s) => s + 1), setIssues([]), setPicked(null))} title={t("Muat ulang")} aria-label={t("Muat ulang")}>
              <IconRefresh size={15} />
            </button>
          )}
          {project && project.kind !== "static" && (
            <button type="button" className="kv-btn" onClick={() => void stop()} title={t("Matikan server proyek ini")}>
              <IconSquare size={12} />
              <span className="kv-btn-text">{t("Hentikan")}</span>
            </button>
          )}
          <button type="button" className="ghost-icon" onClick={p.onClose} title={t("Kembali ke desain (proyek tetap menyala)")} aria-label={t("Kembali ke desain (proyek tetap menyala)")}>
            <IconX size={16} />
          </button>
        </div>
      </header>

      {!project ? (
        <div className="kv-dev-pick">
          <IconFolderOpen size={26} />
          <strong>{t("Buka proyek yang sudah ada")}</strong>
          <p>{t("Pilih website di folder kerja. Raffia menyalakannya di belakang layar, lalu Anda bisa klik bagian mana pun dan mengubah teks, warna, atau ukuran langsung di kodenya.")}</p>
          {projects === null ? (
            <span className="kv-dev-muted">{t("Mencari proyek…")}</span>
          ) : projects.length === 0 ? (
            <span className="kv-dev-muted">{t("Belum ada proyek React, Vite, Next.js, atau HTML di folder kerja ini.")}</span>
          ) : (
            <ul className="kv-dev-list">
              {projects.map((pr) => (
                <li key={pr.dir}>
                  <button type="button" onClick={() => void start(pr)}>
                    <IconCode size={16} />
                    <span className="kv-dev-list-main">
                      <strong>{pr.name}</strong>
                      <span>{pr.dir === "." ? t("folder kerja") : pr.dir}</span>
                    </span>
                    <span className="kv-dev-chip">{pr.label}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {failure && <p className="kv-dev-error">{failure}</p>}
          <p className="kv-dev-muted">{t("Butuh Node.js. File proyek tidak diubah sampai Anda mengubah sesuatu; pengaturan sementara Raffia ada di folder .raffia.")}</p>
        </div>
      ) : ask ? (
        <div className="kv-dev-card">
          <strong>{ask.install ? t("Pasang paket proyek dulu?") : t("Izinkan menjalankan proyek?")}</strong>
          <p>{ask.message}</p>
          {ask.install && <p className="kv-dev-muted">{t("Raffia akan menjalankan npm install lalu npm run dev di folder {dir}.", { dir: project.dir })}</p>}
          <div className="kv-dev-actions">
            <button type="button" className="btn-primary" onClick={() => void start(project, true)}>
              {ask.install ? t("Ya, pasang dan jalankan") : t("Ya, jalankan")}
            </button>
            <button type="button" className="kv-btn" onClick={() => (setAsk(null), setProject(null))}>
              {t("Batal")}
            </button>
          </div>
        </div>
      ) : failure ? (
        <div className="kv-dev-card">
          <strong>{t("Proyek belum bisa dibuka")}</strong>
          <p>{failure}</p>
          <div className="kv-dev-actions">
            <button type="button" className="kv-btn" onClick={() => void start(project)}>
              {t("Coba lagi")}
            </button>
          </div>
        </div>
      ) : status && (status.state === "error" || status.state === "stopped") ? (
        <div className="kv-dev-card">
          <strong>{status.state === "stopped" ? t("Proyek sudah dimatikan") : t("Proyek berhenti")}</strong>
          {status.state === "error" && <p>{devProblemText(status.problem)}</p>}
          {status.log && <pre className="kv-dev-log">{status.log.split("\n").slice(-12).join("\n")}</pre>}
          <div className="kv-dev-actions">
            <button type="button" className="btn-primary" onClick={() => void start(project, status.problem === "deps")}>
              {t("Coba lagi")}
            </button>
            {status.state === "error" && (
              <button type="button" className="kv-btn" onClick={askFix}>
                <IconMessage size={13} />
                {t("Minta AI memperbaiki")}
              </button>
            )}
          </div>
        </div>
      ) : !url ? (
        <div className="kv-dev-card">
          <strong>{status?.state === "installing" ? t("Memasang paket proyek…") : t("Menyalakan proyek…")}</strong>
          <p>{status?.state === "installing" ? t("npm install sekali saja, bisa beberapa menit. Anda boleh kembali ke chat; proses jalan terus.") : t("Menjalankan npm run dev. Biasanya beberapa detik.")}</p>
          {status?.log && <pre className="kv-dev-log">{status.log.split("\n").slice(-4).join("\n")}</pre>}
        </div>
      ) : (
        <div className="kv-dev-body">
          {issues.length > 0 && (
            <div className="kv-dev-issues" role="status">
              {issues.map((i) => (
                <p key={i.kind} title={i.message}>
                  {issueText(i)}
                </p>
              ))}
              <button type="button" className="ghost-icon" onClick={() => setIssues([])} aria-label={t("Tutup")}>
                <IconX size={13} />
              </button>
            </div>
          )}
          {project.kind !== "static" && markers === false && !picking && (
            <p className="kv-dev-hint">{t("Proyek ini belum bisa menunjukkan file tiap bagian. Klik tetap bisa dicoba; kalau tidak ketemu, ubah lewat chat.")}</p>
          )}
          <div className="kv-dev-stage" ref={boxRef}>
            {layersOpen && (
              <DevLayersPanel
                nodes={layers}
                pickedSrc={picked?.src ?? null}
                busy={busy || p.accessMode === "read-only"}
                onPick={(src) => post({ type: "selectSrc", src })}
                onMove={(node, dir) => void apply("move", dir, node)}
                onToggleHide={(node) => void apply("display", node.hidden ? "" : "none", node)}
                onClose={() => setLayersOpen(false)}
              />
            )}
            <div className="kv-dev-device" style={{ width: W * scale, height: H * scale }}>
              <iframe key={`${url}#${seq}`} ref={frame} src={url} title={project.name} style={{ width: W, height: H, transform: `scale(${scale})` }} />
            </div>
            {picked && (
              <DevEditPanel
                key={`${picked.src}:${picked.text ?? ""}:${picked.padding ?? 0}:${picked.margin ?? 0}:${picked.gap ?? 0}`}
                picked={picked}
                staticText={staticText}
                file={at ? `${at.file}:${at.line}` : picked.src}
                busy={busy}
                readOnly={p.accessMode === "read-only"}
                onApply={(op, v) => void apply(op, v)}
                onAskAi={askAi}
                onClose={() => setPicked(null)}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function DevLayersPanel(p: {
  nodes: KanvasDevLayerNode[];
  pickedSrc: string | null;
  busy: boolean;
  onPick: (src: string) => void;
  onMove: (node: KanvasDevLayerNode, dir: "up" | "down") => void;
  onToggleHide: (node: KanvasDevLayerNode) => void;
  onClose: () => void;
}) {
  const renderNode = (node: KanvasDevLayerNode, depth: number, idx: number) => (
    <div key={`${depth}-${idx}-${node.src}`}>
      <div className={`kv-layer-row ${p.pickedSrc === node.src ? "on" : ""} ${node.hidden ? "dim" : ""}`} style={{ paddingLeft: 4 + depth * 12 }}>
        <button type="button" className="kv-layer-pick" onClick={() => p.onPick(node.src)} title={`<${node.tag}> ${node.label}`}>
          <span className="kv-layer-tag">{node.tag}</span>
          <span className="kv-layer-label">{node.label}</span>
        </button>
        <span className="kv-layer-btns">
          <button
            type="button"
            className="ghost-icon"
            disabled={p.busy || !node.canMoveUp}
            onClick={() => p.onMove(node, "up")}
            title={t("Geser ke atas")}
            aria-label={t("Geser ke atas")}
          >
            <IconChevronUp size={12} />
          </button>
          <button
            type="button"
            className="ghost-icon"
            disabled={p.busy || !node.canMoveDown}
            onClick={() => p.onMove(node, "down")}
            title={t("Geser ke bawah")}
            aria-label={t("Geser ke bawah")}
          >
            <IconChevronDown size={12} />
          </button>
          <button
            type="button"
            className="ghost-icon"
            disabled={p.busy}
            onClick={() => p.onToggleHide(node)}
            title={node.hidden ? t("Tampilkan elemen") : t("Sembunyikan elemen")}
            aria-label={node.hidden ? t("Tampilkan elemen") : t("Sembunyikan elemen")}
          >
            {node.hidden ? <IconEyeOff size={12} /> : <IconEye size={12} />}
          </button>
        </span>
      </div>
      {node.children?.map((c, i) => renderNode(c, depth + 1, i))}
    </div>
  );
  return (
    <aside className="kv-layers" aria-label={t("Layer")}>
      <div className="kv-layers-head">
        <strong>{t("Layer")}</strong>
        <button type="button" className="ghost-icon" onClick={p.onClose} aria-label={t("Tutup")}>
          <IconX size={13} />
        </button>
      </div>
      <div className="kv-layers-list">
        {p.nodes.length === 0 ? <div className="menu-foot">{t("Belum ada elemen terlacak di halaman ini.")}</div> : p.nodes.map((n, i) => renderNode(n, 0, i))}
      </div>
    </aside>
  );
}

function DevEditPanel(p: {
  picked: Picked;
  staticText: boolean | null;
  file: string;
  busy: boolean;
  readOnly: boolean;
  onApply: (op: DevEditOp, value: string) => void;
  onAskAi: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(p.picked.text);
  const [size, setSize] = useState(String(Math.round(p.picked.fontSize)));
  const [pad, setPad] = useState(String(Math.round(p.picked.padding ?? 0)));
  const [mar, setMar] = useState(String(Math.round(p.picked.margin ?? 0)));
  const [gap, setGap] = useState(String(Math.round(p.picked.gap ?? 0)));
  const color = useRef<ReturnType<typeof setTimeout>>(undefined);
  const later = (op: "color" | "background", v: string) => {
    clearTimeout(color.current);
    color.current = setTimeout(() => p.onApply(op, v), 350);
  };
  const off = p.busy || p.readOnly;
  return (
    <aside className="kv-dev-edit" aria-label={t("Ubah bagian ini")}>
      <div className="kv-dev-edit-head">
        <strong>&lt;{p.picked.tag}&gt;</strong>
        <code title={p.file}>{p.file}</code>
        {(p.picked.canMoveUp || p.picked.canMoveDown) && (
          <span className="kv-layer-btns">
            <button type="button" className="ghost-icon" disabled={off || !p.picked.canMoveUp} onClick={() => p.onApply("move", "up")} title={t("Geser ke atas")} aria-label={t("Geser ke atas")}>
              <IconChevronUp size={13} />
            </button>
            <button type="button" className="ghost-icon" disabled={off || !p.picked.canMoveDown} onClick={() => p.onApply("move", "down")} title={t("Geser ke bawah")} aria-label={t("Geser ke bawah")}>
              <IconChevronDown size={13} />
            </button>
          </span>
        )}
        <button type="button" className="ghost-icon" onClick={p.onClose} aria-label={t("Tutup")}>
          <IconX size={13} />
        </button>
      </div>
      {p.readOnly && <p className="kv-dev-muted">{t("Mode Baca saja: ganti mode akses ke Workspace untuk mengubah file.")}</p>}
      {p.picked.text && p.staticText !== null ? (
        p.staticText ? (
          <label>
            {t("Teks")}
            <textarea value={text} rows={3} onChange={(e) => setText(e.target.value)} disabled={off} />
            <button type="button" className="kv-btn" disabled={off || text === p.picked.text || !text.trim()} onClick={() => p.onApply("text", text)}>
              {t("Simpan teks")}
            </button>
          </label>
        ) : (
          <p className="kv-dev-muted">{t("Teks ini diisi kode/variabel — ubah lewat Minta AI.")}</p>
        )
      ) : null}
      <div className="kv-dev-edit-row">
        <label>
          {t("Warna teks")}
          <input type="color" defaultValue={p.picked.color ?? "#000000"} disabled={off} onChange={(e) => later("color", e.target.value)} />
        </label>
        <label>
          {t("Latar")}
          <input type="color" defaultValue={p.picked.background ?? "#ffffff"} disabled={off} onChange={(e) => later("background", e.target.value)} />
        </label>
        <label>
          {t("Ukuran huruf")}
          <input
            type="number"
            min={6}
            max={400}
            value={size}
            disabled={off}
            onChange={(e) => setSize(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && p.onApply("fontSize", size)}
            onBlur={() => size !== String(Math.round(p.picked.fontSize)) && p.onApply("fontSize", size)}
          />
        </label>
      </div>
      <div className="kv-dev-edit-row">
        <label>
          {t("Ruang dalam")}
          <input
            type="number"
            min={0}
            max={400}
            value={pad}
            disabled={off}
            onChange={(e) => setPad(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && p.onApply("padding", pad)}
            onBlur={() => pad !== String(Math.round(p.picked.padding ?? 0)) && p.onApply("padding", pad)}
          />
        </label>
        <label>
          {t("Jarak luar")}
          <input
            type="number"
            min={0}
            max={400}
            value={mar}
            disabled={off}
            onChange={(e) => setMar(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && p.onApply("margin", mar)}
            onBlur={() => mar !== String(Math.round(p.picked.margin ?? 0)) && p.onApply("margin", mar)}
          />
        </label>
        <label>
          {t("Jarak isi")}
          <input
            type="number"
            min={0}
            max={400}
            value={gap}
            disabled={off}
            onChange={(e) => setGap(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && p.onApply("gap", gap)}
            onBlur={() => gap !== String(Math.round(p.picked.gap ?? 0)) && p.onApply("gap", gap)}
          />
        </label>
      </div>
      <button type="button" className="kv-btn" onClick={p.onAskAi}>
        <IconMessage size={13} />
        {t("Minta AI (untuk perubahan lain)")}
      </button>
    </aside>
  );
}
