import { useEffect, useRef, useState, type ReactNode } from "react";
import { ACCESS_MODES, DEFAULT_ACCESS_MODE, type AccessMode } from "@rune/shared";
import { IconCheck, IconChevronDown, IconEye, IconShieldAlert, IconShieldCheck } from "./icons";

/**
 * Workspace access modes (DSH vocabulary). Commands still run in the user's own shell;
 * Rune's command policy decides what needs a one-time approval.
 */
export const ACCESS_MODE_INFO: Record<
  AccessMode,
  { label: string; short: string; desc: (ws: string) => string; icon: (size: number) => ReactNode }
> = {
  "read-only": {
    label: "Read-only",
    short: "Read-only",
    desc: (ws) => `Baca & cari file di ${ws}; shell hanya untuk perintah baca`,
    icon: (size) => <IconEye size={size} />,
  },
  "workspace-write": {
    label: "Workspace",
    short: "Workspace",
    desc: (ws) => `Shell boleh mengubah file di dalam ${ws} saja`,
    icon: (size) => <IconShieldCheck size={size} />,
  },
  "danger-full-access": {
    label: "Full access",
    short: "Full access",
    desc: () => "Shell tanpa batas folder (perintah destruktif tetap diblokir)",
    icon: (size) => <IconShieldAlert size={size} />,
  },
};

const STORAGE_KEY = "rune.sandboxMode";

export function isAccessMode(v: unknown): v is AccessMode {
  return typeof v === "string" && (ACCESS_MODES as string[]).includes(v);
}

/** Saved default for new chats; migrates the old Trusted toggle (rune.trusted). */
export function loadAccessMode(): AccessMode {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (isAccessMode(saved)) return saved;
  // The old Trusted toggle was always persisted ("false" by default), so it says nothing about a
  // deliberate choice: drop it and start everyone on the default (Workspace).
  localStorage.removeItem("rune.trusted");
  return DEFAULT_ACCESS_MODE;
}

export function saveAccessMode(mode: AccessMode) {
  localStorage.setItem(STORAGE_KEY, mode);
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
      <div className="menu-label">Mode akses workspace</div>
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
        Perintah tetap jalan di shell kamu sendiri. Di luar mode, Rune minta izin sekali pakai.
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
        title={`Mode akses: ${info.label}`}
        aria-label={`Mode akses: ${info.label}`}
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
