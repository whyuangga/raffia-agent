import { useEffect, useRef, useState, type ReactNode } from "react";
import { ACCESS_MODES, DEFAULT_ACCESS_MODE, type AccessMode } from "@raffia/shared";
import { IconCheck, IconChevronDown, IconEye, IconShieldAlert, IconShieldCheck } from "./icons";
import { t } from "../i18n";
import { useBackLayer } from "../back";

/**
 * Workspace access modes (DSH vocabulary). Commands still run in the user's own shell;
 * Raffia's command policy decides what needs a one-time approval.
 */
export const ACCESS_MODE_INFO: Record<
  AccessMode,
  { label: string; short: string; desc: (ws: string) => string; icon: (size: number) => ReactNode }
> = {
  "read-only": {
    label: "Read-only",
    short: "Read-only",
    desc: (ws) => t("Baca & cari file di {ws}; shell hanya untuk perintah baca", { ws }),
    icon: (size) => <IconEye size={size} />,
  },
  "workspace-write": {
    label: "Workspace",
    short: "Workspace",
    desc: (ws) => t("Shell boleh mengubah file di dalam {ws} saja", { ws }),
    icon: (size) => <IconShieldCheck size={size} />,
  },
  "danger-full-access": {
    label: "Full access",
    short: "Full access",
    desc: () => t("Shell tanpa batas folder (perintah destruktif tetap diblokir)"),
    icon: (size) => <IconShieldAlert size={size} />,
  },
};

const STORAGE_KEY = "raffia.sandboxMode";

export function isAccessMode(v: unknown): v is AccessMode {
  return typeof v === "string" && (ACCESS_MODES as string[]).includes(v);
}

/** Saved default for new chats; migrates the old Trusted toggle (raffia.trusted). */
export function loadAccessMode(): AccessMode {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (isAccessMode(saved)) return saved;
  // The old Trusted toggle was always persisted ("false" by default), so it says nothing about a
  // deliberate choice: drop it and start everyone on the default (Workspace).
  localStorage.removeItem("raffia.trusted");
  return DEFAULT_ACCESS_MODE;
}

export function saveAccessMode(mode: AccessMode) {
  localStorage.setItem(STORAGE_KEY, mode);
}

const FULL_ACK_KEY = "raffia.fullAccessAck";

/** The one-time Full access notice was already shown (or Full access was already in use before it existed). */
export function fullAccessAcknowledged(): boolean {
  if (localStorage.getItem(FULL_ACK_KEY)) return true;
  if (localStorage.getItem(STORAGE_KEY) === "danger-full-access") {
    localStorage.setItem(FULL_ACK_KEY, "1");
    return true;
  }
  return false;
}

export function acknowledgeFullAccess() {
  localStorage.setItem(FULL_ACK_KEY, "1");
}

/** Shown once, the first time Full access is picked. It changes nothing about how the mode works. */
export function FullAccessNotice({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    okRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <div className="modal full-access-modal" role="alertdialog" aria-modal="true" aria-labelledby="fa-title" onMouseDown={(e) => e.stopPropagation()}>
        <div className="full-access-head">
          <span className="full-access-icon">
            <IconShieldAlert size={18} />
          </span>
          <div id="fa-title" className="modal-title">
            {t("Aktifkan Full access?")}
          </div>
        </div>
        <ul className="full-access-list">
          <li>{t("Shell bisa membaca dan mengubah file di mana saja di PC ini, tidak hanya di folder workspace.")}</li>
          <li>{t("Pasang/atur skill, plugin, dan tugas terjadwal dari chat langsung jalan tanpa kartu izin.")}</li>
          <li>{t("Perintah destruktif (mis. hapus seluruh disk) tetap diblokir.")}</li>
        </ul>
        <p className="full-access-foot">{t("Pesan ini hanya muncul sekali. Mode bisa diganti kapan saja dari pemilih mode akses.")}</p>
        <div className="set-row end">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            {t("Batal")}
          </button>
          <button type="button" className="btn-primary" ref={okRef} onClick={onConfirm}>
            {t("Ya, pakai Full access")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Menu body shared by the Home chip and the thread composer. */
export function AccessModeItems({
  mode,
  workspaceName,
  onPick,
}: {
  mode: AccessMode;
  workspaceName: string;
  onPick: (m: AccessMode) => void;
}) {
  return (
    <>
      <div className="menu-label">{t("Mode akses workspace")}</div>
      {ACCESS_MODES.map((m) => {
        const info = ACCESS_MODE_INFO[m];
        return (
          <button
            key={m}
            type="button"
            className={`menu-item tall access-item ${m === mode ? "selected" : ""} ${m === "danger-full-access" ? "warn" : ""}`}
            onClick={() => onPick(m)}
          >
            <span className="access-item-icon">{info.icon(15)}</span>
            <span>
              <strong>{info.label}</strong>
              <small>{info.desc(workspaceName)}</small>
            </span>
            {m === mode ? <IconCheck size={14} /> : <span className="access-item-gap" />}
          </button>
        );
      })}
      <div className="menu-foot">
        {t("Perintah tetap jalan di shell kamu sendiri. Di luar mode, Raffia minta izin sekali pakai.")}
      </div>
    </>
  );
}

/** Compact mode picker for the thread composer toolbar. */
export function AccessModePicker({
  mode,
  workspaceName,
  onChange,
  placement = "up",
}: {
  mode: AccessMode;
  workspaceName: string;
  onChange: (m: AccessMode) => void;
  placement?: "up" | "down";
}) {
  const [open, setOpen] = useState(false);
  useBackLayer(open, () => setOpen(false));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const info = ACCESS_MODE_INFO[mode];
  return (
    <div className="access-wrap" ref={ref}>
      <button
        type="button"
        className={`access-trigger mode-${mode} ${open ? "open" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title={t("Mode akses: {mode}", { mode: info.label })}
        aria-label={t("Mode akses: {mode}", { mode: info.label })}
        aria-expanded={open}
      >
        {info.icon(15)}
        <span className="access-trigger-label">{info.short}</span>
        <IconChevronDown size={12} className="chip-caret" />
      </button>
      {open && (
        <div className={`menu-pop access-pop ${placement}`}>
          <AccessModeItems
            mode={mode}
            workspaceName={workspaceName}
            onPick={(m) => {
              onChange(m);
              setOpen(false);
            }}
          />
        </div>
      )}
    </div>
  );
}
