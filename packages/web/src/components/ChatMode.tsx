import { useEffect, useRef, useState, type ReactNode } from "react";
import { DESIGN_LIBS, type DesignKind, type DesignLib, type DesignOptions, type DesignTech } from "@raffia/shared";
import { IconCheck, IconChevronDown, IconListChecks, IconPalette, IconSliders, IconZap } from "./icons";
import { shortModelName } from "../format";
import { t } from "../i18n";
import { useBackLayer } from "../back";
import {
  CHAT_MODES,
  DEFAULT_DESIGN,
  GRAPHIC_PRESETS,
  LIB_LABEL,
  clampSide,
  designSummary,
  isAllAuto,
  kindLabel,
  modeDescription,
  modeLabel,
  presetLabel,
  presetOf,
  type ChatMode,
} from "../kanvas";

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
export function ModePicker({
  mode,
  onChange,
  planModel,
  placement = "up",
}: {
  mode: ChatMode;
  onChange: (m: ChatMode) => void;
  planModel?: string;
  placement?: "up" | "down";
}) {
  const { open, setOpen, ref } = usePop();
  const shortPlan = planModel?.trim() ? shortModelName(planModel.trim()) : "";
  return (
    <div className="access-wrap mode-wrap" ref={ref}>
      <button
        type="button"
        className={`access-trigger mode-trigger mode-${mode} ${open ? "open" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title={
          mode === "plan" && shortPlan
            ? t("Mode: {mode} · memakai {model} (Shift+Tab untuk ganti)", { mode: modeLabel(mode), model: shortPlan })
            : t("Mode: {mode} (Shift+Tab untuk ganti)", { mode: modeLabel(mode) })
        }
        aria-label={t("Mode: {mode} (Shift+Tab untuk ganti)", { mode: modeLabel(mode) })}
        aria-keyshortcuts="Shift+Tab"
        aria-expanded={open}
      >
        {MODE_ICON[mode](15)}
        <span className="access-trigger-label">
          {modeLabel(mode)}
          {mode === "plan" && shortPlan ? ` · ${shortPlan}` : ""}
        </span>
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
                <strong>
                  {modeLabel(m)}
                  {m === "plan" && shortPlan ? ` · ${shortPlan}` : ""}
                </strong>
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

/**
 * Desain settings: one small button next to the Mode button ("Otomatis", or what was chosen). It opens a panel with
 * type, size (graphics), tech, libraries and number of directions. "Otomatis" everywhere = the AI chooses, and asks
 * with option cards when it is unsure. Every choice can be changed again at any time (it counts from the next message).
 */
export function DesignPicker({ value, onChange, placement = "up" }: { value: DesignOptions; onChange: (d: DesignOptions) => void; placement?: "up" | "down" }) {
  const pop = usePop();
  const preset = presetOf(value.size);
  const cur = value.size ?? { w: GRAPHIC_PRESETS[0]!.w, h: GRAPHIC_PRESETS[0]!.h };
  const libs = value.libs;
  const toggleLib = (l: DesignLib) => {
    const list = libs === "auto" ? [] : libs;
    onChange({ ...value, libs: list.includes(l) ? list.filter((x) => x !== l) : [...list, l] });
  };
  const summary = designSummary(value);
  return (
    <div className="access-wrap design-wrap" ref={pop.ref}>
      <button
        type="button"
        className={`access-trigger design-trigger ${pop.open ? "open" : ""}`}
        onClick={() => pop.setOpen((o) => !o)}
        title={t("Pengaturan desain: {value}", { value: summary })}
        aria-label={t("Pengaturan desain: {value}", { value: summary })}
        aria-expanded={pop.open}
      >
        <IconSliders size={14} />
        <span className="design-trigger-label">{summary}</span>
        <IconChevronDown size={12} className="chip-caret" />
      </button>
      {pop.open && (
        <div className={`menu-pop access-pop design-pop ${placement}`} role="dialog" aria-label={t("Pengaturan desain")}>
          <div className="design-pop-head">
            <span className="menu-label">{t("Pengaturan desain")}</span>
            {!isAllAuto(value) && (
              <button type="button" className="design-reset" onClick={() => onChange({ ...DEFAULT_DESIGN })}>
                {t("Semua otomatis")}
              </button>
            )}
          </div>
          <p className="design-pop-hint">{t("Biarkan Otomatis: AI memilih sendiri, dan memberi pilihan untuk diklik kalau ragu. Bisa diganti kapan saja.")}</p>

          <div className="design-row">
            <span className="design-row-label">{t("Jenis")}</span>
            <Segmented
              label={t("Jenis")}
              value={value.kind}
              options={(["auto", "web", "app", "graphic"] as DesignKind[]).map((k) => ({ value: k, text: kindLabel(k) }))}
              onChange={(kind) => onChange({ ...value, kind })}
            />
          </div>

          {value.kind === "graphic" && (
            <div className="design-row">
              <span className="design-row-label">{t("Ukuran")}</span>
              <div className="design-size">
                <select
                  className="design-select"
                  aria-label={t("Ukuran")}
                  value={preset}
                  onChange={(e) => {
                    const id = e.target.value;
                    if (id === "auto") onChange({ ...value, size: undefined });
                    else if (id === "free") onChange({ ...value, size: { w: cur.w, h: cur.h + (presetOf(cur) === "free" ? 0 : 1) } });
                    else {
                      const p = GRAPHIC_PRESETS.find((x) => x.id === id)!;
                      onChange({ ...value, size: { w: p.w, h: p.h } });
                    }
                  }}
                >
                  <option value="auto">{t("Otomatis")}</option>
                  {GRAPHIC_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {`${presetLabel(p.id)} · ${p.w}×${p.h}`}
                    </option>
                  ))}
                  <option value="free">{t("Ukuran bebas")}</option>
                </select>
                {preset === "free" && (
                  <span className="dbar-free">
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
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="design-row">
            <span className="design-row-label">{t("Teknologi")}</span>
            <Segmented
              label={t("Teknologi")}
              value={value.tech}
              options={(["auto", "html", "react"] as DesignTech[]).map((x) => ({ value: x, text: x === "auto" ? t("Otomatis") : x === "html" ? "HTML" : "React" }))}
              onChange={(tech) => onChange({ ...value, tech })}
            />
          </div>

          <div className="design-row top">
            <span className="design-row-label">{t("Library")}</span>
            <div className="design-libs">
              <label className="design-lib">
                <input type="checkbox" checked={libs === "auto"} onChange={() => onChange({ ...value, libs: libs === "auto" ? [] : "auto" })} />
                <span>
                  <strong>{t("Otomatis")}</strong>
                  <small>{t("AI memakai yang cocok saja")}</small>
                </span>
              </label>
              {DESIGN_LIBS.map((l) => (
                <label key={l} className={`design-lib ${libs === "auto" ? "dim" : ""}`}>
                  <input type="checkbox" disabled={libs === "auto"} checked={libs !== "auto" && libs.includes(l)} onChange={() => toggleLib(l)} />
                  <span>
                    <strong>{LIB_LABEL[l]}</strong>
                    <small>{libHint(l)}</small>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="design-row">
            <span className="design-row-label">{t("Pilihan")}</span>
            <Segmented
              label={t("Pilihan")}
              value={value.variants}
              options={[
                { value: 3, text: t("3 arah") },
                { value: 1, text: t("1 arah") },
              ]}
              onChange={(variants) => onChange({ ...value, variants })}
            />
          </div>
          <div className="menu-foot">{t("Library diunduh sekali saat pertama dipakai, lalu bisa dipakai tanpa internet.")}</div>
        </div>
      )}
    </div>
  );
}
