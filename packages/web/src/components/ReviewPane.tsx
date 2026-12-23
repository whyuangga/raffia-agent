import { Fragment, useCallback, useEffect, useState } from "react";
import type { ReviewActionResult, ReviewFile, ReviewState } from "@raffia/shared";
import { commitReview, getReview, prReview, pushReview, revertReview } from "../api";
import { hunkKey, lineNumbers, reviewMessage, type ReviewComment } from "../review";
import { t } from "../i18n";
import { DiffCounts } from "./DiffView";
import { IconCheck, IconChevronRight, IconExternal, IconFile, IconMessage, IconRefresh, IconSparkles, IconUndo, IconX } from "./icons";
import "./workbench.css";

/** Hunks marked "Oke", open files and unsent comments (kept while the app is open, also while a file is viewed) */
const seen = new Set<string>();
const kept: { open: Set<string> | null; comments: ReviewComment[] } = { open: null, comments: [] };

interface Props {
  refreshToken: number;
  fileTick: number;
  query: string;
  onOpenFile: (path: string) => void;
  /** Sends a message to the chat (or puts it in the chat box while the agent works) */
  onSendToChat?: (text: string) => void;
  /** Runs a dedicated read-only AI review pass over uncommitted changes (#7) */
  onAiReview?: () => void;
}

const badge = (f: ReviewFile) => (f.status === "??" ? "U" : f.status.charAt(0));

export default function ReviewPane({ refreshToken, fileTick, query, onOpenFile, onSendToChat, onAiReview }: Props) {
  const [state, setState] = useState<ReviewState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpenRaw] = useState<Set<string>>(() => kept.open ?? new Set());
  const setOpen = (fn: (prev: Set<string>) => Set<string>) =>
    setOpenRaw((prev) => {
      const next = fn(prev);
      kept.open = next;
      return next;
    });
  const [, setSeenTick] = useState(0);
  const [comments, setCommentsRaw] = useState<ReviewComment[]>(() => kept.comments);
  const setComments = (v: ReviewComment[] | ((prev: ReviewComment[]) => ReviewComment[])) =>
    setCommentsRaw((prev) => {
      const next = typeof v === "function" ? v(prev) : v;
      kept.comments = next;
      return next;
    });
  const [draftAt, setDraftAt] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [result, setResult] = useState<(ReviewActionResult & { what: string }) | null>(null);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await getReview();
      setState(r);
      setError(null);
      // Few files: open them all
      setOpenRaw((prev) => {
        if (kept.open || r.files.length > 4) return prev;
        return (kept.open = new Set(r.files.map((f) => f.newPath ?? f.path)));
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshToken, fileTick]);

  useEffect(() => {
    if (!confirm) return;
    const tm = setTimeout(() => setConfirm(null), 3500);
    return () => clearTimeout(tm);
  }, [confirm]);

  const act = async (what: string, fn: () => Promise<ReviewActionResult>) => {
    setBusy(what);
    setResult(null);
    try {
      const r = await fn();
      setResult({ ...r, what });
      if (r.ok && what === "commit") setMessage("");
    } catch (e) {
      setResult({ ok: false, output: (e as Error).message, what });
    } finally {
      setBusy(null);
      void load();
    }
  };

  const revert = (key: string, path: string, hunk?: number, lines?: string[]) => {
    if (confirm !== key) {
      setConfirm(key);
      return;
    }
    setConfirm(null);
    void act("revert", () => revertReview({ path, hunk, lines })).then(() => setResult((r) => (r?.ok ? null : r)));
  };

  const toggle = (k: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const markSeen = (keys: string[], on: boolean) => {
    for (const k of keys) on ? seen.add(k) : seen.delete(k);
    setSeenTick((n) => n + 1);
  };

  const addComment = (c: Omit<ReviewComment, "text">) => {
    if (!draft.trim()) return;
    setComments((list) => [...list, { ...c, text: draft.trim() }]);
    setDraft("");
    setDraftAt(null);
  };

  const sendComments = () => {
    if (!comments.length || !onSendToChat) return;
    onSendToChat(reviewMessage(comments));
    setComments([]);
  };

  if (error && !state) return <div className="rp-note">{error}</div>;
  if (!state) return <div className="rp-note" aria-busy="true" />;
  if (!state.repo) {
    return (
      <div className="rp-note">
        {state.noGit
          ? t("Panel tinjau butuh git, tapi git belum terpasang di PC ini. Perubahan dari tiap jawaban tetap terlihat di chat.")
          : t("Daftar ini butuh git: folder kerja ini bukan repo git (atau git belum terpasang). Perubahan dari tiap jawaban tetap terlihat di chat.")}
      </div>
    );
  }

  const q = query.trim().toLowerCase();
  const files = state.files.filter((f) => !q || `${f.path} ${f.newPath ?? ""}`.toLowerCase().includes(q));
  const total = state.files.reduce((s, f) => ({ added: s.added + f.added, removed: s.removed + f.removed }), { added: 0, removed: 0 });

  return (
    <div className="rv">
      <div className="rv-head">
        <span className="rv-branch mono-xs" title={t("Branch sekarang")}>
          {state.branch || t("(tanpa branch)")}
          {state.ahead ? ` ↑${state.ahead}` : ""}
        </span>
        <span className="rv-sum">
          {t("{n} file", { n: state.files.length })} <DiffCounts {...total} />
        </span>
        <button type="button" className="ghost-icon" onClick={() => void load()} title={t("Muat ulang")} aria-label={t("Muat ulang")}>
          <IconRefresh size={15} />
        </button>
      </div>

      <div className="rv-actions">
        <input
          type="text"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder={t("Pesan commit (kosong = otomatis)")}
          aria-label={t("Pesan commit")}
          onKeyDown={(e) => {
            if (e.key === "Enter" && state.files.length && !busy) void act("commit", () => commitReview(message));
          }}
        />
        <div className="rv-btns">
          <button type="button" className="btn-secondary" disabled={!state.files.length || Boolean(busy)} onClick={() => void act("commit", () => commitReview(message))}>
            {busy === "commit" ? t("Menyimpan…") : t("Commit semua")}
          </button>
          {onAiReview && (
            <button
              type="button"
              className="btn-secondary"
              disabled={!state.files.length || Boolean(busy)}
              onClick={onAiReview}
              title={t("Minta AI memeriksa bug pada semua perubahan yang belum di-commit (/periksa)")}
            >
              <IconSparkles size={13} />
              <span>{t("Periksa ulang (AI)")}</span>
            </button>
          )}
          {state.remote && (
            <button type="button" className="btn-secondary" disabled={Boolean(busy) || state.ahead === 0} onClick={() => void act("push", pushReview)}>
              {busy === "push" ? t("Mengirim…") : t("Push")}
            </button>
          )}
          {state.remote && (
            <button
              type="button"
              className="btn-secondary"
              disabled={Boolean(busy)}
              onClick={() =>
                state.gh || !onSendToChat
                  ? void act("pr", prReview)
                  : onSendToChat(t("Tolong push branch ini lalu buatkan pull request dengan judul dan deskripsi yang jelas."))
              }
              title={state.gh ? t("Buat pull request dengan GitHub CLI (gh)") : t("gh belum terpasang: Raffia yang membuatkan lewat chat")}
            >
              {busy === "pr" ? t("Membuat…") : t("Buat PR")}
            </button>
          )}
        </div>
        {result && (
          <div className={`rv-result ${result.ok ? "ok" : "bad"}`} role="status">
            <div className="rv-result-row">
              <span>{result.ok ? (result.what === "commit" ? t("Tersimpan: {msg}", { msg: result.output }) : result.what === "push" ? t("Berhasil di-push.") : t("Selesai.")) : t("Gagal")}</span>
              {result.url && (
                <a href={result.url} target="_blank" rel="noreferrer" className="rv-link">
                  {t("Buka PR")} <IconExternal size={12} />
                </a>
              )}
              <button type="button" className="ghost-icon" onClick={() => setResult(null)} aria-label={t("Tutup")}>
                <IconX size={13} />
              </button>
            </div>
            {!result.ok && <pre>{result.output}</pre>}
            {!result.ok && onSendToChat && (
              <button type="button" className="btn-secondary" onClick={() => onSendToChat(t("Bantu saya: langkah {what} di panel tinjau gagal dengan pesan ini:\n\n{output}", { what: result.what, output: result.output.slice(0, 2000) }))}>
                {t("Minta Raffia membantu")}
              </button>
            )}
          </div>
        )}
      </div>

      {comments.length > 0 && (
        <div className="rv-comments">
          <span>{t("{n} komentar", { n: comments.length })}</span>
          <button type="button" className="btn-secondary" onClick={() => setComments([])}>
            {t("Hapus")}
          </button>
          <button type="button" className="btn-primary" onClick={sendComments} disabled={!onSendToChat}>
            <IconMessage size={13} /> {t("Kirim ke Raffia")}
          </button>
        </div>
      )}

      {files.length === 0 && <div className="rp-note">{q ? t("Tidak ada yang cocok") : t("Tidak ada perubahan sejak commit terakhir.")}</div>}
      {state.truncated && <div className="rp-note">{t("Perubahan sangat banyak: sebagian file tidak ditampilkan.")}</div>}

      {files.map((f) => {
        const p = f.newPath ?? f.path;
        const keys = f.hunks.map((h) => hunkKey(p, h));
        const allSeen = keys.length > 0 && keys.every((k) => seen.has(k));
        const isOpen = open.has(p);
        const fileKey = `file:${p}`;
        return (
          <div key={p} className={`diff-file rv-file ${isOpen ? "open" : ""} ${allSeen ? "seen" : ""}`}>
            <div className="diff-file-head">
              <button type="button" className="diff-file-toggle" onClick={() => toggle(p)} aria-expanded={isOpen}>
                <IconChevronRight size={12} className={`step-caret ${isOpen ? "down" : ""}`} />
                <span className={`git-badge s-${badge(f).toLowerCase()}`}>{badge(f)}</span>
                <span className="diff-path" title={p}>
                  {f.path}
                  {f.newPath ? ` → ${f.newPath}` : ""}
                </span>
                {allSeen && <IconCheck size={12} className="rv-seen-ic" />}
                <DiffCounts added={f.added} removed={f.removed} />
              </button>
              {f.kind !== "delete" && (
                <button type="button" className="diff-copy" onClick={() => onOpenFile(p)} title={t("Buka file")} aria-label={t("Buka file")}>
                  <IconFile size={13} />
                </button>
              )}
              <button
                type="button"
                className={`diff-copy ${confirm === fileKey ? "rv-danger" : ""}`}
                onClick={() => revert(fileKey, p)}
                title={confirm === fileKey ? t("Klik lagi untuk mengembalikan seluruh file") : t("Kembalikan seluruh file ke commit terakhir")}
                aria-label={t("Kembalikan seluruh file ke commit terakhir")}
                disabled={Boolean(busy)}
              >
                <IconUndo size={13} />
              </button>
            </div>
            {isOpen && f.binary && <div className="diff-empty">{t("File biner atau terlalu besar untuk ditampilkan.")}</div>}
            {isOpen && !f.binary && f.hunks.length === 0 && <div className="diff-empty">{f.kind === "move" ? t("Isi file tidak berubah.") : t("Tidak ada baris teks untuk ditampilkan.")}</div>}
            {isOpen &&
              f.hunks.map((h, hi) => {
                const key = keys[hi];
                const isSeen = seen.has(key);
                const nums = lineNumbers(h);
                const hunkConfirm = `hunk:${key}`;
                return (
                  <div key={key} className={`rv-hunk ${isSeen ? "seen" : ""}`}>
                    <div className="rv-hunk-head">
                      <span className="mono-xs">
                        @@ −{h.oldStart} +{h.newStart}
                      </span>
                      <button type="button" className="rv-mini" onClick={() => markSeen([key], !isSeen)} title={isSeen ? t("Tampilkan lagi") : t("Tandai sudah ditinjau")}>
                        <IconCheck size={12} /> {isSeen ? t("Ditinjau") : t("Oke")}
                      </button>
                      {f.status !== "??" && f.kind !== "create" && f.kind !== "delete" && (
                        <button
                          type="button"
                          className={`rv-mini ${confirm === hunkConfirm ? "rv-danger" : ""}`}
                          onClick={() => revert(hunkConfirm, p, hi, h.lines)}
                          disabled={Boolean(busy)}
                          title={t("Kembalikan bagian ini ke commit terakhir")}
                        >
                          <IconUndo size={12} /> {confirm === hunkConfirm ? t("Yakin?") : t("Kembalikan")}
                        </button>
                      )}
                    </div>
                    {!isSeen && (
                      <div className="diff-body rv-body" role="table">
                        {h.lines.map((l, li) => {
                          const mark = l[0];
                          const [o, n] = nums[li];
                          const at = `${key}#${li}`;
                          const cls = mark === "+" ? "add" : mark === "-" ? "del" : "ctx";
                          const here = comments.filter((c) => c.path === p && (mark === "-" ? c.removed && c.line === o : !c.removed && c.line === n));
                          return (
                            <Fragment key={li}>
                              <div className={`diff-line ${cls}`} role="row">
                                <button type="button" className="diff-no rv-no" onClick={() => setDraftAt(draftAt === at ? null : at)} title={t("Komentari baris ini")}>
                                  {o ?? ""}
                                </button>
                                <button type="button" className="diff-no rv-no" onClick={() => setDraftAt(draftAt === at ? null : at)} title={t("Komentari baris ini")}>
                                  {n ?? ""}
                                </button>
                                <span className="diff-mark">{mark === " " ? "" : mark === "-" ? "−" : "+"}</span>
                                <span className="diff-text">{l.slice(1) || " "}</span>
                              </div>
                              {here.map((c, ci) => (
                                <div key={`c${ci}`} className="rv-note-line">
                                  <IconMessage size={12} /> <span>{c.text}</span>
                                  <button type="button" className="ghost-icon" onClick={() => setComments((list) => list.filter((x) => x !== c))} aria-label={t("Hapus komentar")}>
                                    <IconX size={12} />
                                  </button>
                                </div>
                              ))}
                              {draftAt === at && (
                                <div className="rv-draft">
                                  <textarea
                                    autoFocus
                                    value={draft}
                                    rows={2}
                                    placeholder={t("Tulis apa yang perlu diubah di baris ini…")}
                                    onChange={(e) => setDraft(e.target.value)}
                                    onKeyDown={(e) => {
                                      const c = { path: p, line: (mark === "-" ? o : n) ?? 0, removed: mark === "-", code: l.slice(1) };
                                      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) addComment(c);
                                      if (e.key === "Escape") setDraftAt(null);
                                    }}
                                  />
                                  <div className="rv-btns">
                                    <button type="button" className="btn-secondary" onClick={() => setDraftAt(null)}>
                                      {t("Batal")}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-primary"
                                      disabled={!draft.trim()}
                                      onClick={() => addComment({ path: p, line: (mark === "-" ? o : n) ?? 0, removed: mark === "-", code: l.slice(1) })}
                                    >
                                      {t("Tambah komentar")}
                                    </button>
                                  </div>
                                </div>
                              )}
                            </Fragment>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            {isOpen && f.truncated && <div className="diff-sep">{t("Diff dipotong agar tetap ringan.")}</div>}
          </div>
        );
      })}
    </div>
  );
}
