import { useEffect, useRef, useState, type ReactNode } from "react";
import { DESIGN_LIBS, type DesignKind, type DesignLib, type DesignOptions } from "@raffia/shared";
import { IconCheck, IconChevronDown, IconListChecks, IconPalette, IconZap } from "./icons";
import { t } from "../i18n";
import { useBackLayer } from "../back";
import { CHAT_MODES, GRAPHIC_PRESETS, clampSide, modeDescription, modeLabel, presetLabel, presetOf, type ChatMode } from "../kanvas";

const MODE_ICON: Record<ChatMode, (size: number) => ReactNode> = {
  agent: (s) => <IconZap size={s} />,
  plan: (s) => <IconListChecks size={s} />,
  design: (s) => <IconPalette size={s} />,
};

/** Popover that closes on an outside click, Esc and Back */
function usePop() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useBackLayer(open, () => setOpen(false));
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
  return { open, setOpen, ref };
}

/** Agent / Rencana / Desain menu in the chat box (Shift+Tab cycles; a bottom sheet on phones) */
export function ModePicker({ mode, onChange, placement = "up" }: { mode: ChatMode; onChange: (m: ChatMode) => void; placement?: "up" | "down" }) {
  const { open, setOpen, ref } = usePop();
  return (
    <div className="access-wrap mode-wrap" ref={ref}>
      <button
        type="button"
        className={`access-trigger mode-trigger mode-${mode} ${open ? "open" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title={t("Mode: {mode} (Shift+Tab untuk ganti)", { mode: modeLabel(mode) })}
        aria-label={t("Mode: {mode} (Shift+Tab untuk ganti)", { mode: modeLabel(mode) })}
        aria-keyshortcuts="Shift+Tab"
        aria-expanded={open}
      >
        {MODE_ICON[mode](15)}
        <span className="access-trigger-label">{modeLabel(mode)}</span>
        <IconChevronDown size={12} className="chip-caret" />
      </button>
      {open && (
        <div className={`menu-pop access-pop ${placement}`} role="menu">
          <div className="menu-label">{t("Mode kerja")}</div>
          {CHAT_MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="menuitemradio"
              aria-checked={m === mode}
              className={`menu-item tall access-item ${m === mode ? "selected" : ""}`}
              onClick={() => {
                onChange(m);
                setOpen(false);
              }}
            >
              <span className="access-item-icon">{MODE_ICON[m](15)}</span>
              <span>
                <strong>{modeLabel(m)}</strong>
                <small>{modeDescription(m)}</small>
              </span>
              {m === mode ? <IconCheck size={14} /> : <span className="access-item-gap" />}
            </button>
          ))}
          <div className="menu-foot">{t("Shift+Tab di kotak chat untuk ganti mode. Mode bisa diganti kapan saja di chat yang sama.")}</div>
        </div>
      )}
    </div>
  );
}

const KIND_LABEL: Record<DesignKind, () => string> = {
  auto: () => t("Otomatis"),
  web: () => t("Website"),
  app: () => t("Aplikasi"),
  graphic: () => t("Grafis"),
};

const LIB_LABEL: Record<DesignLib, string> = { gsap: "GSAP", three: "three.js", lenis: "Lenis", tailwind: "Tailwind" };

function libHint(l: DesignLib): string {
  switch (l) {
    case "gsap":
      return t("Animasi & efek scroll");
    case "three":
      return t("3D langsung di halaman");
    case "lenis":
      return t("Scroll halus");
    case "tailwind":
      return t("Gaya cepat dengan class");
  }
}

function Segmented<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; text: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="dbar-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? "on" : ""} onClick={() => onChange(o.value)}>
          {o.text}
        </button>
      ))}
    </div>
  );
}

/** Desain settings under the chat box: type, tech, libraries, graphic size, number of directions */
export function DesignBar({ value, onChange, placement = "up" }: { value: DesignOptions; onChange: (d: DesignOptions) => void; placement?: "up" | "down" }) {
  const libs = usePop();
  const size = usePop();
  const preset = presetOf(value.size);
  const cur = value.size ?? { w: GRAPHIC_PRESETS[0]!.w, h: GRAPHIC_PRESETS[0]!.h };
  const toggleLib = (l: DesignLib) => onChange({ ...value, libs: value.libs.includes(l) ? value.libs.filter((x) => x !== l) : [...value.libs, l] });
  return (
    <div className="design-bar" aria-label={t("Pengaturan desain")}>
      <span className="dbar-field">
        <span className="dbar-label">{t("Jenis")}</span>
        <Segmented
          label={t("Jenis")}
          value={value.kind}
          options={(["auto", "web", "app", "graphic"] as DesignKind[]).map((k) => ({ value: k, text: KIND_LABEL[k]() }))}
          onChange={(kind) => onChange({ ...value, kind })}
        />
      </span>
      {value.kind === "graphic" && (
        <div className="access-wrap dbar-pop-wrap" ref={size.ref}>
          <button type="button" className={`dbar-chip ${size.open ? "open" : ""}`} onClick={() => size.setOpen((o) => !o)} aria-expanded={size.open}>
            {preset === "free" ? `${cur.w}×${cur.h}` : `${presetLabel(preset)} ${cur.w}×${cur.h}`}
            <IconChevronDown size={12} className="chip-caret" />
          </button>
          {size.open && (
            <div className={`menu-pop access-pop ${placement}`} role="menu">
              <div className="menu-label">{t("Ukuran")}</div>
              {GRAPHIC_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={p.id === preset}
                  className={`menu-item ${p.id === preset ? "selected" : ""}`}
                  onClick={() => {
                    onChange({ ...value, size: { w: p.w, h: p.h } });
                    size.setOpen(false);
                  }}
                >
                  <span>{presetLabel(p.id)}</span>
                  <small className="dbar-dim">
                    {p.w}×{p.h}
                  </small>
                </button>
              ))}
              <div className="menu-sep" />
              <div className="dbar-free">
                <span>{t("Ukuran bebas")}</span>
                <input
                  type="number"
                  min={16}
                  max={8000}
                  aria-label={t("Lebar (px)")}
                  value={cur.w}
                  onChange={(e) => onChange({ ...value, size: { w: clampSide(Number(e.target.value)), h: cur.h } })}
                />
                <span>×</span>
                <input
                  type="number"
                  min={16}
                  max={8000}
                  aria-label={t("Tinggi (px)")}
                  value={cur.h}
                  onChange={(e) => onChange({ ...value, size: { w: cur.w, h: clampSide(Number(e.target.value)) } })}
                />
              </div>
            </div>
          )}
        </div>
      )}
      <span className="dbar-field">
        <span className="dbar-label">{t("Teknologi")}</span>
        <Segmented
          label={t("Teknologi")}
          value={value.tech}
          options={[
            { value: "html", text: "HTML" },
            { value: "react", text: "React" },
          ]}
          onChange={(tech) => onChange({ ...value, tech })}
        />
      </span>
      <div className="access-wrap dbar-pop-wrap" ref={libs.ref}>
        <button type="button" className={`dbar-chip ${libs.open ? "open" : ""}`} onClick={() => libs.setOpen((o) => !o)} aria-expanded={libs.open}>
          {value.libs.length ? t("Library: {list}", { list: value.libs.map((l) => LIB_LABEL[l]).join(", ") }) : t("Library")}
          <IconChevronDown size={12} className="chip-caret" />
        </button>
        {libs.open && (
          <div className={`menu-pop access-pop ${placement}`} role="menu">
            <div className="menu-label">{t("Library (disimpan offline)")}</div>
            {DESIGN_LIBS.map((l) => (
              <label key={l} className="menu-item tall dbar-lib">
                <input type="checkbox" checked={value.libs.includes(l)} onChange={() => toggleLib(l)} />
                <span>
                  <strong>{LIB_LABEL[l]}</strong>
                  <small>{libHint(l)}</small>
                </span>
              </label>
            ))}
            <div className="menu-foot">{t("Diunduh sekali saat pertama dipakai, lalu bisa dipakai tanpa internet.")}</div>
          </div>
        )}
      </div>
      <span className="dbar-field">
        <span className="dbar-label">{t("Pilihan")}</span>
        <Segmented
          label={t("Pilihan")}
          value={value.variants}
          options={[
            { value: 1, text: "1" },
            { value: 3, text: "3" },
          ]}
          onChange={(variants) => onChange({ ...value, variants })}
        />
      </span>
    </div>
  );
}
