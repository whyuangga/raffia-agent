import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { joinEdited, needsStoredCopy, splitForEdit } from "../editMessage";
import { t } from "../i18n";
import { useBackLayer } from "../back";

/** What the box needs to know before sending: the stored message and the files changed since it. */
export interface EditInfo {
  /** The stored message (when the chat only shows the short form) */
  content?: string;
  /** Files Raffia's edit tools changed from this turn on (0 = no "restore files" choice) */
  files: number;
  /** Shell commands run since (their changes can't be undone) */
  shell: number;
  /** Of those files, how many were changed again outside Raffia (restoring overwrites that) */
  conflicts?: number;
}

interface Props {
  /** The message as the chat shows it */
  content: string;
  /** Some later turn changed files: ask whether to restore them */
  filesChanged: boolean;
  load: (opts: { files: boolean; content: boolean }) => Promise<EditInfo>;
  /** The agent is busy (e.g. a queued message just went out): sending waits */
  busy: boolean;
  onCancel: () => void;
  onSubmit: (message: string, restoreFiles: boolean) => void;
}

/**
 * The user's bubble turned into an edit box: Enter sends the edited message in place of the old one
 * (everything after it is replaced), Shift+Enter is a new line, Esc cancels.
 */
export default function EditMessageBox({ content, filesChanged, load, busy, onCancel, onSubmit }: Props) {
  useBackLayer(true, onCancel);
  const needStored = needsStoredCopy(content);
  const [parts, setParts] = useState(() => (needStored ? null : splitForEdit(content)));
  const [text, setText] = useState(() => (needStored ? "" : splitForEdit(content).text));
  const [info, setInfo] = useState<EditInfo | null>(null);
  const [restore, setRestore] = useState(true);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!needStored && !filesChanged) return;
    let alive = true;
    load({ files: filesChanged, content: needStored })
      .then((i) => {
        if (!alive) return;
        setInfo(i);
        if (needStored) {
          const p = splitForEdit(i.content ?? content);
          setParts(p);
          setText(p.text);
        }
      })
      .catch(() => {
        if (!alive) return;
        if (needStored) {
          // Can't load the stored copy: edit what the chat shows (the files' text can't be sent again)
          const p = { text: content, files: "" };
          setParts(p);
          setText(p.text);
        }
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Grow with the text (up to a limit, then scroll); the cursor starts at the end
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.45))}px`;
  }, [text]);
  useEffect(() => {
    const el = ref.current;
    if (!el || !parts) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [parts]);

  const files = info?.files ?? 0;
  const message = parts ? joinEdited(text, parts.files) : null;
  const canSend = Boolean(message) && !busy;
  const submit = () => {
    if (canSend && message) onSubmit(message, files > 0 && restore);
  };

  return (
    <div className="edit-box">
      <textarea
        ref={ref}
        className="edit-input"
        value={text}
        disabled={!parts}
        rows={1}
        aria-label={t("Edit pesan")}
        placeholder={parts ? "" : t("Memuat…")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {files > 0 && (
        <label className="edit-files">
          <input type="checkbox" checked={restore} onChange={(e) => setRestore(e.target.checked)} />
          <span>{t("Kembalikan juga {n} file yang diubah sejak pesan ini", { n: files })}</span>
        </label>
      )}
      {files > 0 && restore && info?.conflicts ? (
        <div className="edit-note warn">{t("{n} file sudah diubah lagi setelah Raffia mengeditnya.", { n: info.conflicts })}</div>
      ) : null}
      {files > 0 && restore && info && info.shell > 0 && (
        <div className="edit-note">{t("Perubahan dari perintah shell tidak ikut dikembalikan.")}</div>
      )}
      <div className="edit-actions">
        <span className="edit-hint">{t("Jawaban setelah pesan ini akan diganti. Bisa diurungkan.")}</span>
        <button type="button" className="btn-secondary sm" onClick={onCancel}>
          {t("Batal")}
        </button>
        <button type="button" className="btn-primary sm" onClick={submit} disabled={!canSend} title={busy ? t("Tunggu agent selesai") : undefined}>
          {t("Kirim")}
        </button>
      </div>
    </div>
  );
}
