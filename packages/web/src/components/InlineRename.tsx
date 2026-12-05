import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";

/** Longest title the server keeps (it trims anything longer) */
export const MAX_TITLE_CHARS = 120;

/**
 * A text field for renaming something in place.
 * Enter or clicking away saves; Esc cancels. An empty or unchanged name saves nothing.
 */
export function InlineRename({
  value,
  onSave,
  onDone,
  className,
  label = t("Judul sesi"),
}: {
  value: string;
  onSave: (name: string) => void;
  /** Called once the field closes, saved or not */
  onDone: () => void;
  className?: string;
  label?: string;
}) {
  const [name, setName] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const closed = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const close = (save: boolean) => {
    if (closed.current) return;
    closed.current = true;
    const next = name.replace(/\s+/g, " ").trim();
    if (save && next && next !== value) onSave(next);
    onDone();
  };

  return (
    <input
      ref={ref}
      type="text"
      className={`inline-rename ${className ?? ""}`}
      aria-label={label}
      value={name}
      maxLength={MAX_TITLE_CHARS}
      onChange={(e) => setName(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          close(true);
        }
        if (e.key === "Escape") {
          e.preventDefault();
          close(false);
        }
      }}
      onBlur={() => close(true)}
    />
  );
}

/** "Delete this session?" with Cancel / Delete, shown in place of a menu's delete item */
export function ConfirmDelete({
  onConfirm,
  onCancel,
  title = t("Hapus sesi ini?"),
  text = t("Riwayat chatnya terhapus permanen. File di workspace tetap aman."),
}: {
  onConfirm: () => void;
  onCancel: () => void;
  title?: string;
  text?: string;
}) {
  return (
    <div className="confirm-delete" role="alertdialog" aria-label={title}>
      <div className="confirm-delete-title">{title}</div>
      <div className="confirm-delete-text">{text}</div>
      <div className="confirm-delete-actions">
        <button type="button" className="btn-ghost-sm" onClick={onCancel}>
          {t("Batal")}
        </button>
        <button type="button" className="btn-danger-sm" autoFocus onClick={onConfirm}>
          {t("Hapus")}
        </button>
      </div>
    </div>
  );
}
