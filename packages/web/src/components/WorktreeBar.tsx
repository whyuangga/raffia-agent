import { useEffect, useState } from "react";
import type { Conversation, WorktreeInfo } from "@raffia/shared";
import { discardWorktree, getWorktree, mergeWorktree } from "../api";
import { t } from "../i18n";
import { IconFork, IconX } from "./icons";

interface Props {
  convId: string;
  worktree: WorktreeInfo;
  /** The agent is working on this session (merging waits) */
  busy: boolean;
  onChanged: (conv: Conversation) => void;
  onToast: (text: string) => void;
}

/** "Sesi terpisah": the session works in its own git worktree; "Gabungkan ke main" brings the work back */
export default function WorktreeBar({ convId, worktree, busy, onChanged, onToast }: Props) {
  const [status, setStatus] = useState<{ changed: number; ahead: number } | null>(null);
  const [working, setWorking] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // Fresh numbers after each reply (busy → idle)
  useEffect(() => {
    if (busy) return;
    let live = true;
    getWorktree(convId)
      .then((r) => live && setStatus({ changed: r.changed ?? 0, ahead: r.ahead ?? 0 }))
      .catch(() => live && setStatus(null));
    return () => {
      live = false;
    };
  }, [convId, busy]);

  const merge = async () => {
    setWorking(true);
    try {
      const r = await mergeWorktree(convId);
      if (r.conflicts?.length) {
        onToast(t("Belum digabung: ada bentrok di {files}. Minta Raffia menyesuaikan, lalu coba lagi.", { files: r.conflicts.slice(0, 3).join(", ") }));
      } else {
        onChanged(r.conversation);
        onToast(r.merged ? t("Digabung ke {branch}", { branch: worktree.baseBranch }) : t("Tidak ada perubahan untuk digabung; sesi terpisah ditutup"));
      }
    } catch (e: unknown) {
      onToast((e as Error)?.message ?? t("Gagal"));
    } finally {
      setWorking(false);
    }
  };
  const discard = async () => {
    setWorking(true);
    try {
      const r = await discardWorktree(convId);
      onChanged(r.conversation);
      onToast(t("Sesi terpisah dibuang"));
    } catch (e: unknown) {
      onToast((e as Error)?.message ?? t("Gagal"));
    } finally {
      setWorking(false);
      setConfirmDiscard(false);
    }
  };

  const changes = status ? status.changed + status.ahead : 0;
  return (
    <div className="undo-bar worktree-bar" role="status" title={worktree.path}>
      <IconFork size={14} />
      <span className="undo-bar-text">
        {confirmDiscard
          ? t("Buang semua perubahan di sesi terpisah ini?")
          : status && changes === 0
            ? t("Sesi terpisah · {branch} · belum ada perubahan", { branch: worktree.branch })
            : t("Sesi terpisah · {branch}", { branch: worktree.branch })}
      </span>
      {confirmDiscard ? (
        <>
          <button type="button" className="undo-bar-btn danger" disabled={working || busy} onClick={() => void discard()}>
            {t("Buang")}
          </button>
          <button type="button" className="undo-bar-btn" onClick={() => setConfirmDiscard(false)}>
            {t("Batal")}
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="undo-bar-btn"
            disabled={working || busy}
            onClick={() => void merge()}
            title={t("Simpan perubahan sesi ini (commit) lalu gabungkan ke branch {branch}", { branch: worktree.baseBranch })}
          >
            {working ? t("Menggabungkan…") : t("Gabungkan ke {branch}", { branch: worktree.baseBranch })}
          </button>
          <button type="button" className="ghost-icon xs" disabled={working || busy} onClick={() => setConfirmDiscard(true)} aria-label={t("Buang sesi terpisah")} title={t("Buang sesi terpisah")}>
            <IconX size={13} />
          </button>
        </>
      )}
    </div>
  );
}
