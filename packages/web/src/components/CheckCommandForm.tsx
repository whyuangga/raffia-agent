import { useEffect, useRef, useState } from "react";
import { getCheckCommand, setCheckCommand } from "../api";
import { t } from "../i18n";

/** Workspace menu → "Perintah tes": the command "Cek sekarang" runs (empty = guessed from the project files) */
export default function CheckCommandForm({ folderId, onDone }: { folderId: string | null; onDone: () => void }) {
  const [value, setValue] = useState("");
  const [guessed, setGuessed] = useState<string | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    getCheckCommand(folderId)
      .then((info) => {
        if (!alive) return;
        setValue(info.custom);
        setGuessed(info.guessed);
        requestAnimationFrame(() => inputRef.current?.select());
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [folderId]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await setCheckCommand(folderId, value);
      onDone();
    } catch (e) {
      setError((e as Error)?.message || String(e));
      setSaving(false);
    }
  };

  return (
    <form
      className="check-cmd-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="check-cmd-label" htmlFor="check-cmd-input">
        {t("Perintah tes")}
      </label>
      <input
        id="check-cmd-input"
        ref={inputRef}
        className="field mono-input"
        value={value}
        maxLength={500}
        autoFocus
        spellCheck={false}
        autoComplete="off"
        placeholder={guessed ?? t("mis. npm test")}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onDone();
          }
        }}
      />
      <div className="check-cmd-hint">
        {guessed === undefined
          ? t("Memuat…")
          : guessed
            ? t("Kosong = ditebak otomatis: {command}", { command: guessed })
            : t("Kosong = ditebak otomatis (npm test, pytest, cargo test, go test, …). Belum ada yang dikenali di proyek ini.")}
      </div>
      {error && (
        <div className="check-cmd-error" role="alert">
          {error}
        </div>
      )}
      <div className="confirm-delete-actions">
        <button type="button" className="btn-ghost-sm" onClick={onDone}>
          {t("Batal")}
        </button>
        <button type="submit" className="btn-ghost-sm primary" disabled={saving || guessed === undefined}>
          {t("Simpan")}
        </button>
      </div>
    </form>
  );
}
