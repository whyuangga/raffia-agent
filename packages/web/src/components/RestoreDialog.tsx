import { useEffect, useRef, useState } from "react";
import type { RestoreFile, RestorePreview, RestoreResult } from "@raffia/shared";
import { getRestorePreview, restoreCheckpoint } from "../api";
import { IconUndo } from "./icons";
import { t } from "../i18n";

function actionLabel(f: RestoreFile): string {
  switch (f.action) {
    case "restore":
      return t("dikembalikan");
    case "recreate":
      return t("dibuat ulang");
    case "delete":
      return t("dihapus");
    case "move-back":
      return t("dipindah balik");
    default:
      return t("dilewati");
  }
}

/** "Restore": shows what will happen to each file changed since a turn, then undoes it. */
export function RestoreDialog({
  conversationId,
  turnId,
  onDone,
  onCancel,
}: {
  conversationId: string;
  turnId: number;
  onDone: (result: RestoreResult) => void;
  onCancel: () => void;
}) {
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [truncate, setTruncate] = useState(false);
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let alive = true;
    getRestorePreview(conversationId, turnId)
      .then((p) => alive && setPreview(p))
      .catch((e: unknown) => alive && setError((e as Error)?.message ?? String(e)));
    return () => {
      alive = false;
    };
  }, [conversationId, turnId]);

  useEffect(() => {
    if (preview) okRef.current?.focus();
  }, [preview]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await restoreCheckpoint(conversationId, turnId, truncate));
    } catch (e: unknown) {
      setError((e as Error)?.message ?? String(e));
      setBusy(false);
    }
  };

  const files = preview?.files ?? [];
  const conflicts = files.filter((f) => f.conflict).length;
  const nothing = Boolean(preview) && files.length === 0;

  return (
    <div className="modal-backdrop" onMouseDown={() => !busy && onCancel()}>
      <div
        className="modal restore-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="restore-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="full-access-head">
          <span className="full-access-icon restore-icon">
            <IconUndo size={18} />
          </span>
          <div id="restore-title" className="modal-title">
            {t("Kembalikan file?")}
          </div>
        </div>

        <p className="restore-lead">
          {t("File yang diubah Raffia sejak pesan ini dikembalikan seperti sebelumnya.")}
        </p>

        {!preview && !error && <div className="restore-loading">{t("Memeriksa file…")}</div>}

        {nothing && <div className="restore-loading">{t("Tidak ada yang perlu dikembalikan: file sudah seperti semula.")}</div>}

        {files.length > 0 && (
          <ul className="restore-list">
            {files.map((f) => (
              <li key={`${f.action}:${f.path}`} className="restore-item">
                <span className="restore-path" title={f.from ? `${f.from} → ${f.path}` : f.path}>
                  {f.path}
                  {f.from && <span className="restore-from">{` ← ${f.from}`}</span>}
                </span>
                <span className={`diff-kind restore-${f.action}`}>{actionLabel(f)}</span>
                {f.conflict && (
                  <span className="restore-note warn">{t("Diubah lagi di luar Raffia setelah itu; perubahan tersebut akan tertimpa.")}</span>
                )}
                {f.reason && <span className="restore-note">{f.reason}</span>}
              </li>
            ))}
          </ul>
        )}

        {conflicts > 0 && (
          <div className="restore-warn">{t("{n} file sudah diubah lagi setelah Raffia mengeditnya.", { n: conflicts })}</div>
        )}
        {preview && preview.shell > 0 && (
          <div className="restore-warn">
            {t("Ada {n} perintah shell sejak pesan ini. Perubahan dari shell tidak bisa dibatalkan otomatis.", { n: preview.shell })}
          </div>
        )}

        {preview && (
          <label className="restore-check">
            <input type="checkbox" checked={truncate} onChange={(e) => setTruncate(e.target.checked)} disabled={busy} />
            <span>
              {t("Hapus juga percakapan mulai dari pesan ini")}
              <small>{t("Pesanmu dikembalikan ke kotak ketik supaya bisa diubah dan dikirim ulang.")}</small>
            </span>
          </label>
        )}

        {error && <div className="restore-error">{error}</div>}

        <div className="set-row end">
          <button type="button" className="btn-secondary" onClick={onCancel} disabled={busy}>
            {t("Batal")}
          </button>
          <button
            type="button"
            className="btn-primary"
            ref={okRef}
            onClick={run}
            disabled={!preview || busy || (nothing && !truncate)}
          >
            {busy ? t("Mengembalikan…") : t("Kembalikan")}
          </button>
        </div>
      </div>
    </div>
  );
}
